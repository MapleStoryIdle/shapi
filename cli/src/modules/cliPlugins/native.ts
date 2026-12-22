import { AutomationPlanSchema, memoryFailure, MemoryOperationSchema,
    SessionCliExecutionSchema, SessionCliExecutionFailureSchema,
    PipelineQueryFailureSchema, SessionCliRequestSchema, SessionCliResultSchema } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import type { SessionContext } from './writeRequests'
import { automationFailures, automationRequest } from './automation'
import { readDwsDocument } from '@/dwsBrief'
import { DwsDocumentReadRequestSchema } from '@hapi/protocol/schemas'

export async function nativeAction(auth: HubAuth | undefined, session: SessionContext, cwd: string, pluginId: string,
    action: string, input: Record<string, unknown>, signal: AbortSignal, machineId?: string) {
    const unavailable = { ok: false, code: 'NOT_AVAILABLE' } as const
    const { sessionId } = session
    if (pluginId === 'memory') {
        const failed = (failure: ReturnType<typeof memoryFailure>) => ({
            ok: false, code: failure.error.toUpperCase(), reason: failure.reason, status: failure.status
        })
        if (!auth) return failed(memoryFailure('memory_pairing_required'))
        const request = MemoryOperationSchema.safeParse({ action: 'search', text: input.text })
        if (!request.success) return failed(memoryFailure('memory_invalid'))
        const { memoryContext } = await import('../projectMemory/context')
        const { projectMemory } = await import('../projectMemory')
        const context = await memoryContext(cwd).catch(() => undefined)
        if (signal.aborted) return unavailable
        if (!context || context.uncertain) return failed(memoryFailure('memory_context_uncertain'))
        const data = await projectMemory({ context, request: request.data, sessionId }, auth)
        if ('error' in data) return failed(data)
        return 'items' in data ? { ok: true, ...data } : failed(memoryFailure('memory_invalid_response'))
    }
    if (pluginId === 'dws') {
        if (action !== 'read') return { ok: false, code: 'INVALID_INPUT' }
        const request = DwsDocumentReadRequestSchema.safeParse(input)
        if (!request.success || signal.aborted) return { ok: false, code: 'INVALID_INPUT' }
        const result = await readDwsDocument(request.data)
        if (signal.aborted) return unavailable
        return result.state === 'ok' || result.state === 'partial'
            ? { ok: true, pluginId, action, ...result }
            : { ok: false, code: result.state === 'offline' ? 'RUNNER_OFFLINE' : result.state === 'upgrade' ? 'UPGRADE_REQUIRED' : 'NOT_AVAILABLE', pluginId, action, ...result }
    }
    const live = pluginId === 'pipeline' && Object.keys(input).length > 0
    const preview = pluginId === 'automation' && action === 'plan'
    const execute = action === 'trigger' || action === 'manage' || action === 'create'
    if (pluginId === 'automation') {
        if (action === 'plan' || action === 'create') {
            const prepared = automationRequest(action, input, session, machineId)
            if (!prepared.ok) return prepared
            input = prepared.request
        } else if (action === 'manage' && input.operation === 'delete') {
            if (input.confirmation !== 'confirmed') return { ok: false, code: 'INVALID_INPUT',
                message: 'Delete requires confirmation=confirmed after explicit owner approval of this task and history removal.' }
        } else if (action === 'manage' && input.operation !== 'pause' && input.operation !== 'resume' && input.operation !== 'run') {
            return { ok: false, code: 'INVALID_INPUT', message: 'manage accepts only pause, resume, run or delete.' }
        }
    }
    const { id, version, operation, ...change } = input
    const parsed = SessionCliRequestSchema.safeParse(pluginId === 'zentao' ? { ...session, pluginId, ...(execute
            ? { mutation: { id, version, change: { ...change, op: operation } } } : { bugId: id }) }
        : execute || preview ? { ...session, pluginId, [action === 'trigger' ? 'trigger' : 'automation']: input }
        : { ...session, pluginId, ...(live && { query: input }) })
    if (!parsed.success) return { ok: false, code: 'INVALID_INPUT' }
    if (!auth) return { ...unavailable, message: 'Runner needs a paired Hub connection.' }
    const request = parsed.data
    const { configuration } = await import('../../configuration')
    const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/session-capability'
    const headers = await auth.restHeaders('POST', url)
    if (!/^DPoP /i.test(headers.Authorization)) return { ...unavailable, message: 'Runner needs a paired Hub connection.' }
    const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(live || pluginId === 'zentao' ? 18000 : 5000)]),
        headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' }, body: JSON.stringify(request)
    }).catch(() => null)
    if (execute || preview) {
        const payload: unknown = await response?.json().catch(() => null)
        if (response?.ok) {
            if (preview) {
                const result = SessionCliResultSchema.safeParse(payload)
                if (result.success && result.data.pluginId === 'automation') {
                    const plan = AutomationPlanSchema.safeParse(result.data.plan)
                    if (plan.success && plan.data.config.sourceSessionId === sessionId
                        && plan.data.config.path === session.directory
                        && (!machineId || plan.data.config.machineId === machineId)) {
                        return { ok: true, ...result.data, plan: plan.data }
                    }
                }
                return { ok: false, code: 'INVALID_RESPONSE', message: 'Hub returned no valid plan for this session. Do not create.' }
            }
            const result = SessionCliExecutionSchema.safeParse(payload)
            if (result.success && result.data.pluginId === pluginId
                && (result.data.pluginId !== 'automation' || (result.data.operation === operation
                    && (operation === 'create' || result.data.id === id)))) return { ok: true, ...result.data }
        } else {
            const error = SessionCliExecutionFailureSchema.safeParse(payload)
            if (error.success) {
                const message = pluginId === 'automation' && automationFailures[error.data.code]
                return { ok: false, ...error.data, ...(message && { message }) }
            }
        }
        if (preview) return { ok: false, code: 'PREVIEW_UNAVAILABLE', message: 'No preview from Hub. Do not create.' }
        return { ok: false, code: 'ACTION_OUTCOME_UNKNOWN',
            ...(pluginId === 'automation' && { message: automationFailures.ACTION_OUTCOME_UNKNOWN }) }
    }
    if (!response) return unavailable
    if (!response.ok) {
        if (live) {
            const failure = PipelineQueryFailureSchema.safeParse(await response.json().catch(() => null))
            if (failure.success) return { ok: false, ...failure.data }
        }
        return unavailable
    }
    const result = SessionCliResultSchema.parse(await response.json())
    if (live && (result.pluginId !== 'pipeline' || result.source !== (input.provider ?? 'gitlab'))) return unavailable
    if (live && result.pluginId === 'pipeline' && result.source === 'yunxiao') {
        if (input.project && input.project !== result.project) return unavailable
        if (result.kind === 'runs' ? result.pipelineId !== input.pipelineId
            || (input.runId && (result.items.length !== 1 || result.items[0].runId !== input.runId)) : input.pipelineId) return unavailable
    }
    return result.pluginId === pluginId ? { ok: true, ...result } : unavailable
}
