import { memoryFailure, MemoryOperationSchema,
    SessionCliExecutionSchema, SessionCliExecutionFailureSchema,
    PipelineQueryFailureSchema, SessionCliRequestSchema, SessionCliResultSchema } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import type { SessionContext } from './writeRequests'

export async function nativeAction(auth: HubAuth | undefined, session: SessionContext, cwd: string, pluginId: string,
    action: string, input: Record<string, unknown>, signal: AbortSignal) {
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
    const live = pluginId === 'pipeline' && Object.keys(input).length > 0
    const execute = action === 'trigger' || action === 'manage'
    const { id, version, operation, ...change } = input
    const parsed = SessionCliRequestSchema.safeParse(pluginId === 'zentao' ? { ...session, pluginId, ...(execute
            ? { mutation: { id, version, change: { ...change, op: operation } } } : { bugId: id }) }
        : execute ? { ...session, pluginId, [action === 'trigger' ? 'trigger' : 'automation']: input }
        : { ...session, pluginId, ...(live && { query: input }) })
    if (!parsed.success) return { ok: false, code: 'INVALID_INPUT' }
    if (!auth) return unavailable
    const request = parsed.data
    const { configuration } = await import('../../configuration')
    const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/session-capability'
    const headers = await auth.restHeaders('POST', url)
    if (!/^DPoP /i.test(headers.Authorization)) return unavailable
    const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(live || pluginId === 'zentao' ? 18000 : 5000)]),
        headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' }, body: JSON.stringify(request)
    }).catch(() => null)
    if (execute) {
        const payload: unknown = await response?.json().catch(() => null)
        if (response?.ok) {
            const result = SessionCliExecutionSchema.safeParse(payload)
            if (result.success && result.data.pluginId === pluginId) return { ok: true, ...result.data }
        } else {
            const error = SessionCliExecutionFailureSchema.safeParse(payload)
            if (error.success) return { ok: false, ...error.data }
        }
        return { ok: false, code: 'ACTION_OUTCOME_UNKNOWN' }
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
    if (live && (result.pluginId !== 'pipeline' || result.source !== 'gitlab')) return unavailable
    return result.pluginId === pluginId ? { ok: true, ...result } : unavailable
}
