import {
    CapabilityUsageMemoryRequestSchema,
    CapabilityUsageMemoryResponseSchema,
    type CapabilityUsageMemoryRequest,
    type CapabilityUsageMemoryResponse,
    type CapabilityUsageRecipe
} from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import { configuration } from '@/configuration'

export type CapabilityUsageMemory = {
    search: (root: string, sessionId: string, pluginId: string, actionId: string, scenario: string) => Promise<CapabilityUsageRecipe[]>
    save: (root: string, sessionId: string, recipe: Omit<CapabilityUsageRecipe, 'updatedAt' | 'root'>) => Promise<void>
}

export function createCapabilityUsageMemory(auth: HubAuth | undefined): CapabilityUsageMemory | undefined {
    if (!auth) return
    const request = async (body: CapabilityUsageMemoryRequest): Promise<CapabilityUsageMemoryResponse | undefined> => {
        const parsed = CapabilityUsageMemoryRequestSchema.safeParse(body)
        if (!parsed.success) return
        const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/usage-memory'
        const headers = await auth.restHeaders('POST', url)
        if (!headers) return
        const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1500),
            headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' }, body: JSON.stringify(parsed.data) })
        if (!response.ok) return
        return CapabilityUsageMemoryResponseSchema.safeParse(await response.json().catch(() => null)).data
    }
    return {
        async search(root, sessionId, pluginId, actionId, scenario) {
            return (await request({ action: 'search', root, sessionId, pluginId, actionId, scenario }))?.recipes ?? []
        },
        async save(root, sessionId, recipe) {
            await request({ action: 'save', sessionId, recipe: { ...recipe, root } })
        }
    }
}
