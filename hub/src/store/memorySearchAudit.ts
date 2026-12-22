import type { GrowthProject, MemoryAuditRequest, MemoryContext, MemoryMissReason, MemoryRequest,
    MemorySearchAudit, MemorySearchSample, MemoryStage } from '@hapi/protocol/schemas'
import { digest, type MemoryIndex } from './memoryIndex'

type Entry = {
    token?: string
    sample: MemorySearchSample
    stages: Map<string, MemoryStage>
    offered: string[]
}
type Window = { until: number; salt: string; entries: Entry[] }
export type SearchPath = {
    local?: string[]
    semantic?: string[]
    ranked?: string[]
    cached?: boolean
    lead?: boolean
}
// In-process diagnostics only; never included in an audit sample or RPC.
export type MemoryRecallDiagnostic = SearchPath & { admitted?: string[]; rejected?: string[] }
const order: MemoryStage[] = ['ignored', 'expired', 'filtered', 'pending', 'reviewable', 'active',
    'candidate', 'ranked', 'returned', 'skipped', 'irrelevant', 'used']

function mark(entry: Entry, fingerprint: string, stage: MemoryStage) {
    const previous = entry.stages.get(fingerprint)
    if (!previous || order.indexOf(stage) > order.indexOf(previous)) entry.stages.set(fingerprint, stage)
}

// Deliberately off by default. Keep only per-window comparisons, never an
// archive of prompts, texts, paths, stable IDs or embeddings. No background scan.
export class MemorySearchAudits {
    private readonly windows = new Map<string, Window>()

    clear(owner: string) {
        this.windows.delete(owner)
    }

    purge(now: number) {
        for (const [owner, window] of this.windows) if (window.until <= now) this.clear(owner)
    }

    request(owner: string, input: MemoryAuditRequest, now: number): MemorySearchAudit | undefined {
        this.purge(now)
        if (input.action === 'clear') this.clear(owner)
        if (input.action === 'start' && !this.windows.has(owner)) {
            if (this.windows.size >= 8) return
            this.windows.set(owner, { salt: crypto.randomUUID(), until: now + 30 * 60_000, entries: [] })
        }
        const window = this.windows.get(owner)
        if (!window) return { until: 0, samples: [] }
        const group = input.action === 'read' && input.query ? digest(window.salt, input.query).slice(0, 16) : undefined
        const target = input.action === 'read' && input.expected ? digest(window.salt, input.expected) : undefined
        return { until: window.until, samples: window.entries.filter(e => !group || e.sample.group === group)
            .map(({ sample, stages }) => ({ ...sample, expected: target
                ? stages.get(target) ?? (sample.partial ? 'unknown' : 'absent') : undefined })) }
    }

    begin(owner: string, now: number) {
        const window = this.windows.get(owner)
        if (!window || window.until <= now) return
        return { window, path: {} as SearchPath }
    }

    record(owner: string, observation: { window: Window; path: SearchPath }, index: MemoryIndex, project: GrowthProject,
        context: MemoryContext, now: number, query: string, hits: { text: string }[], reason?: MemoryMissReason, ticket?: string) {
        const { window, path } = observation
        if (this.windows.get(owner) !== window || window.until <= now) return
        const local = new Set(path.local)
        const semantic = new Set(path.semantic)
        const ranked = new Set(path.ranked)
        const sample: MemorySearchSample = { at: now, group: digest(window.salt, query.trim()).slice(0, 16),
            pool: 0, pending: 0, reviewable: 0, partial: false, lead: !!path.lead, cached: !!path.cached,
            local: local.size, semantic: semantic.size, ranked: ranked.size, returned: hits.length, reason }
        const entry: Entry = { sample, stages: new Map(), token: ticket && digest(window.salt, ticket),
            offered: hits.map(h => digest(window.salt, h.text)) }
        // Capture the decision-time inventory (before topic overrides), not the
        // library as it happens to look when a human labels the query later.
        const inventory = index.inventory(owner, project, context, now, undefined, (item, state) => {
            const stage = state !== 'active' ? state : item.candidate ? 'candidate' : ranked.has(item.id) ? 'ranked'
                : local.has(item.id) || semantic.has(item.id) ? 'candidate' : 'active'
            mark(entry, digest(window.salt, item.text), stage)
        })
        sample.partial = inventory.truncated
        sample.pool = inventory.active
        for (const level of Object.values(inventory.levels)) {
            sample.pending += level.pending
            sample.reviewable += level.reviewable
        }
        for (const key of entry.offered) mark(entry, key, 'returned')
        window.entries.unshift(entry)
        if (window.entries.length > 64) window.entries.pop()
    }

    feedback(owner: string, request: Extract<MemoryRequest['request'], { action: 'feedback' }>, now: number) {
        const window = this.windows.get(owner)
        if (!window || now >= window.until) return
        const token = digest(window.salt, request.ticket)
        const entry = window.entries.find(e => e.token === token)
        if (!entry) return
        request.decisions.forEach((value, i) => mark(entry, entry.offered[i], value))
        entry.sample.used = request.decisions.filter(v => v === 'used').length
        entry.sample.irrelevant = request.decisions.filter(v => v === 'irrelevant').length
        entry.sample.resolution = request.resolution
    }
}
