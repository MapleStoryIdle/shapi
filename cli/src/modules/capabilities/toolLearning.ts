import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { executionReceipt, liveRule, CapabilityHitSchema, CliPluginRequestSchema, type ToolLearning, type CapabilityHit, type CapabilityLearningSignal } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import { configuration } from '@/configuration'
import { apiIntent, sessionCi } from './apiGuides'
import { digest } from './grants'
import { parseIntentSlots, matchesCapabilityPolicy } from '../cliPlugins/capabilityIndex'

const capabilityPolicy = z.strictObject({
    version: z.number().int().positive(),
    providers: z.array(z.strictObject({
        provider: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
        policy: z.strictObject({
            eligibleAll: z.array(z.array(z.string().trim().min(1).max(48)).max(8)).max(8).optional(),
            routeAll: z.array(z.array(z.string().trim().min(1).max(48)).max(8)).max(8).optional(),
            routeExclude: z.array(z.string().trim().min(1).max(48)).max(8).optional()
        })
    })).max(32)
})
const policy = z.object({ enabled: z.boolean(), rules: z.array(z.object({
    slot: z.string().length(64), choice: z.string().length(64), last: z.number().int()
})).max(16), capability: capabilityPolicy.optional() })
const resultItems = z.array(CapabilityHitSchema).max(8)
type Policy = z.infer<typeof policy>
type Context = Pick<ToolLearning, 'sessionId' | 'path'>
type Pending = { id: string; at: number; path: string; slot: string; choices: { hash: string; direct: boolean }[]; capability?: Omit<CapabilityLearningSignal, 'selected'> }
type Transport = (input: ToolLearning) => Promise<unknown>

export function learningClient(auth: HubAuth): Transport {
    return async input => {
        const url = configuration.apiUrl.replace(/\/+$/, '') + '/cli/evolution'
        const headers = await auth.restHeaders('POST', url)
        if (!headers) return
        const res = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1500),
            headers: { ...configuration.extraHeaders, ...headers, 'content-type': 'application/json' },
            body: JSON.stringify(input) })
        return res.ok ? res.json() : undefined
    }
}

const cliKey = (v: { pluginId: string; actionId: string; revision: number }) =>
    digest(JSON.stringify([v.pluginId, v.actionId, v.revision]))
function identifier(item: CapabilityHit) {
    return item.kind === 'cli' ? cliKey(item) : digest(JSON.stringify(item))
}
function markerMatchesSafe(text: string, marker: string) {
    const normalized = text.normalize('NFKC').toLowerCase()
    const value = marker.toLowerCase()
    return new RegExp('(?:^|[^a-z0-9-])' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^a-z0-9-])', 'i').test(normalized)
}
function put<T>(map: Map<string, T>, key: string, entry: T) {
    map.delete(key)
    if (map.size >= 64) map.delete(map.keys().next().value!)
    map.set(key, entry)
}

// No discovery or execution authority. Only reorder a single-intent shortlist
// AFTER the regular ACL, version, action and repository routing checks.
export class ToolLearningClient {
    private cache = new Map<string, { until: number; value: Promise<Policy | undefined> }>()
    private pending = new Map<string, Pending>()
    private inFlight = 0
    constructor(private send: Transport) {}

    private async request(input: ToolLearning) {
        if (this.inFlight >= 3) return
        this.inFlight++
        try { return await this.send(input) } catch { return undefined } finally { this.inFlight-- }
    }

    private async read(ctx: Context) {
        const key = JSON.stringify([ctx.sessionId, ctx.path])
        let entry = this.cache.get(key)
        if (!entry || entry.until < Date.now()) {
            entry = { until: Date.now() + 60_000, value: this.request(ctx).then(v => policy.safeParse(v).data) }
            put(this.cache, key, entry)
        }
        // Remote learning is optional; a cold or disconnected Hub cannot stall tools.
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
            return await Promise.race([entry.value, new Promise<undefined>(resolve => {
                timer = setTimeout(() => resolve(undefined), 80)
            })])
        } finally { clearTimeout(timer) }
    }

    async invoke<T extends { ok: boolean }>(ctx: Context, input: unknown, run: () => Promise<T>, alive: () => boolean): Promise<T> {
        const q = CliPluginRequestSchema.safeParse(input).data
        const origin = this.pending.get(ctx.sessionId)
        if (q?.op === 'search' && q.text) this.pending.delete(ctx.sessionId)
        const result = await run()
        if (!q || !alive()) return result
        if (q.op === 'run' && origin) {
            if (q.pluginId === 'db' && (q.actionId === 'execute' || q.actionId === 'status')) return result
            if (Array.isArray(q.input.argv) && q.input.argv.some(arg => arg === '--help' || arg === '-h' || arg === '--version')) return result
        }
        if (q.op === 'run' && origin && (result.ok || ('exitCode' in result && typeof result.exitCode === 'number'))) {
            const pick = origin.choices.findIndex(c => !c.direct && c.hash === cliKey(q))
            const exit = 'exitCode' in result ? result.exitCode : undefined
            const receipt = executionReceipt(result, 'cli')
            if (receipt) this.vote(ctx, origin.id, pick, receipt.positive, false, typeof exit === 'number' ? exit : undefined,
                origin.capability)
        }
        if (q.op !== 'search' || !q.text || (q.intents?.length ?? 0) > 1 || !result.ok ||
            'forge' in result || 'usage' in result || !('items' in result)) return result
        const items = resultItems.safeParse(result.items).data
        const selectable = (i: CapabilityHit) => i.kind !== 'cli-profile' && !(i.kind === 'cli' && i.helpOnly)
        if (!items?.some(i => selectable(i) && (i.kind !== 'cli' || i.origin !== 'builtin')) ||
            apiIntent(q.text) || sessionCi(q.text)) return result
        const prefs = await this.read(ctx)
        if (!prefs?.enabled || !alive()) return result
        // Nightly policy can only reorder an already authorized shortlist; it
        // never adds a provider or grants an action. Explicit IDs stay first.
        if (prefs.capability) {
            const text = q.text
            const direct = items.findIndex(item => item.kind === 'cli' && markerMatchesSafe(text, item.pluginId))
            if (direct < 0) {
                const ranked = items.map((item, index) => {
                    const provider = item.kind === 'cli' ? prefs.capability!.providers.find(p => p.provider === item.pluginId) : undefined
                    return { item, index, match: !!provider && matchesCapabilityPolicy(text, provider.policy) }
                }).sort((a, b) => Number(b.match) - Number(a.match) || a.index - b.index)
                for (const [index, row] of ranked.entries()) items[index] = row.item
            }
        }
        const slot = digest(JSON.stringify([ctx.path, q.text.trim().replace(/\s+/g, ' '), q.intents,
            items.map(identifier).sort()]))
        const preferred = prefs.rules.find(r => r.slot === slot && liveRule(r.last, Date.now()))
        const index = preferred ? items.findIndex(i => identifier(i) === preferred.choice) : -1
        const first = items.findIndex(selectable)
        if (index > first && selectable(items[index])) {
            // Never displace non-executable product descriptions or help-only hits.
            const order = [items[index], ...items.filter((item, i) => i !== index && selectable(item))]
            for (let i = 0; i < items.length; i++) if (selectable(items[i])) items[i] = order.shift()!
        }
        const choices = items.map(i => ({ hash: identifier(i), direct: i.kind === 'mcp' || i.kind === 'skill' }))
        const id = randomUUID()
        const at = Date.now()
        const capabilityItems = items.flatMap((item, rank) => item.kind === 'cli' ? [{
            provider: item.pluginId, action: item.actionId, revision: item.revision, rank
        }] : [])
        const capability = capabilityItems.length ? {
            slots: parseIntentSlots(q.text), candidates: capabilityItems
        } : undefined
        put(this.pending, ctx.sessionId, { id, at, path: ctx.path, slot, choices, capability })
        // Only hashes of already authorized direct references. The Hub can correlate
        // execution receipts it naturally receives; never proxy a call or read a file.
        const candidates = items.flatMap((item, i) => {
            const target = item.kind === 'mcp' ? 'mcp:' + item.serverName : item.kind === 'skill' ? 'skill:' + item.name : ''
            return target ? [{ target: digest(target), choice: choices[i].hash }] : []
        })
        if (candidates.length) void this.request({ ...ctx, offer: { id, at, slot, candidates } })
        return { ...result, items, ...(choices.some(c => c.direct) ? { toolTicket: id } : {}) }
    }

    vote(ctx: Context, ticket: string, pick: number, positive: boolean, direct = true, exit?: number,
        capability?: Omit<CapabilityLearningSignal, 'selected'>) {
        const row = this.pending.get(ctx.sessionId)
        if (!row || row.id !== ticket || ctx.path !== row.path || row.choices[pick]?.direct !== direct ||
            Date.now() - row.at > 600_000) return false
        this.pending.delete(ctx.sessionId)
        const selected = capability?.candidates.find(candidate => candidate.rank === pick)
        void this.request({ ...ctx, signal: { id: row.id, at: row.at, slot: row.slot, choice: row.choices[pick].hash, positive,
            source: direct ? 'agent' : 'cli', failure: positive ? undefined : exit === 127 ? 'missing' :
                exit === 126 ? 'denied' : exit === 124 ? 'timeout' : 'runtime',
            ...(capability && { capability: { ...capability, ...(selected && { selected }) } }) } })
        return true
    }
}
