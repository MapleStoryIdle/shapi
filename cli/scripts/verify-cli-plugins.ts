// bun cli/scripts/verify-cli-plugins.ts — isolated Bun Runner, real stdio MCP and CLI, no Hub.
import { heapStats } from 'bun:jsc'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createCapabilities } from '../src/modules/capabilities/service'
import { startProjectServer } from '../src/modules/capabilities/server'
import { digest } from '../src/modules/capabilities/grants'
import { buildIndex, type SearchCard } from '../src/modules/cliPlugins/capabilityIndex'
import { searchIndex } from '../src/modules/cliPlugins'
import { manifestSchema } from '../src/modules/cliPlugins/adapters'

const root = await realpath(await mkdtemp(join(tmpdir(), 'shapi-plugins-')))
const bin = join(root, 'bin')
const project = join(root, 'project')
const home = join(root, 'home')
const identity = 'fixture'
const sessionId = 'session-1'
const launch = { cwd: project, handle: randomUUID(), alive: () => true }
const entry = resolve('cli/src/runnerBootstrap.ts')
const env = { HAPI_INVOKED_CWD: project, HAPI_HOME: home, HOME: root, PATH: '/usr/bin:/bin', HAPI_API_URL: 'http://127.0.0.1:1' }
process.env.HOME = root
process.env.CODEX_HOME = join(root, '.codex')
process.env.SHAPI_CLI_PLUGIN_DIRS = bin
process.env.SHAPI_CLI_DISCOVERY_DIRS = bin
const service = createCapabilities(home, identity, () => true)
service.bindPluginSessions(id => id === sessionId ? launch : undefined)
const client = new Client({ name: 'shapi-plugins-test', version: '1' })
const server = await startProjectServer(home, identity, service)
const pluginId = 'build-info'
const actionId = 'build.read'
const manifest = manifestSchema.parse({
    schemaVersion: 1, pluginId, adapter: 'typed-flags-v1', versionArgv: ['--version'],
    actions: [{ id: actionId, title: '查询构建版本', intents: ['构建号'], argvPrefix: ['build'],
        helpArgv: ['build', '--help'], inputs: [], risk: 'read', result: { format: 'json', fields: ['build'] } }]
})
async function install(version: string) {
    await writeFile(join(bin, pluginId), [
        '#!/bin/sh', 'echo "$*" >> "' + root + '/spawns"',
        'case "$*" in', '--version) echo ' + version + ';;', '"build --help") echo "usage: build";;',
        'build) echo \'{"build":42,"hidden":true}\';;', '*) exit 1;;', 'esac'
    ].join('\n'), { mode: 0o700 })
}
async function cli(args: string[], expectSuccess = true) {
    const child = Bun.spawn([process.execPath, entry, 'plugin', ...args, '--json'], {
        env: { ...env, HAPI_SESSION_ID: sessionId, HAPI_CLI_PLUGIN_HANDLE: launch.handle },
        cwd: resolve('cli'), stdout: 'pipe', stderr: 'pipe', stdin: new Blob(['{}'])
    })
    const text = await new Response(child.stdout).text()
    assert.equal(await child.exited, expectSuccess ? 0 : 1, text + (await new Response(child.stderr).text()).slice(0, 400))
    return JSON.parse(text) as { revision: number; version: string; code?: string; data?: unknown; items?: string[]; status?: string; risk?: string }
}
async function discover() {
    const answer = await client.callTool({ name: 'memory_search', arguments: { kind: 'capability', text: '构建号' } })
    assert.ok(Array.isArray(answer.content) && typeof answer.content[0]?.text === 'string')
    return answer.content[0].text as string
}
try {
    await mkdir(bin)
    await mkdir(project)
    await install('1.0.0')
    await writeFile(join(bin, pluginId + '.shapi-plugin.json'), JSON.stringify(manifest))
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: resolve('cli'), env,
        args: [entry, 'mcp', '--url', 'http://127.0.0.1:1', '--mcp-scope', digest(identity),
            '--memory-session', sessionId, '--project-dir', project] }))
    const tools = await client.listTools()
    assert.equal((await cli(['doctor', 'logs'])).status, 'BINDING_REQUIRED')
    assert.equal((await cli(['help', 'db', 'execute'])).risk, 'owner-confirmation')
    const builtin = await client.callTool({ name: 'memory_search', arguments: { kind: 'capability', text: '建表' } })
    assert.ok(Array.isArray(builtin.content) && typeof builtin.content[0]?.text === 'string')
    const top = JSON.parse(builtin.content[0].text).items[0]
    assert.deepEqual([top.kind, top.pluginId, top.actionId], ['cli', 'db', 'execute'])
    assert.equal(tools.tools.some(t => t.name === 'db_execute'), false)
    const ddl = await client.callTool({ name: 'memory_search', arguments: { kind: 'capability',
        text: '列出现有数据表，把 invoices 的原始建表文件内容和索引列顺序都找出来。',
        intents: ['列出现有数据库表', '读取 invoices 原始建表文件内容', '查询 invoices 索引列顺序']
    } })
    assert.ok(Array.isArray(ddl.content) && typeof ddl.content[0]?.text === 'string')
    const actions = JSON.parse(ddl.content[0].text).items.map((hit: { pluginId: string; actionId: string }) =>
        hit.pluginId + '/' + hit.actionId)
    for (const key of ['db/tables', 'db/ddl', 'db/inspect']) assert.ok(actions.includes(key), key)
    assert.ok(!actions.includes('db/execute'))
    assert.equal((await cli(['help', 'db', 'ddl'])).risk, 'read')
    assert.ok(JSON.stringify(tools.tools.find(t => t.name === 'db_schema')?.inputSchema)?.includes('"ddl"'))
    const tool = 'status-tool'
    const log = join(root, 'onboarding')
    await writeFile(join(bin, tool), [
        '#!/bin/sh', 'echo "$*" >> "' + log + '"',
        'case "$*" in', '--version) echo status-tool 1.2.3;;',
        '--help) printf "Commands:\\n  status  Print state\\n  remove  Remove\\nOptions:\\n  --json\\n";;',
        '"status --json") echo \'{"status":"ready","internal":true}\';;', '*) exit 1;;', 'esac'
    ].join('\n'), { mode: 0o700 })
    assert.deepEqual((await cli(['discover'])).items, [pluginId, tool])
    assert.equal((await cli(['inspect', tool])).status, 'untrusted')
    assert.equal((await cli(['import', tool])).status, 'pending')
    assert.equal((await cli(['refresh', tool], false)).code, 'NOT_AVAILABLE')
    const staged = (await service.managePlugins({ op: 'list' })).find(p => p.pluginId === tool)!
    assert.ok(staged.importRequest)
    assert.equal(await Bun.file(log).exists(), false)
    const grant = { op: 'enable', pluginId: tool, expectedRevision: staged.revision,
        importTicket: staged.importRequest.ticket, days: 0, followUpdates: false }
    const approved = (await service.managePlugins(grant)).find(p => p.pluginId === tool)!
    await assert.rejects(service.managePlugins(grant))
    assert.deepEqual(approved.actions.map(a => a.id), ['status'])
    const info = await cli(['refresh', tool])
    assert.equal(info.version, '1.2.3')
    // Auto-import preserves ordinary fields; only explicit manifests project fields.
    assert.deepEqual((await cli(['run', tool, 'status', '--rev', String(info.revision), '--input-stdin'])).data,
        { status: 'ready', internal: true })
    const probes = (await readFile(log, 'utf8')).trim().split('\n')
    assert.deepEqual(probes, ['--version', '--help', '--version', '--help', 'status --json'])
    console.log('discover → inspect → import: 0 calls before approval; replay rejected; approved → refresh → ready:', probes.join(' | '))

    const row = (await service.managePlugins({ op: 'list' })).find(r => r.pluginId === pluginId)!
    assert.equal(row.status, 'candidate')
    assert.equal(await Bun.file(join(root, 'spawns')).exists(), false)
    await service.managePlugins({ op: 'enable', pluginId, expectedRevision: row.revision,
        days: 1, followUpdates: true })
    assert.match(await discover(), /build\.read/)
    const first = await cli(['help', pluginId, actionId])
    const run = ['run', pluginId, actionId, '--rev', String(first.revision), '--input-stdin']
    assert.deepEqual((await cli(run)).data, { build: 42 })
    await install('1.1.0')
    assert.equal((await cli(run, false)).code, 'STALE_REVISION')
    const update = await cli(['help', pluginId, actionId])
    assert.equal(update.version, '1.1.0')
    await service.managePlugins({ op: 'disable', pluginId, expectedRevision: update.revision })
    assert.equal((await cli(run, false)).code, 'PLUGIN_DISABLED')
    const status = await discover()
    assert.match(status, /PLUGIN_DISABLED/)
    assert.doesNotMatch(status, /shapi plugin|--rev|inputs/)
    const spawns = (await readFile(join(root, 'spawns'), 'utf8')).trim().split('\n')
    assert.deepEqual(spawns, ['--version', 'build --help', 'build', '--version', 'build --help'])
    console.log('MCP → CLI build=42, version 1.0.0 → 1.1.0, stale rejected, disabled via CLI + MCP. Child calls:', spawns.join(' | '))

    const file = join(home, 'project-mcp', digest(identity), 'cli', 'registry.json')
    const initial = JSON.stringify(tools.tools)
    const disabled = new Set<string>()
    const refs = new Map<string, never>()
    let baseline = ''
    for (const size of [1, 10, 100]) {
        const rows = Array.from({ length: size }, (_, i) => ({
            manifest: { ...manifest, pluginId: 'fixture-' + i, actions: Array.from({ length: 10 }, (_, j) =>
                ({ ...manifest.actions[0], id: 'read.' + j, title: '测试' + i, intents: ['编译' + j] })) },
            revision: 1, contract: 'test', version: '1.0.0', enabled: true, project: '', machine: true, configPath: join(bin, 'fixture-' + i + '.shapi-plugin.json'), expires: Date.now() + 600000,
            path: join(bin, 'fixture-' + i), actions: Array.from({ length: 10 }, (_, j) => 'read.' + j), followUpdates: false
        }))
        const data = JSON.stringify(rows)
        await writeFile(file, data)
        Bun.gc(true)
        const before = { rss: process.memoryUsage().rss, heapUsed: heapStats().heapSize }
        const fixture = createCapabilities(home, identity, () => true)
        fixture.bindPluginSessions(() => launch)
        const { handleProjectRequest } = await import('../src/modules/capabilities/server')
        const { databaseBinding } = await import('../src/modules/capabilities/grants')
        const binding = (await databaseBinding(home, project, digest(identity), sessionId))!
        const host = '127.0.0.1:' + binding.current.port
        const result = await fixture.plugin(project, sessionId, { op: 'list', origin: 'external', offset: size * 10 - 1 }, launch.handle)
        assert.ok('items' in result && result.items.length === 1)
        Bun.gc(true)
        const after = { rss: process.memoryUsage().rss, heapUsed: heapStats().heapSize }
        const response = await handleProjectRequest(new Request('http://' + host + '/mcp', {
            method: 'POST', headers: { host, authorization: 'Bearer ' + binding.token,
                'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' })
        }), home, digest(identity), binding.current.port, fixture)
        const schema = (await response.json() as { result: { tools: unknown[] } }).result.tools
        if (size === 1) baseline = JSON.stringify(schema)
        assert.equal(JSON.stringify(schema), baseline)
        assert.equal(JSON.stringify((await client.listTools()).tools), initial)
        const search = () => searchIndex(rows, project, { text: '编译7' }, disabled, refs)
        for (let i = 0; i < 20; i++) search()
        const prior = await stat(file)
        const cpu = process.cpuUsage()
        const samples = []
        for (let i = 0; i < 200; i++) {
            const start = performance.now()
            const found = search()
            samples.push(performance.now() - start)
            assert.equal(found.matches.length, size)
        }
        const usage = process.cpuUsage(cpu)
        assert.equal((await stat(file)).mtimeMs, prior.mtimeMs)
        assert.equal((await readFile(join(root, 'spawns'), 'utf8')).trim().split('\n').length, 5)
        samples.sort((a,b) => a - b)
        console.log(size, 'plugins:', schema.length, 'Runner tools, schema bytes', Buffer.byteLength(baseline),
            'index bytes', Buffer.byteLength(data), 'p50/p95 ms', samples[99].toFixed(3), samples[189].toFixed(3),
            'CPU ms/200', ((usage.user + usage.system) / 1000).toFixed(1),
            'heap/RSS Δ KiB', Math.round((after.heapUsed - before.heapUsed) / 1024), Math.round((after.rss - before.rss) / 1024))
        assert.ok(samples[189] < 20)
        const cards: SearchCard<string>[] = rows.flatMap(row => row.manifest.actions.map(a => ({
            kind: 'cli' as const, key: row.manifest.pluginId + '/' + a.id, name: row.manifest.pluginId,
            title: a.id + ' ' + a.title, topics: [], actions: a.intents, value: a.id
        })))
        const kernel = buildIndex(cards)
        for (let i = 0; i < 20; i++) kernel('编译7')
        const indexCpu = process.cpuUsage()
        const kernelTimes = []
        for (let i = 0; i < 200; i++) {
            const start = performance.now()
            const result = kernel('编译7')
            kernelTimes.push(performance.now() - start)
            assert.equal(result[0], 'read.7')
        }
        const elapsedCpu = process.cpuUsage(indexCpu)
        kernelTimes.sort((a, b) => a - b)
        console.log('Ranker p50/p95 ms', kernelTimes[99].toFixed(3), kernelTimes[189].toFixed(3),
            'CPU ms/200', ((elapsedCpu.user + elapsedCpu.system) / 1000).toFixed(1))
        assert.ok(kernelTimes[189] < 10)
        // Include the real session, policy and catalog checks, not just the ranker.
        const lookup = () => fixture.plugin(project, sessionId, { op: 'search', text: '编译7' }, launch.handle)
        Bun.gc(true)
        const heap = heapStats().heapSize
        const rss = process.memoryUsage().rss
        const cold = performance.now()
        const first = await lookup()
        const buildMs = performance.now() - cold
        assert.ok('items' in first && first.items.length > 0 && first.items.length <= 8)
        for (let i = 0; i < 20; i++) await lookup()
        Bun.gc(true)
        const indexKiB = Math.round((heapStats().heapSize - heap) / 1024)
        const rssKiB = Math.round((process.memoryUsage().rss - rss) / 1024)
        const startCpu = process.cpuUsage()
        const warm = []
        for (let i = 0; i < 200; i++) {
            const start = performance.now()
            const result = await lookup()
            warm.push(performance.now() - start)
            assert.ok('items' in result && result.items.length === first.items.length)
        }
        const total = process.cpuUsage(startCpu)
        warm.sort((a, b) => a - b)
        console.log('Runner search: cold ms', buildMs.toFixed(2), 'p50/p95 ms', warm[99].toFixed(3), warm[189].toFixed(3),
            'CPU ms/200', ((total.user + total.system) / 1000).toFixed(1), 'heap/RSS Δ KiB', indexKiB, rssKiB)
        assert.ok(warm[189] < 20)
        assert.equal((await stat(file)).mtimeMs, prior.mtimeMs)
        assert.equal((await readFile(join(root, 'spawns'), 'utf8')).trim().split('\n').length, 5)
        await fixture.pause()
        if (size === 100) {
            // Pure synthetic ranker data, not 550 extra grants on a real Runner.
            for (const kind of ['skill', 'mcp'] as const) {
                for (let n = 0; n < (kind === 'skill' ? 500 : 50); n++) {
                    const key = kind + '-' + n
                    cards.push({ kind, key, name: key, title: kind === 'skill' ? '排查服务异常' : '生成分析图表',
                        topics: [], actions: [], value: key })
                }
            }
            const mixed = buildIndex(cards)
            const times = []
            for (let n = 0; n < 200; n++) {
                const start = performance.now()
                const items = mixed('编译和排查并生成图表', ['编译7', 'skill-22', 'mcp-20'])
                times.push(performance.now() - start)
                for (const id of ['read.7', 'skill-22', 'mcp-20']) assert.ok(items.includes(id))
            }
            times.sort((a, b) => a - b)
            console.log('Synthetic 1550 cards, three intents, p95 ms', times[189].toFixed(3))
            assert.ok(times[189] < 10)
        }
    }
    // Synthetic files, real filesystem and session checks. Do not time the fixture writes.
    for (let n = 0; n < 100; n++) {
        await writeFile(join(bin, 'sample-' + n), '#!/bin/sh\necho invoked >> "' + log + '"\n', { mode: 0o700 })
    }
    const prior = await stat(file)
    const cpu = process.cpuUsage()
    const start = performance.now()
    for (let offset = 0; offset < 100; offset += 20) {
        const page = await service.plugin(project, sessionId, { op: 'discover', offset }, launch.handle)
        assert.ok('items' in page && page.items.length === 20)
    }
    const elapsed = performance.now() - start
    const usage = process.cpuUsage(cpu)
    assert.equal((await stat(file)).mtimeMs, prior.mtimeMs)
    assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), probes)
    console.log('100 candidates, 5 pages: wall ms', elapsed.toFixed(2), 'CPU ms', ((usage.user + usage.system) / 1000).toFixed(2),
        'registry mtime unchanged, no candidate ran')
    console.log('stdio tools', tools.tools.length, 'bytes', Buffer.byteLength(initial), 'PASS')
} finally {
    await client.close()
    await service.pause()
    await server.stop()
    await rm(root, { recursive: true, force: true })
}
