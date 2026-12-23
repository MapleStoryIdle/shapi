import type { Database } from 'bun:sqlite'
import { LearningPolicySchema, type LearningPolicyChange, type LearningPolicy, type GrowthCostFeature } from '@hapi/protocol/schemas'
import { learningDay } from './predictionLearning'

const defaults: LearningPolicy = {
    enabled: true, disabled: [], dailyCalls: 0, dailyUsd: 0, monthlyUsd: 0, model: '', effort: 'default'
}
const dayMs = 86_400_000
type Totals = { monthNano: number; monthUnpriced: number; todayNano: number; todayUnpriced: number; todayCalls: number }

// The Hub owns both admission and settlement. Only aggregate costs and controls
// are persisted. A budget is a stop at the next call, not a provider-side cap.
export class LearningPolicies {
    private pending = new Map<string, number>()
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS learning_policy(
                owner TEXT PRIMARY KEY,revision INTEGER NOT NULL,body TEXT NOT NULL) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS learning_policy_history(
                owner TEXT NOT NULL,revision INTEGER NOT NULL,at INTEGER NOT NULL,enabled INTEGER NOT NULL,fields TEXT NOT NULL,
                PRIMARY KEY(owner,revision)) WITHOUT ROWID`)
    }

    private read(owner: string) {
        const row = this.db.query<{ revision: number; body: string }, [string]>(
            'SELECT revision,body FROM learning_policy WHERE owner=?').get(owner)
        return row ? { revision: row.revision, policy: LearningPolicySchema.parse(JSON.parse(row.body)) }
            : { revision: 0, policy: defaults }
    }

    change(owner: string, { revision, policy }: LearningPolicyChange) {
        return this.db.transaction(() => {
            const previous = this.read(owner)
            if (previous.revision !== revision) return false
            const fields = LearningPolicySchema.keyof().options.filter(k => JSON.stringify(previous.policy[k]) !== JSON.stringify(policy[k]))
            if (!fields.length) return true
            this.db.query('INSERT OR REPLACE INTO learning_policy VALUES (?,?,?)').run(owner, revision + 1, JSON.stringify(policy))
            // Only field names, not old model names, prompts or provider settings.
            this.db.query('INSERT INTO learning_policy_history VALUES (?,?,?,?,?)')
                .run(owner, revision + 1, Date.now(), Number(policy.enabled), JSON.stringify(fields))
            this.db.query('DELETE FROM learning_policy_history WHERE owner=? AND revision<=?').run(owner, revision - 9)
            return true
        }).immediate()
    }

    private totals(owner: string, now: number) {
        const today = learningDay(now)
        const first = today - new Date(today * dayMs).getUTCDate() + 1
        return this.db.query<Totals, [number, number, number, string, number, number]>(`
            SELECT coalesce(sum(nano),0) monthNano, coalesce(sum(calls-priced),0) monthUnpriced,
            coalesce(sum(nano) FILTER(WHERE day=?),0) todayNano,
            coalesce(sum(calls-priced) FILTER(WHERE day=?),0) todayUnpriced,
            coalesce(sum(calls) FILTER(WHERE day=?),0) todayCalls
            FROM growth_costs WHERE owner=? AND day BETWEEN ? AND ? AND feature NOT IN ('brief','habit')`)
            .get(today, today, today, owner, first, today)!
    }

    private limited(policy: LearningPolicy, totals: Totals, pending: number) {
        return (policy.dailyCalls > 0 && totals.todayCalls + pending >= policy.dailyCalls)
            || (policy.dailyUsd > 0 && (totals.todayUnpriced > 0 || totals.todayNano >= policy.dailyUsd * 1e9))
            || (policy.monthlyUsd > 0 && (totals.monthUnpriced > 0 || totals.monthNano >= policy.monthlyUsd * 1e9))
    }

    view(owner: string, now: number) {
        const entry = this.read(owner)
        const totals = this.totals(owner, now)
        const history = this.db.query<{ revision: number; at: number; enabled: number; fields: string }, [string]>(
            'SELECT revision,at,enabled,fields FROM learning_policy_history WHERE owner=? ORDER BY revision DESC LIMIT 10')
            .all(owner).map(row => ({ ...row, enabled: !!row.enabled,
                fields: LearningPolicySchema.keyof().array().parse(JSON.parse(row.fields)) }))
        return { ...entry, history, ...totals, limited: this.limited(entry.policy, totals, 0) }
    }

    allowed(owner: string, feature: Exclude<GrowthCostFeature, 'brief' | 'habit'>, now = Date.now()) {
        const { policy } = this.read(owner)
        if (!policy.enabled || policy.disabled.includes(feature)) return
        const active = this.pending.get(owner) ?? 0
        // The price of a response is unknown until settlement. Serialize when
        // a monetary limit is set and reserve slots for concurrent requests.
        if (active && (policy.dailyUsd || policy.monthlyUsd)) return
        if ((policy.dailyCalls || policy.dailyUsd || policy.monthlyUsd) &&
            this.limited(policy, this.totals(owner, now), active)) return
        return policy
    }

    begin(owner: string, feature: Exclude<GrowthCostFeature, 'brief' | 'habit'>, now = Date.now()) {
        const policy = this.allowed(owner, feature, now)
        if (!policy) return
        this.pending.set(owner, (this.pending.get(owner) ?? 0) + 1)
        return { policy, finish: () => {
            const count = this.pending.get(owner) ?? 0
            if (count <= 1) this.pending.delete(owner)
            else this.pending.set(owner, count - 1)
        } }
    }
}
