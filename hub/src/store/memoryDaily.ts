import type { Database } from 'bun:sqlite'
import {
    GrowthTextSchema, MemoryProfileSchema, type GrowthProject, type MemoryContext, type MemoryDailyReport,
    type MemoryProfile, type ReviewAdvice, type ReviewCounts
} from '@hapi/protocol/schemas'
import { describeMemory, normalized } from '@hapi/protocol/memoryRank'
import { digest, scopeKey, type MemoryIndex, type StoredItem } from './memoryIndex'
import { bindScope, memoryContextOf } from './memoryScope'
import { learningDay } from './predictionLearning'
import { probe } from './memoryQuality'
import { RecallTuning, type LocalRank as First } from './recallTuning'
import { MemoryBenchmark, type BenchmarkCase } from './memoryBenchmark'

const dayMs = 86_400_000
type Target = { bucket: string; label: string }
type Row = Target & { owner: string; day: number; counts: string }
type Settings = { enabled: boolean; searchEnabled: boolean; retrieval?: { backend: string }; reviewModel?: { namespace: string; generation: string; since: number } }
export type ReviewTask = {
    owner: string; day: number; bucket: string; generation: string; machine: string; namespace: string
    counts: ReviewCounts; notes: Pick<StoredItem, 'id' | 'revision' | 'text'>[]
}
export type ReviewRun = { notify?: string; task?: ReviewTask }
export type ReviewSuggestion = { index: number; alias?: string; applies?: string }

export function projectTarget(owner: string, project: GrowthProject, context?: MemoryContext): Target {
    const binding = bindScope('project', context)
    if (!binding) {
        const bucket = digest(owner, 'unresolved', project.machineId, project.path)
        return { bucket, label: 'unresolved:' + bucket.slice(0, 10) }
    }
    const bucket = scopeKey(owner, { project, ...binding })
    return { bucket, label: context?.repository ?? 'local:' + bucket.slice(0, 10) }
}

export function itemTarget(owner: string, note: StoredItem): Target {
    if (note.scope === 'global') return { bucket: 'global', label: 'global' }
    if (!note.binding || !(note.scope === 'project' || note.scope === 'repository')) {
        return projectTarget(owner, note.project)
    }
    return projectTarget(owner, note.project, memoryContextOf(note))
}

function diagnose(c: ReviewCounts): Pick<MemoryDailyReport, 'advice' | 'alert'> {
    // A miss is not a false negative. Only explicit feedback measures relevance.
    const total = (c.mcpHit ?? 0) + (c.mcpMiss ?? 0)
    const unrelated = c.irrelevant ?? 0
    if ((c.error ?? 0) >= 3) return { advice: 'health', alert: true }
    if ((c.rejected ?? 0) >= 3 || (c.unconfirmed ?? 0) >= 3) return { advice: 'collection', alert: true }
    if (unrelated >= 3 && 2 * unrelated >= (c.used ?? 0)) return { advice: 'precision', alert: true }
    if (total >= 8 && (c.mcpMiss ?? 0) / total >= 0.75) return { advice: 'coverage', alert: true }
    if (unrelated > 0) return { advice: 'precision', alert: false }
    if (c.duplicate || c.ignored || c.rejected || c.unconfirmed) return { advice: 'collection', alert: false }
    if (c.mcpMiss) return { advice: 'coverage', alert: false }
    if (c.candidates && !c.used && !c.skipped) return { advice: 'feedback', alert: false }
    return { advice: 'normal', alert: false }
}

// Never send paths, ids, query logs, model instructions, or the rest of the library.
function eligible(note: StoredItem, since: number) {
    return (note.approvedAt ?? 0) >= since && note.text.length <= 120 && note.text.length >= 8 &&
        /^[\p{Script=Han}a-zA-Z ,。!?;、，.]+$/u.test(note.text) && !/[a-z]\.[a-z]|[a-z]{18,}/i.test(note.text)
        && ![note.sessionId, note.project.machineId, note.project.path].some(id => id && note.text.includes(id))
}

// Local hints are extracted from the note, independently of the probe. The
// model can suggest one additional search phrase but cannot rewrite a rule.
function enrich(note: StoredItem, suggestion?: ReviewSuggestion): MemoryProfile | undefined {
    const extracted = describeMemory(note.text)
    const previous = note.profile ?? extracted
    const aliases = new Set(previous.aliases ?? [])
    for (const phrase of [...extracted.aliases ?? [], note.topic, suggestion?.alias]) {
        if (phrase && aliases.size < 3 && normalized(phrase).length >= 3) aliases.add(phrase)
    }
    const applies = previous.applies ?? extracted.applies ??
        (suggestion?.applies && note.text.includes(suggestion.applies) ? suggestion.applies : undefined)
    // Only an explicit exclusion in the source is allowed to suppress retrieval.
    const excludes = previous.excludes ?? extracted.excludes
    const candidate = MemoryProfileSchema.safeParse({ ...previous, applies, excludes,
        aliases: aliases.size ? [...aliases] : undefined }).data
    if (candidate && (candidate.applies !== previous.applies || candidate.excludes !== previous.excludes
        || (candidate.aliases?.length ?? 0) > (previous.aliases?.length ?? 0))) return candidate
    return undefined
}

export class MemoryDaily {
    readonly benchmark: MemoryBenchmark
    readonly tuning: RecallTuning

    constructor(private db: Database, private index: MemoryIndex) {
        this.tuning = new RecallTuning(db)
        this.benchmark = new MemoryBenchmark(db, index)
        db.exec(`CREATE TABLE IF NOT EXISTS memory_project_daily (
            owner TEXT NOT NULL, day INTEGER NOT NULL, bucket TEXT NOT NULL, label TEXT NOT NULL,
            counts TEXT NOT NULL, report TEXT, notified INTEGER NOT NULL DEFAULT 0, attempted INTEGER,
            PRIMARY KEY(owner,day,bucket)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS memory_review_queue ON memory_project_daily(day) WHERE report IS NULL;
            CREATE INDEX IF NOT EXISTS memory_review_expiry ON memory_project_daily(day);
            CREATE UNIQUE INDEX IF NOT EXISTS memory_review_once ON memory_project_daily(owner,attempted) WHERE attempted IS NOT NULL;`)
    }

    // One fixed-width aggregate per active project/day. Bind JSON paths; no
    // statement variants by project or query. Caller shares the existing commit.
    record(owner: string, target: Target, now: number, values: ReviewCounts) {
        const keys = Object.keys(values) as (keyof ReviewCounts)[]
        if (!keys.length) return
        const updates = keys.map(() => '?,coalesce(json_extract(counts,?),0)+?').join(',')
        this.db.query(`INSERT INTO memory_project_daily(owner,day,bucket,label,counts) VALUES(?,?,?,?,?)
            ON CONFLICT(owner,day,bucket) DO UPDATE SET counts=json_set(counts,${updates})`)
            .run(owner, learningDay(now), target.bucket, target.label, JSON.stringify(values),
                ...keys.flatMap(k => ['$.' + k, '$.' + k, values[k] ?? 0]))
    }

    // Most owners use a handful of projects per day. Piggyback anonymous
    // counters on the already dirty memory_quality page in the same transaction.
    // Keep that page small; overflow goes to the normal per-project aggregate.
    retrieval(owner: string, target: Target, now: number, values: ReviewCounts) {
        const day = learningDay(now)
        const keys = Object.keys(values) as (keyof ReviewCounts)[]
        const prefix = '$.projects.' + target.bucket
        const updates = keys.map(() => '?,coalesce(json_extract(counts,?),0)+?').join(',')
        const row = this.db.query(`UPDATE memory_quality SET counts=json_set(counts,${updates})
            WHERE owner=? AND day=? AND length(counts)<2048`)
            .run(...keys.flatMap(k => [prefix + '.' + k, prefix + '.' + k, values[k] ?? 0]), owner, day)
        if (!row.changes) return this.record(owner, target, now, values)
        this.db.query(`INSERT OR IGNORE INTO memory_project_daily(owner,day,bucket,label,counts) VALUES(?,?,?,?,'{}')`)
            .run(owner, day, target.bucket, target.label)
    }

    unconfirmed(owner: string, bucket: string, at: number, count: number) {
        this.db.query(`UPDATE memory_project_daily SET counts=json_set(counts,'$.unconfirmed',
            coalesce(json_extract(counts,'$.unconfirmed'),0)+?) WHERE owner=? AND day=? AND bucket=? AND report IS NULL`)
            .run(count, owner, learningDay(at), bucket)
    }

    read(owner: string, now: number) {
        return this.db.query<{ report: string }, [string, number, number]>(`
            SELECT report FROM memory_project_daily WHERE owner=? AND day BETWEEN ? AND ? AND report IS NOT NULL
            ORDER BY day DESC, notified DESC, bucket LIMIT 64`).all(owner, learningDay(now) - 7, learningDay(now) - 1)
            .flatMap(({ report }) => (JSON.parse(report) as MemoryDailyReport | null) ?? [])
    }

    private sample(owner: string, bucket: string, now: number) {
        if (bucket === 'global') return []
        return this.index.read(owner, "bucket=? AND state='active' AND (expires IS NULL OR expires>?)", [bucket, now], 24)
            .filter(n => n.useful !== false && GrowthTextSchema.safeParse(n.text).success)
    }

    private check(owner: string, notes: StoredItem[], first: First, report: MemoryDailyReport, cases: BenchmarkCase[],
        suggestions?: Map<string, ReviewSuggestion>) {
        const tests = notes.slice(0, 8).map(item => ({ item, query: probe(item) }))
            .filter(t => GrowthTextSchema.safeParse(t.query).success)
        const evaluate = () => tests.map(({ item, query }) => first(owner, item, query))
        const baseline = evaluate()
        const passed = (ids: (string | undefined)[]) => ids.filter((id, i) => id === tests[i].item.id).length
        if (!suggestions) {
            report.tested = tests.length
            report.before = report.after = passed(baseline)
        } else if (report.tested !== tests.length || report.after !== passed(baseline)) return
        // Replay the exact controlled phrases locally. "irrelevant" only means
        // this particular note must not be returned, not that no answer exists.
        const matches = (item: StoredItem, query: string) => [
            first(owner, item, query) === item.id, first(owner, item, query, item.id) === item.id
        ]
        const replay = () => cases.map(({ item, phrase }) => matches(item, phrase))
        const initial = replay()
        const score = (results: boolean[][]) => {
            const count = (positive: boolean, mode: number) => cases.filter((c, i) => c.positive === positive && results[i][mode]).length
            return { auto: count(true, 0), search: count(true, 1), falseAuto: count(false, 0), falseSearch: count(false, 1) }
        }
        if (cases.length) {
            const positive = cases.filter(c => c.positive).length
            const before = score(initial)
            report.benchmark = { positive, negative: cases.length - positive, before, after: before, learned: false }
        }
        // Do not change the index under an active experiment or on a rollback day.
        if (report.tuning && (report.tuning.active !== 'default' || report.tuning.status === 'reverted')) return
        // Prefer missed phrases and rotate ties. A permanently unhelpful
        // candidate must not monopolize the single nightly trial.
        const candidates = cases.flatMap((c, i) => c.train && !initial[i].every(Boolean) &&
            !c.item.profile?.aliases?.includes(c.phrase) && (c.item.profile?.aliases?.length ?? 0) < 3 &&
            !c.item.text.toLowerCase().includes(c.phrase) ? [{ c, hits: initial[i].filter(Boolean).length }] : [])
        const choices = candidates.filter(t => !t.hits)
        const pool = choices.length ? choices : candidates
        const learned = !suggestions && pool.length ? pool[Date.parse(report.date) / dayMs % pool.length].c : undefined
        const target = learned || tests.find(({ item }, i) => baseline[i] !== item.id && (!suggestions || suggestions.has(item.id))
            && !item.irrelevant && enrich(item, suggestions?.get(item.id)))
        if (!target) return
        const item = target.item
        const previous = item.profile ?? describeMemory(item.text)
        const profile = learned ? MemoryProfileSchema.safeParse({ ...previous, aliases: [...previous.aliases ?? [], learned.phrase] }).data
            : enrich(item, suggestions?.get(item.id))
        if (!profile) return
        // Test the actual FTS + ranking path in a savepoint. Roll back FTS,
        // vectors and metadata together on a regression or no measurable gain.
        const rejected = new Error('no improvement')
        try {
            const subject = item.topic || item.text.slice(0, 8)
            const negatives = [subject + '的价格是多少', subject + '的有效期多久', profile.excludes,
                ...notes.slice(8, 11).map(n => probe(n))]
                .filter((q): q is string => !!q)
            const before = negatives.map(q => first(owner, item, q))
            const control = () => [...new Set(cases.map(c => c.topic.control))].flatMap(q => matches(item, q))
            const controls = control()
            const holdout = learned ? matches(item, learned.topic.probe) : []
            const result = this.db.transaction(() => {
                this.index.put(owner, { ...item, profile, revision: item.revision + 1 }, item)
                const ids = evaluate()
                if (tests.some((t, i) => baseline[i] === t.item.id && ids[i] !== t.item.id)
                    || negatives.some((q, i) => first(owner, item, q) !== before[i])) throw rejected
                // The training phrase never earns promotion. A separate
                // paraphrase has to improve, with no regression in either mode.
                if (learned) {
                    const next = matches(item, learned.topic.probe)
                    if (!next.some((hit, i) => hit && !holdout[i]) || holdout.some((hit, i) => hit && !next[i])) throw rejected
                } else if (passed(ids) <= report.after) throw rejected
                const after = replay()
                if (cases.some((c, i) => initial[i].some((hit, j) => hit === c.positive && after[i][j] !== hit))
                    || control().some((hit, i) => hit && !controls[i])) throw rejected
                return { passed: passed(ids), after: score(after) }
            })()
            report.after = result.passed
            if (report.benchmark) {
                report.benchmark.after = result.after
                report.benchmark.learned = !!learned
            }
            report.improved++
        } catch (error) {
            if (error !== rejected) throw error
        }
    }

    // One bounded project per scheduler minute, persistent claim. Catch up
    // while source counters are still retained (today + six previous days).
    claim(now: number, settings: (owner: string) => Settings, first: First, online: (namespace: string) => Set<string>): ReviewRun {
        const today = learningDay(now)
        if ((now + 8 * 3600_000) % dayMs < 3.5 * 3600_000) return {}
        return this.db.transaction((): ReviewRun => {
            const row = this.db.query<Row, [number, number]>(`SELECT owner,day,bucket,label,counts FROM memory_project_daily
                WHERE report IS NULL AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1`).get(today - 6, today - 1)
            if (!row) return {}
            const { owner, bucket, day } = row
            const state = settings(owner)
            if (!state.enabled || !state.searchEnabled) {
                this.db.query("UPDATE memory_project_daily SET report='null' WHERE owner=? AND day=? AND bucket=?").run(owner, day, bucket)
                return {}
            }
            const counts = JSON.parse(row.counts) as ReviewCounts
            const partial = this.db.query<{ value: string | null }, [string, string, number]>(
                'SELECT json_extract(counts, ?) value FROM memory_quality WHERE owner=? AND day=?'
            ).get('$.projects.' + bucket, owner, day)
            if (partial?.value) {
                const hot = JSON.parse(partial.value) as ReviewCounts
                for (const k of Object.keys(hot) as (keyof ReviewCounts)[]) counts[k] = (counts[k] ?? 0) + (hot[k] ?? 0)
            }
            const notes = row.label.startsWith('unresolved:') ? [] : this.sample(owner, bucket, now)
            const report: MemoryDailyReport = { date: new Date(day * dayMs).toISOString().slice(0, 10),
                project: row.label, counts, ...diagnose(counts), tested: 0, before: 0, after: 0, improved: 0,
                stale: notes.filter(n => !n.recalls && !n.quotes && now - (n.approvedAt ?? n.lastSeen) > 30 * dayMs).length,
                expiring: notes.filter(n => n.expiresAt && n.expiresAt <= now + 7 * dayMs).length }
            const cases = this.benchmark.sample(owner, bucket, day, now, 16)
            if (day === today - 1 && cases.length && bucket !== 'global' && (!state.retrieval || state.retrieval.backend === 'local')) {
                report.tuning = this.tuning.evaluate(owner, bucket, day, cases, first)
            }
            this.check(owner, notes, first, report, cases.slice(0, 8))
            const result: ReviewRun = {}
            const [namespace, , userId] = JSON.parse(owner) as [string, string, number]
            if (day === today - 1 && userId === 1 && report.alert && !this.db.query(
                'SELECT 1 FROM memory_project_daily WHERE owner=? AND day=? AND notified=1 LIMIT 1').get(owner, day)) {
                result.notify = namespace
            }
            const model = state.reviewModel
            if (model && (!report.tuning || (report.tuning.active === 'default' && report.tuning.status !== 'reverted'))
                && day === today - 1 && !report.improved && (report.advice !== 'normal' || report.after < report.tested)
                && !this.db.query('SELECT 1 FROM memory_project_daily WHERE owner=? AND attempted=?').get(owner, today)) {
                const machines = online(model.namespace)
                const safe = notes.slice(0, 8).filter(n => eligible(n, model.since) && machines.has(n.project.machineId))
                const machine = safe[0]?.project.machineId
                if (machine) {
                    report.model = 'attempted'
                    result.task = { owner, day, bucket, generation: model.generation, namespace, machine, counts,
                        notes: safe.filter(n => n.project.machineId === machine).slice(0, 4).map(({ id, revision, text }) => ({ id, revision, text })) }
                }
            }
            this.db.query(`UPDATE memory_project_daily SET report=?,notified=?,attempted=? WHERE owner=? AND day=? AND bucket=?`)
                .run(JSON.stringify(report), Number(!!result.notify), result.task ? today : null, owner, day, bucket)
            return result
        }).immediate()
    }

    finish(task: ReviewTask, now: number, first: First, assessment?: ReviewAdvice, suggestion?: ReviewSuggestion) {
        this.db.transaction(() => {
            const { owner, day, bucket } = task
            const row = this.db.query<{ report: string }, [string, number, string]>(
                'SELECT report FROM memory_project_daily WHERE owner=? AND day=? AND bucket=?').get(owner, day, bucket)
            if (!row?.report) return
            const report = JSON.parse(row.report) as MemoryDailyReport | null
            if (report?.model !== 'attempted') return
            report.model = assessment ? 'complete' : 'failed'
            report.assessment = assessment
            if (assessment && suggestion) {
                const notes = this.sample(owner, bucket, now)
                const prior = task.notes[suggestion.index]
                if (prior && task.notes.every(n => notes.some(i => i.id === n.id && i.revision === n.revision))) {
                    this.check(owner, notes, first, report, this.benchmark.sample(owner, bucket, day, now), new Map([[prior.id, suggestion]]))
                }
            }
            this.db.query('UPDATE memory_project_daily SET report=? WHERE owner=? AND day=? AND bucket=?')
                .run(JSON.stringify(report), owner, day, bucket)
        }).immediate()
    }

    clear(owner: string) {
        this.tuning.clear(owner)
        this.benchmark.clear(owner)
        this.db.query('DELETE FROM memory_project_daily WHERE owner=?').run(owner)
    }

    purge(now: number) {
        this.tuning.purge(learningDay(now))
        this.benchmark.purge(now)
        this.db.query(`DELETE FROM memory_project_daily WHERE (owner,day,bucket) IN
            (SELECT owner,day,bucket FROM memory_project_daily WHERE day<? LIMIT 128)`).run(learningDay(now) - 7)
    }
}
