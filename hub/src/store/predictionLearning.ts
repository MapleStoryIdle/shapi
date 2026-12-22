import type { Database } from 'bun:sqlite'
import type { Recommendation } from '@hapi/protocol/schemas'
import { z } from 'zod'
import {
    learningDay, liveRule, ClosingIntentSchema, PredictionIntentSchema, PredictionProfileSchema,
    type LearningUsage, type PredictionFeedback, type PredictionProfile, type TextTokenUsage
} from '@hapi/protocol/schemas'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export { learningDay }
export const learningDue = (now: number) => (now + 8 * HOUR) % DAY >= 3 * HOUR

export type Viewer = { workspaceId: string; userId: number }
const labels = z.enum([...PredictionIntentSchema.options, ...ClosingIntentSchema.options])
const counter = z.number().int().nonnegative()
const Counts = z.partialRecord(labels, counter)
const Project = z.strictObject({
    machine: z.string(),
    // Seven completed days plus the unfinished day, never scored until tomorrow.
    days: z.array(z.strictObject({ day: counter, accepted: counter.optional(), counts: Counts, edits: Counts, afterChecks: Counts })).max(8),
    profile: PredictionProfileSchema
})
const State = z.record(z.string().regex(/^[a-f0-9]{64}$/), Project)
type State = z.infer<typeof State>
export type ProjectStats = z.infer<typeof Project>
type Row = { namespace: string; workspaceId: string; userId: number; generation: string; day: number; data: string }
const owner = 'namespace=? AND workspace=? AND uid=?'
const fields = 'namespace, workspace AS workspaceId, uid AS userId, generation, day, data'
const identity = (ns: string, v: Viewer): [string, string, number] => [ns, v.workspaceId, v.userId]

function prune(data: State, day: number) {
    for (const [id, project] of Object.entries(data)) {
        project.days = project.days.filter(row => row.day >= day - 7 && row.day <= day)
        if (!project.days.length) delete data[id]
        for (const key of ['habit', 'closing'] as const) {
            const label = project.profile[key]
            if (label && !project.days.some(row => row.day < day && row.counts[label])) delete project.profile[key]
        }
    }
}

// One bounded record per opted-in viewer. No message, file, branch or model text.
export class PredictionLearningStore {
    constructor(private readonly db: Database,
        private readonly allowed?: (viewer: Viewer & { namespace: string }) => boolean) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS prediction_learning (
                namespace TEXT NOT NULL, workspace TEXT NOT NULL, uid INTEGER NOT NULL,
                generation TEXT NOT NULL, day INTEGER NOT NULL DEFAULT -1, data TEXT NOT NULL DEFAULT '{}',
                PRIMARY KEY(namespace, workspace, uid)
            );
            CREATE TABLE IF NOT EXISTS prediction_learning_usage (
                namespace TEXT NOT NULL, workspace TEXT NOT NULL, uid INTEGER NOT NULL,
                day INTEGER NOT NULL, samples INTEGER NOT NULL, model INTEGER NOT NULL DEFAULT 0,
                tokens INTEGER, input INTEGER, output INTEGER,
                PRIMARY KEY(namespace, workspace, uid, day)
            );
        `)
    }

    configure(ns: string, viewer: Viewer, enabled: boolean) {
        const args = identity(ns, viewer)
        if (!enabled || (this.allowed && !this.allowed({ ...viewer, namespace: ns }))) {
            this.db.query('DELETE FROM prediction_learning WHERE ' + owner).run(...args)
            return
        }
        this.db.query('INSERT OR IGNORE INTO prediction_learning(namespace,workspace,uid,generation) VALUES (?,?,?,?)')
            .run(...args, crypto.randomUUID())
    }

    usage(ns: string, viewer: Viewer, now = Date.now()): LearningUsage[] | undefined {
        const today = learningDay(now)
        type Daily = { day: number; samples: number; model: number; tokens: number | null; input: number | null; output: number | null }
        const records = this.db.query<Daily, [string, string, number, number, number]>(
            'SELECT day,samples,model,tokens,input,output FROM prediction_learning_usage WHERE ' + owner
            + ' AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 7').all(...identity(ns, viewer), today - 6, today)
        if (!records.length && !this.read(ns, viewer)) return undefined
        return records.map(row => ({
            date: new Date(row.day * DAY).toISOString().slice(0, 10), samples: row.samples, model: !!row.model,
            usage: row.tokens === null ? undefined : {
                total: row.tokens, input: row.input ?? undefined, output: row.output ?? undefined
            }
        }))
    }

    private read(ns: string, viewer: Viewer) {
        if (this.allowed && !this.allowed({ ...viewer, namespace: ns })) return null
        return this.db.query<Row, [string, string, number]>(
            'SELECT ' + fields + ' FROM prediction_learning WHERE ' + owner).get(...identity(ns, viewer))
    }

    recommendations?: (key: string) => Recommendation[]

    // Called only inside the owner's once-a-day Growth transaction. No
    // separate scheduler, network request or model call to process drafts.
    rollup(ns: string, viewer: Viewer, today: number): State {
        const row = this.read(ns, viewer)
        if (!row) return {}
        const data = State.parse(JSON.parse(row.data))
        prune(data, today)
        const args = identity(ns, viewer)
        let samples = 0
        for (const project of Object.values(data)) {
            const bucket = project.days.find(d => d.day === today - 1)
            if (bucket) samples += Object.values(bucket.counts).reduce((n, v) => n + (v ?? 0), 0)
        }
        this.db.query('DELETE FROM prediction_learning_usage WHERE ' + owner + ' AND day<?').run(...args, today - 6)
        this.db.query('INSERT OR IGNORE INTO prediction_learning_usage(namespace,workspace,uid,day,samples) VALUES (?,?,?,?,?)')
            .run(...args, today, samples)
        const body = JSON.stringify(data)
        if (body !== row.data) this.db.query('UPDATE prediction_learning SET data=? WHERE ' + owner).run(body, ...args)
        return data
    }

    private validated(ns: string, viewer: Viewer, data: State, now: number) {
        if (!this.recommendations) return
        const policies = this.recommendations(JSON.stringify([ns, viewer.workspaceId, viewer.userId])).filter(r => liveRule(r.last, now))
        for (const [id, p] of Object.entries(data)) {
            const choice = (kind: string) => policies.find(r => r.domain === 'habit' && r.slot === id + ':' + kind)?.choice
            const seen = (label?: string) => label && p.days.some(d => Object.entries(d.counts).some(([k, n]) => k === label && n))
            const habit = PredictionIntentSchema.safeParse(choice('habit')).data
            const closing = ClosingIntentSchema.safeParse(choice('closing')).data
            p.profile = { habit: seen(habit) ? habit : undefined, closing: seen(closing) ? closing : undefined }
        }
    }

    briefProfiles(ns: string, viewer: Viewer, now: number) {
        const row = this.read(ns, viewer)
        if (!row) return []
        const data = State.parse(JSON.parse(row.data))
        const today = learningDay(now)
        prune(data, today)
        this.validated(ns, viewer, data, now)
        return Object.entries(data).map(([id, p]) => ({
            id, profile: p.profile, yesterday: p.days.find(d => d.day === today - 1)
        }))
    }

    profile(ns: string, viewer: Viewer, machine: string, project: string, now = Date.now()): PredictionProfile | undefined {
        const row = this.read(ns, viewer)
        if (!row) return
        const data = State.parse(JSON.parse(row.data))
        prune(data, learningDay(now))
        this.validated(ns, viewer, data, now)
        const item = data[project]
        if (item?.machine === machine && (item.profile.habit || item.profile.closing)) return item.profile
        return undefined
    }

    feedback(ns: string, viewer: Viewer, input: PredictionFeedback, now = Date.now()) {
        return this.db.transaction(() => {
            const row = this.read(ns, viewer)
            if (!row) return false
            const data = State.parse(JSON.parse(row.data))
            const day = learningDay(now)
            prune(data, day)
            if (input.action === 'forget') {
                if (input.project) delete data[input.project]
                else for (const key of Object.keys(data)) delete data[key]
                row.generation = crypto.randomUUID()
            } else {
                const project = data[input.project] ?? { machine: input.machineId, days: [], profile: {} }
                if (project.machine !== input.machineId) return false
                let bucket = project.days.find(item => item.day === day)
                if (!bucket) {
                    bucket = { day, counts: {}, edits: {}, afterChecks: {} }
                    project.days.push(bucket)
                }
                const add = (counts: z.infer<typeof Counts>) => {
                    counts[input.intent] = Math.min(1000, (counts[input.intent] ?? 0) + 1)
                }
                add(bucket.counts)
                if (input.accepted !== undefined) bucket.accepted = (bucket.accepted ?? 0) + Number(input.accepted)
                if (input.edited) add(bucket.edits)
                if (input.phase === 'verified' || input.phase === 'ciPassed') add(bucket.afterChecks)
                delete data[input.project]
                data[input.project] = project
                if (Object.keys(data).length > 50) delete data[Object.keys(data)[0]]
            }
            this.db.query('UPDATE prediction_learning SET data=?, generation=? WHERE ' + owner)
                .run(JSON.stringify(data), row.generation, ...identity(ns, viewer))
            return true
        }).immediate()
    }

    // Reserve the day and persist rule-based results BEFORE any asynchronous
    // generation. A restart or second tick cannot spend a second model call.
    claim(now: number, reduce: (project: ProjectStats, yesterday: number) => PredictionProfile) {
        const today = learningDay(now)
        if (!learningDue(now)) return []
        return this.db.transaction(() => {
            this.db.query('DELETE FROM prediction_learning_usage WHERE day < ?').run(today - 6)
            const due = this.db.query<Row, [number]>(
                'SELECT ' + fields + ' FROM prediction_learning WHERE day < ? LIMIT 32').all(today)
            return due.filter(row => {
                if (!this.allowed || this.allowed(row)) return true
                this.configure(row.namespace, row, false)
                return false
            }).map(row => {
                const data = State.parse(JSON.parse(row.data))
                prune(data, today)
                const changed: { id: string; stats: ProjectStats }[] = []
                let samples = 0
                for (const [id, item] of Object.entries(data)) {
                    const before = item.profile
                    const next = reduce(item, today - 1)
                    item.profile = next
                    const previous = item.days.find(day => day.day === today - 1)
                    if (!previous) continue
                    samples += Object.values(previous.counts).reduce((sum, count) => sum + (count ?? 0), 0)
                    if (before.habit !== next.habit || before.closing !== next.closing) changed.push({ id, stats: item })
                }
                this.db.query('INSERT OR IGNORE INTO prediction_learning_usage(namespace,workspace,uid,day,samples) VALUES (?,?,?,?,?)')
                    .run(...identity(row.namespace, row), today, samples)
                this.db.query('UPDATE prediction_learning SET data=?, day=? WHERE ' + owner)
                    .run(JSON.stringify(data), today, ...identity(row.namespace, row))
                return { namespace: row.namespace, workspaceId: row.workspaceId, userId: row.userId,
                    day: today, generation: row.generation, changed }
            })
        }).immediate()
    }

    // Mark the attempt first. A timeout or restart must not look like free usage.
    startModel(job: Omit<Row, 'data'>) {
        return this.db.query('UPDATE prediction_learning_usage SET model=1 WHERE ' + owner + ' AND day=? AND model=0')
            .run(...identity(job.namespace, job), job.day).changes === 1
    }

    finish(job: Omit<Row, 'data'>, picks: Map<string, PredictionProfile>, usage?: TextTokenUsage) {
        this.db.transaction(() => {
            if (usage) this.db.query('UPDATE prediction_learning_usage SET tokens=?, input=?, output=? WHERE ' + owner + ' AND day=? AND model=1')
                .run(usage.total, usage.input ?? null, usage.output ?? null, ...identity(job.namespace, job), job.day)
            const row = this.read(job.namespace, job)
            if (!picks.size || !row || row.generation !== job.generation || row.day !== job.day) return
            const data = State.parse(JSON.parse(row.data))
            for (const [id, profile] of picks) if (data[id]) data[id].profile = profile
            this.db.query('UPDATE prediction_learning SET data=? WHERE ' + owner)
                .run(JSON.stringify(data), ...identity(job.namespace, job))
        }).immediate()
    }
}
