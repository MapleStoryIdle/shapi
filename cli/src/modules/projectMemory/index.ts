import { memoryFailure, MemoryFailureSchema, MemoryInventoryResultSchema, MemoryResultSchema, type MemoryRequest } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import { configuration } from '@/configuration'

async function denied(response: Response) {
    // Do not echo the Hub's reason, error details, proxy HTML or other untrusted fields.
    const raw: unknown = await response.json().catch(() => null)
    const code = MemoryFailureSchema.shape.error.safeParse(
        raw && typeof raw === 'object' && 'error' in raw ? raw.error : null)
    if (code.success) return memoryFailure(code.data, response.status)
    if (raw && typeof raw === 'object' && 'error' in raw) {
        if (raw.error === 'Runner pairing required') return memoryFailure('memory_pairing_required', 403)
        if (raw.error === 'Session unavailable') return memoryFailure('memory_session_unavailable', 403)
    }
    return memoryFailure('memory_access_denied', 403)
}

// Reuse the paired machine's cached, short-lived DPoP access token; every
// request gets a new proof. The project context was verified by the Runner.
export async function projectMemory(input: MemoryRequest, auth: HubAuth) {
    const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/project-memory'
    const headers = await auth.restHeaders('POST', url).catch(() => undefined)
    if (!headers) return memoryFailure('memory_auth_failed')
    if (!/^DPoP /i.test(headers.Authorization)) return memoryFailure('memory_pairing_required')
    const signal = AbortSignal.timeout(5000)
    try {
        const response = await fetch(url, {
            method: 'POST', redirect: 'error', signal,
            headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' },
            body: JSON.stringify(input)
        })
        const { status } = response
        if (status === 403) return await denied(response)
        if (status === 401) return memoryFailure('memory_auth_failed', status)
        if (status === 400 || status === 413) return memoryFailure('memory_invalid', status)
        if (status === 408 || status === 504) return memoryFailure('memory_timeout', status)
        if (!response.ok) return memoryFailure('memory_hub_unavailable', status)
        const result = (input.request.action === 'inventory' ? MemoryInventoryResultSchema : MemoryResultSchema).safeParse(await response.json())
        if (!result.success) return memoryFailure('memory_invalid_response', status)
        // An acknowledgement from a different operation is never a successful
        // search (nor may a search result be treated as a saved memory).
        const data = result.data
        const action = input.request.action
        const matches = action === 'inventory' ? 'inventory' in data
            : action === 'search' ? 'items' in data
            : action === 'feedback' ? 'recorded' in data
            : 'pending' in data || (action === 'save' && 'saved' in data)
        return matches ? data : memoryFailure('memory_invalid_response', status)
    } catch (error) {
        if (signal.aborted || error instanceof Error && error.name === 'TimeoutError') return memoryFailure('memory_timeout')
        if (error instanceof SyntaxError) return memoryFailure('memory_invalid_response')
        return memoryFailure('memory_network_error')
    }
}
