import { AGENT_REQUEST_LIMIT, CapabilityPolicyStateSchema } from '@hapi/protocol/schemas'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CapabilityHitSchema, CliPluginRequestSchema, type ToolLearning, type CapabilityHit, type CapabilityLearningSignal, type FailureType } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import { configuration } from '@/configuration'
import { apiIntent, sessionCi } from './apiGuides'
import { digest } from './grants'
import { matchedCapabilityLabels } from '../cliPlugins/capabilityIndex'
import { cliReceipt } from '../cliPlugins/adapters'

const policy = z.object({ enabled: z.boolean(), capability: CapabilityPolicyStateSchema.optional() })
const resultItems = z.array(CapabilityHitSchema).max(8)
type Policy = z.infer<typeof policy>
type Context = Pick<ToolLearning, 'sessionId' | 'path'>
type Pending = {
    id: string; at: number; path: string; slot: string; binding?: object; consumed?: boolean
    choices: ({ hash: string; direct: boolean } | undefined)[]
    capability?: Omit<CapabilityLearningSignal, 'selected'>
    promoted?: { index: number; key: string; until: number }
}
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
    if (item.kind === 'cli') return cliKey(item)
    if (item.kind === 'skill') return digest(JSON.stringify([item.kind, item.name, item.source, item.path]))
    if (item.kind === 'mcp') return digest(JSON.stringify([item.kind, item.pluginId, item.serverName, item.source, item.transport]))
    return digest(JSON.stringify(item))
}
function markerMatchesSafe(text: string, marker: string) {
    const normalized = text.normalize('NFKC').toLowerCase()
    const value = marker.normalize('NFKC').toLowerCase()
    // A trailing dot can end a sentence; a dot followed by an identifier
    // character is part of the name (guide.md, not guide).
    return new RegExp('(?:^|[^a-z0-9_.-])' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        + '(?![a-z0-9_-]|\\.[a-z0-9_-])').test(normalized)
}
function explicitlyNames(text: string, item: CapabilityHit) {
    return item.kind === 'skill' ? markerMatchesSafe(text, item.name)
        : item.kind === 'api' ? markerMatchesSafe(text, item.name)
        : item.kind === 'platform' ? markerMatchesSafe(text, item.capabilityId)
        : markerMatchesSafe(text, item.pluginId) || (item.kind === 'mcp' && markerMatchesSafe(text, item.serverName))
}
function put<T>(map: Map<string, T>, key: string, entry: T) {
    map.delete(key)
    if (map.size >= 64) map.delete(map.keys().next().value!)
    map.set(key, entry)
}

// No discovery or execution authority. Only reorder a single-intent shortlist
// AFTER the regular ACL, version, action and repository routing checks.
export class ToolLearningClient {
    private cache = new Map<string, { until: number; value: Promise<Policy | undefined>; binding?: object }>()
    private pending = new Map<string, Pending>()
    private stopped = new Map<string, number>()
    private inFlight = 0
    constructor(private send: Transport) {}

    private async request(input: ToolLearning) {
        if (this.inFlight >= AGENT_REQUEST_LIMIT) return
        this.inFlight++
        try { return await this.send(input) } catch { return undefined } finally { this.inFlight-- }
    }

    private async read(ctx: Context, binding?: object) {
        const key = JSON.stringify([ctx.sessionId, ctx.path])
        let entry = this.cache.get(key)
        if (!entry || entry.until < Date.now() || entry.binding !== binding) {
            const value: Promise<Policy | undefined> = this.request(ctx).then(v => {
                const prefs = policy.safeParse(v).data
                // Coalesce concurrent checks, but never keep using a trial
                // after the owner or an execution failure has withdrawn it.
                if (prefs?.capability && this.cache.get(key)?.value === value) this.cache.delete(key)
                return prefs
            })
            entry = { until: Date.now() + 60_000, value, binding }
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

    async invoke<T extends { ok: boolean }>(ctx: Context, input: unknown, run: () => Promise<T>, alive: () => boolean,
        binding?: object): Promise<T> {
        const q = CliPluginRequestSchema.safeParse(input).data
        const origin = this.pending.get(ctx.sessionId)
        if (q?.op === 'search' && q.text) this.pending.delete(ctx.sessionId)
        const result = await run()
        if (!q || !alive()) return result
        if (q.op === 'run' && origin) {
            if (q.pluginId === 'db' && (q.actionId === 'execute' || q.actionId === 'status')) return result
            if (Array.isArray(q.input.argv) && q.input.argv.some(arg => arg === '--help' || arg === '-h' || arg === '--version')) return result
        }
        const code = 'code' in result ? result.code : undefined
        if (q.op === 'run' && origin && (result.ok || code === 'PLUGIN_TIMEOUT' || code === 'PLUGIN_EXITED' || code === 'PLUGIN_FAILED'
            || ('exitCode' in result && typeof result.exitCode === 'number'))) {
            const pick = origin.choices.findIndex(c => c && !c.direct && c.hash === cliKey(q))
            const receipt = cliReceipt(result)
            if (receipt) {
                const signal = this.take(ctx, origin, pick, receipt.positive, false, binding,
                    code === 'PLUGIN_TIMEOUT' ? 'timeout' : receipt.failure)
                // Do not repeat a failed promotion while the Hub is offline or
                // feedback is at its concurrency cap. Never retry the CLI call.
                if (signal && !receipt.positive && origin.promoted?.index === pick) {
                    put(this.stopped, origin.promoted.key, origin.promoted.until)
                }
                if (signal) void this.request(signal)
            }
        }
        if (q.op !== 'search' || !q.text || (q.intents?.length ?? 0) > 1 || !result.ok ||
            'forge' in result || 'usage' in result || !('items' in result)) return result
        const items = resultItems.safeParse(result.items).data
        const selectable = (i: CapabilityHit) => i.kind !== 'cli-profile' && i.kind !== 'api' && i.kind !== 'platform'
            && (i.kind === 'skill' || !i.availability)
            && (!i.reference || i.reference.state === 'available' || i.kind === 'mcp' && i.reference.state === 'connection-unknown')
            && !(i.kind === 'cli' && i.helpOnly)
        if (!items?.some(i => selectable(i) && (i.kind !== 'cli' || i.origin !== 'builtin')) ||
            apiIntent(q.text) || sessionCi(q.text)) return result
        const prefs = await this.read(ctx, binding)
        if (!prefs?.enabled || !alive()) return result
        // Only an owner-approved trial can reorder a shortlist. A historical
        // automatic exact-query recommendation is never an approval.
        const text = q.text
        const intent = q.intents?.[0]
        const explicit = !!q.pluginId || !!q.actionId || items.some(item =>
            explicitlyNames(text, item) || (!!intent && explicitlyNames(intent, item)))
        const keys = items.map(item => identifier(item) + ':' + (item.reference?.state ?? '')).sort()
        const slot = digest(JSON.stringify([ctx.path, q.text.trim().replace(/\s+/g, ' '), q.intents, keys]))
        const eligible = items.filter(selectable)
        // Only CLI receipts train this model. MCP and Skill descriptions must
        // not become CLI labels merely because they were displayed together.
        const labels = !explicit && !intent && eligible.length > 1
            ? matchedCapabilityLabels(text, eligible.filter(item => item.kind === 'cli')) : ''
        const cohort = labels ? digest(JSON.stringify([keys, eligible.map(identifier).sort(), labels.split(' ').sort()])) : undefined
        const shortlist = eligible.flatMap((item, rank) => item.kind === 'cli' ? [{
            provider: item.pluginId, action: item.actionId, revision: item.revision, rank
        }] : [])
        const trialKey = prefs.capability ? digest(JSON.stringify([ctx.path, prefs.capability])) : ''
        const trial = prefs.capability && prefs.capability.cohort === cohort && prefs.capability.expiresAt > Date.now()
            && (this.stopped.get(trialKey) ?? 0) <= Date.now() ? prefs.capability : undefined
        const index = !trial ? -1 : items.findIndex(i => i.kind === 'cli' && i.pluginId === trial.target.provider
                && i.actionId === trial.target.action && i.revision === trial.target.revision)
        const first = items.findIndex(selectable)
        const promoting = index > first && selectable(items[index])
        if (promoting) {
            // Never displace non-executable product descriptions or help-only hits.
            const order = [items[index], ...items.filter((item, i) => i !== index && selectable(item))]
            for (let i = 0; i < items.length; i++) if (selectable(items[i])) items[i] = order.shift()!
        }
        const choices = items.map(i => selectable(i) ? { hash: identifier(i), direct: i.kind === 'mcp' || i.kind === 'skill' } : undefined)
        const id = randomUUID()
        const at = Date.now()
        const capability = cohort && shortlist.length && eligible.length > 1 ? {
            cohort, candidates: shortlist, appliedVersion: trial && promoting ? trial.version : undefined
        } : undefined
        const promoted = trial && promoting ? { index: first, key: trialKey, until: trial.expiresAt } : undefined
        put(this.pending, ctx.sessionId, { id, at, path: ctx.path, slot, choices, capability, binding, promoted })
        // Only hashes of already authorized direct references. The Hub can correlate
        // execution receipts it naturally receives; never proxy a call or read a file.
        const candidates = items.flatMap((item, i) => {
            const choice = choices[i]
            const target = item.kind === 'mcp' ? 'mcp:' + item.serverName : item.kind === 'skill' ? 'skill:' + item.name : ''
            return target && choice ? [{ target: digest(target), choice: choice.hash }] : []
        })
        if (candidates.length) void this.request({ ...ctx, offer: { id, at, slot, candidates } })
        return { ...result, items, ...(choices.some(c => c?.direct) ? { toolTicket: id } : {}) }
    }

    async feedback(ctx: Context, ticket: string, pick: number, positive: boolean, binding?: object) {
        const row = this.pending.get(ctx.sessionId)
        if (row?.id !== ticket) return false
        const signal = this.take(ctx, row, pick, positive, true, binding)
        return !!signal && z.object({ ok: z.literal(true) }).safeParse(await this.request(signal)).success
    }

    private take(ctx: Context, row: Pending, pick: number, positive: boolean, direct: boolean, binding?: object,
        failure?: FailureType): ToolLearning | undefined {
        const choice = row.choices[pick]
        if (row.consumed || row.binding !== binding || ctx.path !== row.path || !choice || choice.direct !== direct ||
            Date.now() - row.at >= 600_000) return
        // A second search can replace the pending ticket before the first
        // execution returns. Settle that exact ticket once, leaving the new one.
        row.consumed = true
        if (this.pending.get(ctx.sessionId) === row) this.pending.delete(ctx.sessionId)
        const capability = row.capability
        const selected = capability?.candidates.find(c =>
            choice.hash === cliKey({ pluginId: c.provider, actionId: c.action, revision: c.revision }))
        return { ...ctx, signal: { id: row.id, at: row.at, slot: row.slot, choice: choice.hash, positive,
            source: direct ? 'agent' : 'cli', failure: positive ? undefined : failure ?? 'runtime',
            ...(capability && selected && { capability: { ...capability, selected } }) } }
    }
}
