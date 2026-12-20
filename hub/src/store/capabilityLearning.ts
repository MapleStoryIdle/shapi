import type { Database } from 'bun:sqlite'
import { CapabilityLearningSignalSchema, CapabilityProviderPolicySchema, type CapabilityLearningSignal, type CapabilityPolicyState, type CapabilityProviderPolicy } from '@hapi/protocol/schemas'

// Capability learning is intentionally separate from generic votes.  It keeps
// only bounded, slot-level evidence and never stores prompts, commands or
// provider output.
type Row = {
    id: string
    at: number
    day: number
    positive: number
    slots: CapabilityLearningSignal['slots']
    candidates: CapabilityLearningSignal['candidates']
    selected?: CapabilityLearningSignal['selected']
}
type Candidate = {
    id: string
    owner: string
    version: number
    parentVersion?: number
    provider: string
    policy: CapabilityProviderPolicy
    train: number
    holdout: number
    baseline: { hits: number; wrong: number }
    trial: { hits: number; wrong: number }
    status: 'pending' | 'active' | 'rejected' | 'rolled_back'
    aiDecision?: 'approve' | 'reject'
    reason?: string
    createdAt: number
    activatedAt?: number
    rollbackAt?: number
    reviewedAt?: number
}

const dayOf = (at: number) => Math.floor((at + 8 * 3_600_000) / 86_400_000)
const json = <T>(value: T) => JSON.stringify(value)
const parse = <T>(value: string): T => JSON.parse(value) as T
const slotsKey = (slots: CapabilityLearningSignal['slots']) =>
    JSON.stringify([slots.environment, slots.action, slots.topic, slots.target])
const common = (rows: Row[], key: keyof CapabilityLearningSignal['slots']) => {
    const counts = new Map<string, number>()
    for (const row of rows) for (const marker of row.slots[key]) counts.set(marker, (counts.get(marker) ?? 0) + 1)
    return [...counts].filter(([, n]) => n >= Math.max(2, Math.ceil(rows.length * .6)))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([marker]) => marker)
}
const matches = (slots: CapabilityLearningSignal['slots'], policy: CapabilityProviderPolicy) => {
    const has = (group: readonly string[]) => group.some(marker =>
        Object.values(slots).some(values => values.some(value => value.toLowerCase() === marker.toLowerCase())))
    return (!policy.routeAll || policy.routeAll.every(has)) &&
        (!policy.eligibleAll || policy.eligibleAll.every(has)) &&
        (!policy.routeExclude || !policy.routeExclude.some(marker => has([marker])))
}

export class CapabilityLearningStore {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS capability_learning_events (
            owner TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, day INTEGER NOT NULL,
            positive INTEGER NOT NULL, slots TEXT NOT NULL, candidates TEXT NOT NULL, selected TEXT,
            PRIMARY KEY(owner,id));
            CREATE INDEX IF NOT EXISTS capability_learning_day ON capability_learning_events(owner,day);
            CREATE TABLE IF NOT EXISTS capability_policy_versions (
            owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, parent_version INTEGER,
            provider TEXT NOT NULL, policy TEXT NOT NULL, train INTEGER NOT NULL, holdout INTEGER NOT NULL,
            baseline TEXT NOT NULL, trial TEXT NOT NULL, status TEXT NOT NULL, ai_decision TEXT,
            reason TEXT, created_at INTEGER NOT NULL, activated_at INTEGER, rollback_at INTEGER, reviewed_at INTEGER,
            PRIMARY KEY(owner,id));
            CREATE INDEX IF NOT EXISTS capability_policy_status ON capability_policy_versions(owner,status)`)
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(capability_policy_versions)').all()
        if (!columns.some(column => column.name === 'reviewed_at')) db.exec('ALTER TABLE capability_policy_versions ADD COLUMN reviewed_at INTEGER')
    }

    record(owner: string, signal: CapabilityLearningSignal, positive: boolean, at: number, id: string, now = Date.now()) {
        const parsed = CapabilityLearningSignalSchema.safeParse(signal)
        if (!parsed.success || signal.candidates.length === 0 || signal.slots.topic.length + signal.slots.target.length === 0) return false
        if (!Number.isSafeInteger(at) || !Number.isSafeInteger(now) || signal.selected && !signal.candidates.some(c => c.provider === signal.selected?.provider && c.rank === signal.selected?.rank)) return false
        const value = parsed.data
        const day = dayOf(at)
        this.db.query('DELETE FROM capability_learning_events WHERE owner=? AND day<?').run(owner, day - 7)
        return this.db.query(`INSERT OR IGNORE INTO capability_learning_events
            (owner,id,at,day,positive,slots,candidates,selected)
            SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM capability_learning_events WHERE owner=? AND day=?) < 64`).run(
            owner, id, at, day, Number(positive), json(value.slots), json(value.candidates), value.selected ? json(value.selected) : null,
            owner, day).changes > 0
    }

    // Build at most one candidate from repeated successful selections on two
    // different days.  Deterministic holdout evaluation precedes any AI call.
    generate(owner: string, yesterday: number, now = Date.now()) {
        if (this.db.query("SELECT 1 FROM capability_policy_versions WHERE owner=? AND status='pending' LIMIT 1").get(owner)) return undefined
        const rows = this.rows(owner, yesterday - 7, yesterday + 1)
        const train = rows.filter(row => row.day < yesterday && row.positive)
        const holdout = rows.filter(row => row.day === yesterday)
        if (train.length < 4 || new Set(train.map(row => row.day)).size < 2 || holdout.length < 2) return undefined
        const groups = new Map<string, Row[]>()
        for (const row of train) if (row.selected) {
            const key = row.selected.provider + ':' + (row.selected.action ?? '')
            groups.set(key, [...(groups.get(key) ?? []), row])
        }
        const winner = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0]
        if (!winner || winner[1].length < 4) return undefined
        const provider = winner[0].split(':')[0]
        const source = winner[1]
        const policy: CapabilityProviderPolicy = {}
        const routeAll = (['environment', 'action', 'topic', 'target'] as const)
            .map(key => common(source, key)).filter(group => group.length)
        if (routeAll.length) policy.routeAll = routeAll
        const valid = CapabilityProviderPolicySchema.safeParse(policy)
        if (!valid.success) return undefined
        const active = this.active(owner)
        if (active && active.provider === provider && json(active.policy) === json(policy)) return undefined
        const baseline = { hits: 0, wrong: 0 }
        const trial = { hits: 0, wrong: 0 }
        for (const row of holdout) {
            const baselinePredicted = row.candidates.some(candidate => candidate.rank === 0)
            const baselineHit = baselinePredicted && row.selected?.rank === 0
            const trialPredicted = matches(row.slots, policy) && row.candidates.some(candidate => candidate.provider === provider)
            const trialHit = trialPredicted && row.selected?.provider === provider
            if (row.positive) { baseline.hits += Number(baselineHit); trial.hits += Number(trialHit) }
            else { baseline.wrong += Number(baselinePredicted); trial.wrong += Number(trialPredicted) }
        }
        const existing = this.active(owner)
        const version = (existing?.version ?? this.latest(owner)) + 1
        const candidate: Candidate = { id: crypto.randomUUID(), owner, version, parentVersion: existing?.version,
            provider, policy, train: source.length, holdout: holdout.length, baseline, trial, status: 'pending', createdAt: now }
        const pass = holdout.length >= 2 && trial.hits >= baseline.hits && trial.wrong <= baseline.wrong &&
            (trial.hits > baseline.hits || trial.wrong < baseline.wrong)
        if (!pass) candidate.reason = 'holdout_threshold'
        this.db.query(`INSERT INTO capability_policy_versions
            (owner,id,version,parent_version,provider,policy,train,holdout,baseline,trial,status,reason,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(owner, candidate.id, candidate.version, candidate.parentVersion ?? null,
            candidate.provider, json(candidate.policy), candidate.train, candidate.holdout, json(candidate.baseline), json(candidate.trial), candidate.status,
            candidate.reason ?? null, candidate.createdAt)
        this.db.query(`DELETE FROM capability_policy_versions WHERE owner=? AND id NOT IN
            (SELECT id FROM capability_policy_versions WHERE owner=? ORDER BY created_at DESC LIMIT 32)`).run(owner, owner)
        return { ...candidate, pass }
    }

    pending(owner: string, now = Date.now()) {
        const row = this.db.query<Record<string, string | number | null>, [string, number]>(
            `SELECT * FROM capability_policy_versions WHERE owner=? AND status='pending'
             AND (reviewed_at IS NULL OR reviewed_at<?) ORDER BY created_at DESC LIMIT 1`).get(owner, now - 3_600_000)
        return row ? this.decode(row) : undefined
    }

    claim(owner: string, id: string, now = Date.now()) {
        return this.db.query(`UPDATE capability_policy_versions SET reviewed_at=? WHERE owner=? AND id=? AND status='pending'`).run(now, owner, id).changes > 0
    }

    decide(owner: string, id: string, decision: 'approve' | 'reject', reason: string, now = Date.now()) {
        const row = this.db.query<Record<string, string | number | null>, [string, string]>(
            `SELECT * FROM capability_policy_versions WHERE owner=? AND id=? AND status='pending'`).get(owner, id)
        const candidate = row ? this.decode(row) : undefined
        if (!candidate || !reason || reason.length > 256) return false
        const pass = candidate.trial.hits >= candidate.baseline.hits && candidate.trial.wrong <= candidate.baseline.wrong &&
            (candidate.trial.hits > candidate.baseline.hits || candidate.trial.wrong < candidate.baseline.wrong)
        if (decision === 'approve' && !pass) return false
        if (decision === 'approve') {
            this.db.transaction(() => {
                this.db.query(`UPDATE capability_policy_versions SET status='rolled_back',rollback_at=? WHERE owner=? AND status='active'`).run(now, owner)
                this.db.query(`UPDATE capability_policy_versions SET status='active',ai_decision='approve',reason=?,activated_at=? WHERE owner=? AND id=?`).run(reason, now, owner, id)
            })()
        } else this.db.query(`UPDATE capability_policy_versions SET status='rejected',ai_decision='reject',reason=? WHERE owner=? AND id=?`).run(reason, owner, id)
        return true
    }

    rollbackOnRegression(owner: string, yesterday: number, now = Date.now()) {
        const active = this.active(owner)
        if (!active) return false
        const rows = this.rows(owner, yesterday, yesterday + 1)
        const wrong = rows.filter(row => !row.positive && row.candidates.some(candidate => candidate.provider === active.provider) && matches(row.slots, active.policy)).length
        if (wrong === 0) return false
        this.db.query(`UPDATE capability_policy_versions SET status='rolled_back',rollback_at=?,reason=? WHERE owner=? AND id=?`)
            .run(now, 'holdout_regression', owner, active.id)
        return true
    }

    active(owner: string): Candidate | undefined {
        const row = this.db.query<Record<string, string | number | null>, [string]>(
            `SELECT * FROM capability_policy_versions WHERE owner=? AND status='active' ORDER BY version DESC LIMIT 1`).get(owner)
        return row ? this.decode(row) : undefined
    }

    state(owner: string): CapabilityPolicyState | undefined {
        const active = this.active(owner)
        if (!active) return undefined
        return { version: active.version, providers: [{ provider: active.provider, policy: active.policy }] }
    }

    pendingOwners(now = Date.now()) {
        return this.db.query<{ owner: string }, [number]>(`SELECT DISTINCT owner FROM capability_policy_versions
            WHERE status='pending' AND (reviewed_at IS NULL OR reviewed_at<?) ORDER BY owner LIMIT 16`).all(now - 3_600_000).map(row => row.owner)
    }

    clear(owner: string) {
        this.db.query('DELETE FROM capability_learning_events WHERE owner=?').run(owner)
        this.db.query('DELETE FROM capability_policy_versions WHERE owner=?').run(owner)
    }

    private latest(owner: string) {
        return this.db.query<{ version: number }, [string]>('SELECT coalesce(max(version),0) version FROM capability_policy_versions WHERE owner=?').get(owner)?.version ?? 0
    }
    private rows(owner: string, from: number, to: number): Row[] {
        return this.db.query<Record<string, string | number | null>, [string, number, number]>(
            'SELECT * FROM capability_learning_events WHERE owner=? AND day>=? AND day<? ORDER BY day').all(owner, from, to).map(row => ({
                id: String(row.id), at: Number(row.at), day: Number(row.day), positive: Number(row.positive),
                slots: parse<Row['slots']>(String(row.slots)), candidates: parse<Row['candidates']>(String(row.candidates)),
                selected: row.selected ? parse<Row['selected']>(String(row.selected)) : undefined
            }))
    }
    private decode(row: Record<string, string | number | null>): Candidate {
        return { id: String(row.id), owner: String(row.owner), version: Number(row.version),
            parentVersion: row.parent_version == null ? undefined : Number(row.parent_version), provider: String(row.provider),
            policy: parse<CapabilityProviderPolicy>(String(row.policy)), train: Number(row.train), holdout: Number(row.holdout),
            baseline: parse<Candidate['baseline']>(String(row.baseline)), trial: parse<Candidate['trial']>(String(row.trial)),
            status: row.status as Candidate['status'], aiDecision: row.ai_decision as Candidate['aiDecision'] | undefined,
            reason: row.reason == null ? undefined : String(row.reason), createdAt: Number(row.created_at),
            activatedAt: row.activated_at == null ? undefined : Number(row.activated_at), rollbackAt: row.rollback_at == null ? undefined : Number(row.rollback_at), reviewedAt: row.reviewed_at == null ? undefined : Number(row.reviewed_at) }
    }
}
