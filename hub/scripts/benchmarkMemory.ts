// Only use a disposable, local embedding endpoint and disposable Qdrant.
// No user data, auth files or production SQLite connections.
import { Database } from 'bun:sqlite'
import { GrowthStore } from '../src/store/growth'
import { embedMemory } from '../../cli/src/modules/projectMemory/embed'
import { notes, scenarios, holdout } from './memoryScenarios'

const endpoint = process.env.TEST_EMBED
const qdrant = process.env.TEST_QDRANT
for (const url of [endpoint, qdrant]) if (url && !/^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(url)) throw Error('Loopback only')
delete process.env.SHAPI_MEMORY_QDRANT_KEY
const owner = { namespace: 'fixture', workspaceId: crypto.randomUUID(), userId: 1 }
const project = { machineId: 'test', path: '/fixture' }
const context = { path: project.path }
const model = process.env.TEST_MODEL ?? 'bge-small-zh-v1.5'
for (const backend of ['local', 'semantic', 'qdrant'] as const) {
    if (backend !== 'local' && !endpoint || backend === 'qdrant' && !qdrant) continue
    const db = new Database(':memory:')
    const store = new GrowthStore(db, qdrant ?? '')
    store.apply(owner, { action: 'enable', enabled: true })
    store.apply(owner, { action: 'retrieval', backend, auto: true })
    for (const text of notes) store.apply(owner, { action: 'remember', text, project, scope: 'project' }, Date.now(), context)
    const run = (q: string, mode: 'mcp' | 'auto') => store.recall(owner, project, context, q, mode, input =>
        embedMemory(input, { async useCredential() { throw Error('No secrets') } },
            { SHAPI_MEMORY_EMBED_URL: endpoint, SHAPI_MEMORY_EMBED_MODEL: model }))
    for (let i = 0; i < Math.ceil(notes.length / 12); ++i) await run('混合部署', 'mcp')
    const health = store.view(owner).retrieval
    if (backend !== 'local' && (health?.status !== 'ready' || health.indexed !== notes.length)) throw Error(JSON.stringify(health))
    for (const [set, cases] of Object.entries({ scenarios, holdout })) for (const mode of ['mcp', 'auto'] as const) {
        const times: number[] = []
        let top = 0, any = 0, abstain = 0, count = 0, total = 0
        for (const [q, target] of cases) {
            const start = performance.now()
            const hits = (await run(q, mode))?.items.map(i => notes.indexOf(i.text)) ?? []
            times.push(performance.now() - start)
            if (target >= 0) {
                count++
                if (hits[0] === target) top++
                if (hits.includes(target)) any++
            } else if (!hits.length) abstain++
            total += hits.length
            if (target !== (hits[0] ?? -1)) console.log('miss', q, target, hits)
        }
        times.sort((a, b) => a - b)
        console.log(set, backend, mode, JSON.stringify({ top, any, count, abstain, total, p50: times[Math.floor(times.length / 2)], p95: times[Math.ceil(times.length * .95) - 1], health: store.view(owner).retrieval?.status }))
    }
    store.apply(owner, { action: 'clear' })
    await store.vectors.purge()
    db.close()
}
