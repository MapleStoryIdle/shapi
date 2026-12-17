import { z } from 'zod'
import { ProxyNameSchema, ProxyNodesRequestSchema, ProxyNodesResultSchema, type ProxyNodesResult } from '@hapi/protocol/schemas'
import { createMihomoController, getMihomoGroup, getRecentMihomoDelay, MAX_DELAY_AGE_MS, unsupportedProxy } from './mihomoStatus'

const groupsSchema = z.object({
    proxies: z.array(z.object({
        name: ProxyNameSchema,
        type: z.string(),
        hidden: z.boolean().optional(),
        now: z.string().nullish(),
        all: z.array(z.string()).optional()
    }))
})
const historySchema = z.object({ proxies: z.record(z.string(), z.unknown()) })
const providersSchema = z.object({
    providers: z.record(z.string(), z.object({ proxies: z.array(z.object({ name: z.string() })).nullish() }))
})
const delaySchema = z.object({ delay: z.number().int().positive().max(65_535) })
const testQuery = '?timeout=3000&url=' + encodeURIComponent('https://www.gstatic.com/generate_204')

export function createProxyNodes() {
    const controller = createMihomoController()
    if (!controller) return
    const { read, select, preferredGroup } = controller
    const providers = new Map<string, string>()
    const samples = new Map<string, { delayMs: number | null; expires: number }>()
    const readGroups = async () => groupsSchema.parse(await read('/group')).proxies
    let busy = false

    async function measure(name: string) {
        const provider = providers.get(name)
        const path = provider
            ? '/providers/proxies/' + encodeURIComponent(provider) + '/' + encodeURIComponent(name) + '/healthcheck'
            : '/proxies/' + encodeURIComponent(name) + '/delay'
        const result = await read(path + testQuery, 3_500).catch(() => undefined)
        const delayMs = delaySchema.safeParse(result).data?.delay ?? null
        samples.delete(name)
        if (samples.size >= 4096) samples.delete(samples.keys().next().value!)
        samples.set(name, { delayMs, expires: Date.now() + MAX_DELAY_AGE_MS })
        return { name, delayMs }
    }

    return async (input: unknown): Promise<ProxyNodesResult> => {
        const request = ProxyNodesRequestSchema.parse(input)
        // Serialize writes and four-node batches across tabs and sessions on this machine.
        const exclusive = request.action !== 'list'
        if (exclusive && busy) return { action: 'error', error: 'busy' }
        if (exclusive) busy = true
        let switching = false
        try {
            const groups = await readGroups()
            const visible = groups.filter(item => !item.hidden && item.all)
            const byName = new Map(groups.map(item => [item.name, item]))
            const preferred = request.group ?? getMihomoGroup(await read('/configs'), groups, preferredGroup)
            const group = visible.find(item => item.name === preferred) ?? (request.group ? undefined :
                visible.find(item => item.type === 'Selector' && item.name !== 'GLOBAL') ?? visible[0])
            if (!group && request.group) return { action: 'error', error: 'changed' }
            const members = new Set(group?.all?.filter(name => ProxyNameSchema.safeParse(name).success
                && !byName.get(name)?.hidden && !/^(reject|reject-drop|pass|compatible)$/i.test(name)))
            const testable = (name: string) => !byName.has(name) && !unsupportedProxy.test(name)
            if (request.action === 'list') {
                const history = historySchema.safeParse(await read('/proxies').catch(() => undefined)).data?.proxies
                // Subscription-only nodes are not exposed under /proxies/:name.
                const missing = new Set([...members].filter(name => testable(name) && (!history || !Object.hasOwn(history, name))))
                const sources = missing.size
                    ? providersSchema.safeParse(await read('/providers/proxies').catch(() => undefined)).data?.providers
                    : undefined
                for (const name of members) providers.delete(name)
                for (const [provider, source] of Object.entries(sources ?? {})) {
                    if (!ProxyNameSchema.safeParse(provider).success) continue
                    for (const { name } of source.proxies ?? []) {
                        if (missing.delete(name) && providers.size < 4096) providers.set(name, provider)
                    }
                }
                const now = Date.now()
                return ProxyNodesResultSchema.parse({
                    action: 'list', groups: visible.map(item => item.name), group: group?.name ?? null,
                    selected: group?.now || null, selectable: group?.type === 'Selector',
                    nodes: [...members].map(name => {
                        const cached = samples.get(name)
                        const delayMs = cached && cached.expires > now ? cached.delayMs :
                            history && Object.hasOwn(history, name) ? getRecentMihomoDelay(history[name], now) : undefined
                        return { name, testable: testable(name), delayMs }
                    })
                })
            }
            if (request.action === 'test') {
                const names = [...new Set(request.names)]
                if (names.some(name => !members.has(name) || !testable(name))) return { action: 'error', error: 'changed' }
                return { action: 'test', samples: await Promise.all(names.map(measure)) }
            }
            if (group?.type !== 'Selector' || !members.has(request.name)) return { action: 'error', error: 'changed' }
            switching = true
            const ok = await select(group.name, request.name)
            const updated = ok === true && (await readGroups()).find(item => item.name === group.name)
            if (!updated || updated.now !== request.name) return { action: 'error', error: 'unconfirmed' }
            return { action: 'select', selected: request.name }
        } catch {
            return { action: 'error', error: switching ? 'unconfirmed' : 'unavailable' }
        } finally {
            if (exclusive) busy = false
        }
    }
}
