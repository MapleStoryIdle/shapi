import { LearningPolicies } from './learningPolicy'
import { MemoryInjections } from './memoryInjections'
import type { Database } from 'bun:sqlite'
import type { GrowthCosts, GrowthCostPeriod, GrowthCostFeature, ModelMeter, TextTokenUsage } from '@hapi/protocol/schemas'
import { keyOf, type ScopedViewer } from './viewerKey'
import { learningDay } from './predictionLearning'
import { estimateNanoUsd } from '@hapi/protocol/modelPricing'

export type GrowthCharge = { feature: GrowthCostFeature; owner: string }
// Scheduled learning jobs, like the automation list itself, belong to the namespace.
export const scheduledOwner = (namespace: string) => JSON.stringify([namespace])
type Receipt = { meter?: ModelMeter; usage?: TextTokenUsage }
const DAY = 86_400_000
const date = (day: number) => new Date(day * DAY).toISOString().slice(0, 10)

function windowFor(period: GrowthCostPeriod, offset: number, today: number) {
    const count = { day: 7, week: 8, month: 12 }[period]
    const now = new Date(today * DAY)
    function start(delta: number) {
        if (period === 'day') return today + delta
        if (period === 'week') return today - (now.getUTCDay() + 6) % 7 + delta * 7
        return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + delta, 1) / DAY
    }
    const first = 1 - (offset + 1) * count
    const starts = Array.from({ length: count }, (_, i) => date(start(first + i)))
    return { starts, from: start(first), to: Math.min(today, start(first + count) - 1) }
}

export class GrowthCostStore {
    readonly policies: LearningPolicies
    readonly injections: MemoryInjections

    constructor(private db: Database) {
        this.policies = new LearningPolicies(db)
        this.injections = new MemoryInjections(db)
        db.exec(`CREATE TABLE IF NOT EXISTS growth_costs (
            owner TEXT NOT NULL, day INTEGER NOT NULL, feature TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
            calls INTEGER NOT NULL, reported INTEGER NOT NULL, detailed INTEGER NOT NULL, priced INTEGER NOT NULL,
            nano INTEGER NOT NULL, tokens INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
            PRIMARY KEY(owner,day,feature,model,effort)
        ) WITHOUT ROWID`)
    }

    record(charge: GrowthCharge, { meter, usage }: Receipt, now = Date.now()) {
        const model = meter?.model ?? ''
        const price = usage && estimateNanoUsd(model, usage, now)
        const detailed = usage?.input !== undefined && usage.output !== undefined
        // One indexed increment per actual generation, including paid invalid output.
        // A telemetry error must never cause a retry of a billable request.
        try {
            this.db.query(`INSERT INTO growth_costs VALUES (?,?,?,?,?,1,?,?,?,?,?,?,?)
                ON CONFLICT(owner,day,feature,model,effort) DO UPDATE SET
                calls=calls+1, reported=reported+excluded.reported, detailed=detailed+excluded.detailed,
                priced=priced+excluded.priced, nano=nano+excluded.nano, tokens=tokens+excluded.tokens,
                input=input+excluded.input, output=output+excluded.output`)
                .run(charge.owner, learningDay(now), charge.feature, model, meter?.effort ?? 'unknown',
                    Number(!!usage), Number(detailed), Number(price !== undefined), price ?? 0,
                    usage?.total ?? 0, usage?.input ?? 0, usage?.output ?? 0)
        } catch {
            console.warn('[Growth] Could not record model usage')
        }
        return price
    }

    read(viewer: ScopedViewer, period: GrowthCostPeriod, offset: number, now = Date.now()): GrowthCosts {
        const { starts, from, to } = windowFor(period, offset, learningDay(now))
        const bucket = {
            day: "date(day*86400,'unixepoch')",
            week: "date((day-(day+3)%7)*86400,'unixepoch')",
            month: "date(day*86400,'unixepoch','start of month')"
        }[period]
        const rows = this.db.query<GrowthCosts['rows'][number], [string, string, number, number]>(`
            SELECT ${bucket} AS start, feature, nullif(model,'') AS model, effort,
                sum(calls) AS calls, sum(reported) AS reported, sum(detailed) AS detailed, sum(priced) AS priced,
                sum(nano) AS nanoUsd, sum(tokens) AS tokens, sum(input) AS input, sum(output) AS output
            FROM growth_costs WHERE owner IN (?,?) AND day BETWEEN ? AND ?
            GROUP BY start,feature,model,effort ORDER BY start,feature,model,effort`)
            .all(keyOf(viewer), scheduledOwner(viewer.namespace), from, to)
        const injections = this.db.query<NonNullable<GrowthCosts['injections']>[number], [string, number, number]>(`
            SELECT ${bucket} AS start, version, sum(auto) AS auto, sum(manual) AS manual, sum(messages) AS messages,
                sum(notes) AS notes, sum(duplicate) AS duplicate, sum(blocked) AS blocked, sum(avoided) AS avoided,
                sum(mcp) AS mcp, sum(returns) AS returns
            FROM memory_injection_daily WHERE owner=? AND day BETWEEN ? AND ?
            GROUP BY start,version ORDER BY start,version`).all(keyOf(viewer), from, to)
        return { starts, end: date(to), rows, ...(injections.length ? { injections } : {}) }
    }
}
