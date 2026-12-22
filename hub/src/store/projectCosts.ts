import type { Database } from 'bun:sqlite'
import type { ProjectCost, ProjectRole, Session } from '@hapi/protocol/schemas'
import { CodexTokenUsageSchema, type CodexTokenUsage } from '@hapi/protocol/codexUsage'
import { estimateNanoUsd } from '@hapi/protocol/modelPricing'

type Receipt = Omit<ProjectCost, 'role' | 'turns'>
const missing: Receipt = { reported: 0, input: 0, output: 0, cached: 0, nanoUsd: 0, pricedTokens: 0, priced: 0 }

type Counts = Pick<CodexTokenUsage, 'input' | 'output' | 'cachedInput'>
function delta(before: Counts | undefined, after: Counts) {
    if (after.input === null || after.output === null || before?.input === null || before?.output === null) return
    const input = after.input - (before?.input ?? 0)
    const output = after.output - (before?.output ?? 0)
    const cached = after.cachedInput === null || before?.cachedInput === null ? undefined : after.cachedInput - (before?.cachedInput ?? 0)
    if (![input, output, cached ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) || (cached ?? 0) > input) return
    return { total: input + output, input, output, cached }
}

// A snapshot already contains child threads. Charge deltas, never cumulative totals
// or reasoning/cache counters a second time. Unknown rates are not free usage.
export function projectReceipt(before: CodexTokenUsage | undefined, after: CodexTokenUsage | null | undefined, model?: string | null): Receipt {
    if (after?.scope !== 'session' || (before && (before.scope !== 'session' || after.updatedAt < before.updatedAt))) return missing
    const all = delta(before, after)
    if (!all?.total) return missing
    const receipt = { ...missing, reported: 1, input: all.input, output: all.output, cached: all.cached ?? 0 }
    const parts = after.breakdown?.length ? after.breakdown : [{ ...after, model, reasoningEffort: null }]
    if (before && !!before.breakdown?.length !== !!after.breakdown?.length) return receipt
    let totalInput = 0, totalOutput = 0, nanoUsd = 0, pricedTokens = 0
    for (const part of parts) {
        const prior = after.breakdown?.length ? before?.breakdown?.find(row =>
            row.model === part.model && row.reasoningEffort === part.reasoningEffort) : before
        const usage = delta(prior, part)
        if (!usage) return receipt
        totalInput += usage.input
        totalOutput += usage.output
        if (!usage.total || usage.cached === undefined || !part.model) continue
        const amount = estimateNanoUsd(part.model, usage, after.updatedAt)
        if (amount !== undefined) {
            nanoUsd += amount
            pricedTokens += usage.total
        }
    }
    if (totalInput !== all.input || totalOutput !== all.output || !Number.isSafeInteger(nanoUsd)) return receipt
    return { ...receipt, nanoUsd, pricedTokens, priced: Number(pricedTokens === all.total) }
}

type Pending = { project: string; ticket: string; role: ProjectRole; session: string; baseline: string | null; model: string | null }

export class ProjectCosts {
    constructor(private db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS project_meters (
                ns TEXT NOT NULL, task TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL,
                role TEXT NOT NULL, session TEXT NOT NULL, baseline TEXT, model TEXT, PRIMARY KEY(ns,task)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS project_costs (
                ns TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL, role TEXT NOT NULL,
                turns INTEGER NOT NULL, reported INTEGER NOT NULL, priced INTEGER NOT NULL,
                input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL,
                pricedTokens INTEGER NOT NULL, nanoUsd INTEGER NOT NULL,
                PRIMARY KEY(ns,project,ticket,role)
            ) WITHOUT ROWID;
        `)
    }

    begin(ns: string, project: string, ticket: string, role: ProjectRole, task: string, session: Session, fresh: boolean) {
        const counters = session.metadata?.codexTokenUsage
        const baseline = counters ? JSON.stringify(counters) : fresh ? 'new' : null
        this.db.query('INSERT OR IGNORE INTO project_meters VALUES(?,?,?,?,?,?,?,?)')
            .run(ns, task, project, ticket, role, session.id, baseline, session.model ?? null)
    }

    finish(ns: string, task: string, session?: Session) {
        // Atomic delete makes duplicate terminal callbacks and restart recovery idempotent.
        this.db.transaction(() => {
            const row = this.db.query<Pending, [string, string]>('DELETE FROM project_meters WHERE ns=? AND task=? RETURNING *').get(ns, task)
            if (!row) return
            let usage = missing
            if (session?.id === row.session && row.baseline) {
                const fresh = row.baseline === 'new'
                const before = fresh ? undefined : CodexTokenUsageSchema.safeParse(JSON.parse(row.baseline)).data
                if (fresh || before) usage = projectReceipt(before, session.metadata?.codexTokenUsage,
                    row.model === session.model ? session.model : null)
            }
            const add = this.db.query(`INSERT INTO project_costs VALUES(?,?,?,?,1,?,?,?,?,?,?,?)
                ON CONFLICT(ns,project,ticket,role) DO UPDATE SET
                    turns=turns+1,reported=reported+excluded.reported,priced=priced+excluded.priced,
                    input=input+excluded.input,output=output+excluded.output,cached=cached+excluded.cached,
                    pricedTokens=pricedTokens+excluded.pricedTokens,nanoUsd=nanoUsd+excluded.nanoUsd`)
            for (const scope of ['', row.ticket]) {
                add.run(ns, row.project, scope, row.role, usage.reported, usage.priced, usage.input, usage.output,
                    usage.cached, usage.pricedTokens, usage.nanoUsd)
            }
        })()
    }

    read(ns: string, project: string, ticket = '') {
        return this.db.query<ProjectCost, [string, string, string]>(`
            SELECT role,turns,reported,priced,input,output,cached,pricedTokens,nanoUsd FROM project_costs
            WHERE ns=? AND project=? AND ticket=? ORDER BY input+output DESC,role`).all(ns, project, ticket)
    }
}
