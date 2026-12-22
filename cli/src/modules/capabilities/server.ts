import { CliInvocationSchema } from '@hapi/protocol/schemas'
import { randomBytes } from 'node:crypto'
import { disabledMcpTools } from './settings'
import { digest, previousPort, publishEndpoint, runnerProof, unpublishEndpoint, verifyGrant, type Grant } from './grants'
import type { Capabilities } from './service'

async function mcp(request: Request, grant: Grant, service: Capabilities, disabled: ReadonlySet<string>) {
    const [{ McpServer }, { WebStandardStreamableHTTPServerTransport }, { registerProjectTools, callProjectTool }] = await Promise.all([
        import('@modelcontextprotocol/sdk/server/mcp.js'),
        import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'),
        import('./tools')
    ])
    const server = new McpServer({ name: 'shapi-project', version: '1.0.0' })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    registerProjectTools(server, grant, disabled, (name, args) => callProjectTool(service, grant, name, args))
    try {
        await server.connect(transport)
        return await transport.handleRequest(request)
    } finally {
        await server.close()
    }
}

export async function handleProjectRequest(request: Request, home: string, scope: string, port: number, service: Capabilities, probeKey?: string) {
    const url = new URL(request.url)
    const host = '127.0.0.1:' + port
    const response = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
    if (request.headers.get('host') !== host || request.headers.has('origin') || request.headers.has('sec-fetch-site')) return response(403)
    if (probeKey && request.method === 'HEAD' && url.pathname === '/probe' && !url.search) {
        const nonce = request.headers.get('X-SHAPI-Nonce')
        if (!nonce || !/^[a-f0-9]{64}$/.test(nonce)) return response(400)
        return new Response(null, { headers: { 'Cache-Control': 'no-store', 'X-SHAPI-Proof': runnerProof(probeKey, nonce) } })
    }
    if (url.pathname !== '/mcp' && url.pathname !== '/db' && url.pathname !== '/plugin' || url.search) return response(404)
    if (request.method !== 'POST') return response(405)
    if (url.pathname === '/plugin') {
        const handle = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9-]{36})$/)?.[1]
        if (!handle) return response(401)
        if (request.headers.get('content-type') !== 'application/json') return response(415)
        const body: unknown = await request.json().catch(() => null)
        const parsed = CliInvocationSchema.safeParse(body)
        if (!parsed.success) {
            const received = body && typeof body === 'object' && !Array.isArray(body)
                ? Object.keys(body)
                : []
            return Response.json({
                ok: false,
                code: 'INVALID_INPUT',
                message: 'Invalid SHAPI request envelope. Expected cwd, sessionId and request; use the exact plugin help/run example. Do not guess or retry with different field names.',
                expected: ['cwd', 'sessionId', 'request'],
                received,
                issues: parsed.error.issues.map(issue => ({ path: issue.path, message: issue.message })),
                example: { cwd: '/workspace', sessionId: 'session-id', request: { op: 'search', text: '检查流水线失败', limit: 3 } }
            }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
        }
        const { cwd, sessionId, request: input } = parsed.data
        const result = input.op === 'api' ? await service.api(cwd, sessionId, input, handle)
            : await service.plugin(cwd, sessionId, input, handle)
        return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
    }
    const grant = await verifyGrant(home, scope, request.headers.get('authorization'))
    if (!grant) return response(401)
    if (!service.online()) return response(503)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return response(415)
    if (url.pathname === '/db') {
        if (!grant.local || !grant.database) return response(403)
        const value: unknown = await request.json().catch(() => null)
        return Response.json(await service.database(grant.cwd, value, grant.production), { headers: { 'Cache-Control': 'no-store' } })
    }
    if (grant.local) return response(403)
    const result = await mcp(request, grant, service, await disabledMcpTools(home, scope))
    result.headers.set('Cache-Control', 'no-store')
    return result
}

// Bind a dedicated loopback listener, never the management server. Keep its
// port across restarts so native MCP clients don't need to be reconfigured.
export async function startProjectServer(home: string, identity: string, service: Capabilities) {
    const scope = digest(identity)
    const probeKey = randomBytes(32).toString('hex')
    const port = await previousPort(home, scope)
    let active = 0
    const server = Bun.serve({
        hostname: '127.0.0.1', port, maxRequestBodySize: 128 * 1024, idleTimeout: 30,
        async fetch(request, host) {
            if (active >= 16) return new Response(null, { status: 429 })
            active++
            try {
                return await handleProjectRequest(request, home, scope, host.port!, service, probeKey)
            } catch {
                return new Response(null, { status: 500 })
            } finally {
                active--
            }
        },
        error: () => new Response(null, { status: 500 })
    })
    try {
        await publishEndpoint(home, { pid: process.pid, port: server.port!, scope }, probeKey)
    } catch (error) {
        await server.stop(true)
        throw error
    }
    return {
        async stop() {
            await unpublishEndpoint(home, scope)
            await server.stop(true)
        }
    }
}
