import { z } from 'zod'
import { InheritedCatalogSchema, type ApiRequest, type InheritedApi } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'

type Context = { sessionId: string; directory: string; alive: () => boolean }
const outcome = z.object({
    ok: z.boolean(), status: z.number().optional(), data: z.unknown().optional(),
    error: z.string().regex(/^api_[a-z_]+$/).optional(), redacted: z.boolean().optional(), truncated: z.boolean().optional()
})

// Exactly one session-bound request. No transfer of pipeline credentials to the
// requesting session, no local copy, no retry of a possibly dispatched write.
export function inheritedApi(auth: HubAuth, context: Context) {
    async function send(signal: AbortSignal, request?: ApiRequest): Promise<unknown> {
        const { configuration } = await import('../../configuration')
        const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/session-capability'
        const headers = await auth.restHeaders('POST', url)
        if (!/^DPoP /i.test(headers.Authorization) || !context.alive() || signal.aborted) throw Error('Unavailable')
        const response = await fetch(url, {
            method: 'POST', redirect: 'error', signal,
            headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: context.sessionId, directory: context.directory, pluginId: 'api', request })
        })
        const payload: unknown = await response.json()
        if (!context.alive() || signal.aborted) throw Error('Unavailable')
        return payload
    }
    return {
        async list(): Promise<(InheritedApi & { enabled?: false })[]> {
            return InheritedCatalogSchema.parse(await send(AbortSignal.timeout(3500))).services
        },
        async request(input: ApiRequest, signal: AbortSignal) {
            return outcome.parse(await send(signal, input))
        }
    }
}
export type InheritedClient = ReturnType<typeof inheritedApi>
