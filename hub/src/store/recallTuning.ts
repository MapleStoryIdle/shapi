import type { Database } from 'bun:sqlite'
import type { RecallPreset, RecallTrial } from '@hapi/protocol/schemas'
import type { BenchmarkCase } from './memoryBenchmark'
import type { StoredItem } from './memoryIndex'

export type LocalRank = (owner: string, item: StoredItem, query: string, activeTarget?: string, preset?: RecallPreset) => string | undefined
type Results = { hits: number; wrong: number; good: boolean[] }
type Policy = { preset: RecallPreset; expires: number }

// No prompt generation, execution, writes to the live index, or external embeddings.
// Compare both auto Top1 and search Top3 for the exact labelled note, not "any hit".
function run(owner: string, cases: BenchmarkCase[], rank: LocalRank, preset: RecallPreset): Results {
    let hits = 0
    let wrong = 0
    const good: boolean[] = []
    for (const { item, phrase, positive } of cases) {
        for (const target of [undefined, item.id]) {
            const hit = rank(owner, item, phrase, target, preset) === item.id
            if (hit && positive) hits++
            if (hit && !positive) wrong++
            good.push(positive === hit)
        }
    }
    return { hits, wrong, good }
}
const regression = (a: Results, b: Results) => a.good.some((ok, i) => ok && !b.good[i])
const gain = (a: Results, b: Results) => regression(a, b) ? -1 : (a.wrong - b.wrong) * 32 + b.hits - a.hits
const metrics = ({ hits, wrong }: Results) => ({ hits, wrong })
const balanced = (rows: BenchmarkCase[]) => rows.some(c => c.positive) && rows.some(c => !c.positive)

export class RecallTuning {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS growth_recall_policies (
            owner TEXT NOT NULL, bucket TEXT NOT NULL, preset TEXT NOT NULL, expires INTEGER NOT NULL,
            PRIMARY KEY(owner,bucket)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS growth_recall_expiry ON growth_recall_policies(expires)`)
    }

    get(owner: string, bucket: string, today: number): RecallPreset {
        const row = this.db.query<Policy, [string, string]>(
            'SELECT preset,expires FROM growth_recall_policies WHERE owner=? AND bucket=?').get(owner, bucket)
        return row && row.expires > today ? row.preset : 'default'
    }

    evaluate(owner: string, bucket: string, day: number, cases: BenchmarkCase[], rank: LocalRank): RecallTrial {
        const from = this.get(owner, bucket, day + 1)
        // No phrase in both sets, including the same phrase with a different label.
        const seen = new Set(cases.filter(c => c.firstDay < day).map(c => c.phrase))
        const train = cases.filter(c => c.lastDay < day).slice(0, 8)
        const holdout = cases.filter(c => !seen.has(c.phrase) && c.firstDay === day).slice(0, 8)
        const positive = holdout.filter(c => c.positive).length
        const report: RecallTrial = { from, candidate: from, active: from, status: 'insufficient',
            train: train.length, positive, negative: holdout.length - positive,
            baseline: { hits: 0, wrong: 0 }, trial: { hits: 0, wrong: 0 } }
        if (from !== 'default') {
            // An already active setting is monitored on ALL fresh labels, including repeated questions.
            const fresh = cases.filter(c => c.lastDay === day).slice(0, 8)
            const current = run(owner, fresh, rank, from)
            const original = run(owner, fresh, rank, 'default')
            report.positive = fresh.filter(c => c.positive).length
            report.negative = fresh.length - report.positive
            report.baseline = metrics(original)
            report.trial = metrics(current)
            report.status = fresh.length ? 'unchanged' : 'insufficient'
            if (regression(original, current)) {
                this.db.query('DELETE FROM growth_recall_policies WHERE owner=? AND bucket=?').run(owner, bucket)
                report.active = 'default'
                report.status = 'reverted'
            }
            return report
        }
        if (train.length < 4 || !balanced(train) || !balanced(holdout)) return report
        const base = run(owner, train, rank, 'default')
        let best = 0
        for (const candidate of ['strict', 'review'] as const) {
            const delta = gain(base, run(owner, train, rank, candidate))
            if (delta > best) {
                best = delta
                report.candidate = candidate
            }
        }
        report.status = 'unchanged'
        if (!best) return report
        // Only the single frozen winner sees the independent holdout.
        const before = run(owner, holdout, rank, 'default')
        const after = run(owner, holdout, rank, report.candidate)
        report.baseline = metrics(before)
        report.trial = metrics(after)
        report.status = 'rejected'
        if (gain(before, after) <= 0) return report
        this.db.query('INSERT OR REPLACE INTO growth_recall_policies(owner,bucket,preset,expires) VALUES (?,?,?,?)')
            .run(owner, bucket, report.candidate, day + 8)
        report.active = report.candidate
        report.status = 'promoted'
        return report
    }

    clear(owner: string) {
        this.db.query('DELETE FROM growth_recall_policies WHERE owner=?').run(owner)
    }

    purge(today: number) {
        this.db.query(`DELETE FROM growth_recall_policies WHERE (owner,bucket) IN
            (SELECT owner,bucket FROM growth_recall_policies WHERE expires<=? LIMIT 64)`).run(today)
    }
}
