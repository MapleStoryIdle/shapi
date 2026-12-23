import type { Database } from 'bun:sqlite'
import { memoryRules, transientMemory, type MemoryNight } from '@hapi/protocol/schemas'
import { MemoryIndex, type StoredItem } from './memoryIndex'
import { probe } from './memoryQuality'
import { learningDay } from './predictionLearning'

const limits = memoryRules.night
const day = 86_400_000
const archiveLimit = 24
// Old search-off rows are dormant until the owner makes an independent choice.
const enabled = `json_extract(body,'$.enabled')=1 AND coalesce(json_extract(body,'$.nightPaused'),0)=0 AND
    (json_extract(body,'$.independentControls')=1 OR coalesce(json_extract(body,'$.searchEnabled'),1)=1)`
const last = "coalesce(json_extract(body,'$.night.day'),-1)"
const learned = "state='active' AND json_extract(body,'$.learned')=1"
type Rank = (owner: string, item: StoredItem, query: string, activeTarget?: string) => string | undefined

// Also visit idle projects. Keep the scheduler tick an indexed lookup, not a
// scan of every workspace. The report doubles as a durable once-per-day claim.
export class MemoryNightStore {
    constructor(private db: Database, private index: MemoryIndex) {
        db.exec(`CREATE INDEX IF NOT EXISTS memory_night_due_v3 ON project_growth(${last}) WHERE ${enabled};
            DROP INDEX IF EXISTS memory_night_due_v2;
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

            const pending = this.index.read(owner, "state='pending'", [], 160)
            for (const item of pending) {
                // Only stale observed notes are archived here.
                if (item.source === 'mcp' || item.source === 'manual' || learningDay(item.lastSeen) >= today) continue
                report.reviewed++
                if (transientMemory(item.text) || now - (item.queuedAt ?? item.lastSeen) >= 7 * day) {
                    if (report.discarded < archiveLimit) {
                        archive(item)
                        report.discarded++
                    }
                    continue
                }
            }
            if (report.retired || report.discarded) this.index.trimQueue(owner, 'ignored')
            this.db.query(`UPDATE project_growth SET body=json_set(body,'$.night',json(?),'$.automatic',json(?))
                WHERE owner=?`).run(JSON.stringify(report), JSON.stringify(recent.slice(0, 56)), owner)
            return owner
        }).immediate()
    }
}
