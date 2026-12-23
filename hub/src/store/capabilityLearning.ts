import type { Database } from 'bun:sqlite'
import { learningDay, type ToolLearning, type CapabilityObservationSummary } from '@hapi/protocol/schemas'

type Offer = NonNullable<ToolLearning['offer']>
export type ObservedTool = {
    call: string; kind: 'cli' | 'api' | 'mcp' | 'skill'; provider: string; action?: string
    status: NonNullable<ToolLearning['execution']>['status']
}

export class CapabilityLearningStore {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS capability_observations (
            owner TEXT NOT NULL, id TEXT NOT NULL, day INTEGER NOT NULL, project TEXT NOT NULL, at INTEGER NOT NULL,
            query TEXT NOT NULL, discovery TEXT NOT NULL, items TEXT NOT NULL,
            relation TEXT, kind TEXT, provider TEXT, action TEXT, call TEXT, status TEXT,
            PRIMARY KEY(owner,id));
            CREATE TABLE IF NOT EXISTS capability_totals (
                owner TEXT NOT NULL, day INTEGER NOT NULL, discovery TEXT NOT NULL, relation TEXT NOT NULL,
                status TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL,
                PRIMARY KEY(owner,day,discovery,relation,status,kind)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS capability_observation_day ON capability_observations(owner,day);`)
    }

    // Separate from ranking/trials. A miss is observable even when there is
    // no subsequent call, but is never itself evidence for a replacement.
    observe(owner: string, project: string, offer: Offer, now: number) {
        if (!offer.search) return false
        const { items, query } = offer.search
        const discovery = !items.length ? 'empty' : items.some(item => item.available) ? 'offered' : 'reference'
        const day = learningDay(now)
        this.db.query('DELETE FROM capability_observations WHERE owner=? AND day<?').run(owner, day - 6)
        return this.db.query(`INSERT OR IGNORE INTO capability_observations
            (owner,id,day,project,at,query,discovery,items)
            SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM capability_observations WHERE owner=? AND day=?) < 128`)
            .run(owner, offer.id, day, project, offer.at, query, discovery, JSON.stringify(items), owner, day).changes === 1
    }

    associate(owner: string, project: string, offer: Offer, tool: ObservedTool | undefined) {
        const listed = tool && offer.search?.items.some(item => item.kind === tool.kind && item.provider === tool.provider
            && (!item.action || !tool.action || item.action === tool.action))
        return this.db.query(`UPDATE capability_observations SET relation=?,kind=?,provider=?,action=?,call=?,status=?
            WHERE owner=? AND project=? AND id=? AND (relation IS NULL OR (? AND relation!='ambiguous'))`)
            .run(!tool ? 'ambiguous' : listed ? 'listed' : 'alternative', tool?.kind ?? null, tool?.provider ?? null,
                tool?.action ?? null, tool?.call ?? null, tool?.status ?? null, owner, project, offer.id, tool ? 0 : 1).changes === 1
    }

    // End the evidence epoch. Only daily enum counts survive a pause, never
    // offers, query fingerprints, project identifiers or execution bindings.
    pause(owner: string, now: number) {
        const since = learningDay(now) - 6
        this.db.query('DELETE FROM capability_totals WHERE owner=? AND day<?').run(owner, since)
        this.db.query(`INSERT INTO capability_totals
            SELECT owner,day,discovery,coalesce(relation,''),coalesce(status,''),coalesce(kind,''),count(*)
            FROM capability_observations WHERE owner=? AND day>=?
            GROUP BY owner,day,discovery,relation,status,kind
            ON CONFLICT DO UPDATE SET n=n+excluded.n`).run(owner, since)
        this.db.query('DELETE FROM capability_observations WHERE owner=?').run(owner)
    }

    observations(owner: string, now = Date.now(), includeTotals = false): CapabilityObservationSummary {
        const counts = this.db.query<{ discovery: string; relation: string | null; status: string | null; kind: string | null; n: number },
            [string, number]>(`SELECT discovery,relation,status,kind,count(*) AS n FROM capability_observations
            WHERE owner=? AND day>=? GROUP BY discovery,relation,status,kind`).all(owner, learningDay(now) - 6)
        if (includeTotals) counts.push(...this.db.query<typeof counts[number], [string, number]>(
            'SELECT discovery,relation,status,kind,n FROM capability_totals WHERE owner=? AND day>=?')
            .all(owner, learningDay(now) - 6))
        const summary = { searches: 0, empty: 0, reference: 0, listed: 0, ambiguous: 0, alternatives: 0,
            success: 0, failed: 0, executed: 0, unknown: 0, kinds: { cli: 0, mcp: 0, api: 0, skill: 0 } }
        for (const { discovery, relation, status, kind, n } of counts) {
            summary.searches += n
            if (discovery === 'empty' || discovery === 'reference') summary[discovery] += n
            if (relation === 'listed' || relation === 'ambiguous') summary[relation] += n
            if (relation !== 'alternative') continue
            summary.alternatives += n
            if (status === 'success' || status === 'failed' || status === 'executed' || status === 'unknown') summary[status] += n
            if (kind === 'cli' || kind === 'mcp' || kind === 'api' || kind === 'skill') summary.kinds[kind] += n
        }
        return summary
    }

    clear(owner: string) {
        this.db.query('DELETE FROM capability_totals WHERE owner=?').run(owner)
        this.db.query('DELETE FROM capability_observations WHERE owner=?').run(owner)
    }
}
