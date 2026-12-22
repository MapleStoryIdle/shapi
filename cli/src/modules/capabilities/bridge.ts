import { disabledMcpTools } from './settings'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { configuration } from '@/configuration'
import { databaseBinding, discoveryBinding, managedMemory, projectGrant } from './grants'
import { registerProjectTools, usesDatabaseChannel, usesDiscoveryChannel } from './tools'

export async function attachProjectTools(server: McpServer, cwd: string, scope?: string, sessionId?: string, memoryOnly = false) {
    const home = configuration.happyHomeDir
    const explicit = scope && sessionId ? null : await projectGrant(home, cwd).catch(() => null)
    const identity = scope ?? explicit?.current.scope
    if (!identity || (explicit && explicit.current.scope !== identity)) return
    const disabled = await disabledMcpTools(home, identity)
    const [database, discovery, session] = await Promise.all([
        scope && !memoryOnly ? databaseBinding(home, cwd, scope).catch(() => null) : null,
        scope && sessionId && !memoryOnly && !disabled.has('memory_search')
            ? discoveryBinding(home, cwd, scope, sessionId).catch(() => null) : null,
        scope && sessionId ? managedMemory(home, cwd, identity, sessionId).catch(() => null) : null
    ])
    const exposed = {
        sessionId: scope ? sessionId : undefined,
        database: !memoryOnly && (!!database || !!explicit?.grant.database),
        discovery: discovery ? true as const : undefined, memory: !!session || !!explicit?.grant.memory
    }
    registerProjectTools(server, exposed, disabled, async (name, args) => {
        const client = new Client({ name: 'shapi-managed', version: '1.0.0' })
        try {
            const useDatabase = database && usesDatabaseChannel(name)
            const useDiscovery = discovery && sessionId && usesDiscoveryChannel(name, args)
            const active = useDatabase ? await databaseBinding(home, cwd, identity, name === 'db_add_connection' ? undefined : sessionId)
                : useDiscovery ? await discoveryBinding(home, cwd, identity, sessionId)
                : session ? await session() : await projectGrant(home, cwd)
            if (!active || active.current.scope !== identity || (!useDatabase && !useDiscovery && !session && active.token !== explicit?.token)) {
                throw Error('Grant changed')
            }
            const url = new URL('http://127.0.0.1:' + active.current.port + '/mcp')
            await client.connect(new StreamableHTTPClientTransport(url, {
                requestInit: { headers: { Authorization: 'Bearer ' + active.token }, redirect: 'error' }
            }))
            return CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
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
