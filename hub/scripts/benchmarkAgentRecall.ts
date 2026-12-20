// Synthetic, real session review path. Local GGUF only, no configured provider or network.
import { Database } from 'bun:sqlite'
import type { MemoryEmbeddingRequest } from '@hapi/protocol/schemas'
import { closeLocalEmbedding, localEmbedding } from '../../cli/src/modules/projectMemory/localEmbedding'
import { configuredReranker } from '../src/store/memoryReranker'
import { GrowthStore } from '../src/store/growth'
import { actionHoldout, actionNotes, contrastHoldout, facetNotes, holdout, injectionHoldout, injectionNotes,
    mediaHoldout, notes, pairedHoldout, providerHoldout, transferHoldout, transferNotes } from './memoryScenarios'
import { MemoryIndex } from '../src/store/memoryIndex'
import { keyOf } from '../src/store/viewerKey'
import { recallDepth, reciprocalRanks } from '../src/store/adaptiveMemory'
import { memoryKeywords } from '../src/store/memoryKeywords'

const withRerank = Bun.argv.includes('--rerank')
const reranker = withRerank ? configuredReranker() : undefined
if (withRerank && !reranker) throw Error('Local BGE paths required')

const diagnose = Bun.argv.includes('--diagnose')

const owner = { namespace: 'bench', workspaceId: 'bench', userId: 1 }
const project = { machineId: 'test', path: '/bench' }
const context = { path: project.path }
const env = { SHAPI_MEMORY_LOCAL_PYTHON: process.env.SHAPI_MEMORY_LOCAL_PYTHON,
    SHAPI_MEMORY_LOCAL_GGUF: process.env.SHAPI_MEMORY_LOCAL_GGUF }

async function run(suite: string, library: string[], cases: [string, number][], backend: 'local' | 'semantic', auto: boolean) {
    const db = new Database(':memory:')
    try {
        const store = new GrowthStore(db, '', undefined, reranker)
        store.apply(owner, { action: 'enable', enabled: true })
        store.apply(owner, { action: 'retrieval', backend, auto: true })
        for (const text of library) {
            if (!store.apply(owner, { action: 'remember', scope: 'project', project, text }, Date.now(), context)) throw Error('Fixture rejected')
        }
        // In diagnostics only, warm the entire document index. Record the
        // actual vector ranking without a second query or embedding call.
        const key = keyOf(owner)
        const index = diagnose ? new MemoryIndex(db) : undefined
        let dense: string[] = []
        const stages = { sparseTop: 0, denseTop: 0, rrfTop: 0, sparsePool: 0, densePool: 0, union: 0, returned: 0, sparseFalse: 0, denseFalse: 0, rrfFalse: 0 }
        let calls = 0, active = 0, peak = 0
        const embed = async (input: MemoryEmbeddingRequest) => {
            calls++
            peak = Math.max(peak, ++active)
            try { return await localEmbedding(input.texts, env) } finally { active-- }
        }
        if (index) {
            const search = store.vectors.search.bind(store.vectors)
            for (let i = 0; i < library.length; i += 12) {
                await search({ owner: key, project, context, backend: 'semantic', embed,
                    signal: new AbortController().signal, text: library[0], current: () => true })
            }
            if (store.view(owner).retrieval?.indexed !== library.length) throw Error('Incomplete index')
            calls = 0
            store.vectors.search = async request => {
                const result = await search(request)
                dense = [...result.scores.keys()].slice(0, recallDepth)
                return result
            }
        }
        const times: number[] = []
        let positives = 0, negatives = 0, correct = 0, wrong = 0, falseHits = 0
        for (const [i, [text, expected]] of cases.entries()) {
            dense = []
            const start = performance.now()
            const result = await store.recall(owner, project, context, text, auto ? 'auto' : 'mcp', embed,
                auto ? AbortSignal.timeout(450) : undefined, undefined, { review: !auto, sessionId: 's' + i })
            times.push(performance.now() - start)
            if (!result) throw Error('Invalid query')
            if (index) {
                // Raw retrieval ablations: same index, scopes and provider
                // calls. Returning any candidate on a negative is a false hit.
                const plan = memoryKeywords(text, auto ? 'auto' : 'review', true)
                const sparse = index.scoped(key, project, context, Date.now(),
                    { ...plan.fts, limit: recallDepth, bm25: true }).map(n => n.id)
                const rrf = [...reciprocalRanks(sparse, dense)].sort((a, b) => b[1] - a[1]).map(([id]) => id)
                if (expected < 0) {
                    stages.sparseFalse += Number(!!sparse.length)
                    stages.denseFalse += Number(!!dense.length)
                    stages.rrfFalse += Number(!!rrf.length)
                } else {
                    const target = index.scoped(key, project, context, Date.now(), { ids: rrf })
                        .find(n => n.text === library[expected])?.id
                    if (target) {
                        stages.sparseTop += Number(sparse[0] === target)
                        stages.denseTop += Number(dense[0] === target)
                        stages.rrfTop += Number(rrf[0] === target)
                        stages.sparsePool += Number(sparse.includes(target))
                        stages.densePool += Number(dense.includes(target))
                        stages.union++
                    }
                    stages.returned += Number(result.items.some(hit => hit.text === library[expected]))
                }
            }
            if (expected < 0) {
                negatives++
                if (result.items.length) falseHits++
            } else {
                positives++
                if (result.items[0]?.text === library[expected]) correct++
                else if (result.items.length) wrong++
            }
        }
        const health = store.view(owner)
        if (!health.retrieval?.fts || health.quality?.fallback || (backend === 'semantic' && !calls)) throw Error('Index or model unavailable')
        const { reranks, rerankSkipped, rerankFailed, rerankMs, pairs, reordered } = store.memoryRuntime(owner).metrics[auto ? 'auto' : 'mcp']
        if (rerankFailed || ((auto || backend === 'local') && reranks)) throw Error('Reranker failed or ran on the wrong path')
        times.sort((a, b) => a - b)
        console.log(JSON.stringify({ suite, backend, mode: auto ? 'auto-candidates' : 'agent', correct, positives,
            wrong, falseHits, negatives, calls, peak, ...(withRerank && { reranks, rerankSkipped, rerankMs, pairs, reordered }), ...(index && { stages }), p95Ms: +times[Math.ceil(times.length * 0.95) - 1].toFixed(2) }))
    } finally { db.close() }
}

try {
    if (!await localEmbedding(['本地向量预热'], env)) throw Error('Set a trusted local GGUF and Python runtime')
    for (const backend of ['local', 'semantic'] as const) {
        if (diagnose && backend === 'local') continue
        for (const auto of [false, true]) {
            await run('holdout', notes, [...holdout, ...contrastHoldout, ...pairedHoldout], backend, auto)
            await run('transfer', transferNotes, transferHoldout, backend, auto)
            if (diagnose) {
                await run('actions', actionNotes, actionHoldout, backend, auto)
                await run('facets', facetNotes, [...providerHoldout, ...mediaHoldout], backend, auto)
                await run('injection', injectionNotes, injectionHoldout, backend, auto)
            }
        }
    }
} finally { reranker?.close(); closeLocalEmbedding() }
