// bun cli/scripts/bench-builtin-cli.ts — one isolated process per sample, no business hosts.
import assert from 'node:assert/strict'
import { mkdtemp, realpath, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPlugins } from '../src/modules/cliPlugins'
import { createCredentialVault } from '../src/modules/credentials'
import { digest } from '../src/modules/capabilities/grants'

const dir = await realpath(await mkdtemp(join(tmpdir(), 'cli-bench-')))
let calls = 0
const plugins = createPlugins(dir, digest('bench'), createCredentialVault(dir, 'bench'), () => true, async () => {
    calls++
    return { ok: false, error: 'db_unavailable' }
})
const query = () => plugins.invoke(dir, { op: 'search', text: '数据库表结构' }, () => true)
try {
    await query()
    // Copy this harness to the pre-change tree and set BEFORE=1 for the old approval path.
    if (process.env.BEFORE === '1') {
        const db = (await plugins.manage({ op: 'list' })).find(i => i.pluginId === 'db')!
        await plugins.manage({ op: 'enable', pluginId: 'db', expectedRevision: db.revision,
            actions: ['tables', 'schema'], project: dir, days: 0, followUpdates: false })
    }
    for (let i = 0; i < 20; i++) await query()
    Bun.gc(true)
    const start = process.resourceUsage()
    const t = performance.now()
    let size = 0
    for (let i = 0; i < 500; i++) size += Buffer.byteLength(JSON.stringify(await query()))
    const end = process.resourceUsage()
    const ms = Math.round(performance.now() - t)
    const files = (await readdir(dir, { recursive: true })).filter(i => i.endsWith('.json')).length
    console.log(JSON.stringify({
        ms, cpuMs: Math.round((end.userCPUTime + end.systemCPUTime - start.userCPUTime - start.systemCPUTime) / 1000),
        rssMiB: Math.round(end.maxRSS / (process.platform === 'darwin' ? 1048576 : 1024)),
        fsWrite: end.fsWrite - start.fsWrite, files, avgBytes: size / 500, calls
    }))
    assert.equal(calls, 0)
    if (process.env.BEFORE !== '1') assert.equal(files, 0)
    assert.ok(size / 500 > 100 && size / 500 <= 1536)
    if (process.argv.includes('--logs')) await benchmarkLogs()
} finally {
    plugins.stop()
    await rm(dir, { recursive: true, force: true })
}
async function benchmarkLogs() {
    const line = new Date(Date.now() - 2000).toISOString() + ' ERROR abc ' + 'x'.repeat(160) + '\n'
    const payload = line.repeat(900)
    let requests = 0
    let active = 0
    let peak = 0
    const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(request) {
            if (new URL(request.url).pathname !== '/containers/test/logs') return new Response(null, { status: 404 })
            requests++
            peak = Math.max(peak, ++active)
            await Bun.sleep(requests > 10 ? 25 : 1)
            active--
            return new Response(payload)
        }
    })
    const pluginId = 'logs'
    try {
        const item = (await plugins.manage({ op: 'list' })).find(r => r.pluginId === pluginId)!
        const configured = await plugins.manage({ op: 'bindLogs', pluginId, expectedRevision: item.revision, binding: {
            root: dir, source: 'sample', provider: 'docker', container: 'test', environment: 'test', origin: server.url.origin
        } })
        const revision = configured.find(r => r.pluginId === pluginId)!.revision
        const path = join(dir, 'project-mcp', digest('bench'), 'cli', 'registry.json')
        const before = await stat(path)
        const search = () => plugins.invoke(dir, { op: 'run', pluginId, actionId: 'search', revision,
            input: { source: 'sample', contains: 'ERROR', limit: 100 } }, () => true)
        assert.equal(requests, 0)
        const start = process.resourceUsage()
        let maxReplyBytes = 0
        for (let i = 0; i < 10; i++) {
            const result = await search()
            assert.ok(result.ok && 'truncated' in result && result.truncated)
            maxReplyBytes = Math.max(maxReplyBytes, Buffer.byteLength(JSON.stringify(result)))
        }
        const end = process.resourceUsage()
        assert.equal(requests, 10)
        const batch = await Promise.all([search(), search(), search(), search()])
        assert.equal(batch.filter(r => !r.ok && r.code === 'BUSY').length, 1)
        assert.equal(batch.filter(r => r.ok).length, 3)
        assert.equal(requests, 13)
        assert.equal(peak, 3)
        assert.ok(maxReplyBytes > 12288 && maxReplyBytes <= 100 * 1024)
        assert.equal((await stat(path)).mtimeMs, before.mtimeMs)
        console.log(JSON.stringify({ logResponseBytes: Buffer.byteLength(payload), maxReplyBytes, requests, peak,
            cpuMsForTen: Math.round((end.userCPUTime + end.systemCPUTime - start.userCPUTime - start.systemCPUTime) / 1000),
            fsWrite: end.fsWrite - start.fsWrite, registryBytes: before.size,
            peakRssDeltaMiB: Math.round((end.maxRSS - start.maxRSS) / (process.platform === 'darwin' ? 1048576 : 1024)) }))
    } finally { await server.stop(true) }
}
