import { keyOf } from '../../store/viewerKey'
import { RemoteHostsRequestSchema, McpSettingsRequestSchema, RunnerResourceRequestSchema } from '@hapi/protocol/schemas'
import {
    MachineGitBranchCreateRequestSchema,
    MachineGitBranchCommitRequestSchema,
    MachineGitBranchesRequestSchema,
    MachineGitBranchFetchRequestSchema,
    MachineGitBranchPushRequestSchema,
    MachineGitBranchSwitchRequestSchema,
    MachineGitBranchUpdateRequestSchema,
    MachineListDirectoryRequestSchema,
    MachinePathsExistsRequestSchema,
    SpawnSessionRequestSchema
} from '@hapi/protocol'
import { Hono } from 'hono'
import { CodexResetRpcSchema, PredictionActivitySchema, PredictionMetricSchema, PredictionFeedbackSchema, PredictionPrefetchSchema, PromptPredictionInputSchema } from '@hapi/protocol/schemas'
import { stream } from 'hono/streaming'
import { CreateMachineDirectoryRequestSchema, DwsDocumentReadRequestSchema, GitWorktreeRequestSchema, ProxyNodesRequestSchema, SystemVpnRequestSchema, TextApiSettingsRequestSchema } from '@hapi/protocol/schemas'
import { bodyLimit } from 'hono/body-limit'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireMachine, requireSession } from './guards'
import { CodexRuntimeAdoptSchema, CodexRuntimeRequestSchema, GitPushReceiptSchema, PromptOptimizeInputSchema } from '@hapi/protocol/schemas'
import type { PipelineStore } from '../../store/pipelines'

const SPAWN_REQUEST_TTL_MS = 5 * 60 * 1_000

type SpawnRouteOutcome = Awaited<ReturnType<SyncEngine['spawnSession']>>

export function createMachinesRoutes(getSyncEngine: () => SyncEngine | null, pipelines?: PipelineStore): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const spawnRequests = new Map<string, Promise<SpawnRouteOutcome>>()

    app.get('/machines', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const namespace = c.get('namespace')
        const machines = engine.getOnlineMachinesByNamespace(namespace)
        return c.json({ machines })
    })

    app.post('/machines/:id/spawn', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SpawnSessionRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const requestKey = `${namespace}\u0000${machineId}\u0000${parsed.data.requestId}`
        let spawnRequest = spawnRequests.get(requestKey)
        if (!spawnRequest) {
            spawnRequest = (async (): Promise<SpawnRouteOutcome> => {
                const result = await engine.spawnSession(
                    machineId,
                    parsed.data.directory,
                    parsed.data.agent,
                    parsed.data.model,
                    parsed.data.modelReasoningEffort,
                    undefined,
                    parsed.data.sessionType,
                    parsed.data.worktreeName,
                    undefined,
                    parsed.data.effort,
                    parsed.data.permissionMode
                )
                // The Runner can return its id before the first heartbeat. Uploads
                // and message POSTs need an active session. Keep the id on timeout:
                // the process exists and a retry must not start another one.
                if (result.type === 'success' && !engine.getSessionByNamespace(result.sessionId, namespace)?.active) {
                    await engine.waitForSessionActive(result.sessionId, 10_000)
                }
                return result
            })()
            spawnRequests.set(requestKey, spawnRequest)
            const storedRequest = spawnRequest
            setTimeout(() => {
                if (spawnRequests.get(requestKey) === storedRequest) {
                    spawnRequests.delete(requestKey)
                }
            }, SPAWN_REQUEST_TTL_MS)
            void spawnRequest.catch(() => {
                if (spawnRequests.get(requestKey) === storedRequest) {
                    spawnRequests.delete(requestKey)
                }
            })
        }

        const result = await spawnRequest
        if (result.type === 'success') {
            const session = engine.getSessionByNamespace(result.sessionId, namespace)
            if (session) return c.json({ ...result, session })
        }
        return c.json(result)
    })

    app.post('/machines/:id/create-directory', bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active || !machine.metadata?.workspaceRoots?.length) {
            return c.json({ error: 'Workspace unavailable' }, 409)
        }
        const request = CreateMachineDirectoryRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid directory request' }, 400)
        try {
            return c.json(await engine.createMachineDirectory(machine.id, machine.namespace, request.data))
        } catch {
            return c.json({ error: 'Directory creation unavailable' }, 503)
        }
    })

    app.post('/machines/:id/list-directory', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineListDirectoryRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.listMachineDirectory(machineId, parsed.data.path)
            return c.json(result)
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : 'Failed to list directory' }, 500)
        }
    })

    app.post('/machines/:id/paths/exists', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachinePathsExistsRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const uniquePaths = Array.from(new Set(parsed.data.paths.map((path) => path.trim()).filter(Boolean)))
        if (uniquePaths.length === 0) {
            return c.json({ exists: {} })
        }

        try {
            const exists = await engine.checkPathsExist(machineId, uniquePaths)
            return c.json({ exists })
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : 'Failed to check paths' }, 500)
        }
    })

    app.post('/machines/:id/text-api', bodyLimit({
        maxSize: 36_000,
        onError: c => c.json({ code: 'text_api_config' }, 413)
    }), async (c) => {
        c.header('Cache-Control', 'no-store')
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' })
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        if (!machine.active) return c.json({ code: 'runner_offline' })

        const parsed = TextApiSettingsRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'text_api_config' }, 400)
        return c.json(await engine.textApiSettings(machineId, machine.namespace, parsed.data))
    })

    app.post('/machines/:id/dws/document', bodyLimit({
        maxSize: 16 * 1024,
        onError: c => c.json({ error: 'Request too large' }, 413)
    }), async c => {
        c.header('Cache-Control', 'no-store')
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        const parsed = DwsDocumentReadRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid DWS document request' }, 400)
        if (!machine.active) return c.json({ state: 'offline', url: parsed.data.url })
        return c.json(await engine.readDwsDocument(machineId, machine.namespace, parsed.data))
    })

    app.get('/prompt/usage', c => {
        c.header('Cache-Control', 'no-store')
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const viewer = { workspaceId: c.get('workspaceId'), userId: c.get('userId') }
        return c.json({
            ...engine.predictions.usage.get(c.get('namespace'), viewer),
            days: engine.predictions.usage.days(c.get('namespace'), viewer),
            profiles: engine.predictions.learning?.briefProfiles(c.get('namespace'), viewer, Date.now())
                .filter(({ profile }) => profile.habit || profile.closing).map(({ id, profile }) => ({ id, profile })),
            nightly: engine.predictions.learning?.usage(c.get('namespace'), viewer)
        })
    })

    app.post('/prompt/activity', bodyLimit({
        maxSize: 2048, onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const parsed = PredictionActivitySchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)
        const ns = c.get('namespace')
        if (parsed.data.workspaceId !== c.get('workspaceId') || parsed.data.userId !== c.get('userId')
            || !engine.getSessionByNamespace(parsed.data.sessionId, ns)) return c.json({ code: 'access_denied' }, 403)
        engine.predictions.touch(ns, parsed.data)
        return c.json({ ok: true })
    })

    app.post('/prompt/metric', bodyLimit({
        maxSize: 2048, onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const parsed = PredictionMetricSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)
        if (parsed.data.workspaceId !== c.get('workspaceId') || parsed.data.userId !== c.get('userId')) {
            return c.json({ code: 'access_denied' }, 403)
        }
        engine.predictions.usage.metric(c.get('namespace'), parsed.data)
        return c.json({ ok: true })
    })

    app.post('/prompt/learning', bodyLimit({
        maxSize: 2048, onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const parsed = PredictionFeedbackSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)
        if (parsed.data.action === 'sample') {
            const machine = requireMachine(c, engine, parsed.data.machineId)
            if (machine instanceof Response) return machine
        }
        const viewer = { workspaceId: c.get('workspaceId'), userId: c.get('userId') }
        const ok = parsed.data.action === 'forget'
            ? engine.predictions.forget(c.get('namespace'), viewer, parsed.data.project)
            : engine.predictions.learning.feedback(c.get('namespace'), viewer, parsed.data)
        return c.json({ ok })
    })

    app.post('/prompt/prefetch', bodyLimit({
        maxSize: 128_000,
        onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const parsed = PredictionPrefetchSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)
        if (parsed.data.workspaceId !== c.get('workspaceId') || parsed.data.userId !== c.get('userId')) {
            return c.json({ code: 'access_denied' }, 403)
        }
        if (parsed.data.useMemories && (c.get('accessKind') !== 'web' || c.get('authMethod') !== 'cookie')) {
            return c.json({ code: 'access_denied' }, 403)
        }
        engine.predictions.configure(c.get('namespace'), parsed.data)
        return c.json({ ok: true })
    })

    app.post('/machines/:id/prompt/predict', bodyLimit({
        maxSize: 48_000,
        onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async c => {
        c.header('Cache-Control', 'no-store')
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        const parsed = PromptPredictionInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)
        if (parsed.data.workspaceId !== c.get('workspaceId') || parsed.data.userId !== c.get('userId')) {
            return c.json({ code: 'machine_access_denied' }, 403)
        }
        if (parsed.data.useMemories && (c.get('accessKind') !== 'web' || c.get('authMethod') !== 'cookie')) {
            return c.json({ code: 'access_denied' }, 403)
        }
        const result = await engine.predictions.foreground(machine.namespace, machineId, parsed.data, c.req.raw.signal, machine.active)
        return result ? c.json(result) : c.json({ code: machine.active ? 'prediction_unavailable' : 'runner_offline' }, 503)
    })

    app.post('/machines/:id/prompt/optimize', bodyLimit({
        maxSize: 144_000,
        onError: c => c.json({ code: 'invalid_prompt' }, 413)
    }), async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ code: 'runner_offline' }, 503)

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine.status === 403
                ? c.json({ code: 'machine_access_denied' }, 403)
                : c.json({ code: 'machine_not_found' }, 404)
        }
        if (!machine.active) return c.json({ code: 'runner_offline' }, 503)

        const parsed = PromptOptimizeInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ code: 'invalid_prompt' }, 400)

        const owner = keyOf({ namespace: c.get('namespace'), workspaceId: c.get('workspaceId'), userId: c.get('userId') })
        if (c.req.header('accept') === 'application/x-ndjson') {
            c.header('Content-Type', 'application/x-ndjson')
            c.header('Cache-Control', 'no-store, no-transform')
            c.header('X-Accel-Buffering', 'no')
            return stream(c, async output => {
                const close = new AbortController()
                output.onAbort(() => close.abort())
                const signal = AbortSignal.any([close.signal, c.req.raw.signal])
                const result = await engine.optimizePrompt(machineId, c.get('namespace'), parsed.data, signal, preview => {
                    if (!signal.aborted) void output.writeln(JSON.stringify({ preview }))
                }, owner)
                if (!signal.aborted) await output.writeln(JSON.stringify(result))
            })
        }
        const result = await engine.optimizePrompt(machineId, c.get('namespace'), parsed.data, c.req.raw.signal, undefined, owner)
        if ('text' in result) return c.json(result)
        const status = {
            invalid_prompt: 400,
            optimizer_busy: 429,
            optimizer_cancelled: 409,
            optimizer_timeout: 504,
            runner_offline: 503,
            runner_update_required: 503,
            text_api_config: 503,
            text_api_auth: 503,
            text_api_unavailable: 503,
            text_api_rate_limit: 429,
            text_api_response: 502,
            optimizer_failed: 502
        } as const
        return c.json(result, status[result.code])
    })

    app.post('/machines/:id/codex-runtime/adopt', async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        const request = CodexRuntimeAdoptSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid Codex reattach request' }, 400)
        const ok = await engine.adoptCodexRuntime(c.get('namespace'), machineId, request.data).catch(() => false)
        return c.json({ ok })
    })

    app.post('/machines/:id/remote-addresses', bodyLimit({ maxSize: 4096 }), async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        const input = RemoteHostsRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid host list' }, 400)
        if (!machine.active) return c.json([], 200)
        c.header('Cache-Control', 'no-store')
        const addresses = await engine.resolveRemoteHosts(machine.id, machine.namespace, input.data).catch(() => [])
        return c.json(addresses)
    })

    app.post('/machines/:id/proxy-nodes', bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active || !machine.metadata?.proxyNodes) {
            return c.json({ error: 'Proxy unavailable' }, 409)
        }
        const request = ProxyNodesRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid proxy request' }, 400)
        try {
            return c.json(await engine.proxyNodes(machine.id, machine.namespace, request.data))
        } catch {
            return c.json({ error: 'Proxy unavailable' }, 503)
        }
    })

    app.post('/machines/:id/system-vpn', async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active || machine.metadata?.platform !== 'darwin' || !machine.metadata.systemVpn) {
            return c.json({ error: 'System VPN unavailable' }, 409)
        }
        const request = SystemVpnRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid VPN request' }, 400)
        try {
            return c.json(await engine.systemVpn(machine.id, machine.namespace, request.data))
        } catch {
            return c.json({ error: 'System VPN unavailable' }, 503)
        }
    })

    app.post('/machines/:id/mcp-settings', bodyLimit({ maxSize: 16_384 }), async c => {
        c.header('Cache-Control', 'no-store')
        if (c.get('userId') !== 1 || c.get('accessKind') !== 'web' || c.get('authMethod') !== 'cookie') {
            return c.json({ error: 'Workspace owner session required' }, 403)
        }
        if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return c.json({ error: 'Use application/json' }, 415)
        }
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active) return c.json({ error: 'Runner offline' }, 409)
        const parsed = McpSettingsRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid MCP setting' }, 400)
        if ('sessionId' in parsed.data) {
            const session = engine.getSessionByNamespace(parsed.data.sessionId, c.get('namespace'))
            if (session?.metadata?.machineId !== machine.id || session.metadata.path !== parsed.data.directory) {
                return c.json({ error: 'Session does not match Runner or directory' }, 403)
            }
        }
        try {
            return c.json(await engine.mcpSettings(machine.id, c.get('namespace'), parsed.data))
        } catch {
            return c.json({ error: 'MCP settings unavailable' }, 503)
        }
    })

    app.post('/machines/:id/resources', async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        if (!machine.active) return c.json({ error: 'Runner offline' }, 409)
        const parsed = RunnerResourceRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid resource request' }, 400)
        const request = parsed.data
        const namespace = c.get('namespace')
        if ('sessionId' in request && request.sessionId &&
            engine.getSessionByNamespace(request.sessionId, namespace)?.metadata?.machineId !== machineId) {
            return c.json({ error: 'Session not found' }, 404)
        }
        try {
            return c.json(await engine.runnerResources(machineId, namespace, request))
        } catch {
            return c.json({ error: 'Runner resources unavailable' }, 503)
        }
    })

    app.post('/machines/:id/codex-runtime', async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine
        const request = CodexRuntimeRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid Codex runtime action' }, 400)
        if (!machine.active) return c.json({ error: 'Runner offline' }, 409)
        try {
            return c.json(await engine.codexRuntime(machineId, request.data))
        } catch {
            return c.json({ error: 'Codex runtime unavailable' }, 503)
        }
    })

    app.get('/machines/:id/codex-models', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        try {
            const result = await engine.listCodexModelsForMachine(machineId)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Codex models'
            }, 500)
        }
    })

    app.post('/machines/:id/codex-subscription-limits/reset', async c => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ error: 'Not connected' }, 503)
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active) return c.json({ error: 'Runner offline' }, 409)
        const input = CodexResetRpcSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid reset confirmation' }, 400)
        try {
            return c.json(await engine.consumeCodexReset({ machineId: machine.id }, input.data))
        } catch {
            return c.json({ error: 'Reset result unavailable' }, 502)
        }
    })

    app.get('/machines/:id/codex-subscription-limits', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const model = c.req.query('model')?.trim() || null
        try {
            const result = await engine.getCodexSubscriptionLimitsForMachine(machineId, model,
                c.req.query('cwd') || undefined, c.req.query('provider') || undefined, c.req.query('refresh') === '1')
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read Codex subscription limits'
            }, 500)
        }
    })

    app.get('/machines/:id/opencode-models', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const cwd = (c.req.query('cwd') ?? '').trim()
        if (!cwd) {
            return c.json({ success: false, error: 'cwd query parameter is required' }, 400)
        }

        try {
            const result = await engine.listOpencodeModelsForCwd(machineId, cwd)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list OpenCode models'
            }, 500)
        }
    })

    app.get('/machines/:id/git-branch', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const cwd = (c.req.query('cwd') ?? '').trim()
        if (!cwd) {
            return c.json({ success: false, error: 'cwd query parameter is required' }, 400)
        }

        try {
            const result = await engine.getMachineGitBranch(machineId, cwd)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read Git branch'
            }, 500)
        }
    })

    app.post('/machines/:id/git-worktrees', async (c) => {
        const engine = getSyncEngine()
        if (!engine) return c.json({ success: false, error: 'Not connected' }, 503)
        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) return machine

        if (!machine.active) return c.json({ success: false, code: 'offline', error: 'Runner offline' })
        const parsed = GitWorktreeRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ success: false, error: 'Invalid worktree request' }, 400)

        try {
            return c.json(await engine.manageGitWorktrees(machine.namespace, machineId, parsed.data))
        } catch (error) {
            return c.json({ success: false, error: error instanceof Error ? error.message : 'Git worktree operation failed' }, 502)
        }
    })

    app.get('/machines/:id/git-branches', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const parsed = MachineGitBranchesRequestSchema.safeParse({ cwd: c.req.query('cwd') })
        if (!parsed.success) {
            return c.json({ success: false, error: 'cwd query parameter is required' }, 400)
        }

        try {
            const result = await engine.getMachineGitBranches(machineId, parsed.data.cwd)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Git branches'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches/switch', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchSwitchRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.switchMachineGitBranch(machineId, parsed.data)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to switch Git branch'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchCreateRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.createMachineGitBranch(machineId, parsed.data)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to create Git branch'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches/commit', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchCommitRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.commitMachineGitChanges(machineId, parsed.data)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to commit Git changes'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches/push', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchPushRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const requestedSession = parsed.data.pipelineSessionId
        try {
            let sessionId: string | undefined
            if (requestedSession) {
                if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
                const access = requireSession(c, engine, requestedSession)
                if (access instanceof Response) return access
                const sessionCwd = access.session.metadata?.path?.trim()
                if (!sessionCwd || access.session.metadata?.machineId !== machineId) {
                    return c.json({ error: 'Push directory does not match the session' }, 403)
                }
                if (sessionCwd !== parsed.data.cwd) {
                    // Only the Runner's inventory can expand a session to immediate child repositories.
                    const status = await engine.getMachineGitBranch(machineId, sessionCwd)
                    if (!status.success || !status.childRepositories?.some(repo => repo.cwd === parsed.data.cwd)) {
                        return c.json({ error: 'Push directory does not match the session' }, 403)
                    }
                }
                if (pipelines?.listConnections(namespace).length) sessionId = access.sessionId
            }
            const pushStartedAt = Date.now()
            const { pushedRefs, ...result } = await engine.pushMachineGitBranch(machineId, {
                cwd: parsed.data.cwd,
                ...(sessionId ? { pipelineSessionId: sessionId } : {})
            })
            if (result.success && pipelines && sessionId && pushedRefs?.length) {
                const refs = pushedRefs.slice(0, 10).flatMap(ref => {
                    const parsed = GitPushReceiptSchema.safeParse(ref)
                    return parsed.success ? [parsed.data] : []
                })
                if (refs.length) {
                    try {
                        return c.json({ ...result, pipelinePushIds: pipelines.stagePushes(namespace, sessionId, refs, Date.now(), pushStartedAt) })
                    } catch {
                        // Git already pushed successfully; an optional tracking failure cannot undo it.
                    }
                }
            }
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to push Git branch'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches/fetch', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchFetchRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.fetchMachineGitBranches(machineId, parsed.data)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to fetch Git branches'
            }, 500)
        }
    })

    app.post('/machines/:id/git-branches/update', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        const body = await c.req.json().catch(() => null)
        const parsed = MachineGitBranchUpdateRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ success: false, error: 'Invalid body' }, 400)
        }

        try {
            const result = await engine.updateMachineGitBranch(machineId, parsed.data)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to update Git branch'
            }, 500)
        }
    })

    app.get('/machines/:id/cursor-models', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'Not connected' }, 503)
        }

        const machineId = c.req.param('id')
        const machine = requireMachine(c, engine, machineId)
        if (machine instanceof Response) {
            return machine
        }

        try {
            const result = await engine.listCursorModelsForMachine(machineId)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Cursor models'
            }, 500)
        }
    })

    return app
}
