// Paired offline experiment only. No production worker, remote backend or writes.
// Use the same local GGUF as the Agent; the optional ONNX model sees only scoped pairs.
import { Database } from 'bun:sqlite'
import { needsLiveData } from '@hapi/protocol/memoryRank'
import { closeLocalEmbedding, localEmbedding } from '../../cli/src/modules/projectMemory/localEmbedding'
import { recallDepth } from '../src/store/adaptiveMemory'
import { estimateTokens } from '../src/store/injectionPolicy'
import { memoryRules } from '@hapi/protocol/schemas'
import { rerankPool, vectorCandidates } from '../src/store/memoryHybrid'
import { memoryKeywords } from '../src/store/memoryKeywords'
import type { MemoryMatches } from '../src/store/memoryProvider'
import { replaySnapshot, validateHistory, visibleNotes, type ReplayModels } from '../src/store/memoryReplay'
import { localModels } from './replayMemoryHistoryModels'

type Snapshot = Awaited<ReturnType<typeof replaySnapshot>>
type Trial = { candidates: string[]; first?: string; latency: number; ms: number; pairs: number; tokens: number }
const threshold = 0.5
const depth = memoryRules.rerankDepth

function check(ok: unknown): asserts ok {
    if (!ok) throw Error('Invalid or incomplete cross-encoder trial')
}

// This stage has no labels. Paired ordering-only and thresholded decisions
// reuse one inference. Scores are sigmoid(logit), not calibrated probabilities.
async function compare(query: string, documents: string[], took: number, models: ReplayModels, bypass: boolean) {
    function trial(first?: string, ms = 0, pairs = 0): Trial {
        const latency = took + ms
        if (latency > 1800) first = undefined
        return { candidates: documents, first, latency, ms, pairs, tokens: first ? estimateTokens(first) : 0 }
    }
    const control = trial(documents[0])
    if (bypass || !documents.length) return { control, ordered: control, gated: control, peak: null }
    check(documents.length <= depth)
    const start = performance.now()
    const scores = await models.rerank(query, documents)
    check(scores.length === documents.length && scores.every(v => Number.isFinite(v) && v >= 0 && v <= 1))
    const best = scores.indexOf(Math.max(...scores))
    const ms = performance.now() - start
    const ordered = trial(documents[best], ms, documents.length)
    return { control, ordered, peak: scores[best], gated: scores[best] >= threshold ? ordered : trial(undefined, ms, documents.length) }
}

async function run(s: Snapshot, query: string, models: ReplayModels, reverse: boolean, cutoff: number) {
    const { store, viewer, context, request, index } = s
    const { owner, project } = request
    // The store belongs to this turn only. Observe the one real vector
    // request rather than embedding twice or giving one arm a warmer index.
    let matches: MemoryMatches | undefined
    let embeddingCalls = 0
    const search = store.vectors.search.bind(store.vectors)
    store.vectors.search = async input => {
        matches = await search(input)
        return matches
    }
    const embed = async ({ texts }: { texts: string[] }) => {
        embeddingCalls++
        check(embeddingCalls === 1 && texts.length === 1 && texts[0] === query)
        return { model: 'a'.repeat(64), vectors: await models.embed(texts) }
    }
    const start = performance.now()
    const answer = await store.recall(viewer, project, context, query, 'mcp', embed,
        undefined, undefined, { sessionId: context.sessionId, review: true })
    const baselineMs = performance.now() - start
    check(answer && store.view(viewer).retrieval?.status !== 'fallback')
    const documents = answer.items.map(item => item.text)
    const plan = memoryKeywords(query, 'review', true)
    const bypass = plan.required || needsLiveData(query) || !matches
    const post = () => compare(query, documents, baselineMs, models, bypass)
    const pre = async () => {
        // Exact identifiers and policy skips never become fuzzy rewrites.
        if (bypass || !matches) return compare(query, documents, baselineMs, models, true)
        const begin = performance.now()
        const now = Date.now()
        const lexical = index.scoped(owner, project, context, now, { ...plan.fts, limit: recallDepth, bm25: true })
        check(index.fts && matches.status !== 'fallback')
        const vectors = vectorCandidates(matches, ids => index.scoped(owner, project, context, now, { ids }), false)
        const candidates = rerankPool(lexical, vectors, query, plan).map(note => note.text)
        return compare(query, candidates, baselineMs + (performance.now() - begin), models, false)
    }
    // Rotate the two CPU batches, never run them concurrently.
    const [a, b] = reverse ? [await pre(), await post()] : [await post(), await pre()]
    const [after, before] = reverse ? [b, a] : [a, b]
    // Rescue uses the same retrieval and never replaces an existing hit.
    const rescue = after.control.first ? after.control
        : before.peak !== null && before.peak > cutoff ? before.ordered
        : { ...before.ordered, first: undefined, tokens: 0 }
    return {
        embeddingCalls, peak: before.peak,
        trials: { current: after.control, postOrder: after.ordered, postGate: after.gated,
            rawRrf: before.control, preOrder: before.ordered, preGate: before.gated, rescue }
    }
}

function counters() {
    return { positives: 0, inPool: 0, correct: 0, wrongTop: 0, negatives: 0, falseHits: 0, gained: 0, lost: 0,
        late: 0, calls: 0, multi: 0, pairs: 0, topTextTokens: 0, times: [] as number[], modelTimes: [] as number[] }
}
function summary(row: ReturnType<typeof counters>) {
    const { times, modelTimes, ...counts } = row
    const percentile = (values: number[], p: number) =>
        values.length ? +values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(2) : null
    return { ...counts, p50Ms: percentile(times, 0.5), p95Ms: percentile(times, 0.95),
        ceMs: +modelTimes.reduce((a, b) => a + b, 0).toFixed(2), ceP95Ms: percentile(modelTimes, 0.95) }
}

export async function benchmarkCrossEncoder(raw: unknown, models: ReplayModels) {
    const { data, test } = validateHistory(raw)
    check(data.backend === 'semantic' && test.every(t => t.mode === 'mcp'))
    const rows = new Map<string, ReturnType<typeof counters>>()
    const vectors = new Map<string, number[]>()
    // One pass in chronological order. Freeze a strict ceiling on the
    // best non-answer in development before the first test query.
    const calibration = data.turns.filter(t => t.at < data.testFrom && t.mode === 'mcp')
    let embeddingCalls = 0, calibrationNegatives = 0, cutoff = threshold
    for (const [i, turn] of [...calibration, ...test].entries()) {
        const pool = visibleNotes(data.notes, turn)
        const missing = pool.map(note => note.text).filter(text => !vectors.has(text))
        for (let j = 0; j < missing.length; j += 12) {
            const batch = missing.slice(j, j + 12)
            const encoded = await models.embed(batch)
            check(encoded.length === batch.length)
            batch.forEach((text, k) => vectors.set(text, encoded[k]))
        }
        const db = new Database(':memory:')
        try {
            const s = await replaySnapshot(db, pool, turn.at, turn.session, 'semantic', vectors)
            const { trials, peak, embeddingCalls: calls } = await run(s, turn.query, models, !!(i % 2),
                calibrationNegatives ? cutoff : 1)
            // Only this scorer receives gold IDs. Never emit per-turn text or IDs.
            const correct = (trial: Trial) => !!trial.first && turn.gold.includes(s.byText.get(trial.first)!)
            if (turn.at < data.testFrom) {
                if (peak !== null && !turn.gold.length) calibrationNegatives++
                if (peak !== null && !correct(trials.preOrder)) cutoff = Math.max(cutoff, peak)
                continue
            }
            embeddingCalls += calls
            for (const [name, trial] of Object.entries(trials)) {
                const row = rows.get(name) ?? counters()
                rows.set(name, row)
                row.times.push(trial.latency)
                row.late += Number(trial.latency > 1800)
                row.topTextTokens += trial.tokens
                if (trial.pairs) {
                    row.calls++
                    row.pairs += trial.pairs
                    row.multi += Number(trial.pairs > 1)
                    row.modelTimes.push(trial.ms)
                }
                if (turn.gold.length) {
                    row.positives++
                    row.inPool += Number(trial.candidates.some(text => turn.gold.includes(s.byText.get(text)!)))
                    row.correct += Number(correct(trial))
                    row.wrongTop += Number(!!trial.first && !correct(trial))
                    row.gained += Number(correct(trial) && !correct(trials.current))
                    row.lost += Number(!correct(trial) && correct(trials.current))
                } else {
                    row.negatives++
                    row.falseHits += Number(!!trial.first)
                }
            }
        } finally { db.close() }
    }
    return { source: data.source, sessions: new Set(test.map(t => t.session)).size, turns: test.length,
        indexed: vectors.size, embeddingCalls, threshold, depth, development: calibration.length,
        calibrationNegatives, cutoff: calibrationNegatives ? cutoff : null,
        rows: [...rows].map(([name, row]) => ({ name, ...summary(row) })) }
}

if (import.meta.main) {
    try {
        const [, , path, python, folder] = process.argv
        const file = Bun.file(path)
        check(file.size > 0 && file.size <= 8 * 1024 * 1024)
        const raw: unknown = await file.json()
        validateHistory(raw)
        const env = { SHAPI_MEMORY_LOCAL_PYTHON: process.env.SHAPI_MEMORY_LOCAL_PYTHON,
            SHAPI_MEMORY_LOCAL_GGUF: process.env.SHAPI_MEMORY_LOCAL_GGUF }
        const start = performance.now()
        const models = localModels(python, async texts => {
            const result = await localEmbedding(texts, env)
            check(result)
            return result.vectors
        }, folder)
        try {
            await models.warmup()
            const warmupMs = +(performance.now() - start).toFixed(2)
            console.log(JSON.stringify({ warmupMs, ...await benchmarkCrossEncoder(raw, models) }))
        } finally { models.close(); closeLocalEmbedding() }
    } catch {
        console.error('Replay stopped. Check the authorized input, independent split, GGUF and local ONNX runtime.')
        process.exitCode = 1
    }
}
