import { AGENT_REQUEST_LIMIT, CapabilityPolicyStateSchema, discoveryKey, executionReceipt, type ApiRequest } from '@hapi/protocol/schemas'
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
type Execution = NonNullable<ToolLearning['execution']>
type Pending = {
    delivered: Promise<boolean>; executions: number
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
function reference(item: CapabilityHit, selectable: boolean) {
    const kind = item.kind === 'cli-profile' ? 'cli' : item.kind
    const name = item.kind === 'mcp' ? item.serverName : item.kind === 'platform' ? item.capabilityId
        : item.kind === 'api' || item.kind === 'skill' ? item.name : item.pluginId
    const available = item.kind === 'api' ? !item.availability && item.reference.state === 'available' : selectable
    return { kind, provider: digest(kind + ':' + name), available,
        ...(item.kind === 'cli' && { action: cliKey(item) }) } as const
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
    private searches = new Map<string, string>()
    private stopped = new Map<string, number>()
    private inFlight = 0
    constructor(private send: Transport) {}

    private async request(input: ToolLearning) {
        if (this.inFlight >= AGENT_REQUEST_LIMIT) return
        this.inFlight++
        try { return await this.send(input) } catch { return undefined } finally { this.inFlight-- }
    }

    private async read(ctx: Context, binding: object | undefined, background: boolean) {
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
        if (background) return entry.value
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
        const search = q?.op === 'search' && q.detail !== 'usage'
            ? { id: randomUUID(), at: Date.now() } : undefined
        if (search) {
            this.pending.delete(ctx.sessionId)
            put(this.searches, ctx.sessionId, search.id)
        }
        const result = await run()
        if (!q || !alive()) return result
        if (q.op === 'run' && origin) {
            if ('executed' in result && result.executed === false) return result
            if (q.pluginId === 'db' && (q.actionId === 'execute' || q.actionId === 'status')) return result
            if (Array.isArray(q.input.argv) && q.input.argv.some(arg => arg === '--help' || arg === '-h' || arg === '--version')) return result
        }
        const code = 'code' in result ? result.code : undefined
        if (q.op === 'run' && origin && (result.ok || code === 'PLUGIN_TIMEOUT' || code === 'PLUGIN_EXITED' || code === 'PLUGIN_FAILED'
            || ('exitCode' in result && typeof result.exitCode === 'number'))) {
            const action = cliKey(q)
            const pick = origin.choices.findIndex(c => c && !c.direct && c.hash === action)
            const receipt = cliReceipt(result)
            const execution = this.execution(ctx, origin, binding, 'cli', q.pluginId, action,
                receipt ? receipt.positive ? 'success' : 'failed' : 'exitCode' in result && result.exitCode === 0 ? 'executed' : 'unknown')
            if (receipt) {
                const signal = this.take(ctx, origin, pick, receipt.positive, binding,
                    code === 'PLUGIN_TIMEOUT' ? 'timeout' : receipt.failure)
                // Do not repeat a failed promotion while the Hub is offline or
                // feedback is at its concurrency cap. Never retry the CLI call.
                if (signal && !receipt.positive && origin.promoted?.index === pick) {
                    put(this.stopped, origin.promoted.key, origin.promoted.until)
                }
                if (signal) {
                    // Keep the original verified ranking signal even if the
                    // diagnostic sample was dropped by the separate daily cap.
                    void origin.delivered.then(accepted => this.request(accepted ? { ...signal, execution } : signal))
                    return result
                }
            }
            if (execution) this.deliver(ctx, origin, execution, alive)
        }
        if (q.op !== 'search' || !search || !result.ok || 'usage' in result || !('items' in result)) return result
        const items = resultItems.safeParse(result.items).data
        if (!items) return result
        const selectable = (i: CapabilityHit) => i.kind !== 'cli-profile' && i.kind !== 'api' && i.kind !== 'platform'
            && (i.kind === 'skill' || !i.availability)
            && (!i.reference || i.reference.state === 'available' || i.kind === 'mcp' && i.reference.state === 'connection-unknown')
            && !(i.kind === 'cli' && i.helpOnly)
        const multiple = (q.intents?.length ?? 0) > 1
        const rankable = !!q.text && !multiple && !('forge' in result) &&
            items.some(i => selectable(i) && (i.kind !== 'cli' || i.origin !== 'builtin')) &&
            !apiIntent(q.text) && !sessionCi(q.text)
        // Empty and reference-only searches must not wait on the network.
        const policy = this.read(ctx, binding, !rankable)
        const prefs = rankable ? await policy : undefined
        if ((rankable && !prefs?.enabled) || !alive()) return result
        // Only an owner-approved trial can reorder a shortlist. A historical
        // automatic exact-query recommendation is never an approval.
        const text = q.text ?? q.pluginId ?? ''
        const intent = q.intents?.[0]
        const explicit = !rankable || !!q.pluginId || !!q.actionId || items.some(item =>
            explicitlyNames(text, item) || (!!intent && explicitlyNames(intent, item)))
        const keys = items.map(item => identifier(item) + ':' + (item.reference?.state ?? '')).sort()
        const slot = digest(JSON.stringify([ctx.path, text.trim().replace(/\s+/g, ' '), q.intents, keys]))
        const eligible = items.filter(selectable)
        // Only CLI receipts train this model. MCP and Skill descriptions must
        // not become CLI labels merely because they were displayed together.
        const labels = rankable && !explicit && !intent && eligible.length > 1
            ? matchedCapabilityLabels(text, eligible.filter(item => item.kind === 'cli')) : ''
        const cohort = labels ? digest(JSON.stringify([keys, eligible.map(identifier).sort(), labels.split(' ').sort()])) : undefined
        const shortlist = eligible.flatMap((item, rank) => item.kind === 'cli' ? [{
            provider: item.pluginId, action: item.actionId, revision: item.revision, rank
        }] : [])
        const trialKey = prefs?.capability ? digest(JSON.stringify([ctx.path, prefs.capability])) : ''
        const trial = prefs?.capability && prefs.capability.cohort === cohort && prefs.capability.expiresAt > Date.now()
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
        if (this.searches.get(ctx.sessionId) !== search.id) return promoting ? { ...result, items } : result
        const choices = items.map(i => rankable && selectable(i) ? { hash: identifier(i), direct: i.kind === 'mcp' || i.kind === 'skill' } : undefined)
        const capability = cohort && shortlist.length && eligible.length > 1 ? {
            cohort, candidates: shortlist, appliedVersion: trial && promoting ? trial.version : undefined
        } : undefined
        const promoted = trial && promoting ? { index: first, key: trialKey, until: trial.expiresAt } : undefined
        // Associate native calls on the Hub, never by asking the agent.
        const candidates = items.flatMap((item, i) => {
            const choice = choices[i]
            const target = item.kind === 'mcp' ? 'mcp:' + item.serverName : item.kind === 'skill' ? 'skill:' + item.name : ''
            return target && choice ? [{ target: digest(target), choice: choice.hash }] : []
        })
        const offer = { ...search, slot, candidates, search: {
            query: digest(discoveryKey(q)),
            multiple, items: items.map(i => reference(i, selectable(i)))
        } }
        const deliver = async (enabled: boolean) => {
            if (!enabled || !alive() || this.searches.get(ctx.sessionId) !== search.id) return false
            const reply = await this.request({ ...ctx, offer })
            return z.object({ ok: z.literal(true) }).safeParse(reply).success
        }
        const delivered = prefs ? deliver(prefs.enabled) : policy.then(p => deliver(!!p?.enabled))
        put(this.pending, ctx.sessionId, { ...search, path: ctx.path, slot, choices, capability, binding, promoted,
            delivered, executions: 0 })
        return promoting ? { ...result, items } : result
    }

    async api<T extends object>(ctx: Context, args: ApiRequest, run: () => Promise<T>, alive: () => boolean, binding: object) {
        const origin = this.pending.get(ctx.sessionId)
        const result = await run()
        if (!origin || !alive() || !('status' in result) || typeof result.status !== 'number' ||
            result.status < 200 || result.status > 599) return result
        const receipt = 'data' in result && executionReceipt({ data: result.data }, 'tool')
        const status = result.status >= 400 ? 'failed' : result.status >= 300 || !('ok' in result) || !result.ok
            ? 'unknown' : receipt ? receipt.positive ? 'success' : 'failed' : 'executed'
        const execution = this.execution(ctx, origin, binding, 'api', args.service, digest(args.method ?? 'GET'), status)
        if (execution) this.deliver(ctx, origin, execution, alive)
        return result
    }

    private execution(ctx: Context, row: Pending, binding: object | undefined, kind: Execution['kind'],
        name: string, action: string, status: Execution['status']): Execution | undefined {
        const at = Date.now()
        if (row.binding !== binding || row.path !== ctx.path || at - row.at >= 600_000 ||
            this.pending.get(ctx.sessionId) !== row || row.executions >= 2) return
        // A second call makes the window ambiguous. No more traffic after that.
        row.executions++
        return { id: row.id, at, call: randomUUID(), kind, provider: digest(kind + ':' + name), action, status }
    }

    private deliver(ctx: Context, row: Pending, execution: Execution, alive: () => boolean) {
        void row.delivered.then(ok => {
            if (ok && alive() && this.pending.get(ctx.sessionId) === row) void this.request({ ...ctx, execution })
        })
    }

    private take(ctx: Context, row: Pending, pick: number, positive: boolean, binding?: object,
        failure?: FailureType): ToolLearning | undefined {
        const choice = row.choices[pick]
        if (row.consumed || row.binding !== binding || ctx.path !== row.path || !choice || choice.direct ||
            Date.now() - row.at >= 600_000) return
        // A second search can replace the pending ticket before the first
        // execution returns. Settle that exact ticket once, leaving the new one.
        row.consumed = true
        const capability = row.capability
        const selected = capability?.candidates.find(c =>
            choice.hash === cliKey({ pluginId: c.provider, actionId: c.action, revision: c.revision }))
        return { ...ctx, signal: { id: row.id, at: row.at, slot: row.slot, choice: choice.hash, positive,
            source: 'cli', failure: positive ? undefined : failure ?? 'runtime',
            ...(capability && selected && { capability: { ...capability, selected } }) } }
    }
}
