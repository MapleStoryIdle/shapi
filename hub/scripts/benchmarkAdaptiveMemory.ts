// Fresh process per mode. Unlabelled synthetic queries only. Never uses the
// real Hub, a credential, an HTTP embedding endpoint, or configured Qdrant.
import { Database } from 'bun:sqlite'
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { GrowthTextSchema, type MemoryEmbeddingRequest } from '@hapi/protocol/schemas'
import { GrowthStore } from '../src/store/growth'
import { embedMemory } from '../../cli/src/modules/projectMemory/embed'

const backend = z.enum(['local', 'adaptive', 'semantic']).parse(process.argv[2])
const mode = z.enum(['auto', 'mcp']).parse(process.argv[3])
const projectKey = z.string().regex(/^[a-z0-9_-]{1,40}$/i)
const { notes, cases } = z.object({
    notes: z.array(z.object({ project: projectKey, text: GrowthTextSchema })).min(1).max(128),
    cases: z.array(z.object({ project: projectKey, query: GrowthTextSchema })).min(1).max(150)
}).parse(await Bun.file(process.argv[4]).json())
const env = {
    SHAPI_MEMORY_LOCAL_PYTHON: process.env.SHAPI_MEMORY_LOCAL_PYTHON,
    SHAPI_MEMORY_LOCAL_GGUF: process.env.SHAPI_MEMORY_LOCAL_GGUF,
    SHAPI_MEMORY_IDLE_SECONDS: '2'
}
if (backend !== 'local' && (!env.SHAPI_MEMORY_LOCAL_PYTHON || !env.SHAPI_MEMORY_LOCAL_GGUF)) {
    throw Error('Supply an explicit local Python interpreter and GGUF model')
}
const db = new Database(':memory:')
const store = new GrowthStore(db, '')
const owner = { namespace: 'bench', workspaceId: crypto.randomUUID(), userId: 1 }
const project = (key: string) => ({ machineId: 'bench', path: '/bench/' + key })
store.apply(owner, { action: 'enable', enabled: true })
store.apply(owner, { action: 'retrieval', backend, auto: true })
const now = Date.now()
for (const note of notes) {
    const p = project(note.project)
    if (!store.apply(owner, { action: 'remember', project: p, scope: 'project', text: note.text }, now, { path: p.path })) {
        throw Error('Fixture rejected')
    }
}
const health = store.view(owner).retrieval
if (!health?.fts || health.active !== notes.length) throw Error('Incomplete fixture')
let requests = 0, inputs = 0
async function embed(input: MemoryEmbeddingRequest) {
    requests++
    inputs += input.texts.length
    const result = await embedMemory(input, { async useCredential() { throw Error('No secrets') } }, env)
    if (!result) throw Error('Model unavailable')
    return result
}
const rss = () => process.memoryUsage.rss() / 1048576
// Sample only between passes, never in a timed query. ps reports KiB on Mac/Linux.
function childMiB() {
    const rows = execFileSync('ps', ['-A', '-o', 'ppid=,rss=,comm='], { encoding: 'utf8' })
    return rows.split('\n').reduce((sum, line) => {
        const [parent, kb, ...command] = line.trim().split(/\s+/)
        return Number(parent) === process.pid && /python/i.test(command.join(' ')) ? sum + Number(kb) / 1024 : sum
    }, 0)
}
const passes = []
for (let i = 0; i < 3; i++) {
    const answers: number[][] = []
    const times: number[] = []
    const calls: number[] = []
    requests = inputs = 0
    const cpu = process.cpuUsage()
    for (const [index, c] of cases.entries()) {
        const p = project(c.project)
        const before = requests
        const t = performance.now()
        const result = await store.recall(owner, p, { path: p.path }, c.query, mode, embed,
            mode === 'auto' ? new AbortController().signal : undefined)
        times.push(performance.now() - t)
        if (!result || requests > before + 1) throw Error('Invalid recall')
        if (requests !== before) calls.push(index)
        answers.push(result.items.map(item => {
            const id = notes.findIndex(n => n.project === c.project && item.text === n.text)
            if (id < 0) throw Error('Scope violation')
            return id
        }))
    }
    const delta = process.cpuUsage(cpu)
    const state = store.view(owner).retrieval
    passes.push({ answers, times, calls, requests, inputs, cpuMs: (delta.user + delta.system) / 1000,
        rss: rss(), childMiB: childMiB(), state })
}
const storage = db.query('SELECT coalesce(sum(length(vector)),0) bytes FROM memory_vectors').get()
if (backend !== 'local') await Bun.sleep(2300)
console.log(JSON.stringify({ backend, mode, passes, idleRss: rss(), idleChildMiB: childMiB(), storage }))
db.close()
