// Offline, single principal + project. No Hub connection or persistent database.
// Only the scorer sees human labels; retrieval receives the historical snapshot.
import { Database } from 'bun:sqlite'
import { z } from 'zod'
import { isMemoryAcknowledgement, needsLiveData, normalized } from '@hapi/protocol/memoryRank'
import { GrowthTextSchema, MemoryBudgetSchema, MemoryOperationSchema, MemoryProfileSchema } from '@hapi/protocol/schemas'
import type { MemoryReranker } from './memoryReranker'
import { GrowthStore } from './growth'
import { MemoryIndex } from './memoryIndex'
import { keyOf } from './viewerKey'
import { memoryKeywords } from './memoryKeywords'
import { recallDepth } from './adaptiveMemory'
import { rankCandidates, vectorCandidates } from './memoryHybrid'
import { estimateTokens, fingerprints, selectNotes, type Candidate, type Recent } from './injectionPolicy'

export interface ReplayModels {
    embed(texts: string[]): Promise<number[][]>
    rerank(query: string, documents: string[]): Promise<number[]>
    /** Optional CLI override for a single-path backend run. */
    arms?: readonly ('current' | 'hybrid' | 'rerank')[]
}

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/)
const instant = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const noteSchema = z.strictObject({
    id, from: instant, until: instant.nullable(), text: GrowthTextSchema,
    profile: MemoryProfileSchema.optional(), topic: GrowthTextSchema.optional(),
    scope: z.enum(['project', 'session', 'global']), session: id.optional()
})
const turnSchema = z.strictObject({
    at: instant, session: id, mode: z.enum(['auto', 'mcp']),
    query: MemoryOperationSchema.options[0].shape.text, gold: z.array(id).max(128)
})
const history = z.strictObject({
    source: z.enum(['redacted-history', 'prior-requests', 'synthetic']), testFrom: instant,
    backend: z.enum(['semantic', 'adaptive', 'local']), budget: MemoryBudgetSchema,
    inputUsdPerMillion: z.number().finite().nonnegative().nullable(),
    notes: z.array(noteSchema).max(512), turns: z.array(turnSchema).min(2).max(2000)
})
type Note = z.infer<typeof noteSchema>
type Turn = z.infer<typeof turnSchema>
type Mode = Turn['mode']
const allArms = ['current', 'hybrid', 'rerank'] as const
type Arm = typeof allArms[number]
const viewer = { namespace: 'offline', workspaceId: 'replay', userId: 1 }
const owner = keyOf(viewer)
const project = { machineId: 'offline', path: '/replay' }

function ensure(ok: unknown, message: string): asserts ok {
    if (!ok) throw Error(message)
}

export function visibleNotes(notes: Note[], turn: Turn) {
    return notes.filter(n => n.from < turn.at && (!n.until || turn.at < n.until) &&
        (n.scope !== 'session' || n.session === turn.session))
}

export function validateHistory(raw: unknown) {
    const parsed = history.safeParse(raw)
    ensure(parsed.success, 'Invalid or unsafe history input')
    const data = parsed.data
    const ids = new Set<string>()
    for (const n of data.notes) {
        ensure(!ids.has(n.id) && (!n.until || n.from < n.until) &&
            (n.scope === 'session') === !!n.session, 'Invalid memory revision')
        ids.add(n.id)
    }
    const development = new Set<string>()
    const prompts = new Set<string>()
    let last = 0
    const test: Turn[] = []
    for (const t of data.turns) {
        ensure(t.at > last && !t.query.includes('〔SHAPI'), 'Expected ordered original requests')
        last = t.at
        const pool = visibleNotes(data.notes, t)
        ensure(pool.length <= 128 && new Set(pool.map(n => n.text)).size === pool.length, 'Ambiguous or oversized snapshot')
        const allowed = new Set(pool.map(n => n.id))
        ensure(new Set(t.gold).size === t.gold.length && t.gold.every(x => allowed.has(x)), 'Invisible or duplicate label')
        const key = normalized(t.query).replace(/[\s，。！？,.?!]/g, '')
        if (t.at < data.testFrom) {
            development.add(t.session)
            prompts.add(key)
        } else {
            ensure(!development.has(t.session) && !prompts.has(key), 'Session or query crosses the cutoff')
            test.push(t)
        }
    }
    ensure(development.size && test.some(t => t.gold.length) && test.some(t => !t.gold.length),
        'Need development sessions and both positive and negative holdout turns')
    return { data, test }
}

function counters() {
    return { queries: 0, positives: 0, negatives: 0, correct: 0, recallAt3Correct: 0,
        admissionRecallAt3Correct: 0,
        wrongTop: 0, falseHits: 0,
        autoQueries: 0, autoPositiveQueries: 0, autoNegativeQueries: 0, autoReturned: 0,
        autoCorrect: 0, autoFalseReturned: 0,
        embeddingCalls: 0, embeddingMs: 0, rerankCalls: 0, rerankMs: 0, pairs: 0,
        extraTokens: 0, suppressed: 0, late: 0,
        rejections: { weak: 0, mismatch: 0, scope: 0, skipped: 0, no_match: 0,
            already_present: 0, budget: 0, semantic_unavailable: 0, suppressed: 0, late: 0 },
        latency: [] as number[] }
}
type Counters = ReturnType<typeof counters>

function summarize(row: Counters, price: number | null) {
    const { latency, ...counts } = row
    latency.sort((a, b) => a - b)
    const quantile = (p: number) => latency.length ? +latency[Math.ceil(p * latency.length) - 1].toFixed(3) : null
    return { ...counts, embeddingMs: +row.embeddingMs.toFixed(3), rerankMs: +row.rerankMs.toFixed(3),
        recallAt1: row.positives ? row.correct / row.positives : null,
        recallAt3: row.positives ? row.recallAt3Correct / row.positives : null,
        admissionRecallAt3: row.positives ? row.admissionRecallAt3Correct / row.positives : null,
        wrongTopRate: row.positives ? row.wrongTop / row.positives : null,
        falseHitRate: row.negatives ? row.falseHits / row.negatives : null,
        autoPrecision: row.autoReturned ? row.autoCorrect / row.autoReturned : null,
        autoFalsePositiveRate: row.autoNegativeQueries ? row.autoFalseReturned / row.autoNegativeQueries : null,
        p50Ms: quantile(0.5), p95Ms: quantile(0.95),
        estimatedContextUsd: price === null ? null : price * row.extraTokens / 1e6 }
}

// Rebuild at the turn boundary. Shift ages, not historical wall-clock timestamps,
// because GrowthStore reads Date.now(). Only visible revisions enter any index.
export async function replaySnapshot(db: Database, pool: Note[], at: number, session: string,
    backend: z.infer<typeof history>['backend'], vectors: Map<string, number[]>, reranker?: MemoryReranker) {
    const store = new GrowthStore(db, '', undefined, reranker)
    const index = new MemoryIndex(db)
    const context = { path: project.path, sessionId: session }
    ensure(index.fts && store.apply(viewer, { action: 'enable', enabled: true }) &&
        store.apply(viewer, { action: 'retrieval', backend, auto: true, settings: { reranker: !!reranker } }), 'Cannot initialize replay')
    const now = Date.now()
    const byText = new Map<string, string>()
    db.transaction(() => {
        for (const n of pool) {
            const approvedAt = now - (at - n.from)
            byText.set(n.text, n.id)
            index.put(owner, { id: crypto.randomUUID(), fingerprint: n.id, revision: 1, project, scope: n.scope,
                binding: n.scope === 'session' ? session : n.scope === 'project' ? project.path : undefined,
                sessionId: n.session ?? '', state: 'active', source: 'manual', kind: 'preference',
                seen: 1, quotes: 0, lastSeen: approvedAt, approvedAt, text: n.text, profile: n.profile, topic: n.topic })
        }
    })()
    const request = { owner, context, project, backend: 'semantic' as const, current: () => true }
    // Prepopulate only document embeddings. No test query or target is used here.
    for (let i = 0; vectors.size && i < pool.length; i += 12) {
        await store.vectors.search({ ...request, text: pool[0].text, signal: new AbortController().signal,
            embed: async ({ texts }) => ({ model: 'a'.repeat(64), vectors: texts.map(t => vectors.get(t)) }) })
    }
    ensure(index.scoped(owner, project, context, now).length === pool.length, 'Scope mismatch')
    return { store, index, request, context, byText, viewer }
}
type Snapshot = Awaited<ReturnType<typeof replaySnapshot>>
type ReplayReason = 'weak' | 'mismatch' | 'scope' | 'skipped' | 'no_match' | 'already_present' | 'budget' | 'semantic_unavailable'
type Retrieval = { hits: Candidate[]; reason?: ReplayReason }

async function retrieve(s: Snapshot, arm: Arm, mode: Mode, query: string, models: ReplayModels | undefined, row: Counters): Promise<Retrieval> {
    const auto = mode === 'auto'
    if (needsLiveData(query) || (auto && isMemoryAcknowledgement(query))) return { hits: [], reason: 'skipped' }
    const signal = AbortSignal.timeout(auto ? 450 : 1800)
    const embed = async ({ texts }: { texts: string[] }) => {
        ensure(models && texts.length > 0, 'Unexpected cold index')
        row.embeddingCalls++
        const start = performance.now()
        const vectors = await models.embed(texts)
        row.embeddingMs += performance.now() - start
        return { model: 'a'.repeat(64), vectors }
    }
    const { store, context, index } = s
    const baseline = async () => {
        let candidates: Candidate[] = []
        let reason: ReplayReason | undefined
        // Session MCP returns review candidates, including unverified leads.
        // Replaying strict lookup instead hides these false positives.
        const answer = await store.recall(viewer, project, context, query, mode, embed, auto ? signal : undefined,
            hits => { candidates = hits }, { sessionId: context.sessionId, review: !auto,
                onReason: value => { reason = value as ReplayReason | undefined } })
        ensure(answer, 'Invalid baseline')
        return { hits: auto ? candidates : answer.items.map(item => ({ ...item, id: s.byText.get(item.text)! })), reason }
    }
    const keywords = memoryKeywords(query, auto ? 'auto' : 'review', true)
    // Technical identifiers stay literal in every arm.
    const softPriority = mode === 'mcp' && keywords.softPriorityIdentifier
    if (!models || arm === 'current' || (keywords.required && !softPriority)) return baseline()
    const now = Date.now()
    const lexical = index.scoped(owner, project, context, now, { ...keywords.fts, limit: recallDepth, bm25: true })
    const matches = await store.vectors.search({ ...s.request, text: query, embed, signal })
    const vector = vectorCandidates(matches, ids => index.scoped(owner, project, context, now, { ids }), auto)
    // Measure reranking on the exact same eligible pool, never on a
    // second offline definition of relevance with access to the labels.
    const semanticKeywords = softPriority ? { ...keywords, required: false } : keywords
    const eligible = rankCandidates(lexical, vector, query, semanticKeywords, auto, now, {}, index.fts)
        .slice(0, 8).map(item => ({ item, score: 0 }))
    if (!eligible.length) return { hits: [], reason: 'weak' }
    if (arm === 'rerank') {
        row.rerankCalls++
        row.pairs += eligible.length
        const start = performance.now()
        const values = await models.rerank(query, eligible.map(c => c.item.text))
        row.rerankMs += performance.now() - start
        ensure(values.length === eligible.length && values.every(v => Number.isFinite(v) && v >= 0 && v <= 1), 'Invalid reranker')
        eligible.forEach((c, i) => { c.score = values[i] })
        eligible.sort((a, b) => b.score - a.score)
    }
    if (arm === 'rerank' && auto && eligible[1] && eligible[0].score < eligible[1].score * 1.1) {
        return { hits: [], reason: 'weak' }
    }
    const result: Candidate[] = []
    for (const { item, score } of eligible) {
        if (arm === 'rerank' && score < 0.5) break
        const candidate = { id: item.id, text: item.text, scope: item.scope ?? 'project' }
        if (!auto && costTokens([...result, candidate]) > 300) continue
        result.push(candidate)
        if (result.length === (auto ? 1 : 5)) break
    }
    return { hits: result, ...(result.length ? {} : { reason: 'weak' as const }) }
}

function costTokens(hits: Candidate[]) {
    return estimateTokens(JSON.stringify({ items: hits.map(({ scope, text }) => ({ scope, text })) }))
}

// HTTP is restricted to the local arm, with no worker, embedding, or network.
export async function replayHistory(raw: unknown, models?: ReplayModels, signal?: AbortSignal) {
    const { data, test } = validateHistory(raw)
    ensure(models || data.backend === 'local', 'Model required')
    const arms: readonly Arm[] = models ? models.arms ?? allArms : ['current']
    const rows = new Map<string, Counters>()
    const windows = new Map<string, Recent[]>()
    const vectors = new Map<string, number[]>()
    let indexMs = 0, indexCalls = 0
    for (const [i, turn] of test.entries()) {
        if (signal && i) await Bun.sleep(0)
        signal?.throwIfAborted()
        const pool = visibleNotes(data.notes, turn)
        const fresh = models ? pool.filter(n => !vectors.has(n.text)) : []
        for (let j = 0; models && j < fresh.length; j += 12) {
            const batch = fresh.slice(j, j + 12)
            const start = performance.now()
            const encoded = await models.embed(batch.map(n => n.text))
            indexMs += performance.now() - start
            indexCalls++
            ensure(encoded.length === batch.length, 'Incomplete embeddings')
            batch.forEach((n, k) => vectors.set(n.text, encoded[k]))
        }
        const db = new Database(':memory:')
        try {
            const s = await replaySnapshot(db, pool, turn.at, turn.session, data.backend, vectors)
            // Rotate order to avoid assigning every first/cold pass to one arm.
            for (let offset = 0; offset < arms.length; offset++) {
                const arm = arms[(i + offset) % arms.length]
                const key = arm + ':' + turn.mode
                const row = rows.get(key) ?? counters()
                rows.set(key, row)
                const window = arm + ':' + turn.session
                const recent = windows.get(window) ?? []
                const start = performance.now()
                const retrieval = await retrieve(s, arm, turn.mode, turn.query, models, row)
                const admitted = retrieval.hits
                let hits = admitted
                const auto = turn.mode === 'auto'
                const selection = auto ? selectNotes(turn.query, hits, data.budget, recent, []) : undefined
                const elapsed = performance.now() - start
                ensure(s.index.fts && (!models || s.store.view(viewer).retrieval?.status !== 'fallback'), 'Invalid index or model fallback')
                row.latency.push(elapsed)
                if (elapsed > (auto ? 450 : 1800)) {
                    row.late++
                    row.rejections.late++
                    hits = []
                } else if (!admitted.length) {
                    row.rejections[retrieval.reason ?? 'no_match']++
                }
                if (selection) {
                    if (admitted.length && !selection.notes) {
                        row.suppressed++
                        row.rejections.suppressed++
                    }
                    hits = hits.slice(0, selection.notes)
                    const tokens = hits.length ? selection.tokens : 0
                    row.extraTokens += tokens
                    recent.unshift({ tokens, refs: hits.flatMap(fingerprints).join(',') })
                    recent.length = Math.min(15, recent.length)
                    windows.set(window, recent)
                } else if (hits.length) {
                    row.extraTokens += costTokens(hits)
                }
                const top = hits[0] && s.byText.get(hits[0].text)
                ensure(!hits.length || top, 'Unknown result')
                row.queries++
                if (auto) {
                    row.autoQueries++
                    if (turn.gold.length) row.autoPositiveQueries++
                    else row.autoNegativeQueries++
                    if (hits.length) row.autoReturned++
                }
                if (turn.gold.length) {
                    row.positives++
                    if (admitted.slice(0, 3).some(hit => turn.gold.includes(s.byText.get(hit.text)!))) {
                        row.admissionRecallAt3Correct++
                    }
                    if (top && turn.gold.includes(top)) row.correct++
                    else if (top) row.wrongTop++
                    if (hits.slice(0, 3).some(hit => turn.gold.includes(s.byText.get(hit.text)!))) {
                        row.recallAt3Correct++
                    }
                    if (auto && top && turn.gold.includes(top)) row.autoCorrect++
                } else {
                    row.negatives++
                    if (hits.length) {
                        row.falseHits++
                        if (auto) row.autoFalseReturned++
                    }
                }
            }
        } finally { db.close() }
    }
    return { source: data.source, backend: data.backend, budget: data.budget, testTurns: test.length,
        positiveTurns: test.filter(t => t.gold.length > 0).length,
        negativeTurns: test.filter(t => t.gold.length === 0).length,
        autoTurns: test.filter(t => t.mode === 'auto').length,
        mcpTurns: test.filter(t => t.mode === 'mcp').length,
        testSessions: new Set(test.map(t => t.session)).size, indexCalls, indexedTexts: vectors.size, indexMs: +indexMs.toFixed(2),
        rows: [...rows].map(([strategy, row]) => ({ strategy, ...summarize(row, data.inputUsdPerMillion) })) }
}
