import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { z } from 'zod'
import { memoryRules } from '@hapi/protocol/schemas'
import type { GrowthProject, GrowthView, MemoryBackend, MemoryContext, MemoryEmbeddingRequest } from '@hapi/protocol/schemas'
import type { MemoryIndex } from './memoryIndex'

export type Embed = (input: MemoryEmbeddingRequest) => Promise<unknown>
type Status = NonNullable<GrowthView['retrieval']>['status']

// Internal providers only. The Hub, not the engine, owns approval, scope,
// lifetime, conflict resolution, injection, feedback and canonical writes.
export type RecallRequest = {
    owner: string
    project: GrowthProject
    context: MemoryContext
    backend: Exclude<MemoryBackend, 'local'>
    text: string
    embed?: Embed
    readOnly?: boolean
    current: () => boolean
    signal: AbortSignal
}

export type MemoryMatches = {
    scores: Map<string, number>
    status: Status
    embedding?: 'gguf' | 'compatible'
    source?: 'external' | 'qdrant' | 'cosine'
    revisions?: Map<string, number>
}

export interface MemoryProvider {
    search(request: RecallRequest): Promise<MemoryMatches>
}

// Narrow port for in-process engines. No workspace identifiers, paths, pending
// notes, DB handles or stable IDs. Positions are valid for this call only.
// Engines must not persist or forward input. Scores must be cosine-compatible.
export interface MemoryEngine {
    search(input: { query: string; documents: readonly string[]; signal: AbortSignal }): Promise<unknown>
}

const results = z.array(z.strictObject({
    position: z.number().int().nonnegative(),
    score: z.number().finite().min(-1).max(1)
})).max(32)

class ScopedMemoryProvider implements MemoryProvider {
    constructor(private index: MemoryIndex, private engine: MemoryEngine) {}

    async search({ owner, project, context, text, current, signal }: RecallRequest): Promise<MemoryMatches> {
        const scores = new Map<string, number>()
        const notes = this.index.scoped(owner, project, context, Date.now(), { limit: memoryRules.localDepth })
        if (!notes.length || signal.aborted || !current()) return { scores, status: 'idle' }
        const raw = await this.engine.search({ query: text, documents: notes.map(n => n.text), signal })
        if (signal.aborted || !current()) return { scores, status: 'idle' }
        if (!Array.isArray(raw) || raw.length > 32) throw Error('Invalid memory response')
        const hits = results.parse(raw).sort((a, b) => b.score - a.score)
        const revisions = new Map<string, number>()
        for (const hit of hits) {
            const note = notes[hit.position]
            if (!note || scores.has(note.id)) throw Error('Invalid memory reference')
            scores.set(note.id, hit.score)
            revisions.set(note.id, note.revision)
        }
        // Bind all votes to their exact revisions, including edits between
        // promise resolution and the final scoped read by GrowthStore.
        return { scores, status: 'ready', revisions, source: 'external' }
    }
}

type Request = Omit<RecallRequest, 'signal'> & { signal?: AbortSignal }

export class MemoryGateway {
    private readonly busy = new Set<string>()
    private readonly states = new Map<string, { status: Status; until: number }>()
    private readonly optional?: MemoryProvider

    constructor(private builtin: MemoryProvider, index: MemoryIndex, engine?: MemoryEngine) {
        if (engine) this.optional = new ScopedMemoryProvider(index, engine)
    }

    get hasEngine() { return !!this.optional }

    reset(owner: string) {
        this.states.delete(owner)
    }

    status(owner: string): Status {
        return this.states.get(owner)?.status ?? 'idle'
    }

    async search(request: Request): Promise<MemoryMatches> {
        const { owner, backend, signal: outer, current } = request
        const provider = backend === 'qdrant' ? this.builtin : this.optional ?? this.builtin
        const fallback: MemoryMatches = { scores: new Map(), status: 'fallback' }
        // A slow settings comparison must not occupy the live lookup slot.
        const slot = request.readOnly ? 'check:' + owner : owner
        if (outer?.aborted || (provider === this.builtin && !request.embed) ||
            this.busy.has(slot) || (request.readOnly && this.busy.has(owner)) ||
            this.busy.size >= AGENT_REQUEST_LIMIT || (this.states.get(owner)?.until ?? 0) > Date.now()) {
            return fallback
        }
        this.busy.add(slot)
        const timeout = AbortSignal.timeout(outer && !request.readOnly ? 350 : 1800)
        const signal = outer ? AbortSignal.any([outer, timeout]) : timeout
        const interrupted = Promise.withResolvers<never>()
        const cancel = () => interrupted.reject(Error('Memory search interrupted'))
        signal.addEventListener('abort', cancel, { once: true })
        try {
            const task = provider.search({ ...request, signal })
            const matches = await Promise.race([task, interrupted.promise])
            if (signal.aborted) throw Error('Memory search interrupted')
            if (!request.readOnly && current()) this.states.set(owner, { status: matches.status, until: 0 })
            return matches
        } catch {
            if (!request.readOnly && !outer?.aborted && current()) this.states.set(owner, { status: 'fallback', until: Date.now() + 30_000 })
            return fallback
        } finally {
            signal.removeEventListener('abort', cancel)
            this.busy.delete(slot)
        }
    }
}
