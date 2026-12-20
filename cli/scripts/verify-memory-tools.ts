// bun cli/scripts/verify-memory-tools.ts
// Real stdio + loopback MCP, disposable Runner home and Git checkout.
// The paired HTTP hop is replaced by an in-memory store; projectMemory.test
// independently exercises the DPoP boundary. Never opens a user session.
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { MemoryResultSchema } from '@hapi/protocol/schemas'
import { GrowthStore } from '../../hub/src/store/growth'
import { createCapabilities } from '../src/modules/capabilities/service'
import { startProjectServer } from '../src/modules/capabilities/server'
import { digest, issueGrant, loadEndpoint, revokeGrant } from '../src/modules/capabilities/grants'
import { memoryContext } from '../src/modules/projectMemory/context'

const root = await realpath(await mkdtemp(join(tmpdir(), 'shapi-memory-test-')))
const home = join(root, 'home')
const path = join(root, 'checkout')
const withCodex = process.argv.includes('--codex')
const identity = 'test-pairing'
const owner = { namespace: 'mock', workspaceId: 'isolated', userId: 1 }
const project = { machineId: 'fixture', path }
const db = new Database(':memory:')
const growth = new GrowthStore(db, '')
const sessionId = 'managed-test'
const text = 'Homebar 生产排障使用 DevCLI 日志工具'
const service = createCapabilities(home, digest(identity), () => true)
let requests = 0
// Optional native app-server check. Ephemeral thread, no turn/start or model invocation.
async function verifyCodex() {
    const temp = join(root, 'codex')
    await mkdir(temp)
    await writeFile(join(temp, 'config.toml'), [
        'check_for_update_on_startup = false', '[analytics]', 'enabled = false',
        '[mcp_servers.shapi]', 'command = ' + JSON.stringify(process.execPath),
        'args = ' + JSON.stringify([resolve('cli/src/runnerBootstrap.ts'), 'mcp', 'memory']),
        'cwd = ' + JSON.stringify(resolve('cli')),
        '[mcp_servers.shapi.env]', 'HAPI_HOME = ' + JSON.stringify(home),
        'HAPI_INVOKED_CWD = ' + JSON.stringify(path), 'HAPI_API_URL = "http://127.0.0.1:1"'
    ].join('\n'))
    const proc = spawn('codex', ['app-server', '--listen', 'stdio://'], {
        cwd: path, env: { PATH: process.env.PATH, CODEX_HOME: temp, HOME: root }, stdio: ['pipe', 'pipe', 'ignore']
    })
    const guard = setTimeout(() => proc.kill(), 25000)
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
    let seq = 0
    async function rpc(method: string, params: object) {
        const id = ++seq
        proc.stdin.write(JSON.stringify({ method, params, id }) + '\n')
        while (true) {
            const next = await lines.next()
            assert.ok(!next.done, 'app-server closed at ' + method)
            const response = JSON.parse(next.value) as { id?: number; result?: unknown; error?: { message: string } }
            if (response.id !== id) continue
            if (response.error) throw new Error(method + ': ' + response.error.message)
            return response.result
        }
    }
    try {
        await rpc('initialize', { clientInfo: { name: 'shapi_integration', version: '1' }, capabilities: { experimentalApi: true } })
        proc.stdin.write('{"method":"initialized"}\n')
        const start = await rpc('thread/start', { cwd: path, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never' }) as { thread: { id: string } }
        const threadId = start.thread.id
        const list = await rpc('mcpServerStatus/list', { threadId, serverName: 'shapi' }) as { data: { name: string; tools: Record<string, unknown> }[] }
        const tools = list.data.find(row => row.name === 'shapi')?.tools ?? {}
        assert.deepEqual(Object.keys(tools).sort(), ['memory_save', 'memory_search', 'memory_suggest'])
        for (const [tool, value] of [['memory_search', 'Homebar 生产排障'], ['memory_save', '原生助手写入需要人工审核'], ['memory_suggest', '先核对机器和仓库归属']]) {
            const result = await rpc('mcpServer/tool/call', { threadId, server: 'shapi', tool, arguments: { text: value } }) as { content: { text: string }[]; isError?: boolean }
            assert.ok(!result.isError)
            const data = MemoryResultSchema.parse(JSON.parse(result.content[0].text))
            if (tool === 'memory_search') assert.ok('items' in data && data.items[0]?.text === text)
            else assert.ok('pending' in data)
        }
        console.log('Codex app-server discovery and all three tool calls OK')
    } finally {
        clearTimeout(guard)
        proc.stdin.end()
        if (proc.exitCode === null && proc.signalCode === null) {
            const closed = once(proc, 'exit')
            proc.kill()
            await closed
        }
    }
}

const runner = await startProjectServer(home, identity, {
    ...service,
    async memory(input) {
        requests++
        assert.equal(input.context.path, path)
        assert.equal(input.sessionId, native ? undefined : sessionId)
        return input.request.action === 'search'
            ? growth.recall(owner, project, input.context, input.request.text, 'mcp', undefined, undefined, undefined, { sessionId: input.sessionId })
            : growth.mcp(owner, project.machineId, input)
    }
})
let native = false
try {
    execFileSync('git', ['init', '-q', path])
    execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'https://example.invalid/team/repo.git'])
    const context = await memoryContext(path)
    assert.ok(context.repository)
    db.exec('CREATE TABLE messages(id TEXT,session_id TEXT,local_id TEXT,invoked_at INTEGER)')
    growth.apply(owner, { action: 'enable', enabled: true })
    growth.enqueue({ owner, sessionId, ...project, context, remember: true }, sessionId, 'a', '记住：' + text, () => {
        db.query('INSERT INTO messages VALUES(?,?,?,1)').run('server', sessionId, 'a')
    })
    const current = await loadEndpoint(home)
    for (native of [false, true]) {
        if (native) await issueGrant(home, current, path, { database: true, memory: true, production: false })
        const client = new Client({ name: 'memory-smoke', version: '1' })
        try {
            const transport = new StdioClientTransport({
                command: process.execPath, cwd: resolve('cli'),
                args: [resolve('cli/src/runnerBootstrap.ts'), 'mcp', ...(native ? ['memory'] : [
                    '--url', 'http://127.0.0.1:1', '--mcp-scope', digest(identity),
                    '--memory-session', sessionId, '--project-dir', path
                ])],
                env: { HAPI_HOME: home, HAPI_INVOKED_CWD: path, HAPI_API_URL: 'http://127.0.0.1:1' }
            })
            await client.connect(transport)
            const names = (await client.listTools()).tools.map(t => t.name)
            assert.deepEqual(names.filter(t => t.startsWith('memory_')).sort(), ['memory_save', 'memory_search', 'memory_suggest'])
            if (native) assert.equal(names.length, 3)
            const call = async (name: string, text: string) => {
                const result = await client.callTool({ name, arguments: name === 'memory_search' ? { text, kind: 'knowledge' } : { text } })
                assert.ok(!result.isError)
                const content = result.content
                assert.ok(Array.isArray(content) && typeof content[0]?.text === 'string')
                return MemoryResultSchema.parse(JSON.parse(content[0].text))
            }
            const saved = await call('memory_save', native ? '原生客户端的内容先交给用户审核' : text)
            if (native) assert.ok('pending' in saved && saved.reviewId)
            else assert.deepEqual(saved, { saved: true, scope: 'repository' })
            const found = await call('memory_search', 'Homebar 生产排障')
            assert.ok('items' in found && found.items[0]?.text === text)
            const suggestion = await call('memory_suggest', '排查前先确定问题发生的时间范围')
            assert.ok('pending' in suggestion && suggestion.pending)
            if (!native) assert.ok(suggestion.reviewId)
            if (native) {
                if (withCodex) await verifyCodex()
                await revokeGrant(home, current, path)
                assert.ok((await client.callTool({ name: 'memory_search', arguments: { text: 'Homebar' } })).isError)
            }
            console.log(native ? 'native stdio OK' : 'managed stdio OK')
        } finally { await client.close() }
    }
    assert.equal(requests, withCodex ? 9 : 6)
    console.log('Runner memory calls:', requests)
} finally {
    await runner.stop()
    db.close()
    await rm(root, { recursive: true, force: true })
}
