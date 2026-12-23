import type { Database } from 'bun:sqlite'
import { PredictionDaySchema, PredictionUsageSchema, type PredictionDay, type PredictionMetric, type PredictionFailure, type PredictionUsage, type TextTokenUsage } from '@hapi/protocol/schemas'

export type PredictionOutcome = 'success' | 'empty' | 'cancelled' | PredictionFailure
type Viewer = { workspaceId: string; userId: number }

function addPrice(target: PredictionUsage | PredictionDay, nanoUsd?: number) {
    if (nanoUsd === undefined) return
    target.nanoUsd = (target.nanoUsd ?? 0) + nanoUsd
    target.priced = (target.priced ?? 0) + 1
}

function today() {
    return new Date(Date.now() + 28800000).toISOString().slice(0, 10)
}

// One bounded aggregate per viewer. No prompts, responses, paths or provider errors.
export class PredictionUsageStore {
    // Short-lived opaque identities deduplicate repeated renders and readers.
    // Only aggregate counts are persisted, never a turn ID or its contents.
    private readonly seen = new Map<string, number>()

    constructor(private readonly db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS prediction_funnel (
            namespace TEXT, workspace TEXT, uid INTEGER, date TEXT, source TEXT, counters TEXT NOT NULL,
            PRIMARY KEY(namespace, workspace, uid, date, source))`)
        db.exec(`CREATE TABLE IF NOT EXISTS prediction_usage (
            namespace TEXT NOT NULL, workspace_id TEXT NOT NULL, user_id INTEGER NOT NULL,
            counters TEXT NOT NULL, PRIMARY KEY (namespace, workspace_id, user_id)
        )`)
        db.exec(`CREATE TABLE IF NOT EXISTS prediction_daily (
            namespace TEXT, workspace TEXT, uid INTEGER, date TEXT, calls INTEGER DEFAULT 0, reported INTEGER DEFAULT 0,
            tokens INTEGER DEFAULT 0, PRIMARY KEY(namespace, workspace, uid, date))`)
    }

    days(ns: string, viewer: Viewer): PredictionDay[] {
        return this.db.query<{ counters: string }, [string, string, number, string]>(
            "SELECT counters FROM prediction_funnel WHERE namespace=? AND workspace=? AND uid=? AND date>=date(?, '-13 days') ORDER BY date DESC,source LIMIT 42"
        ).all(ns, viewer.workspaceId, viewer.userId, today()).map(row => PredictionDaySchema.parse(JSON.parse(row.counters)))
    }

    private increment(ns: string, viewer: Viewer, source: PredictionDay['source'], update: (day: PredictionDay) => void) {
        const date = today()
        const keys = [ns, viewer.workspaceId, viewer.userId, date, source] as const
        const row = this.db.query<{ counters: string }, [string, string, number, string, string]>(
            'SELECT counters FROM prediction_funnel WHERE namespace=? AND workspace=? AND uid=? AND date=? AND source=?'
        ).get(...keys)
        const data = PredictionDaySchema.parse(row ? JSON.parse(row.counters) : { date, source })
        update(data)
        this.db.query('INSERT OR REPLACE INTO prediction_funnel VALUES(?,?,?,?,?,?)').run(...keys, JSON.stringify(data))
        if (!row) this.db.query("DELETE FROM prediction_funnel WHERE namespace=? AND workspace=? AND uid=? AND date < date(?, '-90 days')")
            .run(ns, viewer.workspaceId, viewer.userId, date)
    }

    metric(ns: string, metric: PredictionMetric) {
        const { workspaceId, userId, turn, event, source } = metric
        const used = event === 'edited' || event === 'sent'
        const key = JSON.stringify([ns, workspaceId, userId, turn, used || event === 'ignored' ? 'decision' : event])
        const now = Date.now()
        if ((this.seen.get(key) ?? 0) > now) return
        this.db.transaction(() => this.increment(ns, metric, source, day => {
            day[event] = (day[event] ?? 0) + 1
            if (event === 'shown' && metric.personalized !== undefined) day.ignored ??= 0
            if (metric.withMemory && event === 'shown') day.memoryShown = (day.memoryShown ?? 0) + 1
            if (metric.withMemory && used) day.memoryUsed = (day.memoryUsed ?? 0) + 1
            if (metric.personalized !== undefined && (event === 'shown' || used)) {
                const field = metric.personalized
                    ? used ? 'guidedUsed' : 'guidedShown'
                    : used ? 'baselineUsed' : 'baselineShown'
                day[field] = (day[field] ?? 0) + 1
            }
        })).immediate()
        this.seen.set(key, now + 3600_000)
        if (this.seen.size > 8192) this.seen.delete(this.seen.keys().next().value!)
    }

    daily(ns: string, viewer: Viewer, date: string) {
        return this.db.query<{ calls: number; reported: number; tokens: number }, [string, string, number, string]>(
            'SELECT calls,reported,tokens FROM prediction_daily WHERE namespace=? AND workspace=? AND uid=? AND date=?'
        ).get(ns, viewer.workspaceId, viewer.userId, date)
    }

    get(namespace: string, viewer: Viewer): PredictionUsage {
        const row = this.db.query<{ counters: string }, [string, string, number]>(
            'SELECT counters FROM prediction_usage WHERE namespace=? AND workspace_id=? AND user_id=?'
        ).get(namespace, viewer.workspaceId, viewer.userId)
        return row ? PredictionUsageSchema.parse(JSON.parse(row.counters)) : {
            attempts: 0, prefetch: 0, success: 0, empty: 0, cancelled: 0, failed: 0,
            reported: 0, detailed: 0, tokens: 0, input: 0, output: 0
        }
    }

    record(namespace: string, viewer: Viewer, prefetch: boolean, outcome: PredictionOutcome, usage?: TextTokenUsage, promptChars?: number, nanoUsd?: number) {
        this.db.transaction(() => {
            const stats = this.get(namespace, viewer)
            const date = today()
            this.increment(namespace, viewer, prefetch ? 'prefetch' : 'demand', day => {
                day.calls++
                if (outcome === 'empty' || outcome === 'cancelled') day[outcome]++
                else if (outcome !== 'success') day.failed++
                if (!usage) return
                addPrice(day, nanoUsd)
                day.reported++
                day.tokens += usage.total
                if (usage.input === undefined || usage.output === undefined) return
                day.detailed++
                day.input += usage.input
                day.output += usage.output
                if (promptChars !== undefined && promptChars <= 1500) {
                    day.smallRequests++
                    day.smallInput += usage.input
                }
            })
            this.db.query(`INSERT INTO prediction_daily VALUES(?,?,?,?,1,?,?)
                ON CONFLICT(namespace,workspace,uid,date) DO UPDATE SET calls=calls+1,
                    reported=reported+excluded.reported,tokens=tokens+excluded.tokens`)
                .run(namespace, viewer.workspaceId, viewer.userId, date, Number(!!usage), usage?.total ?? 0)
            this.db.query("DELETE FROM prediction_daily WHERE namespace=? AND workspace=? AND uid=? AND date < date(?, '-90 days')")
                .run(namespace, viewer.workspaceId, viewer.userId, date)
            stats.attempts++
            if (prefetch) stats.prefetch++
            if (outcome === 'success' || outcome === 'empty' || outcome === 'cancelled') {
                stats[outcome]++
            } else {
                stats.failed++
                stats.lastFailure = { reason: outcome, at: Date.now() }
            }
            if (usage) {
                addPrice(stats, nanoUsd)
                stats.reported++
                stats.tokens += usage.total
                if (usage.input !== undefined && usage.output !== undefined) {
                    stats.detailed++
                    stats.input += usage.input
                    stats.output += usage.output
                }
            }
            this.db.query(`INSERT INTO prediction_usage(namespace,workspace_id,user_id,counters) VALUES (?,?,?,?)
                ON CONFLICT(namespace,workspace_id,user_id) DO UPDATE SET counters=excluded.counters`)
                .run(namespace, viewer.workspaceId, viewer.userId, JSON.stringify(PredictionUsageSchema.parse(stats)))
        }).immediate()
    }
}
