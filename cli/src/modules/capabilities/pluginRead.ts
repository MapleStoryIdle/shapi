import { AGENT_REQUEST_LIMIT, LogSetupSchema } from '@hapi/protocol/schemas'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { callManaged } from '../../commands/plugin'
import { configuration } from '../../configuration'
import { builtins } from '../cliPlugins/adapters'
import { disabledMcpTools } from './settings'

const target = z.strictObject({
    pluginId: z.enum(['automation', 'pipeline', 'zentao', 'mail', 'logs']),
    actionId: z.enum(['list', 'plan', 'accounts', 'search', 'read', 'sources']),
    revision: z.number().int().positive()
})
const inputSchema = target.extend({ input: z.record(z.string(), z.unknown()) })
const supportedReads = target.shape.pluginId.options.flatMap(id => builtins.get(id)?.actions
    .filter(action => action.risk === 'read' && target.shape.actionId.safeParse(action.id).success)
    .map(action => id + '.' + action.id) ?? [])

// Codex fans out independent requests in one turn. Bound both pending and running reads;
// the Runner owns per-plugin write exclusion. Never replay a dispatched call.
export function readQueue() {
    let active = 0
    const pending: (() => void)[] = []
    const drain = () => {
        while (active < AGENT_REQUEST_LIMIT && pending.length) pending.shift()!()
    }
    return (signal: AbortSignal, run: () => Promise<unknown>) => {
        const busy = { ok: false, code: 'BUSY', message: 'Read queue full or expired; no request sent.' }
        if (pending.length >= AGENT_REQUEST_LIMIT || signal.aborted) return Promise.resolve(busy)
        const until = Date.now() + 8000
        return new Promise<unknown>((resolve, reject) => {
            pending.push(() => {
                if (signal.aborted || Date.now() >= until) return resolve(busy)
                active++
                void run().then(resolve, reject).finally(() => { active--; drain() })
            })
            drain()
        })
    }
}

// Managed stdio only, never the session HTTP server or external memory grants.
// Reuse the CLI's session handle, revision check, plugin grants and input validation.
export function registerPluginRead(server: McpServer, scope: string, sessionId: string) {
    if (!process.env.HAPI_CLI_PLUGIN_HANDLE || process.env.HAPI_SESSION_ID !== sessionId) return
    const enqueue = readQueue()
    server.registerTool('plugin_read', {
        description: 'SHAPI reads only: ' + supportedReads.join(', ') + '. Use pluginId, actionId, revision and input ({} if empty) from memory_search(kind="capability", pluginId, actionId, detail="usage"). For automation.plan use input.config. No writes.',
        inputSchema,
        annotations: { readOnlyHint: true }
    }, async (args, { signal }) => {
        const result = await enqueue(signal, async () => {
            const action = builtins.get(args.pluginId)?.actions.find(a => a.id === args.actionId)
            if (action?.risk !== 'read' || process.env.HAPI_SESSION_ID !== sessionId
                || (await disabledMcpTools(configuration.happyHomeDir, scope)).has('plugin_read')) {
                return { ok: false, code: 'NOT_AVAILABLE', message: 'Read unavailable for this session. Do not retry.' }
            }
            return callManaged({ op: 'run', ...args }, scope)
        })
        const ok = result && typeof result === 'object' && 'ok' in result && result.ok === true
        return { isError: !ok, content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
}

// Explicit owner-confirmed configuration for the built-in Grafana/Loki log
// source. This is deliberately separate from plugin_read: it accepts a token,
// writes it into the Runner vault, and returns only the public binding result.
const logsConfigureInput = LogSetupSchema.safeExtend({
    confirmation: z.literal('confirmed'), token: z.string().min(1).max(8192)
})

export function registerLogsConfigure(server: McpServer, scope: string, sessionId: string) {
    if (!process.env.HAPI_CLI_PLUGIN_HANDLE || process.env.HAPI_SESSION_ID !== sessionId) return
    const enqueue = readQueue()
    server.registerTool('logs_configure', {
        description: 'Owner-confirmed non-production Loki/Grafana source. Shared across projects on this Runner by default; omit root. For one project only, set scope=project and its absolute root. Stores the token in the Runner vault and returns no secret.',
        inputSchema: logsConfigureInput.shape,
        annotations: { destructiveHint: true }
    }, async (args, { signal }) => {
        const result = await enqueue(signal, async () => {
            if ((await disabledMcpTools(configuration.happyHomeDir, scope)).has('logs_configure')) {
                return { ok: false, code: 'NOT_AVAILABLE', message: 'Log configuration API is disabled.' }
            }
            const parsed = logsConfigureInput.safeParse(args)
            if (!parsed.success || process.env.HAPI_SESSION_ID !== sessionId) return { ok: false, code: 'INVALID_INPUT' }
            const { confirmation, token, ...binding } = parsed.data
            return callManaged({ op: 'configureLogs', confirmation, token, binding }, scope)
        })
        const ok = result && typeof result === 'object' && 'ok' in result && result.ok === true
        return { isError: !ok, content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
}
