// Private fixed corpus stays outside git. Only an explicit loopback endpoint may see it.
import { Database } from 'bun:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { GrowthTextSchema, type MemoryEmbeddingRequest } from '@hapi/protocol/schemas'
import { GrowthStore } from '../src/store/growth'
import { embedMemory } from '../../cli/src/modules/projectMemory/embed'
import { matchGrowth } from '../../web/src/components/growth/signals'

const file = Bun.file(process.argv[2] ?? join(homedir(), '.hapi/benchmarks/recall-30/fixture.json'))
const projectName = z.string().regex(/^[\w-]{1,50}$/)
const { notes, cases } = z.object({
    notes: z.array(z.object({ project: projectName, text: GrowthTextSchema })).min(1).max(128),
    cases: z.array(z.object({ project: projectName, query: GrowthTextSchema, target: z.number().int().nonnegative().nullable() })).length(30)
}).parse(await file.json())
if (cases.filter(c => c.target === null).length !== 6 || cases.some(c => c.target !== null && notes[c.target]?.project !== c.project)) {
    throw Error('Expected 24 scoped positives and 6 negatives')
}
const endpoint = process.env.TEST_EMBED
if (endpoint && !/^http:\/\/127\.0\.0\.1:\d+\/v1\/embeddings$/.test(endpoint)) throw Error('Test loopback only')
const backend = endpoint ? 'semantic' : 'local'
const db = new Database(':memory:')
const store = new GrowthStore(db, '')
const owner = { namespace: 'fixture', workspaceId: crypto.randomUUID(), userId: 1 }
const project = (name: string) => ({ machineId: 'test', path: '/fixture/' + name })
store.apply(owner, { action: 'enable', enabled: true })
store.apply(owner, { action: 'retrieval', backend, auto: true })
const timestamp = Date.now()
for (const note of notes) {
    const p = project(note.project)
    store.apply(owner, { action: 'remember', text: note.text, project: p, scope: 'project' }, timestamp, { path: p.path })
}
let requests = 0
async function embed(input: MemoryEmbeddingRequest) {
    requests++
    return embedMemory(input, { async useCredential() { throw Error('No secrets') } },
        { SHAPI_MEMORY_EMBED_URL: endpoint, SHAPI_MEMORY_EMBED_MODEL: process.env.TEST_MODEL ?? 'bge-small-zh-v1.5' })
}
const previews = new Map<string, ReturnType<typeof store.forProject>['items']>()
const start = performance.now()
for (const name of new Set(notes.map(n => n.project))) {
    const p = project(name)
    const context = { path: p.path }
    const items = store.forProject(owner, p, context).items
    previews.set(name, items)
    if (endpoint) for (let n = 0; n < items.length; n += 12) await store.recall(owner, p, context, '检索预热', 'mcp', embed)
}
const health = store.view(owner).retrieval
if (!health?.fts || health.active !== notes.length || (endpoint && (health.status !== 'ready' || health.indexed !== notes.length))) {
    throw Error('Invalid fixture or incomplete vector index: ' + JSON.stringify(health))
}
const vectorBytes = db.query<{ bytes: number }, []>('SELECT coalesce(sum(length(vector)),0) bytes FROM memory_vectors').get()!.bytes
const fixture = new Bun.CryptoHasher('sha256').update(JSON.stringify({ notes, cases })).digest('hex').slice(0, 16)
console.log(JSON.stringify({ fixture, backend, notes: notes.length, requests, setupMs: performance.now() - start, vectorBytes }))
const modes = endpoint ? ['mcp', 'auto'] as const : ['mcp', 'auto', 'draft'] as const
let passed = true
for (const mode of modes) {
    const times: number[] = []
    const missed: number[] = [], falseHits: number[] = []
    const changes = () => db.query<{ n: number }, []>('SELECT total_changes() n').get()!.n
    const before = changes()
    requests = 0
    const cpu = process.cpuUsage()
    let recalled = 0
    for (const [index, c] of cases.entries()) {
        const p = project(c.project)
        const t = performance.now()
        const hits = mode === 'draft' ? [matchGrowth(previews.get(c.project)!, c.query)?.text].filter(Boolean)
            : (await store.recall(owner, p, { path: p.path }, c.query, mode, embed,
                mode === 'auto' ? new AbortController().signal : undefined))?.items.map(item => item.text)
        times.push(performance.now() - t)
        if (!hits) throw Error('Invalid query ' + (index + 1))
        if (c.target === null) {
            if (hits.length) falseHits.push(index + 1)
        } else {
            const target = notes[c.target].text
            if (hits[0] !== target) missed.push(index + 1)
            if (hits.includes(target)) recalled++
        }
    }
    const { user, system } = process.cpuUsage(cpu)
    if (endpoint && store.view(owner).retrieval?.status !== 'ready') throw Error('Unexpected vector fallback')
    times.sort((a, b) => a - b)
    console.log(JSON.stringify({ mode, top1: 24 - missed.length, positives: 24, recalled, missed, falseHits, requests, changes: changes() - before,
        p50: times[14], p95: times[28], cpuMs: (user + system) / 1000, rssMiB: process.memoryUsage.rss() / 1048576 }))
    if ((24 - missed.length) / 24 < 0.85 || falseHits.length) passed = false
}
db.close()
if (!passed) process.exitCode = 1
