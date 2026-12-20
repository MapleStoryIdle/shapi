// bun hub/scripts/benchmarkMemoryTools.ts — bounded, synthetic; no Hub/Runner network.
import assert from 'node:assert/strict'
import { Database } from 'bun:sqlite'
import { GrowthStore } from '../src/store/growth'
import type { MemoryEmbeddingRequest } from '@hapi/protocol/schemas'

const db = new Database(':memory:')
const store = new GrowthStore(db, '')
const owner = { namespace: 'fixture', workspaceId: 'fixture', userId: 1 }
const project = { machineId: 'test', path: '/repo' }
const context = { path: project.path }
const text = '本仓库生产排障使用工具箱，先检查运行日志'
store.apply(owner, { action: 'enable', enabled: true })
store.apply(owner, { action: 'retrieval', backend: 'semantic', auto: true })
for (let i = 0; i < 240; i++) {
    const path = '/project/' + i % 12
    assert.ok(store.apply(owner, { action: 'remember', project: { ...project, path }, scope: 'project',
        text: '排查库存差异时先确认项目编号 ' + i, topic: '库存 ' + i }, Date.now(), { path }))
}
assert.ok(store.apply(owner, { action: 'remember', scope: 'project', project, text }, Date.now(), context))
let calls = 0
let active = 0
let peak = 0
async function mock(input: MemoryEmbeddingRequest) {
    calls++
    peak = Math.max(peak, ++active)
    try {
        return { model: 'f'.repeat(64), vectors: input.texts.map(() => [1, 0, 0, 0, 0, 0, 0, 0]) }
    } finally { active-- }
}
const query = (sessionId?: string) => store.recall(owner, project, context, '生产排障', 'mcp', mock, undefined, undefined, { sessionId })
async function measure(label: string, run: () => Promise<void>) {
    calls = peak = 0
    const times: number[] = []
    const cpu = process.cpuUsage()
    const io = process.resourceUsage()
    const rss = process.memoryUsage().rss
    for (let i = 0; i < 30; i++) {
        const begin = performance.now()
        await run()
        times.push(performance.now() - begin)
    }
    const used = process.cpuUsage(cpu)
    const end = process.resourceUsage()
    times.sort((a,b) => a - b)
    console.log(label, { p50_ms: +times[14].toFixed(3), p95_ms: +times[28].toFixed(3),
        cpu_ms: (used.user + used.system) / 1000, mockRPC: calls, peak,
        rssDeltaKiB: Math.round((process.memoryUsage().rss - rss) / 1024),
        fsRead: end.fsRead - io.fsRead, fsWrite: end.fsWrite - io.fsWrite })
}
await query()
await measure('no session cache', async () => { assert.equal((await query())?.items[0]?.text, text) })
assert.equal(calls, 30)
await measure('managed same question', async () => { assert.equal((await query('test'))?.items[0]?.text, text) })
assert.equal(calls, 1)
await measure('directory first page', async () => {
    const page = store.catalog(owner, { offset: 0, term: '' })
    assert.equal(page?.items.length, 20)
    assert.equal(page?.folders.length, 13)
})
db.close()
