import {
    MemoryFabricSearchRequestSchema,
    MemoryFabricSearchResponseSchema,
    MemoryProviderDescriptorSchema,
    type MemoryFabricSearchRequest,
    type MemoryFabricSearchResponse,
    type MemoryFabricDecision,
    type MemoryProviderDescriptor,
    type MemoryProviderHit,
    type MemoryProviderSearchResult,
    type MemoryFabricTrace,
    type MemoryReference,
    type MemoryRecord,
    type MemorySource
} from '@hapi/protocol/schemas'
import { memoryRules } from '@hapi/protocol/schemas'
import { memoryKeywords } from './memoryKeywords'
import { digest, type MemoryIndex, type StoredItem } from './memoryIndex'
import { memoryEvidence, memoryRelationScore, mismatchedAttribute, rankMemories, supportsInjection } from '@hapi/protocol/memoryRank'
import { blocksAutomaticMemory } from './memoryRisk'
import { judgeAnswer } from './memoryAnswer'
import { customSearchGate, semanticWinner, topicOnly } from './adaptiveMemory'
import type { MemoryThresholdProbe } from './memoryThresholdProbe'
import type { Embed } from './memoryProvider'
import type { MemoryVectors } from './memoryVectors'
import type { GrowthProject, MemoryContext } from '@hapi/protocol/schemas'

export type FabricProviderRequest = MemoryFabricSearchRequest & {
    signal: AbortSignal; embed?: Embed; readOnly?: boolean; batch?: MemoryThresholdProbe['batch']
}

/** Adapter contract. Providers never receive an unscoped database handle. */
export interface FabricProvider {
    descriptor(): MemoryProviderDescriptor
    search(request: FabricProviderRequest): Promise<MemoryProviderSearchResult>
    fetch?(owner: string, reference: MemoryReference): Promise<MemoryRecord | null>
    /** Optional bounded bulk fetch. Providers without it use a bounded fallback. */
    fetchMany?(owner: string, references: readonly MemoryReference[]): Promise<(MemoryRecord | null)[]>
    ingest?(record: MemoryRecord): Promise<MemoryReference>
    revise?(owner: string, reference: MemoryReference, record: MemoryRecord): Promise<MemoryReference | null>
    revoke?(owner: string, reference: MemoryReference): Promise<boolean>
    feedback?(owner: string, reference: MemoryReference, action: 'confirmed' | 'used' | 'irrelevant' | 'corrected'): Promise<boolean>
}

export type OpenVikingTransport = (request: { machineId: string; query: string; limit: number; signal: AbortSignal }) =>
    Promise<{ uri: string; score?: number; abstract?: string }[]>
export type ExternalMemorySearch = (request: FabricProviderRequest) => Promise<MemoryProviderSearchResult>

function stableExternalUuid(provider: string, reference: string) {
    // MemoryReference is deliberately UUID-shaped across all providers. A
    // stable digest keeps citations/replays addressable without storing the
    // remote URI as an authorization key or generating a new id per search.
    const hex = digest('memory-fabric-external', provider, reference).slice(0, 32).split('')
    hex[12] = '5'
    hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
    const value = hex.join('')
    return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

/** Adapter around the already-validated local/Qdrant vector service. */
export class VectorMemoryProvider implements FabricProvider {
    private readonly meta: MemoryProviderDescriptor
    constructor(private readonly vectors: MemoryVectors, enabled = vectors.available) {
        this.meta = MemoryProviderDescriptorSchema.parse({ id: 'vector', kind: 'qdrant', authoritative: false, enabled,
            capabilities: ['search', 'citations', 'versions'] })
    }
    descriptor() { return this.meta }
    async search(request: FabricProviderRequest): Promise<MemoryProviderSearchResult> {
        const started = performance.now()
        if (!this.meta.enabled || !request.embed) return { provider: this.meta, hits: [], elapsedMs: 0, degraded: true }
        const pending = request.batch?.pending ?? this.vectors.search({ owner: request.owner, backend: 'qdrant', project: request.project,
            context: request.context, text: request.query, embed: request.embed, current: () => !request.signal.aborted, signal: request.signal,
            readOnly: request.readOnly })
        if (request.batch) request.batch.pending = pending
        const matches = await pending
        if (request.batch) request.batch.matches = matches
        const hits: MemoryProviderHit[] = [...matches.scores].map(([memoryId, score]) => ({
            reference: { memoryId, revision: matches.revisions?.get(memoryId) ?? 1, provider: this.meta.id },
            revision: matches.revisions?.get(memoryId) ?? 1, score, semanticScore: score,
            source: { provider: this.meta.id, kind: this.meta.kind, type: 'derived' }
        }))
        return { provider: this.meta, hits, elapsedMs: performance.now() - started, degraded: matches.status === 'fallback' }
    }
}

/** Injection-only OpenViking adapter. It never discovers credentials or opens
 * a socket itself; the authenticated Runner/Sync transport is supplied by the caller. */
export class OpenVikingMemoryProvider implements FabricProvider {
    private readonly meta: MemoryProviderDescriptor
    constructor(private readonly transport?: OpenVikingTransport, enabled = !!transport) {
        this.meta = MemoryProviderDescriptorSchema.parse({ id: 'openviking', kind: 'openviking', authoritative: false, enabled,
            capabilities: ['search', 'citations'] })
    }
    descriptor() { return this.meta }
    async search(request: FabricProviderRequest): Promise<MemoryProviderSearchResult> {
        if (!this.meta.enabled || !this.transport) return { provider: this.meta, hits: [], elapsedMs: 0, degraded: true }
        const started = performance.now()
        const rows = await this.transport({ machineId: request.project.machineId, query: request.query, limit: Math.min(8, request.limit), signal: request.signal })
        return { provider: this.meta, elapsedMs: performance.now() - started, degraded: false, hits: rows.map(row => ({
            reference: { memoryId: stableExternalUuid(this.meta.id, row.uri), revision: 1, provider: this.meta.id }, revision: 1,
            score: row.score ?? 0, semanticScore: row.score, source: { provider: this.meta.id, kind: this.meta.kind, type: 'external_mcp', reference: row.uri }, excerpt: row.abstract
        })) }
    }
}

/** External MCP adapter; the MCP client owns auth, transport and retries. */
export class ExternalMcpMemoryProvider implements FabricProvider {
    private readonly meta: MemoryProviderDescriptor
    constructor(private readonly callback?: ExternalMemorySearch, enabled = !!callback) {
        this.meta = MemoryProviderDescriptorSchema.parse({ id: 'external_mcp', kind: 'external_mcp', authoritative: false, enabled,
            capabilities: ['search', 'citations'] })
    }
    descriptor() { return this.meta }
    async search(request: FabricProviderRequest) {
        if (!this.meta.enabled || !this.callback) return { provider: this.meta, hits: [], elapsedMs: 0, degraded: true }
        const result = await this.callback(request)
        return { ...result, provider: this.meta }
    }
}

function source(item: StoredItem, provider: MemoryProviderDescriptor): MemorySource {
    const type = item.source === 'mcp' ? 'external_mcp' : item.source === 'managed' ? 'derived'
        : item.source === 'native' ? 'conversation' : 'manual'
    return { provider: provider.id, kind: provider.kind, type, reference: item.id }
}

function record(owner: string, item: StoredItem, provider: MemoryProviderDescriptor): MemoryRecord {
    return {
        memoryId: item.id, owner, project: item.project, scope: item.scope ?? 'project', binding: item.binding,
        ...(item.sessionId && item.scope === 'session' ? { sessionId: item.sessionId } : {}),
        content: item.text, profile: item.profile, source: source(item, provider), revision: item.revision,
        status: item.state === 'active' ? 'active' : item.state === 'ignored' ? 'rejected' : 'pending',
        quality: { confidence: item.useful === false ? 0 : item.quotes ? Math.min(1, .5 + item.quotes * .1) : .5,
            confirmations: item.approvedAt ? 1 : 0, helpful: item.adopted ?? 0, harmful: item.irrelevant ?? 0 },
        citations: [{ memoryId: item.id, revision: item.revision, provider: provider.id, reference: item.id }],
        createdAt: item.approvedAt ?? item.lastSeen, updatedAt: item.lastSeen,
        ...(item.state === 'ignored' ? { revokedAt: item.lastSeen } : {})
    }
}

function visibleInScope(value: MemoryRecord, request: MemoryFabricSearchRequest) {
    if (value.scope === 'global') return true
    if (value.scope === 'session') return value.sessionId === (request.context as MemoryContext).sessionId &&
        value.project.machineId === request.project.machineId
    if (value.scope === 'project' || value.scope === 'repository') {
        return value.project.machineId === request.project.machineId &&
            (value.scope === 'repository' || value.project.path === request.project.path)
    }
    if (value.scope === 'directory') {
        if (value.project.machineId !== request.project.machineId || !value.binding) return false
        const path = request.context.path
        return path === value.binding || path.startsWith(value.binding.replace(/[\\/]$/, '') + '/')
    }
    return false
}

/** The built-in authoritative provider: scope-filtered SQLite rows + FTS5. */
export class BuiltinMemoryProvider implements FabricProvider {
    private readonly meta: MemoryProviderDescriptor = MemoryProviderDescriptorSchema.parse({
        id: 'builtin', kind: 'builtin', authoritative: true, enabled: true,
        capabilities: ['search', 'fetch', 'batch_fetch', 'ingest', 'revise', 'revoke', 'feedback', 'citations', 'versions']
    })

    constructor(private readonly index: MemoryIndex) {}

    descriptor() { return this.meta }

    async search(request: FabricProviderRequest): Promise<MemoryProviderSearchResult> {
        const started = performance.now()
        if (request.signal.aborted) return { provider: this.meta, hits: [], elapsedMs: 0, degraded: true }
        const keywords = memoryKeywords(request.query, request.mode === 'automatic_injection' ? 'auto' : 'review', true)
        const items = this.index.scoped(request.owner, request.project, request.context, Date.now(), {
            ...keywords.fts, bm25: true, limit: Math.min(32, request.limit * 8)
        })
        const hits: MemoryProviderHit[] = items.map((item, position) => {
            const ref = { memoryId: item.id, revision: item.revision, provider: this.meta.id }
            const lexicalScore = 1 / (position + 1)
            return { reference: ref, revision: item.revision, score: lexicalScore,
                lexicalScore, source: source(item, this.meta), excerpt: item.text }
        })
        return { provider: this.meta, hits, elapsedMs: performance.now() - started, degraded: !this.index.fts }
    }

    async fetch(owner: string, reference: MemoryReference) {
        if (reference.provider !== this.meta.id) return null
        const item = this.index.find(owner, reference.memoryId)
        if (!item || item.revision !== reference.revision || item.state !== 'active') return null
        return record(owner, item, this.meta)
    }

    async fetchMany(owner: string, references: readonly MemoryReference[]) {
        const refs = references.filter(reference => reference.provider === this.meta.id)
        const items = this.index.findMany(owner, refs.map(reference => reference.memoryId))
        const byId = new Map(items.map(item => [item.id, item] as const))
        return refs.map(reference => {
            const item = byId.get(reference.memoryId)
            return item && item.revision === reference.revision && item.state === 'active'
                ? record(owner, item, this.meta) : null
        })
    }

    async revoke(owner: string, reference: MemoryReference) {
        const item = this.index.find(owner, reference.memoryId)
        if (!item || item.revision !== reference.revision) return false
        this.index.put(owner, { ...item, state: 'ignored', revision: item.revision + 1, queuedAt: Date.now() })
        return true
    }

    async ingest(value: MemoryRecord): Promise<MemoryReference> {
        const item: StoredItem = {
            id: value.memoryId, revision: value.revision, project: value.project, scope: value.scope,
            binding: value.binding ?? (value.scope === 'session' ? value.sessionId : value.project.path),
            sessionId: value.sessionId ?? '',
            // Conversation/derived material must not become durable active
            // memory without a positive confirmation. It remains reviewable.
            state: value.status === 'active' && (value.source.type !== 'conversation' && value.source.type !== 'derived' ||
                value.quality.confirmations > 0) ? 'active' : 'pending',
            source: value.source.type === 'external_mcp' ? 'mcp' : value.source.type === 'conversation' ? 'native' : 'manual',
            kind: value.profile?.category === 'preference' ? 'preference' : 'lesson', text: value.content, profile: value.profile,
            seen: 1, quotes: value.quality.confirmations, lastSeen: value.updatedAt,
            approvedAt: value.status === 'active' ? value.updatedAt : undefined,
            fingerprint: digest('fabric', value.owner, value.memoryId, value.revision),
            ...(value.status === 'revoked' ? { queuedAt: value.updatedAt } : {})
        }
        this.index.put(value.owner, item)
        return { memoryId: value.memoryId, revision: value.revision, provider: this.meta.id }
    }

    async revise(owner: string, reference: MemoryReference, value: MemoryRecord) {
        const current = this.index.find(owner, reference.memoryId)
        if (!current || current.revision !== reference.revision || value.owner !== owner) return null
        return this.ingest(value)
    }

    async feedback(owner: string, reference: MemoryReference, action: 'confirmed' | 'used' | 'irrelevant' | 'corrected') {
        const current = this.index.find(owner, reference.memoryId)
        if (!current || current.revision !== reference.revision) return false
        const next: StoredItem = { ...current, quotes: current.quotes + (action === 'confirmed' || action === 'used' ? 1 : 0),
            adopted: (current.adopted ?? 0) + (action === 'used' ? 1 : 0),
            irrelevant: (current.irrelevant ?? 0) + (action === 'irrelevant' ? 1 : 0),
            corrections: (current.corrections ?? 0) + (action === 'corrected' ? 1 : 0),
            useful: action === 'irrelevant' ? false : action === 'used' || action === 'confirmed' ? true : current.useful }
        this.index.put(owner, next)
        return true
    }
}

/**
 * Provider fan-out and score normalization. It deliberately does not write
 * raw queries or content and never allows a provider to widen the scope.
 */
export class MemoryFabric {
    private readonly providers = new Map<string, FabricProvider>()
    private readonly circuit = new Map<string, { failures: number; openUntil: number }>()

    constructor(providers: FabricProvider[] = []) {
        for (const provider of providers) this.register(provider)
    }

    register(provider: FabricProvider) {
        const descriptor = MemoryProviderDescriptorSchema.parse(provider.descriptor())
        this.providers.set(descriptor.id, provider)
    }

    descriptors() { return [...this.providers.values()].map(provider => provider.descriptor()) }

    get(id: string) { return this.providers.get(id) }

    private authoritative() {
        return [...this.providers.values()].find(provider => provider.descriptor().authoritative)
    }

    private selectProviders(request: MemoryFabricSearchRequest, embed?: Embed) {
        const explicit = request.providers?.length
        const review = request.review ?? true
        return (explicit ? request.providers! : [...this.providers.keys()])
            .map(id => this.providers.get(id))
            .filter((provider): provider is FabricProvider => {
                if (!provider || !provider.descriptor().enabled) return false
                if (explicit) return true
                const descriptor = provider.descriptor()
                if (descriptor.authoritative || descriptor.kind === 'builtin' || descriptor.kind === 'sqlite_fts') return true
                // Semantic/vector backends need an embedding function. Remote
                // MCP/OpenViking are review-only by default so automatic
                // injection cannot fan out into unrelated external context.
                if (descriptor.kind === 'qdrant' || descriptor.kind === 'pgvector') return !!embed
                return request.mode === 'explicit_search' && review
            })
    }

    private circuitOpen(id: string, now = Date.now()) {
        const state = this.circuit.get(id)
        return !!state && state.openUntil > now
    }

    private markProviderSuccess(id: string) {
        this.circuit.delete(id)
    }

    private markProviderFailure(id: string) {
        const current = this.circuit.get(id) ?? { failures: 0, openUntil: 0 }
        const failures = current.failures + 1
        this.circuit.set(id, { failures, openUntil: failures >= 3 ? Date.now() + 30_000 : 0 })
    }

    private async fetchBatch(provider: FabricProvider, owner: string, references: readonly MemoryReference[]) {
        if (!references.length) return [] as (MemoryRecord | null)[]
        if (provider.fetchMany) return provider.fetchMany(owner, references)
        if (!provider.fetch) return references.map(() => null)
        return Promise.all(references.map(reference => provider.fetch!(owner, reference)))
    }

    async search(input: MemoryFabricSearchRequest, outer?: AbortSignal, embed?: Embed,
        { rules, readOnly, probe }: { rules: typeof memoryRules; readOnly?: boolean; probe?: MemoryThresholdProbe } = { rules: memoryRules }
    ): Promise<MemoryFabricSearchResponse> {
        const request = MemoryFabricSearchRequestSchema.parse(input)
        const started = performance.now()
        const selected = this.selectProviders(request, embed)
        const results: MemoryProviderSearchResult[] = []
        const errors: { provider: string; reason: string }[] = []
        const providerStatus: { provider: MemoryProviderDescriptor; status: 'ready' | 'failed' | 'skipped'; elapsedMs?: number; reason?: string }[] = []
        const trace: MemoryFabricTrace[] = [{ stage: 'routing', candidates: selected.length,
            reason: selected.length ? selected.map(provider => provider.descriptor().id).join(',') : 'no_provider' }]
        let degraded = selected.length === 0
        const tasks = selected.map(async provider => {
            const descriptor = provider.descriptor()
            if (this.circuitOpen(descriptor.id)) {
                degraded = true
                providerStatus.push({ provider: descriptor, status: 'skipped', reason: 'circuit_open' })
                trace.push({ stage: 'provider', provider: descriptor.id, candidates: 0, reason: 'circuit_open' })
                return
            }
            const timeout = AbortSignal.timeout(readOnly ? 1800 : request.mode === 'automatic_injection' ? 350 : 800)
            const signal = outer ? AbortSignal.any([outer, timeout]) : timeout
            try {
                const result = await provider.search({ ...request, signal, embed, readOnly,
                    batch: descriptor.id === 'vector' ? probe?.batch : undefined })
                results.push(result)
                if (!readOnly) this.markProviderSuccess(descriptor.id)
                providerStatus.push({ provider: descriptor, status: 'ready', elapsedMs: result.elapsedMs })
                trace.push({ stage: 'provider', provider: descriptor.id, candidates: result.hits.length,
                    elapsedMs: result.elapsedMs, ...(result.degraded ? { reason: 'provider_degraded' } : {}) })
                degraded ||= result.degraded
            } catch {
                degraded = true
                if (!readOnly) this.markProviderFailure(descriptor.id)
                errors.push({ provider: descriptor.id, reason: 'provider_unavailable' })
                providerStatus.push({ provider: descriptor, status: 'failed', reason: 'provider_unavailable' })
                trace.push({ stage: 'provider', provider: descriptor.id, candidates: 0, reason: 'provider_unavailable' })
            }
        })
        await Promise.all(tasks)
        const merged = new Map<string, MemoryProviderHit>()
        const ranks = new Map<string, number>()
        const agreements = new Map<string, number>()
        const auto = request.mode === 'automatic_injection'
        // Automatic semantic votes need the same score and lead in both
        // pipelines, even when the owner never edited the default preset.
        const gateVectors = auto || customSearchGate(rules)
        const vectorScores = new Map<string, number>()
        const vectorNotes = new Map<string, { id: string; text: string; revision: number }>()
        for (const result of results) {
            if (result.provider.id !== 'vector' || (!gateVectors && !probe)) continue
            for (const hit of result.hits) if (hit.semanticScore !== undefined) vectorScores.set(hit.reference.memoryId, hit.semanticScore)
        }
        const winner = gateVectors && semanticWinner(vectorScores, auto, rules)
        const excluded = probe && gateVectors ? new Map<string, MemoryProviderHit>() : undefined
        for (const result of results) for (const hit of result.hits) {
            if (hit.reference.provider !== result.provider.id || hit.source.provider !== result.provider.id) {
                errors.push({ provider: result.provider.id, reason: 'invalid_provider_reference' })
                degraded = true
                continue
            }
            const key = hit.reference.memoryId + ':' + hit.reference.revision
            // A blocked vector cannot boost the same note's lexical vote.
            if (gateVectors && result.provider.id === 'vector' && (!winner || winner.id !== hit.reference.memoryId)) {
                excluded?.set(key, hit)
                continue
            }
            const previous = merged.get(key)
            const rank = result.hits.indexOf(hit)
            ranks.set(key, (ranks.get(key) ?? 0) + 1 / (60 + rank + 1))
            agreements.set(key, (agreements.get(key) ?? 0) + 1)
            if (!previous) merged.set(key, { ...hit })
            else merged.set(key, { ...previous, score: Math.max(previous.score, hit.score),
                lexicalScore: Math.max(previous.lexicalScore ?? 0, hit.lexicalScore ?? 0),
                semanticScore: Math.max(previous.semanticScore ?? 0, hit.semanticScore ?? 0) })
        }
        // Provider scores have different calibrations. Reciprocal rank is the
        // shared signal; raw score only breaks ties within the same shortlist.
        const fusion = new Map<string, number>()
        for (const [key, hit] of merged) fusion.set(key, ranks.get(key)! * 60 + hit.score * .15)
        const maxFusion = Math.max(1, ...fusion.values())
        const candidates = [...merged.entries()].sort((a, b) => fusion.get(b[0])! - fusion.get(a[0])!)
            .map(([key, hit]) => ({ ...hit, score: Math.min(1, fusion.get(key)! / maxFusion) }))
        trace.push({ stage: 'fusion', candidates: candidates.length, reason: results.length > 1 ? 'rrf' : 'single_provider' })
        // Diagnostics still need canonical text and scope checks for misses.
        excluded?.forEach((hit, key) => { if (!merged.has(key)) candidates.push(hit) })
        const decisions: MemoryFabricDecision[] = []
        const accepted: MemoryProviderHit[] = []
        const canonical = this.authoritative()
        const keywords = memoryKeywords(request.query, request.mode === 'automatic_injection' ? 'auto' : 'review', true)

        const referenceKey = (reference: MemoryReference) => `${reference.provider}:${reference.memoryId}:${reference.revision}`
        const sourceRecords = new Map<string, MemoryRecord | null>()
        const sourceGroups = new Map<FabricProvider, MemoryReference[]>()
        for (const hit of candidates) {
            const provider = this.providers.get(hit.reference.provider)
            if (!provider) continue
            const refs = sourceGroups.get(provider) ?? []
            refs.push(hit.reference)
            sourceGroups.set(provider, refs)
        }
        await Promise.all([...sourceGroups].map(async ([provider, refs]) => {
            const rows = await this.fetchBatch(provider, request.owner, refs)
            refs.forEach((reference, index) => sourceRecords.set(referenceKey(reference), rows[index] ?? null))
        }))

        const canonicalRecords = new Map<string, MemoryRecord | null>()
        if (canonical?.fetch) {
            const refs = candidates.filter(hit => hit.reference.provider !== canonical.descriptor().id)
                .map(hit => ({ ...hit.reference, provider: canonical.descriptor().id }))
            const unique = [...new Map(refs.map(reference => [referenceKey(reference), reference] as const)).values()]
            const rows = await this.fetchBatch(canonical, request.owner, unique)
            unique.forEach((reference, index) => canonicalRecords.set(referenceKey(reference), rows[index] ?? null))
        }
        trace.push({ stage: 'canonical_fetch', candidates: candidates.length,
            accepted: [...sourceRecords.values()].filter(record => !!record).length + [...canonicalRecords.values()].filter(record => !!record).length })
        for (const hit of candidates) {
            const sourceProvider = this.providers.get(hit.reference.provider)
            const sourceRecord = sourceRecords.get(referenceKey(hit.reference)) ?? null
            const canonicalReference = canonical ? { ...hit.reference, provider: canonical.descriptor().id } : hit.reference
            const registered = canonical && sourceProvider !== canonical && canonical.fetch
                ? canonicalRecords.get(referenceKey(canonicalReference)) ?? null : sourceRecord
            const record = registered && (!sourceRecord || sourceRecord.revision === registered.revision) ? registered : null
            // Non-authoritative providers may suggest IDs, but cannot bypass
            // the canonical revision/scope check.
            if (!record || record.owner !== request.owner || record.status !== 'active' ||
                !visibleInScope(record, request)) continue
            if (request.mode === 'automatic_injection' && blocksAutomaticMemory(request.query, record.content)) continue
            const preview = { id: record.memoryId, revision: record.revision, state: 'active' as const,
                scope: record.scope, text: record.content, lastSeen: record.updatedAt, approvedAt: record.createdAt,
                profile: record.profile, seen: 1, quotes: record.quality.confirmations, useful: true }
            if (probe && vectorScores.has(preview.id)) vectorNotes.set(preview.id, preview)
            if (excluded && !merged.has(record.memoryId + ':' + record.revision)) continue
            const row = rankMemories([preview], request.query, undefined, undefined, undefined, undefined, rules.confidence)[0]
            probe?.candidate(preview, row?.confidence, row?.threshold)
            if (row && row.confidence < row.threshold) probe?.reject(preview.id, 'confidence')
            const bundle = memoryEvidence(request.query, record.content, !keywords.action || keywords.action(record.content))
            const lexicalSupported = judgeAnswer(request.query, keywords, {
                id: record.memoryId, revision: record.revision, state: 'active', project: record.project,
                source: 'manual', sessionId: record.sessionId ?? '', kind: record.profile?.category === 'preference' ? 'preference' : 'lesson', scope: record.scope,
                text: record.content, lastSeen: record.updatedAt, approvedAt: record.createdAt,
                profile: record.profile, seen: 1, quotes: record.quality.confirmations, useful: true
            }, { kind: 'lexical', matched: keywords.match(record.content), consensus: false, allowLead: false }) === 'supported'
            const directCompatible = !!row?.direct && !!bundle.facet && bundle.facet !== 'time'
            const facetCompatibleLexical = bundle.answerable && bundle.valueEvidence && bundle.subjectEvidence &&
                (bundle.facet ? (bundle.objectEvidence || directCompatible) : (!bundle.objectTerms.length || bundle.objectEvidence || (!!row?.direct && bundle.subjectEvidence)))
            const structuredSupported = !!row?.relevant && !!row?.confident && bundle.answerable &&
                (bundle.facet ? (bundle.objectEvidence || directCompatible) : (!bundle.objectTerms.length || bundle.objectEvidence || (!!row?.direct && bundle.subjectEvidence))) &&
                bundle.valueEvidence && bundle.subjectEvidence
            const relation = memoryRelationScore(request.query, record.content)
            const baseEvidence = !mismatchedAttribute(request.query, record.content) &&
                supportsInjection(request.query, record.content) && (!topicOnly(request.query, record.content) || relation >= 0.75) &&
                (!keywords.action || keywords.action(record.content))
            const hardEvidence = baseEvidence && (lexicalSupported && facetCompatibleLexical || structuredSupported)
            const relevance = row?.relevant && hardEvidence ? Math.min(1, row.score) : 0
            const answerability = row?.confident && hardEvidence ? row.confidence : 0
            const confidence = Math.min(1, .5 * relevance + .5 * answerability)
            // Retrieval score only orders candidates. It is never an answer
            // gate: a normalized RRF score can be 1 even for an unrelated
            // candidate. Both modes require structured evidence from the
            // canonical record; automatic injection additionally requires the
            // calibrated confidence gate.
            const evidence = !!row?.relevant && !!row?.confident && hardEvidence
            const review = request.review ?? true
            const hybridEvidence = request.mode === 'explicit_search' && review && (agreements.get(hit.reference.memoryId + ':' + hit.reference.revision) ?? 0) >= 2 &&
                hit.lexicalScore !== undefined && hit.semanticScore !== undefined
            // External explicit search may return a bounded, cited review lead
            // after canonical validation. It is never eligible for automatic
            // injection and callers can distinguish it in the decision reason.
            const providerLead = request.mode === 'explicit_search' && review && hit.reference.provider !== 'builtin'
            const acceptedByMode = evidence || hybridEvidence || providerLead
            if (decisions.length < request.limit) decisions.push({ reference: hit.reference, relevance, answerability, confidence,
                accepted: acceptedByMode, reasons: acceptedByMode ? (providerLead && !evidence && !hybridEvidence
                    ? ['scope', 'review_lead'] : ['scope', 'answerable']) : ['insufficient_evidence'] })
            if (acceptedByMode && accepted.length < request.limit) accepted.push(hit)
        }
        probe?.semantic(vectorScores, vectorNotes, rules)
        trace.push({ stage: 'evidence', candidates: decisions.length, accepted: decisions.filter(decision => decision.accepted).length })
        trace.push({ stage: 'delivery', candidates: accepted.length, accepted: accepted.length,
            elapsedMs: performance.now() - started })
        return MemoryFabricSearchResponseSchema.parse({ hits: accepted, providers: results, decisions, errors, providerStatus, trace,
            elapsedMs: performance.now() - started, degraded })
    }

    /** Exposes canonical records only after the provider rechecks owner+revision. */
    async fetch(owner: string, reference: MemoryReference) {
        const direct = await this.providers.get(reference.provider)?.fetch?.(owner, reference)
        if (direct) return direct
        const canonical = this.authoritative()
        return canonical?.fetch?.(owner, { ...reference, provider: canonical.descriptor().id }) ?? null
    }

    async ingest(record: MemoryRecord) {
        const provider = this.authoritative()
        if (!provider?.ingest) throw Error('Memory Fabric has no writable authoritative provider')
        return provider.ingest(record)
    }

    async revise(owner: string, reference: MemoryReference, record: MemoryRecord) {
        if (record.owner !== owner || record.memoryId !== reference.memoryId || record.revision <= reference.revision) return null
        const provider = this.authoritative()
        return provider?.revise?.(owner, { ...reference, provider: provider.descriptor().id }, record) ?? null
    }

    async revoke(owner: string, reference: MemoryReference) {
        const provider = this.authoritative()
        if (!provider?.revoke) return false
        return provider.revoke(owner, { ...reference, provider: provider.descriptor().id })
    }

    async feedback(owner: string, reference: MemoryReference, action: 'confirmed' | 'used' | 'irrelevant' | 'corrected') {
        const provider = this.authoritative()
        if (!provider?.feedback) return false
        return provider.feedback(owner, { ...reference, provider: provider.descriptor().id }, action)
    }
}

