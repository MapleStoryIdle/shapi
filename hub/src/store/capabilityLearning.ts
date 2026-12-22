import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import {
    CapabilityLearningSignalSchema, CapabilityTargetSchema, CapabilityTrialSchema, learningDay, learningMidnight, ruleLifetime,
    type ToolLearning, type CapabilityObservationSummary, type CapabilityLearningSignal, type CapabilityPolicyState, type CapabilityTarget,
    type CapabilityTrial, type CapabilityTrialDecision
} from '@hapi/protocol/schemas'
import { safeJsonParse } from './json'

// No prompt, natural-language routing rule or credential. Context is pinned
// to a Hub-verified project and the Runner's digest of the visible shortlist.
const binding = z.strictObject({ project: z.hash('sha256'), cohort: z.hash('sha256') })
const policy = binding.extend({ target: CapabilityTargetSchema })
const contextSchema = binding.extend({ appliedVersion: z.int().positive().optional() })
type Policy = z.infer<typeof policy>
type Example = CapabilityLearningSignal & { project: string; day: number; positive: boolean }
type Trial = CapabilityTrial & { policy: Policy }
type Offer = NonNullable<ToolLearning['offer']>
export type ObservedTool = {
    call: string; kind: 'cli' | 'api' | 'mcp' | 'skill'; provider: string; action?: string
    status: NonNullable<ToolLearning['execution']>['status']
}
type Stored = Record<string, string | number | null>
const same = (a: CapabilityTarget, b: CapabilityTarget) =>
    a.provider === b.provider && a.action === b.action && a.revision === b.revision
const better = ({ train, holdout, trial, baseline }: Pick<Trial, 'train' | 'holdout' | 'trial' | 'baseline'>) =>
    train >= 4 && holdout >= 2 && trial.hits >= 2 && trial.hits > baseline.hits && trial.wrong <= baseline.wrong
const windowStart = (now: number) => learningMidnight(learningDay(now) - ruleLifetime + 1)

// Pick on earlier days only. No tie-breaking on the evaluation day. Never
// convert a failed execution into a positive example for another tool.
function propose(rows: Example[], yesterday: number) {
    const groups = new Map<string, { policy: Policy; days: Set<number>; hits: number; failures: number }>()
    for (const row of rows) {
        if (row.day >= yesterday || row.appliedVersion) continue
        const { provider, action, revision } = row.selected
        const candidate = { project: row.project, cohort: row.cohort, target: { provider, action, revision } }
        const key = JSON.stringify(candidate)
        const group = groups.get(key) ?? { policy: candidate, days: new Set<number>(), hits: 0, failures: 0 }
        if (row.positive) {
            group.days.add(row.day)
            group.hits++
        } else group.failures++
        groups.set(key, group)
    }
    const choices = [...groups.values()].filter(g => g.days.size >= 2 && g.hits >= 4 && !g.failures)
        .sort((a, b) => b.hits - a.hits)
    const leaders = new Map<string, { group: typeof choices[number]; tied: boolean }>()
    for (const g of choices) {
        const key = g.policy.project + g.policy.cohort
        const best = leaders.get(key)
        if (!best) leaders.set(key, { group: g, tied: false })
        else if (best.group.hits === g.hits) best.tied = true
    }
    return [...leaders.values()].flatMap(({ group, tied }) => tied ? [] : [group])
}

export class CapabilityLearningStore {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS capability_observations (
            owner TEXT NOT NULL, id TEXT NOT NULL, day INTEGER NOT NULL, project TEXT NOT NULL, at INTEGER NOT NULL,
            query TEXT NOT NULL, discovery TEXT NOT NULL, items TEXT NOT NULL,
            relation TEXT, kind TEXT, provider TEXT, action TEXT, call TEXT, status TEXT,
            PRIMARY KEY(owner,id));
            CREATE INDEX IF NOT EXISTS capability_observation_day ON capability_observations(owner,day);
            CREATE TABLE IF NOT EXISTS capability_learning_events (
            owner TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, day INTEGER NOT NULL,
            positive INTEGER NOT NULL, slots TEXT NOT NULL, candidates TEXT NOT NULL, selected TEXT,
            PRIMARY KEY(owner,id));
            CREATE INDEX IF NOT EXISTS capability_learning_day ON capability_learning_events(owner,day);
            CREATE TABLE IF NOT EXISTS capability_policy_versions (
            owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, parent_version INTEGER,
            provider TEXT NOT NULL, policy TEXT NOT NULL, train INTEGER NOT NULL, holdout INTEGER NOT NULL,
            baseline TEXT NOT NULL, trial TEXT NOT NULL, status TEXT NOT NULL,
            reason TEXT, created_at INTEGER NOT NULL, activated_at INTEGER, rollback_at INTEGER,
            PRIMARY KEY(owner,id));
            CREATE INDEX IF NOT EXISTS capability_policy_status ON capability_policy_versions(owner,status)`)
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

    observations(owner: string, now = Date.now()): CapabilityObservationSummary {
        const counts = this.db.query<{ discovery: string; relation: string | null; status: string | null; kind: string | null; n: number },
            [string, number]>(`SELECT discovery,relation,status,kind,count(*) AS n FROM capability_observations
            WHERE owner=? AND day>=? GROUP BY discovery,relation,status,kind`).all(owner, learningDay(now) - 6)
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

    record(owner: string, project: string, signal: CapabilityLearningSignal, positive: boolean, at: number, id: string, now = Date.now()) {
        const parsed = CapabilityLearningSignalSchema.safeParse(signal)
        if (!parsed.success || !binding.safeParse({ project, cohort: signal.cohort }).success ||
            !Number.isSafeInteger(at) || !Number.isSafeInteger(now) || at > now + 30_000) return false
        const { cohort, candidates, selected, appliedVersion } = parsed.data
        const day = learningDay(at)
        this.db.query('DELETE FROM capability_learning_events WHERE owner=? AND day<?').run(owner, day - 7)
        const inserted = this.db.query(`INSERT OR IGNORE INTO capability_learning_events
            (owner,id,at,day,positive,slots,candidates,selected)
            SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM capability_learning_events WHERE owner=? AND day=?) < 64`).run(
            owner, id, at, day, Number(positive), JSON.stringify({ project, cohort, appliedVersion }),
            JSON.stringify(candidates), JSON.stringify(selected), owner, day).changes > 0
        // A daily sample cap must never hide a failure of the active trial.
        // Ignore a contradictory replay of an already recorded receipt.
        if (positive || !appliedVersion || (!inserted && this.db.query(
            'SELECT 1 FROM capability_learning_events WHERE owner=? AND id=?').get(owner, id))) return inserted
        const active = this.live(owner, 'active', now, project)
        if (active?.version === appliedVersion && active.policy.cohort === cohort && same(active.target, selected)) {
            return this.rollback(owner, active.id, 'trial_failure', now) || inserted
        }
        return inserted
    }

    generate(owner: string, yesterday: number, now = Date.now()) {
        if (yesterday !== learningDay(now) - 1 || this.live(owner, 'pending', now)) return
        const rows = this.rows(owner, yesterday - 7, yesterday + 1)
        // Do not keep asking the owner to approve the same failed, declined
        // or rolled-back policy. Only availability, not outcomes, of yesterday's
        // observations can influence which independent cohort to replay.
        const versions = this.db.query<{ policy: string; status: string }, [string, number]>(
            'SELECT policy,status FROM capability_policy_versions WHERE owner=? AND created_at>=? ORDER BY version DESC LIMIT 32')
            .all(owner, windowStart(now))
        const recent = new Set(versions.map(r => r.policy))
        const busy = new Set(versions.flatMap(row => {
            const active = row.status === 'active' && policy.safeParse(safeJsonParse(row.policy)).data
            return active ? [active.project] : []
        }))
        const held = new Map<string, Example[]>()
        for (const row of rows) {
            if (row.day !== yesterday || row.appliedVersion) continue
            const key = row.project + row.cohort
            const entries = held.get(key) ?? []
            entries.push(row)
            held.set(key, entries)
        }
        const winner = propose(rows, yesterday).find(({ policy }) => !busy.has(policy.project) && !recent.has(JSON.stringify(policy))
            && (held.get(policy.project + policy.cohort)?.length ?? 0) >= 2)
        if (!winner) return
        const candidate = winner.policy
        const holdout = held.get(candidate.project + candidate.cohort)!
        const baseline = { hits: 0, wrong: 0 }
        const trial = { hits: 0, wrong: 0 }
        for (const row of holdout) {
            // The control is the observed order. If we cannot rerank, it stays
            // the control (abstaining is not a successful counterfactual).
            const before = row.selected.rank === 0
            const after = row.candidates.some(c => same(c, candidate.target)) ? same(row.selected, candidate.target) : before
            const metric = row.positive ? 'hits' : 'wrong'
            baseline[metric] += Number(before)
            trial[metric] += Number(after)
        }
        const scores = { train: winner.hits, holdout: holdout.length, baseline, trial }
        const pass = better(scores)
        const id = crypto.randomUUID()
        const version = this.db.query<{ version: number }, [string]>(
            'SELECT coalesce(max(version),0)+1 version FROM capability_policy_versions WHERE owner=?').get(owner)!.version
        this.db.query(`INSERT INTO capability_policy_versions
            (owner,id,version,provider,policy,train,holdout,baseline,trial,status,reason,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?)`).run(owner, id, version,
            candidate.target.provider, JSON.stringify(candidate), scores.train, scores.holdout,
            JSON.stringify(baseline), JSON.stringify(trial), pass ? null : 'holdout_threshold', now)
        this.db.query(`DELETE FROM capability_policy_versions WHERE owner=? AND id NOT IN
            (SELECT id FROM capability_policy_versions WHERE owner=? ORDER BY version DESC LIMIT 32)`).run(owner, owner)
        return { ...scores, id, version, pass, status: 'pending' as const }
    }

    private decode(row: Stored, now: number): Trial | undefined {
        const stored = policy.safeParse(safeJsonParse(String(row.policy))).data
        if (!stored) return
        const expiresAt = learningMidnight(learningDay(Number(row.created_at)) + ruleLifetime)
        const expired = now >= expiresAt && (row.status === 'pending' || row.status === 'active')
        const parsed = CapabilityTrialSchema.safeParse({
            id: row.id, version: row.version, projectKey: stored.project.slice(0, 10), target: stored.target,
            createdAt: row.created_at, expiresAt, status: expired ? 'expired' : row.status,
            train: row.train, holdout: row.holdout, baseline: safeJsonParse(String(row.baseline)),
            trial: safeJsonParse(String(row.trial)), eligible: false
        })
        if (!parsed.success) return
        return { ...parsed.data, eligible: parsed.data.status === 'pending' && better(parsed.data), policy: stored }
    }

    list(owner: string, now = Date.now()): CapabilityTrial[] {
        return this.db.query<Stored, [string]>(`SELECT * FROM capability_policy_versions WHERE owner=?
            ORDER BY version DESC LIMIT 32`).all(owner).flatMap(row => {
            const entry = this.decode(row, now)
            if (!entry) return []
            const { policy: _, ...visible } = entry
            return [visible]
        })
    }

    private live(owner: string, status: 'pending' | 'active', now: number, project?: string) {
        const row = this.db.query<Stored, [string, string, number, string | null, string | null]>(
            `SELECT * FROM capability_policy_versions WHERE owner=? AND status=? AND created_at>=?
                AND (status!='pending' OR reason IS NULL)
                AND json_extract(policy,'$.project') IS NOT NULL AND (? IS NULL OR json_extract(policy,'$.project')=?)
                ORDER BY version DESC LIMIT 1`).get(owner, status, windowStart(now), project ?? null, project ?? null)
        return row ? this.decode(row, now) : undefined
    }

    decide(owner: string, input: CapabilityTrialDecision, now = Date.now()) {
        return this.db.transaction(() => {
            const row = this.db.query<Stored, [string, string, number]>(
                'SELECT * FROM capability_policy_versions WHERE owner=? AND id=? AND version=?').get(owner, input.id, input.version)
            const candidate = row && this.decode(row, now)
            if (!candidate) return false
            if (input.decision === 'rollback') {
                return candidate.status === 'active' && this.rollback(owner, candidate.id, 'owner', now)
            }
            if (candidate.status !== 'pending') return false
            if (input.decision === 'reject') {
                return this.db.query(`UPDATE capability_policy_versions SET status='rejected', reason='owner'
                    WHERE owner=? AND id=? AND status='pending'`).run(owner, input.id).changes === 1
            }
            if (!candidate.eligible || this.live(owner, 'active', now, candidate.policy.project)) return false
            return this.db.query(`UPDATE capability_policy_versions SET status='active', activated_at=?, reason='owner'
                WHERE owner=? AND id=? AND status='pending'`).run(now, owner, input.id).changes === 1
        }).immediate()
    }

    private rollback(owner: string, id: string, reason: string, now: number) {
        return this.db.query(`UPDATE capability_policy_versions SET status='rolled_back',rollback_at=?,reason=?
            WHERE owner=? AND id=? AND status='active'`).run(now, reason, owner, id).changes === 1
    }

    rollbackOnRegression(owner: string, yesterday: number, now = Date.now()) {
        const failures = this.rows(owner, yesterday, yesterday + 1).filter(row => row.appliedVersion && !row.positive)
        if (!failures.length) return false
        let changed = false
        for (const project of new Set(failures.map(row => row.project))) {
            const active = this.live(owner, 'active', now, project)
            if (active && failures.some(row => row.project === project && row.appliedVersion === active.version
                && active.policy.cohort === row.cohort && same(active.target, row.selected))) {
                changed = this.rollback(owner, active.id, 'trial_failure', now) || changed
            }
        }
        return changed
    }

    state(owner: string, project: string, now = Date.now()): CapabilityPolicyState | undefined {
        const active = this.live(owner, 'active', now, project)
        if (!active || !better(active)) return
        return { version: active.version, expiresAt: active.expiresAt, cohort: active.policy.cohort, target: active.target }
    }

    clear(owner: string) {
        this.db.query('DELETE FROM capability_observations WHERE owner=?').run(owner)
        this.db.query('DELETE FROM capability_learning_events WHERE owner=?').run(owner)
        this.db.query('DELETE FROM capability_policy_versions WHERE owner=?').run(owner)
    }

    private rows(owner: string, from: number, to: number): Example[] {
        return this.db.query<{ slots: string; selected: string; candidates: string; day: number; positive: number }, [string, number, number]>(
            'SELECT slots,selected,candidates,day,positive FROM capability_learning_events WHERE owner=? AND day>=? AND day<? ORDER BY day,at LIMIT 512')
            .all(owner, from, to).flatMap(row => {
                const context = contextSchema.safeParse(safeJsonParse(row.slots)).data
                if (!context) return []
                const { project, ...rest } = context
                const signal = CapabilityLearningSignalSchema.safeParse({
                    ...rest, candidates: safeJsonParse(row.candidates), selected: safeJsonParse(row.selected)
                }).data
                return signal ? [{ ...signal, project, day: row.day, positive: !!row.positive }] : []
            })
    }
}
