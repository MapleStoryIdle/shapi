// bun hub/scripts/benchmarkGrowthModes.ts [off|learn|search|both|auto].
// In-process HTTP + actual Git subprocesses, no production DB, Hub or model calls.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import type { GrowthView } from '@hapi/protocol/schemas'
import { GrowthStore } from '../src/store/growth'
import { autoRecall } from '../src/web/routes/autoRecall'
import { createGrowthRoutes } from '../src/web/routes/growth'
import type { WebAppEnv } from '../src/web/middleware/auth'
import { memoryContext } from '../../cli/src/modules/projectMemory/context'
import { matchGrowth, observeGrowth } from '../../web/src/components/growth/signals'

const short = process.argv.includes('--short')
const mode = process.argv[2] ?? 'both'
const learning = ['learn', 'both', 'auto'].includes(mode)
const search = ['search', 'both', 'auto'].includes(mode)
const auto = mode === 'auto'
const owner = { namespace: 'benchmark', workspaceId: 'isolated', userId: 1 }
const path = realpathSync(mkdtempSync(join(tmpdir(), 'shapi-memory-modes-')))
const project = { machineId: 'machine', path }
const db = new Database(':memory:')
const store = new GrowthStore(db, '')
const round = (n: number) => Number(n.toFixed(3))
const warmup = short ? 0 : 5
const opens = short ? 1 : 40
const turns = short ? 5 : 40
async function rss() {
    Bun.gc(true)
    await Bun.sleep(250)
    Bun.gc(true)
    return round(process.memoryUsage.rss() / 1048576)
}
async function measure(fn: (i: number) => unknown, count: number) {
    const samples: number[] = []
    for (let i = 0; i < count + warmup; i++) {
        const start = performance.now()
        await fn(i)
        if (i >= warmup) samples.push(performance.now() - start)
    }
    samples.sort((a, b) => a - b)
    return [round(samples[Math.floor(count / 2)]), round(samples[Math.ceil(count * 0.95) - 1])]
}

try {
    execFileSync('git', ['init', '-q'], { cwd: path })
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.invalid/team/demo.git'], { cwd: path })
    const context = await memoryContext(path)
    store.apply(owner, { action: 'enable', enabled: true })
    for (let i = 0; i < 160; i++) {
        store.apply(owner, { action: 'remember', project, scope: 'project',
            text: i === 159 ? '本项目收尾时优先混合部署' : '移动端控件布局回归需检查安全区边界场景' + i
        }, Date.now(), context)
    }
    const blocks = (end: number) => Array.from({ length: 8 }, (_, j) => {
        const id = String(end - j)
        const common = { localId: null, createdAt: Date.now() }
        return [
            { ...common, id: 'u' + id, kind: 'user-text' as const, text: '不要忘记检查页面边距与背景色' + id },
            { ...common, id: 'a' + id, kind: 'agent-text' as const, text: '已经检查了手机和电脑两端的显示效果' }
        ]
    }).flat()
    // Warm a full candidate queue and deduplication ring, including in off runs.
    for (let i = 8; i <= 1024; i += 8) {
        store.apply(owner, { action: 'observe', project, sessionId: 's', source: 'managed', observations: observeGrowth(blocks(i)) })
    }
    store.apply(owner, { action: 'retrieval', backend: 'local', auto })
    store.apply(owner, { action: 'enable', feature: 'learning', enabled: learning })
    store.apply(owner, { action: 'enable', feature: 'search', enabled: search })
    let probes = 0
    const resolve = async () => { probes++; return memoryContext(path) }
    const engine = { projectMemoryContext: resolve, memoryEmbed: async () => { throw Error('unexpected embedding') } }
    const app = new Hono<WebAppEnv>()
    app.use('*', (c, next) => {
        c.set('namespace', owner.namespace)
        c.set('workspaceId', owner.workspaceId)
        c.set('userId', owner.userId)
        return next()
    })
    app.route('/growth', createGrowthRoutes(store, resolve))
    const post = (body: unknown, suffix = '') => app.request('/growth' + suffix, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    })
    const startMiB = await rss()
    let json = ''
    const preview = await measure(async () => { json = await (await post(project, '/active')).text() }, opens)
    const view = JSON.parse(json) as GrowthView<true>
    if (view.enabled !== learning || view.searchEnabled !== search || view.items.length !== (search ? 128 : 0)) throw Error('bad mode')
    const query = '把改动发到服务器'
    const draft = search ? await measure(() => matchGrowth(view.items, query), turns * 5) : null
    const observe = learning ? await measure(async i => {
        const observations = observeGrowth(blocks(i + 1025))
        const result = await post({ action: 'observe', source: 'managed', sessionId: 's', project, observations })
        if (!result.ok) throw Error('observation rejected')
    }, short ? turns : turns * 2) : null
    const send = await measure(async () => {
        const text = await autoRecall(store, engine, owner, project, query)
        if (auto !== text.includes('〔SHAPI')) throw Error('bad reference')
    }, turns)
    if (probes !== Number(search) * (opens + warmup) + Number(auto) * (turns + warmup)) throw Error('unexpected Git call')
    const rssMiB = await rss()
    // Measure retained decoded data in a clean V8 isolate, not the Bun process
    // already warmed by Git, ranking and SQLite. Excludes React / query objects.
    const previewKiB = Number(execFileSync('node', ['--expose-gc', '-e', `
        const text = require('node:fs').readFileSync(0, 'utf8')
        for (let i = 0; i < 20; i++) JSON.parse(text)
        gc()
        const before = process.memoryUsage().heapUsed
        const pages = Array.from({ length: 300 }, () => JSON.parse(text))
        gc()
        console.log(((process.memoryUsage().heapUsed - before) / pages.length / 1024).toFixed(2))
        if (!pages[0].items) throw Error('invalid page')
    `], { input: json, encoding: 'utf8' }))
    console.log(JSON.stringify({ mode, preview, draft, send, observe, bytes: Buffer.byteLength(json), previewKiB, startMiB, rssMiB, probes }))
} finally {
    db.close()
    rmSync(path, { recursive: true })
}
