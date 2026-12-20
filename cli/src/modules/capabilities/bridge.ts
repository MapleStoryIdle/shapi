import { disabledMcpTools } from './settings'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { configuration } from '@/configuration'
import { databaseBinding, managedMemory, projectGrant } from './grants'
import { routeSearchReply } from './sessionRoutes'
import { registerProjectTools } from './tools'

export async function attachProjectTools(server: McpServer, cwd: string, scope?: string, sessionId?: string, memoryOnly = false) {
    const home = configuration.happyHomeDir
    const explicit = scope && sessionId ? null : await projectGrant(home, cwd).catch(() => null)
    const identity = scope ?? explicit?.current.scope
    if (!identity || (explicit && explicit.current.scope !== identity)) return
    const managed = scope ? await databaseBinding(home, cwd, scope) : null
    if (scope && !managed) return
    const disabled = await disabledMcpTools(home, identity)
    const session = managed && sessionId
        ? await managedMemory(home, cwd, identity, sessionId).catch(() => null) : null
    const exposed = {
        sessionId: managed ? sessionId : undefined,
        database: !memoryOnly && (!!managed || !!explicit?.grant.database), memory: !!session || !!explicit?.grant.memory
    }
    registerProjectTools(server, exposed, disabled, async (name, args) => {
        const client = new Client({ name: 'shapi-managed', version: '1.0.0' })
        try {
            const useManaged = managed && (name.startsWith('db_') || (name === 'memory_search' && args.kind === 'capability'))
            const active = useManaged ? await databaseBinding(home, cwd, identity, name === 'db_add_connection' ? undefined : sessionId)
                : session ? await session() : await projectGrant(home, cwd)
            if (!active || active.current.scope !== identity || (!useManaged && !session && active.token !== explicit?.token)) {
                throw Error('Grant changed')
            }
            const url = new URL('http://127.0.0.1:' + active.current.port + '/mcp')
            await client.connect(new StreamableHTTPClientTransport(url, {
                requestInit: { headers: { Authorization: 'Bearer ' + active.token }, redirect: 'error' }
            }))
            const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
            // Discovery and project memory use different Runner grants. Only the
            // bridge knows which tools were actually registered in this session.
            return name === 'memory_search' && args.kind === 'capability' && typeof args.text === 'string'
                ? routeSearchReply(reply, exposed, disabled) : reply
        } catch {
            return { isError: true, content: [{ type: 'text', text: 'Project tool unavailable. Check Runner and grant.' }] }
        } finally {
            await client.close().catch(() => {})
        }
    })
    return !!(session || explicit?.grant.memory)
}

// Standalone/native clients can opt in without exposing bearer files or
// attaching to a managed session HTTP bridge. Never mutate the host config.
export async function runNativeMemory(cwd: string) {
    const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
    const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
    const server = new McpServer({ name: 'shapi-memory', version: '1.0.0' })
    if (!await attachProjectTools(server, cwd, undefined, undefined, true)) {
        process.exitCode = 2
        console.error('Memory unavailable. Check Runner pairing and shapi mcp grant --memory in this directory.')
        return
    }
    await server.connect(new StdioServerTransport())
}
