import { CapabilityUsageMemoryRequestSchema, CapabilityUsageMemoryResponseSchema, ToolLearningSchema } from '@hapi/protocol/schemas'
import { inheritedPath, isYunxiaoMemberSearch, readPipelineApi } from '@hapi/protocol/pipelineTransport'
import { protectCliResult } from '@hapi/protocol/cliRedaction'
import { keyOf } from '../../store/viewerKey'
import { MemoryContextSchema } from '@hapi/protocol/schemas'
import { PipelineClient, PipelineProviderError } from '../../pipelines/provider'
import { type PipelineReadRequest, AutomationConfigSchema, SessionCliExecutionSchema, SessionCliRequestSchema, SessionCliResultSchema } from '@hapi/protocol/schemas'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { MemoryRequestSchema, memoryFailure, type MemoryFailureCode } from '@hapi/protocol/schemas'
import { pendingInventoryQuery } from '../../store/memoryPending'
import { basename } from 'node:path'
import { z } from 'zod'
import {
    CreateOrLoadMachineRequestSchema,
    CreateOrLoadSessionRequestSchema,
    CursorMigrateToAcpRequestSchema,
    PROTOCOL_VERSION
} from '@hapi/protocol'
import type { ShareSource, ShareSourceContext } from '@hapi/protocol/apiTypes'
import { isHapiInitiatedCodexSession } from '@hapi/protocol/codexTranscript'
import { getConfiguration } from '../../configuration'
import { constantTimeEquals } from '../../utils/crypto'
import { parseAccessToken } from '../../utils/accessToken'
import type { Machine, Session, SyncEngine } from '../../sync/syncEngine'
import { ArtifactService, isMarkdownShare, MAX_ARTIFACT_BYTES } from '../../artifacts/service'
import { revokeShareWithNativeCleanup } from '../../kanban/nativeFeedbackRevoke'
import type { Store } from '../../store'
import { buildRunnerDpopTarget, getRunnerAuthService } from '../../auth/runnerAuth'

const bearerSchema = z.string().regex(/^Bearer\s+(.+)$/i)

const MAX_SHARE_FILENAME_BYTES = 255

export function decodeShareHeaderText(raw: string | undefined, maxBytes: number): string | null {
    if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw)) return null
    try {
        const bytes = Buffer.from(raw, 'base64url')
        if (bytes.length === 0 || bytes.length > maxBytes || bytes.toString('base64url') !== raw) return null
        const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).normalize('NFC')
        return Buffer.byteLength(value, 'utf8') > maxBytes || /[\u0000-\u001f\u007f]/.test(value) ? null : value
    } catch {
        return null
    }
}

export function decodeShareFilename(raw: string | undefined): string | null {
    const filename = decodeShareHeaderText(raw, MAX_SHARE_FILENAME_BYTES)
    if (!filename || filename !== basename(filename) || filename === '.' || filename === '..' || /[\\/\\\\]/.test(filename)) return null
    return filename
}

export function decodeShareSourceDirectoryName(raw: string | undefined): string | null {
    const directoryName = decodeShareHeaderText(raw, MAX_SHARE_FILENAME_BYTES)
    if (!directoryName || directoryName === '.' || directoryName === '..' || /[\\/]/.test(directoryName)) return null
    return directoryName
}

export function decodeShareSourceGitBranch(raw: string | undefined): string | null {
    return decodeShareHeaderText(raw, MAX_SHARE_FILENAME_BYTES)
}

export async function readShareBody(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
    if (!body) return new Uint8Array()
    const reader = body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            length += value.byteLength
            if (length > MAX_ARTIFACT_BYTES) {
                await reader.cancel()
                return null
            }
            chunks.push(value)
        }
    } finally {
        reader.releaseLock()
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
    }
    return bytes
}

const getMessagesQuerySchema = z.object({
    afterSeq: z.coerce.number().int().min(0),
    limit: z.coerce.number().int().min(1).max(200).optional()
})

type CliEnv = {
    Variables: {
        namespace: string
        workspaceId: string | null
        accessKeyId: string | null
        machineId: string | null
    }
}

function resolveSessionForNamespace(
    engine: SyncEngine,
    sessionId: string,
    namespace: string,
    boundMachineId: string | null = null,
): { ok: true; session: Session; sessionId: string } | { ok: false; status: 403 | 404; error: string } {
    const access = engine.resolveSessionAccess(sessionId, namespace)
    if (access.ok) {
        if (boundMachineId && access.session.metadata?.machineId !== boundMachineId) {
            return { ok: false, status: 403, error: 'Session access denied' }
        }
        return { ok: true, session: access.session, sessionId: access.sessionId }
    }
    return {
        ok: false,
        status: access.reason === 'access-denied' ? 403 : 404,
        error: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found'
    }
}

function resolveMachineForNamespace(
    engine: SyncEngine,
    machineId: string,
    namespace: string,
    boundMachineId: string | null = null,
): { ok: true; machine: Machine } | { ok: false; status: 403 | 404; error: string } {
    if (boundMachineId && machineId !== boundMachineId) {
        return { ok: false, status: 403, error: 'Machine access denied' }
    }
    const machine = engine.getMachineByNamespace(machineId, namespace)
    if (machine) {
        return { ok: true, machine }
    }
    if (engine.getMachine(machineId)) {
        return { ok: false, status: 403, error: 'Machine access denied' }
    }
    return { ok: false, status: 404, error: 'Machine not found' }
}

type ResolvedShareSource =
    | { ok: true; source: ShareSource }
    | { ok: false; status: 400 | 403 | 404 | 409 | 503; error: string; code: string }

async function resolveNativeCodexShareSource(
    engine: SyncEngine,
    namespace: string,
    codexSessionId: string,
    explicitMachineId: string | null
): Promise<ResolvedShareSource> {
    // The native desktop API is currently intentionally scoped to default.
    // Reject rather than publishing a task that can never be delivered.
    if (namespace !== 'default') {
        return {
            ok: false,
            status: 409,
            code: 'native_source_namespace_unsupported',
            error: 'Native Codex feedback is currently available from the default workspace only'
        }
    }

    const candidates = explicitMachineId
        ? [engine.getMachineByNamespace(explicitMachineId, namespace)].filter((machine): machine is Machine => Boolean(machine))
        : engine.getOnlineMachinesByNamespace(namespace).filter((machine) => typeof machine.metadata?.codexHome === 'string')

    if (explicitMachineId && candidates.length === 0) {
        return { ok: false, status: 404, code: 'native_source_machine_not_found', error: 'Selected native Codex runner was not found' }
    }
    if (explicitMachineId && !candidates[0]?.active) {
        return { ok: false, status: 409, code: 'native_source_machine_offline', error: 'Selected native Codex runner is offline' }
    }
    if (explicitMachineId && typeof candidates[0]?.metadata?.codexHome !== 'string') {
        return { ok: false, status: 409, code: 'native_source_runner_unsupported', error: 'Selected runner cannot read native Codex sessions' }
    }

    const hapiManagedSessionIds = new Set(engine.getSessionsByNamespace(namespace).map((session) => session.id))
    const matches: Array<Extract<ShareSource, { type: 'native-codex' }>> = []
    for (const machine of candidates) {
        if (!machine.active) continue
        try {
            const read = await engine.readCodexLocalSession(machine.id, codexSessionId, { limit: 1 })
            if (read.success !== true || read.data.session.id !== codexSessionId) continue
            if (isHapiInitiatedCodexSession(read.data.session) || hapiManagedSessionIds.has(codexSessionId)) continue
            matches.push({ type: 'native-codex', machineId: machine.id, codexSessionId })
        } catch {
            // A runner can disappear while discovery is in flight. Treat that
            // as no match instead of allowing an unverified source.
        }
    }

    if (matches.length === 1) return { ok: true, source: matches[0]! }
    if (matches.length > 1) {
        return {
            ok: false,
            status: 409,
            code: 'native_source_machine_ambiguous',
            error: 'This native Codex session exists on more than one runner; publish again with --machine <machine-id>'
        }
    }
    return {
        ok: false,
        status: 404,
        code: 'native_source_not_found',
        error: 'Native Codex session was not found on an online runner'
    }
}

async function resolveShareSource(
    engine: SyncEngine,
    namespace: string,
    sourceSessionId: string,
    sourceMachineId: string | null
): Promise<ResolvedShareSource> {
    // An explicit runner is a request for a native source. Do not silently
    // fall back to an SHAPI session with a coincidentally equal id.
    if (sourceMachineId) {
        return await resolveNativeCodexShareSource(engine, namespace, sourceSessionId, sourceMachineId)
    }
    const hapi = engine.resolveSessionAccess(sourceSessionId, namespace)
    if (hapi.ok) return { ok: true, source: { type: 'hapi', sessionId: hapi.sessionId } }
    if (hapi.reason === 'access-denied') {
        return { ok: false, status: 403, code: 'source_session_access_denied', error: 'Source session access denied' }
    }
    return await resolveNativeCodexShareSource(engine, namespace, sourceSessionId, null)
}

export function createCliRoutes(
    getSyncEngine: () => SyncEngine | null,
    store?: Store,
    injectedShareService?: ArtifactService,
    runnerAuthConfig?: { jwtSecret: Uint8Array; publicUrl: string },
    services?: {
        automations?: Pick<import('../../workbench/automations').Automations, 'action'>
            & Partial<Pick<import('../../workbench/automations').Automations, 'preview' | 'save' | 'remove'>>
        zentao?: Pick<import('../../zentao/service').ZenService, 'command' | 'agentWrite'>
    },
): Hono<CliEnv> {
    const shareService = injectedShareService ?? (store ? new ArtifactService(store, getConfiguration().dataDir) : null)
    const app = new Hono<CliEnv>()
    const pipelines = new PipelineClient(globalThis.fetch, async (ns, runner, request) =>
        await getSyncEngine()?.queryPipelineProvider(ns, runner, request) ?? { status: 503 })

    app.use('*', async (c, next) => {
        c.header('X-Hapi-Protocol-Version', String(PROTOCOL_VERSION))

        const raw = c.req.header('authorization')
        if (!raw) {
            return c.json({ error: 'Missing Authorization header' }, 401)
        }

        const dpopAccessToken = raw.match(/^DPoP\s+(.+)$/i)?.[1]
        if (dpopAccessToken) {
            const proof = c.req.header('dpop')
            if (!proof || !store || !runnerAuthConfig) {
                return c.json({ error: 'Runner DPoP authorization required' }, 401)
            }
            const identity = await getRunnerAuthService(
                store,
                runnerAuthConfig.jwtSecret,
            ).authenticateRunnerAccess({
                accessToken: dpopAccessToken,
                proof,
                method: c.req.method,
                targetUrl: buildRunnerDpopTarget(runnerAuthConfig.publicUrl, c.req.path),
            })
            if (!identity) return c.json({ error: 'Invalid runner access token or DPoP proof' }, 401)
            c.set('namespace', identity.namespace)
            c.set('workspaceId', identity.workspaceId)
            c.set('accessKeyId', identity.accessKeyId)
            c.set('machineId', identity.machineId)
            return await next()
        }

        const parsed = bearerSchema.safeParse(raw)
        if (!parsed.success) return c.json({ error: 'Invalid Authorization header' }, 401)
        const token = parsed.data.replace(/^Bearer\s+/i, '')
        const configuration = getConfiguration()
        const machineId = c.req.header('x-hapi-machine-id')
        const access = store?.workspaces.authenticate(
            token,
            configuration.cliApiToken,
            'runner',
            machineId,
        )
        const parsedToken = store || access ? null : parseAccessToken(token)
        if (!access && (!parsedToken || !constantTimeEquals(parsedToken.baseToken, configuration.cliApiToken))) {
            return c.json({ error: 'Invalid token' }, 401)
        }
        if (access?.kind === 'runner' && c.req.header('x-hapi-auth-compat') !== 'spr') {
            return c.json({ error: 'Runner credentials require DPoP authentication' }, 401)
        }

        c.set('namespace', access?.workspace.dataNamespace ?? parsedToken!.namespace)
        c.set('workspaceId', access?.workspace.id ?? null)
        c.set('accessKeyId', access?.accessKeyId ?? null)
        c.set('machineId', access?.boundMachineId ?? machineId ?? null)
        return await next()
    })

    app.post('/session-capability', bodyLimit({ maxSize: 128 * 1024 }), async c => {
        c.header('Cache-Control', 'no-store')
        const ns = c.get('namespace')
        const machine = c.get('machineId')
        const engine = getSyncEngine()
        if (!store || !engine || !machine || !c.get('workspaceId') || !/^DPoP /i.test(c.req.header('authorization') ?? '')) {
            return c.json({ error: 'Pairing required' }, 403)
        }
        const parsed = SessionCliRequestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid request' }, 400)
        const { sessionId, directory, pluginId } = parsed.data
        const bound = () => {
            const access = resolveSessionForNamespace(engine, sessionId, ns, machine)
            return access.ok && access.sessionId === sessionId && access.session.active && access.session.metadata?.machineId === machine
                && access.session.metadata.path === directory && access.session.metadata.controlOwner !== 'external'
        }
        if (!bound()) return c.json({ code: 'SESSION_UNAVAILABLE' }, 403)
        if (parsed.data.pluginId === 'api') {
            const input = parsed.data.request
            if (!input) return c.json({ services: store.pipelines.inheritedApis(ns) })
            const provider = input.service
            const denied = { ok: false, error: 'api_service_unavailable' }
            if (provider !== 'gitlab' && provider !== 'yunxiao') return c.json(denied, 403)
            // Yunxiao SearchMembers is a read even though its filters are a POST body.
            const write = !['GET', 'HEAD'].includes(input.method ?? 'GET') && !isYunxiaoMemberSearch(input)
            const unknown = { ok: false, error: 'api_outcome_unknown' }
            let dispatched = false
            try {
                const conn = store.pipelines.credentials(ns, provider)
                if (!conn) return c.json(denied, 403)
                const path = inheritedPath(provider, input, conn.organizationId ?? null)
                if (!path) {
                    return c.json({ ok: false, error: 'api_outside_inherited_scope' }, 403)
                }
                const token = store.pipelines.inheritedToken(ns, conn, write)
                if (!token) return c.json({ ok: false, error: write ? 'api_read_only' : denied.error }, 403)
                if (c.req.raw.signal.aborted) return c.json(denied, 403)
                const request: PipelineReadRequest = { provider, origin: conn.baseUrl, token, path, query: '', inherited: input }
                dispatched = true
                const result = conn.runnerId ? await engine.queryPipelineProvider(ns, conn.runnerId, request)
                    : await readPipelineApi(request)
                const live = store.pipelines.credentials(ns, provider)
                if (!bound() || !live || live.id !== conn.id || store.pipelines.inheritedToken(ns, live, write) !== token) {
                    return c.json(write ? unknown : denied, 403)
                }
                if (result.status < 200 || result.status >= 300) {
                    return c.json({ ok: false, status: result.status, error: write && (!result.status || result.status >= 500)
                        ? unknown.error : 'api_upstream_rejected' })
                }
                if (provider === 'yunxiao' && write && result.body === false) {
                    return c.json({ ok: false, status: result.status, error: 'api_upstream_rejected' })
                }
                return c.json({ ok: true, status: result.status, ...protectCliResult(result.body ?? null, [token, conn.token]) })
            } catch {
                return c.json(write && dispatched ? unknown : { ok: false, error: 'api_unavailable' }, 502)
            }
        }
        // Return summaries only. Never include job traces, tokens, hooks or provider URLs.
        const label = (s: string) => /token|bearer |password|secret|:\/\/|[a-z0-9_-]{40}/i.test(s)
            ? '[redacted]' : s.replace(/[\x00-\x1f]/g, ' ').slice(0, 100)
        if (parsed.data.pluginId === 'pipeline') {
            const { query, trigger } = parsed.data
            const selection = query ?? trigger
            if (selection) {
                const requestedAt = Date.now()
                const connection = store.pipelines.credentials(ns, trigger?.provider ?? query?.provider ?? 'gitlab')
                if (!connection) return c.json({ code: trigger ? 'PIPELINE_NOT_CONFIGURED'
                    : query?.provider === 'yunxiao' ? 'YUNXIAO_NOT_CONFIGURED' : 'GITLAB_NOT_CONFIGURED' }, 409)
                const host = new URL(connection.baseUrl).host
                // GitLab project is a selector, not a project grant. Only infer a checkout when omitted.
                const explicit = connection.provider === 'gitlab' ? selection.project : undefined
                const probe = explicit ? { targets: [] } : await engine.probePipelineGit(ns, machine, { cwd: directory }).catch(() => null)
                if (!probe) return c.json({ code: 'RUNNER_UNAVAILABLE' }, 503)
                const targets = connection.provider === 'yunxiao' ? probe.targets : probe.targets.filter(t => t.host === host)
                const root = targets.filter(t => t.cwd === directory)
                const candidates = selection.project ? targets.filter(t => t.project === selection.project) : root.length ? root : targets
                const projects = explicit ? [explicit] : [...new Set(candidates.map(t => t.project))]
                if (!projects.length) return c.json({ code: 'REPOSITORY_NOT_LINKED' }, 409)
                if (projects.length > 1) return c.json({ code: 'REPOSITORY_REQUIRED', projects }, 409)
                const project = projects[0]
                if (trigger) {
                    if (!explicit && candidates.length !== 1) return c.json({ code: 'REPOSITORY_REQUIRED', projects }, 409)
                    const target = candidates[0]
                    const { branch, pipelineId } = trigger
                    let submitted = false
                    try {
                        const definition = pipelineId ? await pipelines.flowDefinition(connection, target, pipelineId) : undefined
                        if (pipelineId && !definition?.canTrigger) return c.json({ code: 'PIPELINE_SOURCE_MISMATCH' }, 409)
                        const sha = explicit ? await pipelines.gitlabBranchSha(connection, project, branch)
                            : (await engine.probePipelineGit(ns, machine, { cwd: directory, target,
                                ...(branch !== target.branch ? { verifyBranch: branch } : {}) })).remoteSha
                        if (!sha) return c.json({ code: 'PIPELINE_REF_UNAVAILABLE' }, 409)
                        const git = { host: explicit ? host : target.host, project, branch, sha }
                        const token = store.pipelines.triggerToken(connection)
                        if (!token || !bound() || c.req.raw.signal.aborted) return c.json({ code: 'SESSION_UNAVAILABLE' }, 403)
                        submitted = true
                        const result = await pipelines.triggerRun(connection, token, git, definition ?? undefined)
                        const { run } = result
                        store.pipelines.recordTriggeredRun(ns, sessionId, result.git, run)
                        engine.handleRealtimeEvent({ type: 'session-pipelines-changed', namespace: ns, sessionId })
                        return c.json(SessionCliExecutionSchema.parse({ pluginId, executed: true,
                            provider: run.provider, project, branch, sha: result.git.sha, runId: run.id, status: run.status }))
                    } catch (error) {
                        if (error instanceof PipelineProviderError && error.kind === 'unauthorized') return c.json({ code: 'PIPELINE_ACCESS_DENIED' }, 403)
                        if (error instanceof PipelineProviderError && error.kind === 'rejected') return c.json({ code: 'PIPELINE_REJECTED' }, 409)
                        return c.json({ code: submitted ? 'ACTION_OUTCOME_UNKNOWN' : 'PIPELINE_UNAVAILABLE' }, 502)
                    }
                }
                if (!query) return c.json({ error: 'Invalid query' }, 400)
                if (query.provider === 'yunxiao') {
                    if (candidates.length !== 1) return c.json({ code: 'REPOSITORY_REQUIRED', projects }, 409)
                    if (!bound() || c.req.raw.signal.aborted) return c.json({ code: 'SESSION_UNAVAILABLE' }, 403)
                    try {
                        const result = await pipelines.queryFlow(connection, candidates[0], query, label, c.req.raw.signal)
                        const live = store.pipelines.credentials(ns, 'yunxiao')
                        if (!bound() || live?.id !== connection.id || live.token !== connection.token) {
                            return c.json({ code: 'SESSION_UNAVAILABLE' }, 403)
                        }
                        return c.json(SessionCliResultSchema.parse(result))
                    } catch (error) {
                        if (error instanceof PipelineProviderError) {
                            if (error.kind === 'unauthorized') return c.json({ code: 'YUNXIAO_ACCESS_DENIED' }, 403)
                            if (error.kind === 'not-found') return c.json({ code: 'YUNXIAO_NOT_FOUND' }, 404)
                            if (error.kind === 'rejected') return c.json({ code: 'PIPELINE_SOURCE_MISMATCH' }, 409)
                        }
                        return c.json({ code: 'YUNXIAO_UNAVAILABLE' }, 502)
                    }
                }
                try {
                    const runs = await pipelines.queryGitlabCi(connection, { host, project }, query)
                    if (!bound()) return c.json({ error: 'Session unavailable' }, 403)
                    const checkedAt = Date.now()
                    const items = runs.map(({ snapshot: _, ...run }) => ({
                        ...run, provider: 'gitlab', name: label(run.name), branch: label(run.branch),
                        failed: run.failed.map(label), failedJobs: run.failedJobs.map(label), checkedAt
                    }))
                    const result = SessionCliResultSchema.parse({ pluginId, source: 'gitlab', project, mr: query.mr, items })
                    let displayed = false
                    const first = runs[0]
                    if (query.display !== false && first?.snapshot && !c.req.raw.signal.aborted) {
                        // Only provider results can become cards. Card persistence
                        // is best effort; don't turn a successful CI lookup into a retry.
                        try {
                            const git = { host, project, branch: first.branch, sha: first.sha }
                            const snapshot = { ...first.snapshot, name: label(first.name),
                                stages: first.snapshot.stages.map(stage => ({ ...stage, name: label(stage.name),
                                    jobs: stage.jobs?.map(job => ({ ...job, name: label(job.name) })) })) }
                            const state = store.pipelines.recordQueriedRun(ns, sessionId, git, snapshot, requestedAt, checkedAt)
                            displayed = state !== 'skipped'
                            if (state === 'changed') engine.handleRealtimeEvent({ type: 'session-pipelines-changed', namespace: ns, sessionId })
                        } catch { console.warn('[Pipeline] Could not display a session query result') }
                    }
                    return c.json({ ...result, displayed })
                } catch (error) {
                    if (error instanceof PipelineProviderError) {
                        if (error.kind === 'unauthorized') return c.json({ code: 'GITLAB_ACCESS_DENIED' }, 403)
                        if (error.kind === 'not-found') return c.json({ code: 'GITLAB_NOT_FOUND' }, 404)
                    }
                    return c.json({ code: 'GITLAB_UNAVAILABLE' }, 502)
                }
            }
            const items = store.pipelines.listPushes(ns, sessionId).slice(-8).reverse().flatMap(p => p.runs.slice(0, 8).map(r => ({
                provider: r.provider, id: label(r.id), name: label(r.name), status: r.status, branch: label(p.git.branch),
                failed: r.stages.filter(s => s.status === 'failed').slice(0, 4).map(s => label(s.name)), checkedAt: p.checkedAt
            }))).slice(0, 8)
            return c.json(SessionCliResultSchema.parse({ pluginId, items }))
        }
        if (parsed.data.pluginId === 'automation') {
            if (parsed.data.automation) {
                const request = parsed.data.automation
                if (!services?.automations || c.req.raw.signal.aborted) {
                    return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 409)
                }
                try {
                    if ('config' in request) {
                        if (!services.automations.preview) return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 409)
                        let raw = request.config
                        if (typeof raw === 'string') {
                            try { raw = JSON.parse(raw) } catch { return c.json({ code: 'AUTOMATION_INVALID_CONFIG' }, 400) }
                        }
                        const validated = AutomationConfigSchema.safeParse(raw)
                        if (!validated.success) return c.json({ code: 'AUTOMATION_INVALID_CONFIG' }, 400)
                        const config = validated.data
                        if (config.sourceSessionId !== sessionId || config.machineId !== machine || config.path !== directory) {
                            return c.json({ code: 'AUTOMATION_INVALID_SOURCE' }, 409)
                        }
                        const now = Date.now()
                        const plan = services.automations.preview(ns, config, now)
                        if (request.operation === 'plan') {
                            return c.json(SessionCliResultSchema.parse({ pluginId, items: [], plan }))
                        }
                        if (request.planId !== plan.planId) return c.json({ code: 'AUTOMATION_PLAN_MISMATCH' }, 409)
                        if (!services.automations.save) return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 409)
                        const saved = services.automations.save(ns, config, undefined, now)
                        return c.json(SessionCliExecutionSchema.parse({ pluginId, executed: true, id: saved.id,
                            operation: 'create', enabled: saved.config.enabled, nextAt: saved.nextAt }))
                    }
                    const { id, operation } = request
                    const job = store.automations.get(ns, id)
                    if (!job || job.config.machineId !== machine || job.config.sourceSessionId !== sessionId
                        || job.config.path !== directory) {
                        return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 409)
                    }
                    if (operation === 'delete') {
                        if (!services.automations.remove) return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 409)
                        services.automations.remove(ns, id)
                        return c.json(SessionCliExecutionSchema.parse({ pluginId, executed: true, id, operation,
                            enabled: false, nextAt: null }))
                    }
                    const result = services.automations.action(ns, id, operation === 'run'
                        ? { action: 'run' } : { action: 'toggle', enabled: operation === 'resume' })
                    return c.json(SessionCliExecutionSchema.parse({ pluginId, executed: true, id, operation,
                        enabled: result.config.enabled, nextAt: result.nextAt }))
                } catch (error) {
                    if (error instanceof Error && error.message === 'busy') return c.json({ code: 'AUTOMATION_BUSY' }, 409)
                    if ('config' in request && error instanceof Error) {
                        if (error.message === 'schedule') return c.json({ code: 'AUTOMATION_INVALID_SCHEDULE' }, 400)
                        if (error.message === 'source') return c.json({ code: 'AUTOMATION_INVALID_SOURCE' }, 409)
                        if (error.message === 'limit') return c.json({ code: 'AUTOMATION_LIMIT' }, 409)
                        if (request.operation === 'plan') return c.json({ code: 'AUTOMATION_UNAVAILABLE' }, 502)
                    }
                    return c.json({ code: 'ACTION_OUTCOME_UNKNOWN' }, 502)
                }
            }
            const items = store.automations.summaries(ns, machine, sessionId)
                .map(j => ({ ...j, name: label(j.name), enabled: !!j.enabled, currentSession: !!j.currentSession, hasStopWhen: !!j.hasStopWhen }))
            return c.json(SessionCliResultSchema.parse({ pluginId, items }))
        }
        const cfg = store.zentao.config(ns)
        if (!cfg?.enabled || cfg.machineId !== machine || !services?.zentao || c.req.raw.signal.aborted) {
            return c.json({ code: 'ZENTAO_UNAVAILABLE' }, 403)
        }
        const { mutation, bugId } = parsed.data
        if (mutation || bugId) {
            const result = mutation ? await services.zentao.agentWrite(ns, { op: 'write', ...mutation })
                : await services.zentao.command(ns, { op: 'bug', id: bugId! })
            if (result.kind !== 'bug' || result.bug.id !== (mutation?.id ?? bugId)) {
                if (result.kind === 'error' && result.code === 'conflict') return c.json({ code: 'ZENTAO_CONFLICT' }, 409)
                if (result.kind === 'error' && result.code === 'unsupported') return c.json({ code: 'ZENTAO_UNSUPPORTED' }, 409)
                return c.json({ code: mutation ? 'ACTION_OUTCOME_UNKNOWN' : 'ZENTAO_UNAVAILABLE' }, 502)
            }
            const { id, title, status, version, priority } = result.bug
            if (mutation) return c.json(SessionCliExecutionSchema.parse({ pluginId, executed: true, id, status: label(status), version }))
            return c.json(SessionCliResultSchema.parse({ pluginId, items: [
                { id, title: label(title), status: label(status), priority, version, state: 'live' }
            ] }))
        }
        const items = store.zentao.jobs(ns).filter(j => j.sessionId === sessionId && (!j.cwd || j.cwd === directory))
            .slice(0, 20).map(({ bug, state }) => ({
                id: bug.id, title: label(bug.title), status: label(bug.status), priority: bug.priority, state, version: bug.version
            }))
        return c.json(SessionCliResultSchema.parse({ pluginId, items }))
    })

    app.post('/evolution', bodyLimit({ maxSize: 8192 }), async c => {
        c.header('Cache-Control', 'no-store')
        const workspaceId = c.get('workspaceId')
        const machineId = c.get('machineId')
        const engine = getSyncEngine()
        if (!store || !engine || !workspaceId || !machineId || !/^DPoP /i.test(c.req.header('authorization') ?? '')) {
            return c.json({ ok: false }, 403)
        }
        const input = ToolLearningSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ ok: false }, 400)
        const { sessionId, path } = input.data
        const owner = { namespace: c.get('namespace'), workspaceId, userId: 1 }
        const access = resolveSessionForNamespace(engine, sessionId, owner.namespace, machineId)
        const meta = access.ok ? access.session.metadata : null
        if (!access.ok || access.sessionId !== sessionId || !access.session.active || meta?.path !== path ||
            meta.controlOwner === 'external' || meta.monitorSession || meta.lifecycleState === 'archived' ||
            meta.lifecycleState === 'imported') {
            return c.json({ ok: false }, 403)
        }
        if (input.data.offer) return c.json({ ok: engine.learningEvidence.offer(owner, sessionId, input.data.offer) })
        if (input.data.execution) {
            const ok = engine.learningEvidence.execution(owner, sessionId, input.data.execution)
            return c.json({ ok })
        }
        const project = { machineId, path }
        const key = keyOf(owner)
        const diagnostics = store.growth.learningEnabled(owner)
        const manual = !!store.growth.scenarios.prefs(key).enabled
        const policy = { enabled: diagnostics || manual, diagnostics }
        if (!manual) return c.json(policy)
        const context = MemoryContextSchema.safeParse(input.data.sceneContext).data
        if (!context || context.path !== path) return c.json({ ...policy, sceneOptIn: true })
        const scenes = store.growth.scenarios.policy(key, sessionId, project, context)
        return c.json({ ...policy, sceneOptIn: true, scenes })
    })

    app.post('/usage-memory', bodyLimit({ maxSize: 8192 }), async c => {
        const workspaceId = c.get('workspaceId')
        const machineId = c.get('machineId')
        const engine = getSyncEngine()
        if (!store || !engine || !workspaceId || !machineId || !/^DPoP /i.test(c.req.header('authorization') ?? '')) {
            return c.json({ ok: false }, 403)
        }
        const parsed = CapabilityUsageMemoryRequestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ ok: false }, 400)
        const owner = { namespace: c.get('namespace'), workspaceId, userId: 1 }
        const access = resolveSessionForNamespace(engine, parsed.data.sessionId, owner.namespace, machineId)
        if (!access.ok) return c.json({ ok: false }, access.status)
        const sessionPath = access.session.metadata?.path
        const requestedRoot = parsed.data.action === 'search' ? parsed.data.root : parsed.data.recipe.root
        // The memory belongs to the session project.  Accept a project root or
        // a nested checkout path, but never let a runner write/read another
        // directory just because the session itself has a path.
        if (!sessionPath || !(requestedRoot === sessionPath
            || requestedRoot.startsWith(sessionPath + '/')
            || sessionPath.startsWith(requestedRoot + '/'))) {
            return c.json({ ok: false }, 403)
        }
        if (parsed.data.action === 'search') {
            return c.json(CapabilityUsageMemoryResponseSchema.parse({ recipes: store.capabilityUsageMemory.search(
                owner.namespace, parsed.data.root, parsed.data.pluginId, parsed.data.actionId, parsed.data.scenario) }))
        }
        const recipe = store.capabilityUsageMemory.save(owner.namespace, parsed.data.recipe)
        return c.json(CapabilityUsageMemoryResponseSchema.parse({ recipes: [recipe] }))
    })

    app.post('/project-memory', bodyLimit({ maxSize: 8192 }), async c => {
        c.header('Cache-Control', 'no-store')
        const workspaceId = c.get('workspaceId')
        const machineId = c.get('machineId')
        if (!store) return c.json(memoryFailure('memory_hub_unavailable'), 503)
        if (!workspaceId || !machineId || !/^DPoP /i.test(c.req.header('authorization') ?? '')) {
            return c.json(memoryFailure('memory_pairing_required'), 403)
        }
        const parsed = MemoryRequestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json(memoryFailure('memory_invalid'), 400)
        // A paired Runner can consult only the workspace owner's opted-in library,
        // never the personal libraries of other signed-in viewers.
        const owner = { namespace: c.get('namespace'), workspaceId, userId: 1 }
        const { context, request, sessionId } = parsed.data
        const audit = request.action === 'search' ? pendingInventoryQuery.exec(request.text) : null
        let epoch: string | undefined
        let failure: MemoryFailureCode = request.action === 'search' || request.action === 'inventory'
            ? 'memory_search_interrupted' : 'memory_write_rejected'
        const deny = (code: MemoryFailureCode) => {
            failure = code
            return false
        }
        const valid = () => {
            if (!sessionId) return true
            const engine = getSyncEngine()
            if (!engine) return deny('memory_hub_unavailable')
            if (context.uncertain) return deny('memory_context_uncertain')
            const access = resolveSessionForNamespace(engine, sessionId, owner.namespace, machineId)
            if (!access.ok || access.sessionId !== sessionId) return deny('memory_session_unavailable')
            if (!access.session.active) return deny('memory_session_inactive')
            const meta = access.session.metadata
            if (meta?.path !== context.path) return deny('memory_project_changed')
            if (meta.controlOwner === 'external') return deny('memory_session_external')
            const current = meta.lastArchivedCodexThread?.id ?? ''
            epoch ??= current
            return epoch === current || deny('memory_session_changed')
        }
        if (!valid()) {
            if (!audit && request.action === 'search' && store.growth.searchEnabled(owner)) {
                store.growth.quality.count(keyOf(owner), 'mcp', 'context')
            }
            return c.json(memoryFailure(failure), 403)
        }
        if (audit) {
            const report = store.growth.pendingInventory(owner, machineId, parsed.data, Number(audit[1]), deny)
            return report ? c.json(report) : c.json(memoryFailure(failure), 403)
        }
        const result = request.action === 'search'
            ? await store.growth.recall(owner, { machineId, path: context.path }, context, request.text, 'mcp',
                async input => getSyncEngine()?.memoryEmbed(owner.namespace, machineId, input),
                undefined, undefined, { sessionId, valid, epoch, onDenied: deny, limit: request.limit, review: parsed.data.review })
            : store.growth.mcp(owner, machineId, parsed.data, Date.now(), epoch, deny)
        if (result && request.action === 'search') store.growth.costs.injections.mcp(keyOf(owner), result)
        return result ? c.json(result) : c.json(memoryFailure(failure), 403)
    })

    app.post('/shares', async (c) => {
        if (!shareService) return c.json({ error: 'Not ready' }, 503)
        const filename = decodeShareFilename(c.req.header('x-hapi-share-filename'))
        const sourceHeader = c.req.header('x-hapi-share-source-session')
        const sourceSessionId = sourceHeader ? decodeShareHeaderText(sourceHeader, 255) : null
        const sourceMachineHeader = c.req.header('x-hapi-share-source-machine')
        const sourceMachineId = sourceMachineHeader ? decodeShareHeaderText(sourceMachineHeader, 200) : null
        const sourceDirectoryHeader = c.req.header('x-hapi-share-source-directory')
        const sourceDirectoryName = sourceDirectoryHeader === undefined ? null : decodeShareSourceDirectoryName(sourceDirectoryHeader)
        const sourceBranchHeader = c.req.header('x-hapi-share-source-branch')
        const sourceGitBranch = sourceBranchHeader === undefined ? null : decodeShareSourceGitBranch(sourceBranchHeader)
        const feedbackHeader = c.req.header('x-hapi-share-feedback')
        const feedback = feedbackHeader === '1'
        const feedbackRequestHeader = c.req.header('x-hapi-share-feedback-request')
        const feedbackRequest = feedbackRequestHeader ? decodeShareHeaderText(feedbackRequestHeader, 2000) : null
        const expires = Number(c.req.header('x-hapi-share-expires'))
        const length = Number(c.req.header('content-length'))
        if (!filename || (sourceHeader && !sourceSessionId) || (sourceMachineHeader && !sourceMachineId) || (sourceMachineId && !sourceSessionId) || (sourceDirectoryHeader !== undefined && !sourceDirectoryName) || (sourceBranchHeader !== undefined && !sourceGitBranch) || (sourceGitBranch && !sourceDirectoryName) || (feedbackHeader && !feedback) || (feedbackRequestHeader && !feedbackRequest) || !Number.isInteger(expires) || expires < 300 || expires > 604800 || (!Number.isNaN(length) && (length < 0 || length > MAX_ARTIFACT_BYTES))) {
            return c.json({ error: 'Invalid share upload' }, 400)
        }
        if (feedback && (!sourceSessionId || !isMarkdownShare(filename))) {
            return c.json({ error: 'Feedback requires a source session and a Markdown share' }, 400)
        }
        let source: ShareSource | null = null
        if (sourceSessionId) {
            const engine = getSyncEngine()
            if (!engine) return c.json({ error: 'Not ready' }, 503)
            const resolved = await resolveShareSource(engine, c.get('namespace'), sourceSessionId, sourceMachineId)
            if (!resolved.ok) return c.json({ error: resolved.error, code: resolved.code }, resolved.status)
            const boundMachineId = c.get('machineId')
            if (boundMachineId) {
                const resolvedMachineId = resolved.source.type === 'native-codex'
                    ? resolved.source.machineId
                    : (() => {
                        const access = engine.resolveSessionAccess(resolved.source.sessionId, c.get('namespace'))
                        return access.ok ? access.session.metadata?.machineId : null
                    })()
                if (resolvedMachineId !== boundMachineId) {
                    return c.json({ error: 'Source machine access denied', code: 'source_machine_access_denied' }, 403)
                }
            }
            source = resolved.source
        }
        const sourceContext: ShareSourceContext | null = sourceDirectoryName
            ? { directoryName: sourceDirectoryName, gitBranch: sourceGitBranch }
            : null
        const bytes = await readShareBody(c.req.raw.body)
        if (!bytes) return c.json({ error: 'Share exceeds 10 MiB' }, 413)
        if (feedback) {
            try {
                new TextDecoder('utf-8', { fatal: true }).decode(bytes)
            } catch {
                return c.json({ error: 'Feedback-enabled shares must be UTF-8 Markdown' }, 400)
            }
        }
        try {
            const base = getConfiguration().publicUrl.replace(/\/+$/, '')
            const makePublicUrl = (token: string): string => `${base}/s/${token}`
            const published = shareService.publish({
                namespace: c.get('namespace'),
                filename,
                expiresSeconds: expires,
                bytes,
                makePublicUrl,
                source,
                sourceContext,
                feedback: feedback ? {
                    request: feedbackRequest,
                    makeFeedbackUrl: (artifactId: string): string => `${base}/f/${artifactId}`
                } : undefined
            })
            return c.json({ id: published.artifact.id, expiresAt: published.artifact.expiresAt, url: makePublicUrl(published.token) }, 201)
        } catch (error) {
            const message = error instanceof Error ? error.message : ''
            if (message === 'Share exceeds 10 MiB' || message.includes('Feedback is only available')) {
                return c.json({ error: message }, 400)
            }
            return c.json({ error: 'Could not store share' }, 500)
        }
    })

    app.delete('/shares/:id', async (c) => {
        if (!shareService) return c.json({ error: 'Not ready' }, 503)
        const result = store
            ? await revokeShareWithNativeCleanup({
                store,
                shares: shareService,
                engine: getSyncEngine(),
                artifactId: c.req.param('id'),
                namespace: c.get('namespace')
            })
            : shareService.revoke(c.req.param('id'), c.get('namespace'))
        if (result.type === 'not-found') {
            return c.json({ error: 'Share not found' }, 404)
        }
        if (result.type === 'cleanup-pending') {
            return c.json({ error: result.error, code: 'native_feedback_cleanup_pending', cleanupPending: true }, 409)
        }
        if (result.type === 'delete-failed') {
            return c.json({ error: 'Could not delete share data. Please try revoking again.' }, 500)
        }
        return c.json({ ok: true })
    })

    app.post('/sessions', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const json = await c.req.json().catch(() => null)
        const parsed = CreateOrLoadSessionRequestSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const boundMachineId = c.get('machineId')
        const metadataMachineId = parsed.data.metadata
            && typeof parsed.data.metadata === 'object'
            && 'machineId' in parsed.data.metadata
            && typeof parsed.data.metadata.machineId === 'string'
            ? parsed.data.metadata.machineId
            : null
        if (boundMachineId && metadataMachineId !== boundMachineId) {
            return c.json({ error: 'Machine access denied' }, 403)
        }

        const namespace = c.get('namespace')
        const session = engine.getOrCreateSession(
            parsed.data.tag,
            parsed.data.metadata,
            parsed.data.agentState ?? null,
            namespace,
            parsed.data.model,
            parsed.data.effort,
            parsed.data.modelReasoningEffort
        )
        return c.json({ session })
    })

    app.get('/sessions/resumable', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const requestedMachineId = c.req.query('machineId') || undefined
        const boundMachineId = c.get('machineId')
        if (boundMachineId && requestedMachineId && requestedMachineId !== boundMachineId) {
            return c.json({ error: 'Machine access denied' }, 403)
        }
        const machineId = boundMachineId ?? requestedMachineId
        const sessions = engine.listLocalResumableSessions(namespace, { machineId })
        return c.json({ sessions })
    })

    app.get('/sessions/:id/resume-target', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const boundMachineId = c.get('machineId')
        if (boundMachineId) {
            const sessionAccess = resolveSessionForNamespace(engine, c.req.param('id'), namespace, boundMachineId)
            if (!sessionAccess.ok) return c.json({ error: sessionAccess.error }, sessionAccess.status)
        }
        const result = engine.resolveLocalResumeTarget(c.req.param('id'), namespace)
        if (result.type === 'error') {
            const status = result.code === 'access_denied' ? 403
                : result.code === 'session_not_found' ? 404
                    : 409
            return c.json({ error: result.message, code: result.code }, status)
        }

        if (boundMachineId && result.target.machineId !== boundMachineId) {
            return c.json({ error: 'Session access denied' }, 403)
        }
        return c.json({ target: result.target })
    })

    app.post('/sessions/:id/handoff-local', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }

        const namespace = c.get('namespace')
        const boundMachineId = c.get('machineId')
        if (boundMachineId) {
            const sessionAccess = resolveSessionForNamespace(engine, c.req.param('id'), namespace, boundMachineId)
            if (!sessionAccess.ok) return c.json({ error: sessionAccess.error }, sessionAccess.status)
        }
        const result = await engine.handoffSessionToLocal(c.req.param('id'), namespace)
        if (result.type === 'error') {
            const status = result.code === 'access_denied' ? 403
                : result.code === 'session_not_found' ? 404
                    : result.code === 'already_local' || result.code === 'externally_controlled' ? 409
                        : 500
            return c.json({ error: result.message, code: result.code }, status)
        }

        return c.json({ ok: true })
    })

    app.get('/sessions/:id', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace, c.get('machineId'))
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }
        return c.json({ session: resolved.session })
    })

    app.get('/sessions/:id/messages', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace, c.get('machineId'))
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }

        const parsed = getMessagesQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query' }, 400)
        }

        const limit = parsed.data.limit ?? 200
        // Future-scheduled rows are excluded from CLI backfill — see
        // messages.ts:getDeliverableMessagesAfter for the rationale.  The
        // mature-scan path (releaseMatureScheduledMessages) is the sole
        // emit channel for scheduled rows.
        const messages = engine.getDeliverableMessagesAfter(resolved.sessionId, {
            afterSeq: parsed.data.afterSeq,
            limit,
            now: Date.now()
        })
        return c.json({ messages })
    })

    app.post('/sessions/:id/migrate-to-acp', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const sessionId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveSessionForNamespace(engine, sessionId, namespace, c.get('machineId'))
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }
        // Codex #34 P2 (round 13): mirror the sessions.ts route hardening —
        // distinguish "no body" from "malformed JSON". A silent fallback to
        // {} would run the migration with destructive defaults even when
        // the operator's intended body was mangled in transit.
        const rawBody = await c.req.text()
        let body: unknown = {}
        if (rawBody.trim().length > 0) {
            try {
                body = JSON.parse(rawBody)
            } catch {
                return c.json({ error: 'Invalid JSON body' }, 400)
            }
        }
        const parsed = CursorMigrateToAcpRequestSchema.safeParse(body ?? {})
        if (!parsed.success) {
            return c.json({ error: 'Invalid body', issues: parsed.error.issues }, 400)
        }
        const outcome = await engine.migrateLegacyCursorSession(resolved.sessionId, namespace, parsed.data)
        const status = outcome.ok ? 200
            : outcome.reason === 'already_acp' || outcome.reason === 'not_cursor_session' || outcome.reason === 'no_cursor_session_id' ? 409
                : outcome.reason === 'running_refused' ? 409
                    : outcome.reason === 'target_already_exists' ? 409
                        : outcome.reason === 'no_legacy_store_on_disk' ? 404
                            : 500
        return c.json(outcome, status)
    })

    app.post('/machines', async (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const json = await c.req.json().catch(() => null)
        const parsed = CreateOrLoadMachineRequestSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const boundMachineId = c.get('machineId')
        if (boundMachineId && parsed.data.id !== boundMachineId) {
            return c.json({ error: 'Machine access denied' }, 403)
        }
        const existing = engine.getMachine(parsed.data.id)
        if (existing && existing.namespace !== namespace) {
            return c.json({ error: 'Machine access denied' }, 403)
        }
        const machine = engine.getOrCreateMachine(parsed.data.id, parsed.data.metadata, parsed.data.runnerState ?? null, namespace)
        return c.json({ machine })
    })

    app.get('/machines/:id', (c) => {
        const engine = getSyncEngine()
        if (!engine) {
            return c.json({ error: 'Not ready' }, 503)
        }
        const machineId = c.req.param('id')
        const namespace = c.get('namespace')
        const resolved = resolveMachineForNamespace(engine, machineId, namespace, c.get('machineId'))
        if (!resolved.ok) {
            return c.json({ error: resolved.error }, resolved.status)
        }
        return c.json({ machine: resolved.machine })
    })

    return app
}
