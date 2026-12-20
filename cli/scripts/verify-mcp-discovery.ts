// Opt-in integration check. Requires two trusted, enabled local TapTap stdio installations.
// Real SHAPI MCP and CLI subprocesses; temporary Runner grants, no Hub or Codex mutations.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createCapabilities } from '../src/modules/capabilities/service'
import { startProjectServer } from '../src/modules/capabilities/server'
import { digest } from '../src/modules/capabilities/grants'
const root = await realpath(await mkdtemp(join(tmpdir(), 'shapi-plugins-')))
const bin = join(root, 'bin')
const project = join(root, 'project')
const home = join(root, 'home')
const identity = 'fixture'
const sessionId = 'session-1'
const launch = { cwd: project, handle: randomUUID(), alive: () => true }
const entry = resolve('cli/src/runnerBootstrap.ts')
const env = { HAPI_INVOKED_CWD: project, HAPI_HOME: home, HOME: root, PATH: '/usr/bin:/bin', HAPI_API_URL: 'http://127.0.0.1:1' }
process.env.SHAPI_CLI_PLUGIN_DIRS = bin
process.env.SHAPI_CLI_DISCOVERY_DIRS = bin
const service = createCapabilities(home, identity, () => true)
service.bindPluginSessions(id => id === sessionId ? launch : undefined)
const client = new Client({ name: 'shapi-plugins-test', version: '1' })
const server = await startProjectServer(home, identity, service)
async function cli(args: string[]) {
    const child = Bun.spawn([process.execPath, entry, 'plugin', ...args, '--json'], {
        env: { ...env, HAPI_SESSION_ID: sessionId, HAPI_CLI_PLUGIN_HANDLE: launch.handle },
        cwd: resolve('cli'), stdout: 'pipe', stderr: 'pipe', stdin: new Blob(['{}'])
    })
    const text = await new Response(child.stdout).text()
    assert.equal(await child.exited, 0, args[0] + ': ' + JSON.parse(text).code)
    return JSON.parse(text) as { items?: string[]; status?: string }
}

async function lookup(text: string) {
    const answer = await client.callTool({ name: 'memory_search', arguments: { kind: 'capability', text } })
    assert.ok(!answer.isError && Array.isArray(answer.content))
    return JSON.stringify(answer.content)
}

async function measure(label: string) {
    await lookup('TapTap H5')
    const start = performance.now()
    const cpu = process.cpuUsage()
    for (let i = 0; i < 20; i++) await lookup('TapTap H5')
    const cost = process.cpuUsage(cpu)
    console.log(label, '20 serial searches ms:', (performance.now() - start).toFixed(1),
        'Runner CPU ms:', (cost.user + cost.system) / 1000)
}

try {
    await mkdir(project)
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: resolve('cli'), env,
        args: [entry, 'mcp', '--url', 'http://127.0.0.1:1', '--mcp-scope', digest(identity),
            '--memory-session', sessionId, '--project-dir', project] }))
    const tools = await client.listTools()

    await measure('baseline')
    const discovered = await cli(['discover'])
    for (const pluginId of ['mcp-taptap-h5', 'mcp-taptap-maker']) {
        assert.ok(discovered.items?.includes(pluginId), 'Missing ' + pluginId)
        assert.equal((await cli(['inspect', pluginId])).status, 'untrusted')
        assert.equal((await cli(['import', pluginId])).status, 'pending')
        const candidate = (await service.managePlugins({ op: 'list' })).find(r => r.pluginId === pluginId)!
        assert.ok(candidate.mcp && candidate.importRequest)
        const rows = await service.managePlugins({ op: 'enable', pluginId, mcp: true,
            importTicket: candidate.importRequest.ticket, expectedRevision: candidate.revision, days: 1, followUpdates: false })
        const row = rows.find(r => r.pluginId === pluginId)!
        assert.equal(row.origin, 'external')
        assert.equal(row.actions.length, 0)
        console.log(pluginId, row.status, row.origin, 'SHAPI actions:', row.actions.length)
    }
    const file = join(home, 'project-mcp', digest(identity), 'cli/registry.json')
    const before = await stat(file)
    for (const [text, name] of [
        ['TapTap H5 广告接入', 'taptap-h5'],
        ['TapTap Maker 状态', 'taptap-maker']
    ] as const) {
        const json = await lookup(text)
        assert.ok(json.includes('serverName') && json.includes(name) && !json.includes('shapi plugin run'))
        assert.equal(json.match(/mcp-taptap-[a-z0-9]+/)?.[0], 'mcp-' + name)
        console.log(text, 'top 1:', name)
    }
    await measure('two external references')
    assert.equal(before.mtimeMs, (await stat(file)).mtimeMs)
    assert.equal(JSON.stringify((await client.listTools()).tools), JSON.stringify(tools.tools))
    console.log('SHAPI tools unchanged:', tools.tools.length, 'registry bytes:', before.size)
    const rows = await service.managePlugins({ op: 'list' })
    for (const [op, pluginId] of [['disable', 'mcp-taptap-h5'], ['unregister', 'mcp-taptap-maker']] as const) {
        const row = rows.find(r => r.pluginId === pluginId)!
        await service.managePlugins({ op, pluginId, expectedRevision: row.revision })
        assert.ok(!(await lookup('TapTap')).includes(pluginId))
        assert.ok(!(await cli(['discover'])).items?.includes(pluginId))
        console.log(op, pluginId, 'hidden')
    }
} finally {
    await client.close()
    await service.pause()
    await server.stop()
    await rm(root, { recursive: true, force: true })
}
