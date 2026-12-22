import { EvolutionStore } from './evolution'
import type { Database } from 'bun:sqlite'
import { memoryRules, GrowthTextSchema, transientMemory, type MemoryNight } from '@hapi/protocol/schemas'
import { memoryQueryTerms } from '@hapi/protocol/memoryRank'
import { relatedRule, reusableResult } from './memoryDiscovery'
import { MemoryIndex, type StoredItem } from './memoryIndex'
import { memoryContextOf } from './memoryScope'
import { probe } from './memoryQuality'
import { learningDay } from './predictionLearning'

const limits = memoryRules.night
const day = 86_400_000
const archiveLimit = 24
// Old search-off rows are dormant until the owner makes an independent choice.
const enabled = `json_extract(body,'$.enabled')=1 AND
    (json_extract(body,'$.independentControls')=1 OR coalesce(json_extract(body,'$.searchEnabled'),1)=1)`
const last = "coalesce(json_extract(body,'$.night.day'),-1)"
const learned = "state='active' AND json_extract(body,'$.learned')=1"
type Rank = (owner: string, item: StoredItem, query: string, activeTarget?: string) => string | undefined

// Also visit idle projects. Keep the scheduler tick an indexed lookup, not a
// scan of every workspace. The report doubles as a durable once-per-day claim.
export class MemoryNightStore {
    constructor(private db: Database, private index: MemoryIndex, private evolution: EvolutionStore) {
        db.exec(`CREATE INDEX IF NOT EXISTS memory_night_due_v2 ON project_growth(${last}) WHERE ${enabled};
            DROP INDEX IF EXISTS memory_night_due;
            CREATE INDEX IF NOT EXISTS memory_learned ON memory_notes(owner,seq) WHERE ${learned}`)
    }

    run(now: number, rank: Rank) {
        if ((now + 8 * 3600_000) % day < 3.5 * 3600_000) return
        const today = learningDay(now)
        const next = this.db.query<{ owner: string }, [number]>(`SELECT owner FROM project_growth WHERE ${enabled}
            AND ${last} < ? ORDER BY ${last} LIMIT 1`).get(today)
        if (!next) return
        const { owner } = next
        return this.db.transaction(() => {
            const report: MemoryNight = { day: today, reviewed: 0, accepted: 0, discarded: 0, retired: 0,
                tested: 0, autoHits: 0, searchHits: 0, candidateAdded: 0, candidatePromoted: 0, candidateRetired: 0 }
            const row = this.db.query<{ body: string }, [string, number]>(`SELECT body FROM project_growth
                WHERE owner=? AND ${enabled} AND ${last}<?`).get(owner, today)
            if (!row) return
            const state = JSON.parse(row.body) as { night?: MemoryNight; automatic?: { id: string; at: number }[]; since: number }
            report.evolution = this.evolution.evaluate(owner, today, state.night?.evolution?.rules)
            const recent = (state.automatic ?? []).filter(a => learningDay(a.at) >= today - 6)
            const archive = (item: StoredItem) => {
                this.index.put(owner, { ...item, state: 'ignored', queuedAt: now, revision: item.revision + 1,
                    learned: undefined, evidence: undefined }, item)
            }
            // Only the system's own rolling notes can be retired. A view, a
            // search hit or a similar model reply is not a vote for retention.
            const active = this.index.read(owner, `state='active' AND (json_extract(body,'$.learned')=1 OR json_extract(body,'$.candidate')=1)`, [], 512)
            const retained: StoredItem[] = []
            for (const item of active) {
                if (item.candidate) {
                    const noUse = (item.offered ?? 0) > 0 && !(item.adopted ?? 0) &&
                        now - (item.lastOfferedAt ?? item.approvedAt ?? item.lastSeen) >= limits.candidateIdleDays * day
                    const retire = item.useful === false || (item.irrelevant ?? 0) >= limits.candidateMaxIrrelevant ||
                        !!(item.expiresAt && item.expiresAt <= now) || noUse
                    if (retire && report.retired < archiveLimit) {
                        archive(item)
                        report.candidateRetired = (report.candidateRetired ?? 0) + 1
                        report.retired++
                    }
                    continue
                }
                if (item.source === 'manual' || item.source === 'mcp' || item.lifetime !== 'rolling' ||
                    item.corrections || item.useful === true || item.quotes) continue
                if (item.useful === false || (item.rejectedDays ?? 0) >= limits.rejectedDays ||
                    now - (item.lastAdoptedAt ?? item.approvedAt ?? item.lastSeen) >= limits.idleDays * day) {
                    if (report.retired < archiveLimit) {
                        archive(item)
                        report.retired++
                    }
                } else retained.push(item)
            }
            // Rotate a bounded daily sample; test the real local index without
            // recording a real delivery or generating feedback for ourselves.
            const trials = Array.from({ length: Math.min(retained.length, limits.trialLimit) }, (_, i) => {
                const item = retained[(today * limits.trialLimit + i) % retained.length]
                const query = probe(item)
                return { item, query, auto: rank(owner, item, query) === item.id, search: rank(owner, item, query, item.id) === item.id }
            })
            report.tested = trials.length
            report.autoHits = trials.filter(t => t.auto).length
            report.searchHits = trials.filter(t => t.search).length

            let attempts = 0
            const pending = this.index.read(owner, "state='pending'", [], 160)
            for (const item of pending) {
                // MCP submissions, manual notes, undone and edited records
                // cannot be promoted by the inferred-evidence path.
                if (item.source === 'mcp' || item.source === 'manual' || learningDay(item.lastSeen) >= today) continue
                report.reviewed++
                if (transientMemory(item.text) || now - (item.queuedAt ?? item.lastSeen) >= 7 * day) {
                    if (report.discarded < archiveLimit) {
                        archive(item)
                        report.discarded++
                    }
                    continue
                }
                const proof = item.evidence
                if (item.revision !== 1 || !proof || proof.at <= state.since ||
                    !reusableResult({ ...item, at: item.lastSeen, event: '' }) || !GrowthTextSchema.safeParse(item.text).success ||
                    attempts >= limits.attempts || recent.filter(a => learningDay(a.at) === today).length >= limits.maxAccepted) continue
                attempts++
                const proposed: StoredItem = { ...item, scope: 'project', binding: proof.binding,
                    learned: !!proof.repeated, candidate: !proof.repeated, state: 'active', revision: item.revision + 1,
                    lifetime: 'rolling', approvedAt: now,
                    expiresAt: now + (proof.repeated ? limits.lifetimeDays : limits.candidateLifetimeDays) * day,
                    queuedAt: undefined, evidence: undefined }
                const others = this.index.scoped(owner, item.project, memoryContextOf(proposed), now,
                    { terms: memoryQueryTerms(item.text), limit: 48 })
                if (this.index.conflict(owner, proposed) || this.index.similar(owner, proposed, now) ||
                    others.some(n => relatedRule(item.text, n.text)) || !this.index.canAddRolling(owner, proposed)) continue
                if (!proof.repeated) {
                    // A single safe success becomes a quarantined candidate.
                    // It is available only to explicit review/search and never
                    // to automatic injection until a real use signal arrives.
                    this.index.put(owner, proposed, item)
                    report.candidateAdded = (report.candidateAdded ?? 0) + 1
                    continue
                }
                const query = probe(proposed)
                if (rank(owner, proposed, query)) continue
                const control = item.text.slice(0, 8) + '的价格是多少'
                const previous = rank(owner, proposed, control)
                const reject = new Error('unverified memory')
                try {
                    this.db.transaction(() => {
                        this.index.put(owner, proposed, item)
                        if (rank(owner, proposed, query, proposed.id) !== item.id || rank(owner, proposed, control) !== previous ||
                            trials.some(t => (t.auto && rank(owner, t.item, t.query) !== t.item.id) ||
                                (t.search && rank(owner, t.item, t.query, t.item.id) !== t.item.id))) throw reject
                    })()
                    report.accepted++
                    recent.unshift({ id: item.id, at: now })
                } catch (error) {
                    if (error !== reject) throw error
                }
            }
            if (report.retired || report.discarded) this.index.trimQueue(owner, 'ignored')
            this.db.query(`UPDATE project_growth SET body=json_set(body,'$.night',json(?),'$.automatic',json(?))
                WHERE owner=?`).run(JSON.stringify(report), JSON.stringify(recent.slice(0, 56)), owner)
            return owner
        }).immediate()
    }
}
