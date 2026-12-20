// Compare the actual Hub decision path with and without the opt-in worker.
// Same scoped documents per turn, isolated stores, no persisted queries or IDs.
import { Database } from 'bun:sqlite'
import { memoryMetricKeys } from '@hapi/protocol/schemas'
import { closeLocalEmbedding, localEmbedding } from '../../cli/src/modules/projectMemory/localEmbedding'
import { replaySnapshot, validateHistory, visibleNotes } from '../src/store/memoryReplay'
import { configuredReranker } from '../src/store/memoryReranker'
import { emptyMetrics } from '../src/store/memoryQuality'

const env = { SHAPI_MEMORY_LOCAL_PYTHON: process.env.SHAPI_MEMORY_LOCAL_PYTHON,
    SHAPI_MEMORY_LOCAL_GGUF: process.env.SHAPI_MEMORY_LOCAL_GGUF }

async function embed(texts: string[]) {
    const result = await localEmbedding(texts, env)
    if (!result) throw Error('Local embedding unavailable')
    return result.vectors
}

async function compare(raw: unknown) {
    const { data, test } = validateHistory(raw)
    const reranker = configuredReranker()
    if (!reranker || data.backend !== 'semantic' || test.some(turn => turn.mode !== 'mcp')) throw Error('Invalid configuration')
    const vectors = new Map<string, number[]>()
    const arms = [undefined, reranker].map(worker => ({
        worker, correct: 0, wrongTop: 0, falseHits: 0, metrics: emptyMetrics(), times: [] as number[]
    }))
    try {
        for (const [i, turn] of test.entries()) {
            const pool = visibleNotes(data.notes, turn)
            const missing = pool.map(n => n.text).filter(text => !vectors.has(text))
            for (let j = 0; j < missing.length; j += 12) {
                const batch = missing.slice(j, j + 12)
                const values = await embed(batch)
                batch.forEach((text, k) => vectors.set(text, values[k]))
            }
            for (const arm of i % 2 ? [...arms].reverse() : arms) {
                const db = new Database(':memory:')
                try {
                    const s = await replaySnapshot(db, pool, turn.at, turn.session, 'semantic', vectors, arm.worker)
                    const start = performance.now()
                    const result = await s.store.recall(s.viewer, s.request.project, s.context, turn.query, 'mcp',
                        async ({ texts }) => {
                            if (texts.length !== 1 || texts[0] !== turn.query) throw Error('Cold index')
                            // Match the offline model ID used to seed the document index.
                            return { provider: 'gguf', model: 'a'.repeat(64), vectors: await embed(texts) }
                        }, undefined, undefined, { sessionId: turn.session, review: true })
                    arm.times.push(performance.now() - start)
                    const metrics = s.store.memoryRuntime(s.viewer).metrics.mcp
                    if (!result || metrics.fallback || metrics.rerankFailed) throw Error('Incomplete trial')
                    for (const key of memoryMetricKeys) arm.metrics[key] += metrics[key]
                    const top = result.items[0]
                    if (!top) continue
                    if (!turn.gold.length) arm.falseHits++
                    else if (turn.gold.includes(s.byText.get(top.text)!)) arm.correct++
                    else arm.wrongTop++
                } finally { db.close() }
            }
        }
        const positives = test.filter(turn => turn.gold.length).length
        return { source: data.source, positives, negatives: test.length - positives,
            arms: arms.map(({ worker, times, ...row }) => {
                times.sort((a, b) => a - b)
                const p = (q: number) => +times[Math.ceil(times.length * q) - 1].toFixed(2)
                return { reranker: !!worker, ...row, p50Ms: p(0.5), p95Ms: p(0.95) }
            }) }
    } finally { reranker.close(); closeLocalEmbedding() }
}

if (import.meta.main) {
    try {
        const file = Bun.file(process.argv[2])
        if (!file.size || file.size > 8 * 1024 * 1024) throw Error('Invalid input')
        console.log(JSON.stringify(await compare(await file.json())))
    } catch {
        console.error('Runtime comparison stopped. Check authorized history, semantic MCP split and local model configuration.')
        process.exitCode = 1
    }
}
