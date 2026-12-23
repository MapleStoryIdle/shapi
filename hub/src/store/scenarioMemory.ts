import type { Database } from 'bun:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
    learningDay, ScenarioChangeSchema, ScenarioDefinitionSchema, ScenarioStatusSchema, scenarioLimits,
    type GrowthProject, type MemoryContext, type ScenarioPolicy, type ScenarioView, type ToolLearning
} from '@hapi/protocol/schemas'
import { bindScope, matchesScope } from './memoryScope'
import { assess, classify, decideTrial, evidenceUnit, lifecycle, restrict, reusable, type Case, type Example, type Window } from './scenarioPolicy'
import type { ObservedTool } from './capabilityLearning'
import { estimate, type Enrollment, type Label } from './scenarioEvaluation'

const day = 86_400_000
const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const stored = z.strictObject({
    id: z.uuid(), version: z.int().positive(), rule: ScenarioDefinitionSchema,
    source: z.literal('manual'), status: ScenarioStatusSchema,
    updated: z.int(), used: z.int(), reason: z.string(), machine: z.string(), binding: z.string(),
    until: z.int().optional(), onlyUnits: z.array(z.string()).max(200).optional(),
    localScope: z.hash('sha256').optional(),
    replaces: z.strictObject({ id: z.uuid(), version: z.int().positive() }).optional(),
    lastWindow: z.int().optional(), trend: z.enum(['gain', 'low', 'unknown', 'harm']).optional()
})
type Row = z.infer<typeof stored>
type Prefs = { enabled: number; crossStudy: number; epoch: number }
type Offer = NonNullable<ToolLearning['offer']>
type Lease = { owner: string; epoch: number; binding: string; catalog: number; enabled: boolean; until: number
    unit: string; session: string; rules: ScenarioPolicy['rules'] }
type Counts = { seen: number; verified: number; failures: number; units: number; trial: number; control: number }
type LiveContext = { machineId: string; context: MemoryContext }
const blank = { enabled: 0, crossStudy: 0, epoch: 0 }
const active = (r: Row) => r.status === 'trial' || r.status === 'active'
const canResume = (r: Row) => (r.status === 'paused' || r.status === 'cooled')
    && !r.until && r.reason !== 'revalidate' && r.reason !== 'superseded'
const canTrial = (r: Row, prefs: Prefs) => !!prefs.crossStudy && r.status === 'pending' && !!r.rule.target && !r.replaces
type Sample = { unit: string; family: string; at: number; status: string }
const example = (owner: string, r: Sample): Example => ({
    unit: r.unit, family: r.family, owner, day: learningDay(r.at),
    vote: r.status === 'success' ? 'support' : r.status === 'failed' ? 'oppose' : 'unknown'
})

/** Separate from notes: a rule contains catalog metadata, never a prompt or a grant. */
export class ScenarioMemory {
    private readonly leases = new Map<string, Lease>()
    // The Hub owns all mutations. Transactional changes only invalidate, never publish uncommitted state.
    private readonly preferences = new Map<string, Prefs>()
    constructor(private db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS scene_preferences(
                owner TEXT PRIMARY KEY, enabled INTEGER NOT NULL, crossStudy INTEGER NOT NULL, epoch INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS scene_rules(
                owner TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(owner,id));
            CREATE TABLE IF NOT EXISTS scene_events(
                owner TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, turn TEXT NOT NULL,
                offer TEXT NOT NULL, family TEXT NOT NULL, cluster TEXT NOT NULL, unit TEXT NOT NULL, arm TEXT NOT NULL, applied INTEGER NOT NULL,
                status TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(owner,turn), UNIQUE(owner,offer));
            CREATE INDEX IF NOT EXISTS scene_history ON scene_events(owner,id,version,at);
            CREATE INDEX IF NOT EXISTS scene_age ON scene_events(owner,at);
            CREATE TABLE IF NOT EXISTS scene_audit(
                owner TEXT NOT NULL, epoch INTEGER NOT NULL, id TEXT, reason TEXT NOT NULL, at INTEGER NOT NULL,
                PRIMARY KEY(owner,epoch));
        `)
        if (!db.query<{ name: string }, []>('PRAGMA table_info(scene_preferences)').all().some(c => c.name === 'swept')) {
            db.exec('ALTER TABLE scene_preferences ADD COLUMN swept INTEGER NOT NULL DEFAULT -1')
        }
        db.exec('CREATE INDEX IF NOT EXISTS scene_due ON scene_preferences(swept) WHERE enabled=1')
    }

    prefs(owner: string) {
        const cached = this.preferences.get(owner)
        if (cached) return cached
        const result = this.db.query<Prefs, [string]>('SELECT enabled,crossStudy,epoch FROM scene_preferences WHERE owner=?')
            .get(owner) ?? blank
        if (!this.db.inTransaction) {
            if (this.preferences.size >= 256) this.preferences.delete(this.preferences.keys().next().value!)
            this.preferences.set(owner, result)
        }
        return result
    }

    private get(owner: string, id: string) {
        const row = this.db.query<{ body: string }, [string, string]>("SELECT body FROM scene_rules WHERE owner=? AND id=? AND json_extract(body,'$.source')='manual'").get(owner, id)
        return row && stored.parse(JSON.parse(row.body))
    }

    private rows(owner: string) {
        return this.db.query<{ body: string }, [string]>("SELECT body FROM scene_rules WHERE owner=? AND json_extract(body,'$.source')='manual' LIMIT 128")
            .all(owner).map(r => stored.parse(JSON.parse(r.body)))
    }

    private advance(owner: string, now: number, reason: string, id?: string, settings = this.prefs(owner)) {
        this.preferences.delete(owner)
        const epoch = settings.epoch + 1
        this.db.query(`INSERT INTO scene_preferences(owner,enabled,crossStudy,epoch) VALUES(?,?,?,?)
            ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled,crossStudy=excluded.crossStudy,epoch=excluded.epoch`)
            .run(owner, settings.enabled, settings.crossStudy, epoch)
        for (const [key, lease] of this.leases) if (lease.owner === owner) this.leases.delete(key)
        this.db.query('INSERT INTO scene_audit VALUES(?,?,?,?,?)').run(owner, epoch, id ?? null, reason, now)
        this.db.query('DELETE FROM scene_audit WHERE owner=? AND epoch<=?').run(owner, epoch - 256)
    }

    private write(owner: string, row: Row, status: Row['status'], reason: string, now: number) {
        const next = stored.parse({ ...row, version: row.version + 1, updated: now, reason, status })
        this.db.query('INSERT OR REPLACE INTO scene_rules VALUES(?,?,?)').run(owner, row.id, JSON.stringify(next))
        this.advance(owner, now, [reason, status, next.version].join(':'), row.id)
        if (status !== 'rolled_back' || !row.replaces) return
        // Only the exact version suspended by this replacement may come back.
        // Do not refresh age, broaden bindings or restore a deleted / paused predecessor.
        const prior = this.get(owner, row.replaces.id)
        if (prior?.version === row.replaces.version + 1 && prior.reason === 'superseded' && prior.status === 'paused'
            && (prior.rule.pinned || now - prior.used < scenarioLimits.coolDays * day) && this.prefs(owner).enabled) {
            this.write(owner, prior, 'active', 'restored', now)
        }
    }

    private remove(owner: string, id: string, now: number) {
        this.db.query('DELETE FROM scene_rules WHERE owner=? AND id=?').run(owner, id)
        this.db.query('DELETE FROM scene_events WHERE owner=? AND id=?').run(owner, id)
        this.advance(owner, now, 'deleted', id)
    }

    reset(owner: string, now: number, erase = false) {
        if (!this.prefs(owner).epoch) return
        this.db.transaction(() => {
            if (erase) this.db.query('DELETE FROM scene_rules WHERE owner=?').run(owner)
            else for (const row of this.rows(owner)) {
                if (active(row)) this.write(owner, row, 'paused', 'disabled', now)
                else if (row.status === 'pending') this.write(owner, row, 'pending', 'disabled', now)
            }
            this.db.query('DELETE FROM scene_events WHERE owner=?').run(owner)
            this.advance(owner, now, erase ? 'clear' : 'disabled', undefined, { ...blank, epoch: this.prefs(owner).epoch })
        }).immediate()
    }

    change(owner: string, raw: unknown, bound?: LiveContext, now = Date.now()) {
        const cmd = ScenarioChangeSchema.safeParse(raw).data
        if (!cmd) return false
        return this.db.transaction(() => {
            const state = this.prefs(owner)
            if (cmd.action === 'settings') {
                if (cmd.epoch !== state.epoch || (!cmd.enabled && cmd.cross)) return false
                if (state.crossStudy && !cmd.cross || !cmd.enabled) {
                    this.db.query('DELETE FROM scene_events WHERE owner=?').run(owner)
                    for (const row of this.rows(owner)) {
                        if (row.status === 'pending') this.write(owner, row, 'pending', 'disabled', now)
                        if (active(row) && (!cmd.enabled || row.status === 'trial')) {
                            this.write(owner, row, 'paused', 'disabled', now)
                        }
                    }
                }
                this.advance(owner, now, 'settings', undefined, { enabled: Number(cmd.enabled),
                    crossStudy: Number(cmd.cross), epoch: this.prefs(owner).epoch })
                return true
            }
            if (cmd.action === 'create') {
                if (!state.enabled || this.rows(owner).length >= 128) return false
                const { rule, project, replaces } = cmd
                if (replaces) {
                    const prior = this.get(owner, replaces.id)
                    if (!prior || prior.version !== replaces.version || prior.status !== 'active') return false
                }
                if (rule.scope === 'global' ? !!project || !!bound : !project || !bound || bound.machineId !== project.machineId
                    || bound.context.path !== project.path || bound.context.uncertain) return false
                const scope = bindScope(rule.scope, bound?.context)
                if (!scope) return false
                this.write(owner, { id: randomUUID(), version: 0, rule, replaces, source: 'manual', status: 'pending', reason: '',
                    used: now, updated: now, binding: scope.binding ?? '', machine: bound?.machineId ?? '' }, 'pending', 'created', now)
                return true
            }
            const row = this.get(owner, cmd.id)
            if (!row || row.version !== cmd.version) return false
            const decision = cmd.decision
            if (decision === 'delete') {
                this.remove(owner, row.id, now)
                return true
            }
            if (decision === 'pause' || decision === 'rollback') {
                if (!active(row)) return false
                this.write(owner, row, decision === 'pause' ? 'paused' : 'rolled_back', 'owner', now)
                return true
            }
            if (decision === 'reject' && row.status === 'pending') {
                this.write(owner, row, 'rejected', 'owner', now)
                return true
            }
            if (!state.enabled) return false
            if ((decision === 'approve' && row.status === 'pending') || (decision === 'resume' && canResume(row))) {
                if (decision === 'approve' && row.replaces) {
                    const prior = this.get(owner, row.replaces.id)
                    if (!prior || prior.version !== row.replaces.version || prior.status !== 'active') return false
                    this.write(owner, prior, 'paused', 'superseded', now)
                }
                this.write(owner, { ...row, used: now, until: undefined, lastWindow: undefined, trend: undefined },
                    'active', 'owner', now)
                return true
            }
            if (decision === 'trial' && canTrial(row, state)) {
                this.write(owner, { ...row, used: now, until: now + scenarioLimits.trialDays * day }, 'trial', 'owner', now)
                return true
            }
            return false
        }).immediate()
    }

    private examples(owner: string, id: string, version: number, now: number) {
        const events = this.db.query<Sample, [string, string, number, number]>(
            `SELECT unit,family,at,status FROM scene_events WHERE owner=? AND id=? AND version=? AND at>=?
             AND arm IN ('observe','control') AND applied=0 ORDER BY at DESC LIMIT 201`).all(owner, id, version, now - 30 * day)
        if (events.length > 200) return []
        return events.map(r => example(owner, r))
    }

    view(owner: string, now = Date.now()): ScenarioView {
        const state = this.prefs(owner)
        const rows = this.rows(owner)
        const counts = this.db.query<Counts & { id: string }, [string, number]>(
            `SELECT id,count(*) seen,sum(status='success') verified,sum(status='failed') failures,
            count(distinct nullif(unit,'')) units,sum(arm='trial') trial,sum(arm='control') control FROM scene_events
            WHERE owner=? AND at>=? GROUP BY id`).all(owner, now - 30 * day)
        const byId = new Map(counts.map(c => [c.id, c]))
        return { enabled: !!state.enabled, cross: !!state.crossStudy, epoch: state.epoch, items: rows.map(r => {
            const { id, rule, source, version, updated, reason, status } = r
            const { seen, verified, failures, units, trial, control } = byId.get(id)
                ?? { seen: 0, verified: 0, failures: 0, units: 0, trial: 0, control: 0 }
            const recommendation = state.crossStudy && units >= scenarioLimits.minUnits && status === 'pending'
                ? assess(owner, this.examples(owner, id, version, now), learningDay(now)) : 'insufficient'
            return { id, rule, version, updated, source, reason, status, binding: r.binding, seen,
                canResume: canResume(r), canTrial: canTrial(r, state),
                until: r.until, replaces: r.replaces,
                restricted: r.onlyUnits?.length,
                verified, failures, unknown: seen - verified - failures,
                units, trial, control, recommendation }
        }) }
    }

    // Scope is supplied only by the paired Runner after the Hub has bound machine, path and live session.
    policy(owner: string, session: string, project: GrowthProject, ctx: MemoryContext, now = Date.now()): ScenarioPolicy | undefined {
        const state = this.prefs(owner)
        if (!state.enabled || ctx.uncertain || ctx.path !== project.path) return
        const unit = state.crossStudy && evidenceUnit(ctx)
        const key = unit ? hash(owner, unit) : ''
        const sessionKey = hash(owner, session)
        const rules: ScenarioPolicy['rules'] = []
        let until = now + scenarioLimits.leaseMs
        for (const r of this.rows(owner)) {
            const observing = !r.replaces && r.status === 'pending' && !!state.crossStudy
            if (!active(r) && !observing || (r.until && now >= r.until) ||
                (!r.rule.pinned && now - r.used >= scenarioLimits.coolDays * day) ||
                (r.onlyUnits && (!key || !r.onlyUnits.includes(key)))) continue
            const note = { scope: r.rule.scope, sessionId: '', project: { machineId: r.machine, path: ctx.path }, binding: r.binding }
            if (!matchesScope(note, project, ctx) || (r.localScope &&
                r.localScope !== hash(project.machineId, ctx.path, ctx.root, ctx.commonRoot, ctx.repository))) continue
            const arm = observing ? 'observe' : r.status === 'active' ? 'active'
                : parseInt(hash(owner, key, session, r.id, r.version).slice(0, 2), 16) < 128 ? 'trial' : 'control'
            rules.push({ id: r.id, rule: r.rule, version: r.version, source: r.source, arm,
                depth: r.rule.scope === 'directory' ? r.binding.length : 0 })
            until = Math.min(until, r.until ?? Infinity)
            if (rules.length > scenarioLimits.candidates) return
        }
        if (!rules.length) return
        const lease = { session: sessionKey, unit: key, owner, epoch: state.epoch, until, rules,
            catalog: scenarioLimits.version, enabled: true, binding: hash(project.machineId, project.path) }
        if (this.leases.size >= 128) this.leases.delete(this.leases.keys().next().value!)
        this.leases.set(sessionKey, lease)
        return { epoch: state.epoch, until, rules, system: ctx.root ? 'git' : 'folder' }
    }

    observe(owner: string, session: string, binding: string, turn: string | undefined, offer: Offer, now: number) {
        const e = offer.exposure
        if (!e || !offer.search || !turn || (offer.search.multiple && !offer.aligned)) return
        const lease = this.leases.get(hash(owner, session))
        if (!lease) return
        const state = this.prefs(owner)
        if (!reusable(lease, { ...lease, binding, epoch: state.epoch,
            enabled: !!state.enabled }, now) || offer.at >= lease.until || now - offer.at > scenarioLimits.leaseMs) return
        const match = lease.rules.find(r => r.id === e.id && r.version === e.version && r.arm === e.arm)
        if (!match || e.epoch !== state.epoch) return
        const row = this.get(owner, e.id)
        if (!row || row.version !== e.version) return
        if (e.stale && active(row)) {
            this.db.transaction(() => this.write(owner, row, 'paused', 'revalidate', now)).immediate()
            return
        }
        const t = row.rule.target
        if (!t) return
        if (e.applied && (e.arm === 'control' || e.arm === 'observe' || !offer.search.items[0]?.available ||
            offer.search.items[0].kind !== 'cli' || offer.search.items[0].provider !== hashString('cli:' + t.provider) ||
            offer.search.items[0]?.action !== hash(t.provider, t.action, t.revision))) return
        this.db.query(`INSERT OR IGNORE INTO scene_events SELECT ?,?,?,?,?,?,?,?,?,?,?,?
            WHERE (SELECT count(*) FROM scene_events WHERE owner=? AND at>=?) < 200`)
            .run(owner, e.id, e.version, hash(owner, session, turn), offer.id, hash(owner, offer.search.query), lease.session, lease.unit,
                e.arm, Number(e.applied), 'unknown', now, owner, now - day)
    }

    settle(owner: string, offer: Offer, result: ObservedTool | undefined, now = Date.now()) {
        const e = offer.exposure
        if (!e) return
        this.db.transaction(() => {
            const row = this.get(owner, e.id)
            const target = row?.rule.target
            if (!row || !target || row.version !== e.version || e.epoch !== this.prefs(owner).epoch) return
            const status = result?.kind === 'cli' && result.provider === hashString('cli:' + target.provider)
                && result.action === hash(target.provider, target.action, target.revision)
                && (result.status === 'success' || result.status === 'failed') ? result.status : 'unknown'
            const changed = this.db.query('UPDATE scene_events SET status=? WHERE owner=? AND offer=? AND id=? AND version=?')
                .run(status, owner, offer.id, e.id, e.version).changes
            if (!changed || !e.applied || !active(row)) return
            if (status === 'failed') this.write(owner, row, 'rolled_back', 'trial_failure', now)
            else if (status === 'success') this.db.query('UPDATE scene_rules SET body=json_set(body,\'$.used\',?) WHERE owner=? AND id=?')
                .run(now, owner, e.id)
        }).immediate()
    }

    // Local offline verifier. Fixed intervals start at the approval, not the time the report is requested.
    // Include all recorded enrollments, including those without an independent acceptance label.
    report(owner: string, id: string, version: number, period: 0 | 1, labels: ReadonlyMap<string, Label>,
        now: number, noSafetyRegression?: boolean) {
        const rule = this.get(owner, id)
        if (!rule || rule.version !== version || rule.status !== 'trial' || !this.prefs(owner).crossStudy) return
        const start = rule.updated + period * scenarioLimits.windowDays * day
        const end = start + scenarioLimits.windowDays * day
        if (now < end || start < now - 30 * day) return
        const rows = this.db.query<Enrollment, [string, string, number, number, number]>(
            `SELECT turn,cluster,unit,arm FROM scene_events WHERE owner=? AND id=? AND version=? AND at>=? AND at<?
                AND arm IN ('trial','control') ORDER BY at,turn LIMIT 2801`).all(owner, id, version, start, end)
        return estimate(rows, labels, noSafetyRegression)
    }

    // Trusted evaluator only. No REST route accepts model votes or forged confidence bounds.
    evaluate(owner: string, id: string, version: number, window: Window, now: number, provenUnits?: string[]) {
        return this.db.transaction(() => {
            const r = this.get(owner, id)
            if (!r || !active(r) || version !== r.version) return false
            const period = Math.floor((now - r.updated) / (day * scenarioLimits.windowDays)) - 1
            if (period < 0 && window.noSafetyRegression || (r.lastWindow ?? -Infinity) >= period) return false
            const trend = classify(window)
            // No automatic utility threshold for an explicit, permanent preference.
            if (r.status !== 'trial' && trend !== 'harm') return false
            const previous = r.lastWindow === period - 1 && r.trend ? r.trend : 'unknown'
            const next = restrict(r, provenUnits ?? [])
            const action = lifecycle({ windows: [previous, trend], idleDays: 0, pinned: r.rule.pinned,
                blocked: !window.noSafetyRegression, provenSubset: !!next.onlyUnits.length && !!this.prefs(owner).crossStudy })
            if (action === 'keep') {
                this.db.query('UPDATE scene_rules SET body=? WHERE owner=? AND id=?')
                    .run(JSON.stringify({ ...r, lastWindow: period, trend }), owner, id)
            } else this.write(owner, action === 'narrow' ? next : r,
                action === 'narrow' ? r.status : action === 'rollback' ? 'rolled_back' : 'paused', action, now)
            return true
        }).immediate()
    }

    // Local evaluator only. No chat, Web or Runner route may submit its own labels.
    checkTransfer(owner: string, id: string, version: number, holdout: Case[], now: number) {
        const r = this.get(owner, id)
        const training = this.examples(owner, id, version, now)
        return decideTrial({ owner, version: id + ':' + version, now, cutoffDay: learningDay(now),
            safe: !!r && r.version === version && r.status === 'pending' && !!this.prefs(owner).crossStudy &&
                !!r.rule.target && training.length <= 200, training, holdout })
    }

    // Manual scenarios can exist without a project_growth row. Claim at most
    // one due owner per scheduler tick, independent of preference collection.
    sweepDue(now: number) {
        const today = learningDay(now)
        const row = this.db.query<{ owner: string }, [number]>(
            'SELECT owner FROM scene_preferences WHERE enabled=1 AND swept<? ORDER BY swept LIMIT 1'
        ).get(today)
        if (!row) return
        this.db.transaction(() => {
            if (this.db.query('UPDATE scene_preferences SET swept=? WHERE owner=? AND enabled=1 AND swept<?')
                .run(today, row.owner, today).changes) this.sweep(row.owner, now)
        }).immediate()
    }

    sweep(owner: string, now: number) {
        this.db.transaction(() => {
            this.db.query('DELETE FROM scene_events WHERE owner=? AND at<?').run(owner, now - 30 * day)
            for (const r of this.rows(owner)) {
                if ((r.status === 'archived' || r.status === 'rejected') && now - r.updated >= scenarioLimits.retentionDays * day) {
                    this.remove(owner, r.id, now)
                    continue
                }
                if (r.status === 'trial' && (r.until ?? 0) <= now) {
                    this.write(owner, r, 'paused', 'expired', now)
                    continue
                }
                if (r.status === 'archived' || r.status === 'rejected') continue
                const action = lifecycle({ windows: ['unknown', 'unknown'], pinned: r.rule.pinned, idleDays: (now - r.used) / day })
                if (action === 'archive') this.write(owner, r, 'archived', 'idle', now)
                else if (action === 'cool' && active(r)) this.write(owner, r, 'cooled', 'idle', now)
            }
        }).immediate()
    }
}
const hashString = (value: string) => createHash('sha256').update(value).digest('hex')
