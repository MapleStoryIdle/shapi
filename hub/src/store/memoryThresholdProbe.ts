import { memoryThresholdPresets, type MemoryCheck, type MemoryRules, type MemoryThresholdCandidate,
    type MemoryThresholdRun, type MemoryThresholdTest } from '@hapi/protocol/schemas'
import type { MemoryMatches } from './memoryProvider'
import { meetsSemanticLead } from './adaptiveMemory'

type Note = { id: string; text: string; revision: number; candidate?: boolean }
type Decision = MemoryThresholdCandidate['decision']

// Allocated only by an owner-initiated comparison. Nothing here is a
// feedback ticket, audit record, live cache entry or input to ranking.
export class MemoryThresholdProbe {
    readonly check: MemoryCheck = { method: 'skipped', items: [] }
    reviewOnly = false
    private readonly rows = new Map<string, MemoryThresholdCandidate>()
    readonly revisions = new Map<string, number>()
    private margin?: number
    private single?: boolean

    constructor(readonly channel: MemoryThresholdTest['channel'], readonly thresholds: MemoryThresholdTest['thresholds'],
        readonly batch: { matches?: MemoryMatches; pending?: Promise<MemoryMatches> }) {}

    candidate(item: Note, confidence?: number, threshold?: number) {
        let row = this.rows.get(item.id)
        if (!row) {
            row = { text: item.text, decision: 'other' }
            this.rows.set(item.id, row)
            this.revisions.set(item.id, item.revision)
        }
        if (confidence !== undefined) {
            row.confidence = confidence
            row.threshold = threshold
        }
        return row
    }

    semantic(scores: ReadonlyMap<string, number>, notes: ReadonlyMap<string, Note>, rules: MemoryRules, missing?: number) {
        const entries = scores.entries()
        const top = entries.next().value
        if (!top || !notes.has(top[0]) || missing !== undefined) return
        const second = entries.next().value
        this.single = !second
        this.margin = top[1] - (second?.[1] ?? 0.5)
        const gate = this.channel === 'auto' ? rules.auto : rules.search
        for (const [id, score] of scores) {
            const note = notes.get(id)
            if (!note || note.candidate) continue
            const row = this.candidate(note)
            row.similarity = score
            if (score < gate.score) row.decision = 'score'
            else if (id === top[0] && !meetsSemanticLead(this.margin, gate.margin)) row.decision = 'margin'
        }
    }

    reject(id: string, reason: Decision) {
        const row = this.rows.get(id)
        if (row && (row.decision === 'other' || reason === 'risk' || reason === 'evidence')) row.decision = reason
    }

    finish(): MemoryThresholdRun {
        const { method, reason, items } = this.check
        const selected = new Map<string, MemoryThresholdCandidate>()
        for (const item of items) {
            selected.set(item.id, { ...this.rows.get(item.id), text: item.text, decision: this.reviewOnly ? 'lead' : 'returned' })
        }
        for (const [id, row] of this.rows) {
            if (selected.size >= 5) break
            if (!selected.has(id)) selected.set(id, row)
        }
        // Revalidate only the owner-visible rows, never the whole recall pool.
        for (const id of this.revisions.keys()) if (!selected.has(id)) this.revisions.delete(id)
        return { thresholds: this.thresholds ?? memoryThresholdPresets.balanced, method, reason,
            margin: this.margin, single: this.single, candidates: [...selected.values()] }
    }
}
