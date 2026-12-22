import type { EvidenceType, FailureType, Improvement } from '@hapi/protocol/schemas'
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { learningDomains, ruleLifetime, type LearningDomain, type LearningReport, type LearningStats,
    type Recommendation } from '@hapi/protocol/schemas'
import { ClosingIntentSchema } from '@hapi/protocol/schemas'
import type { PredictionLearningStore } from './predictionLearning'
import { learningDay } from './predictionLearning'
import { LearningEventSchema, type LearningEvent } from '@hapi/protocol/schemas'

type Vote = Pick<Recommendation, 'domain' | 'slot' | 'choice'> & { id: string; at: number; positive: boolean; proof?: EvidenceType; failure?: FailureType }
type Sample = { reason?: FailureType | null; slot: string; choice: string; day: number; ok: number; n: number }
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const key = (slot: string, choice: string) => slot + ':' + choice
const cap = 64

// Pure, bounded counterfactual replay. A candidate can only change ranking
// among previously observed choices. No model, plugin, command or writable store.
function propose(domain: LearningDomain, rows: Sample[], yesterday: number,
    previous: Recommendation[], winners: Map<string, Sample>, tied: Set<string>) {
    const groups = new Map<string, { slot: string; choice: string; reason: FailureType; n: number; days: Set<number> }>()
    for (const r of rows) {
        if (r.day >= yesterday || r.n === r.ok || !r.reason) continue
        const id = JSON.stringify([r.slot, r.choice, r.reason])
        const g = groups.get(id) ?? { slot: r.slot, choice: r.choice, reason: r.reason, n: 0, days: new Set<number>() }
        g.n += r.n - r.ok
        g.days.add(r.day)
        groups.set(id, g)
    }
    const proposals = new Map<string, Improvement>()
    for (const g of [...groups.values()].sort((a, b) => b.n - a.n)) {
        if (g.n < 3 || g.days.size < 2 || proposals.has(g.slot) || proposals.size >= 4) continue
        const past = previous.find(r => r.domain === domain && r.slot === g.slot)
        const best = !tied.has(g.slot) ? winners.get(g.slot)?.choice : undefined
        if (best && past?.choice === best && best !== g.choice) continue
        const alternative = best && best !== g.choice ? best : undefined
        const suppress = past?.choice === g.choice
        const test = rows.filter(r => r.day === yesterday && r.slot === g.slot)
        const old = test.find(r => r.choice === g.choice)
        const next = test.find(r => r.choice === alternative)
        const baseline = old ? 2 * old.ok - old.n : 0
        const trial = next ? 2 * next.ok - next.n : 0
        const supported = old && (!alternative || next)
        const pass = supported && baseline < 0 && trial > baseline && (!next || next.ok === next.n)
        proposals.set(g.slot, { domain, category: g.reason, days: g.days.size, failures: g.n,
            proposal: alternative ? 'preferAlternative' : suppress ? 'suppress' : 'diagnose',
            state: !supported || (!alternative && !suppress) ? 'insufficient' : pass ? 'applied' : 'blocked',
            baseline, trial, sample: (old?.n ?? 0) + (next?.n ?? 0) })
    }
    return proposals
}

// Compare recommendations on a disjoint day. This measures agreement with
// observed outcomes, NOT counterfactual execution success or an A/B test.
function replay(domain: LearningDomain, rows: Sample[], yesterday: number, previous: Recommendation[]) {
    const stats: LearningStats = { domain, positive: 0, negative: 0, tested: 0, passed: 0,
        before: 0, after: 0, promoted: 0, rolledBack: 0, retired: 0, active: 0 }
    const rules = new Map(previous.filter(r => r.domain === domain).map(r => [r.slot, r]))
    const train = new Map<string, Sample>()
    const test: Sample[] = []
    for (const row of rows) {
        if (row.day === yesterday) {
            test.push(row)
            stats.positive += row.ok
            stats.negative += row.n - row.ok
            continue
        }
        const id = key(row.slot, row.choice)
        const sum = train.get(id)
        if (!sum) train.set(id, { ...row })
        else { sum.n += row.n; sum.ok += row.ok }
    }
    for (const [slot, rule] of rules) {
        const row = test.find(t => t.slot === slot && t.choice === rule.choice)
        if (row && row.ok !== row.n) {
            stats.rolledBack++
            rules.delete(slot) // revert to the product default, never run an alternative
        } else if (row) {
            rules.set(slot, { ...rule, last: yesterday })
        } else if (yesterday - rule.last >= ruleLifetime) {
            stats.retired++
            rules.delete(slot)
        }
    }
    // Select on training data alone. A tie is not evidence. Never learn
    // from displaying a recommendation or from replaying the benchmark.
    const winners = new Map<string, Sample>()
    const tied = new Set<string>()
    for (const sample of train.values()) {
        if (sample.ok < 2 || sample.ok / sample.n < 0.75) continue
        const best = winners.get(sample.slot)
        const score = (s: Sample) => 2 * s.ok - s.n
        if (!best || score(sample) > score(best)) {
            winners.set(sample.slot, sample)
            tied.delete(sample.slot)
        } else if (score(sample) === score(best)) tied.add(sample.slot)
    }
    const proposals = propose(domain, rows, yesterday, previous, winners, tied)
    for (const [slot, candidate] of winners) {
        const proposal = proposals.get(slot)
        if (proposal && (proposal.proposal !== 'preferAlternative' || proposal.state !== 'applied')) continue
        const incumbent = rules.get(slot)
        if (tied.has(slot) || incumbent?.choice === candidate.choice || (!incumbent && rules.size >= 16)) continue
        const check = test.find(t => t.slot === slot && t.choice === candidate.choice)
        if (!check) continue
        stats.tested++
        if (check.ok !== check.n || test.some(t => t.slot === slot && t.choice !== check.choice && t.ok >= check.ok)) continue
        if (incumbent) stats.retired++
        stats.passed++
        stats.promoted++
        rules.set(slot, { domain, slot, choice: check.choice, last: yesterday })
    }
    for (const row of test) {
        if (previous.some(r => r.domain === domain && r.slot === row.slot && r.choice === row.choice)) stats.before += row.ok
        if (rules.get(row.slot)?.choice === row.choice) stats.after += row.ok
    }
    stats.active = rules.size
    for (const [slot, proposal] of proposals) {
        if (proposal.state !== 'applied') continue
        const applied = proposal.proposal === 'suppress' ? !rules.has(slot) :
            rules.get(slot)?.choice === winners.get(slot)?.choice
        if (!applied) proposal.state = 'blocked'
    }
    return { stats, rules: [...rules.values()], proposals: [...proposals.values()] }
}

export class EvolutionStore {
    predictions?: PredictionLearningStore

    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS growth_votes (
            owner TEXT NOT NULL, domain TEXT NOT NULL, id TEXT NOT NULL, day INTEGER NOT NULL,
            slot TEXT NOT NULL, choice TEXT NOT NULL, ok INTEGER NOT NULL,
            PRIMARY KEY(owner,domain,id)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS growth_vote_day ON growth_votes(owner,domain,day)`)
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(growth_votes)').all()
        if (!columns.some(c => c.name === 'proof')) db.exec("ALTER TABLE growth_votes ADD COLUMN proof TEXT NOT NULL DEFAULT 'observed'")
        if (!columns.some(c => c.name === 'reason')) db.exec("ALTER TABLE growth_votes ADD COLUMN reason TEXT")
    }

    /** Single ingestion seam for browser, task, tool and automation signals. */
    recordEvent(owner: string, input: unknown, now: number, since: number, rules: Recommendation[] = []) {
        const event = LearningEventSchema.safeParse(input)
        if (!event.success) return false
        const value: LearningEvent = event.data
        return this.record(owner, {
            id: value.id, at: value.at, positive: value.positive, domain: value.domain,
            slot: value.slot, choice: value.choice, proof: value.evidence, failure: value.failure
        }, now, since, rules)
    }

    record(owner: string, vote: Vote, now: number, since: number, rules: Recommendation[] = []) {
        if (vote.at <= since || vote.at > now + 30_000 || vote.at < now - 86_400_000) return false
        const day = learningDay(Math.min(now, vote.at))
        const id = hash(vote.id)
        const reason = vote.positive ? null : vote.failure ?? (vote.domain === 'task' ? 'check' :
            vote.domain === 'automation' || vote.domain === 'tool' ? 'runtime' : 'rejected')
        // A Runner receipt outranks a self-report for the same ticket, in either order.
        const recorded = this.db.query(`INSERT INTO growth_votes (owner,domain,id,day,slot,choice,ok,proof,reason)
            SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM growth_votes
            WHERE owner=? AND domain=? AND day=?) < ? OR (?='verified' AND EXISTS
              (SELECT 1 FROM growth_votes WHERE owner=? AND domain=? AND id=? AND proof!='verified'))
            ON CONFLICT(owner,domain,id) DO UPDATE SET proof=excluded.proof,reason=excluded.reason,
                choice=excluded.choice,slot=excluded.slot,ok=excluded.ok
            WHERE excluded.proof='verified' AND proof!='verified' AND day=excluded.day`)
            .run(owner, vote.domain, id, day, vote.slot, vote.choice, Number(vote.positive),
                vote.proof ?? 'observed', reason, owner, vote.domain, day, cap, vote.proof ?? 'observed', owner,
                vote.domain, id).changes > 0
        if (recorded || vote.positive || vote.proof === 'reported') return recorded

        // Beyond the sample budget, retain one veto per active rule or
        // sampled positive. At most 16 incumbents + 64 candidates per domain;
        // duplicates and unrelated failures cannot grow the overflow.
        const active = rules.some(r => r.domain === vote.domain && r.slot === vote.slot && r.choice === vote.choice)
        return this.db.query(`INSERT OR IGNORE INTO growth_votes (owner,domain,id,day,slot,choice,ok,proof,reason)
            SELECT ?,?,?,?,?,?,0,?,? FROM (
                SELECT count(*) total,coalesce(sum(ok),0) passes FROM growth_votes
                WHERE owner=? AND domain=? AND day=? AND slot=? AND choice=? AND proof!='reported'
            ) WHERE (? OR passes>0) AND total=passes`)
            .run(owner, vote.domain, id, day, vote.slot, vote.choice, vote.proof ?? 'observed', reason,
                owner, vote.domain, day, vote.slot, vote.choice, Number(active)).changes > 0
    }

    evaluate(owner: string, today: number, previous: Recommendation[] = []): LearningReport {
        const evidence = { verified: 0, reported: 0 }
        const improvements: Improvement[] = []
        const report: LearningReport = { stats: [], rules: [], evidence, improvements }
        for (const domain of learningDomains) {
            this.db.query('DELETE FROM growth_votes WHERE owner=? AND domain=? AND day<?').run(owner, domain, today - 7)
            const rows = this.db.query<Sample, [string, string, number, number]>(`SELECT slot,choice,day,sum(ok) AS ok,count(*) AS n,
                CASE WHEN count(distinct reason)=1 THEN max(reason) ELSE 'runtime' END AS reason
                FROM growth_votes WHERE proof!='reported' AND (domain!='task' OR proof='verified')
                AND owner=? AND domain=? AND day>=? AND day<?
                GROUP BY slot,choice,day ORDER BY day,slot,choice`).all(owner, domain, today - 7, today)
            if (domain === 'habit' && this.predictions) {
                // Reuse the 7-day intent buckets instead of recording each message twice.
                const [namespace, workspaceId, userId] = JSON.parse(owner) as [string, string, number]
                const entries = this.predictions.rollup(namespace, { workspaceId, userId }, today)
                for (const [id, project] of Object.entries(entries)) {
                    for (const bucket of project.days) {
                        if (bucket.day >= today || bucket.day < today - 7) continue
                        for (const [choice, n] of Object.entries(bucket.counts)) {
                            const kind = ClosingIntentSchema.safeParse(choice).success ? 'closing' : 'habit'
                            if (n) rows.push({ slot: id + ':' + kind, choice, day: bucket.day, ok: n, n })
                        }
                    }
                }
            }
            const result = replay(domain, rows, today - 1, previous)
            for (const r of this.db.query<{ proof: 'verified' | 'reported'; n: number }, [string, string, number]>(
                "SELECT proof,count(*) AS n FROM growth_votes WHERE owner=? AND domain=? AND day=? AND proof IN ('verified','reported') GROUP BY proof"
            ).all(owner, domain, today - 1)) evidence[r.proof] += r.n
            improvements.push(...result.proposals)
            report.stats.push(result.stats)
            report.rules.push(...result.rules)
        }
        return report
    }

    clear(owner: string) {
        this.db.query('DELETE FROM growth_votes WHERE owner=?').run(owner)
    }
}
