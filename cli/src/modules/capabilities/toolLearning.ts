import { AGENT_REQUEST_LIMIT, discoveryKey, executionReceipt, type ApiRequest } from '@hapi/protocol/schemas'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CapabilityHitSchema, CliPluginRequestSchema, type ToolLearning, type CapabilityHit } from '@hapi/protocol/schemas'
import type { HubAuth } from '@/authV2/runnerAuth'
import { configuration } from '@/configuration'
import { digest } from './grants'
import { cliReceipt } from '../cliPlugins/adapters'
import { ScenarioPolicySchema, scenarioLimits, type ScenarioPolicy, type ScenarioExposure, type MemoryContext } from '@hapi/protocol/schemas'

const policy = z.object({ enabled: z.boolean(), diagnostics: z.boolean().optional(),
    sceneOptIn: z.boolean().optional(), scenes: ScenarioPolicySchema.optional() })
const resultItems = z.array(CapabilityHitSchema).max(8)
type Policy = z.infer<typeof policy>
type Context = Pick<ToolLearning, 'sessionId' | 'path'>
type Execution = NonNullable<ToolLearning['execution']>
type Pending = {
    delivered: Promise<boolean>; executions: number
    sceneKey?: string; exposed?: boolean
    id: string; at: number; path: string; binding?: object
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
function reference(item: CapabilityHit, selectable: boolean) {
    const kind = item.kind === 'cli-profile' ? 'cli' : item.kind
    const name = item.kind === 'mcp' ? item.serverName : item.kind === 'platform' ? item.capabilityId
        : item.kind === 'api' || item.kind === 'skill' ? item.name : item.pluginId
    const available = item.kind === 'api' ? !item.availability && item.reference.state === 'available' : selectable
    return { kind, provider: digest(kind + ':' + name), available,
        ...(item.kind === 'cli' && { action: cliKey(item) }) } as const
}

function put<T>(map: Map<string, T>, key: string, entry: T) {
    map.delete(key)
    if (map.size >= 64) map.delete(map.keys().next().value!)
    map.set(key, entry)
}

// A scene lease is a hint for the scoped catalog. No invocation authority.
export type SceneSearch = { policy: ScenarioPolicy; report: (value: ScenarioExposure) => void }
export class ToolLearningClient {
    private cache = new Map<string, { until: number; value: Promise<Policy | undefined>; binding?: object;
        optIn?: boolean; scenes?: ScenarioPolicy }>()
    private pending = new Map<string, Pending>()
    private searches = new Map<string, string>()
    private stopped = new Map<string, number>()
    private inFlight = 0
    private generation = 0
    private probing = new Map<string, Promise<MemoryContext>>()
    constructor(private send: Transport, private resolve?: (path: string) => Promise<MemoryContext>) {}

    invalidate() {
        this.generation++
        this.cache.clear()
        this.searches.clear()
        this.pending.clear()
        this.probing.clear()
    }

    private async request(input: ToolLearning, includeScope = false) {
        if (this.inFlight >= AGENT_REQUEST_LIMIT) return
        this.inFlight++
        try {
            if (includeScope && this.resolve) {
                const generation = this.generation
                let job = this.probing.get(input.path)
                if (!job && this.probing.size < 2) {
                    job = this.resolve(input.path).finally(() => {
                        if (this.probing.get(input.path) === job) this.probing.delete(input.path)
                    })
                    this.probing.set(input.path, job)
                }
                const ctx = await job
                if (generation !== this.generation) return
                if (ctx && !ctx.uncertain && ctx.path === input.path) return await this.send({ ...input, sceneContext: ctx })
            }
            return await this.send(input)
        } catch { return undefined } finally { this.inFlight-- }
    }

    private async read(ctx: Context, binding: object | undefined) {
        const key = JSON.stringify([ctx.sessionId, ctx.path])
        let entry = this.cache.get(key)
        if (!entry || entry.until < Date.now() || entry.binding !== binding) {
            const scoped = entry?.binding === binding && !!entry?.optIn
            const started = Date.now()
            const value: Promise<Policy | undefined> = this.request(ctx, scoped).then(v => {
                const prefs = policy.safeParse(v).data
                const current = this.cache.get(key)
                if (current?.value === value && prefs?.sceneOptIn && prefs.enabled && this.resolve) {
                    current.optIn = true
                    current.scenes = scoped ? prefs.scenes : undefined
                    current.until = !scoped ? 0 : Math.min(started + scenarioLimits.leaseMs, prefs.scenes?.until ?? Infinity)
                }
                return prefs
            })
            entry = { until: Date.now() + 60_000, value, binding }
            put(this.cache, key, entry)
        }
        return entry.value
    }

    async invoke<T extends { ok: boolean }>(ctx: Context, input: unknown, run: (scene?: SceneSearch) => Promise<T>, alive: () => boolean,
        binding?: object): Promise<T> {
        const generation = this.generation
        const q = CliPluginRequestSchema.safeParse(input).data
        const origin = this.pending.get(ctx.sessionId)
        const search = q?.op === 'search' && q.detail !== 'usage'
            ? { id: randomUUID(), at: Date.now() } : undefined
        if (search) {
            this.pending.delete(ctx.sessionId)
            put(this.searches, ctx.sessionId, search.id)
        }
        const cached = search && this.cache.get(JSON.stringify([ctx.sessionId, ctx.path]))
        const snapshot = cached && binding && cached.binding === binding && cached.until > Date.now() ? cached.scenes : undefined
        const sceneKey = JSON.stringify([ctx.sessionId, ctx.path, snapshot?.epoch])
        const scene = (this.stopped.get(sceneKey) ?? 0) > Date.now() ? undefined : snapshot
        let exposure: ScenarioExposure | undefined
        const result = await run(scene ? { policy: scene, report: value => { exposure = value } } : undefined)
        if (exposure?.applied && (!alive() || !scene || !cached || generation !== this.generation ||
            Date.now() >= Math.min(scene.until, cached.until))) return { ...result, items: [] }
        if (!q || !alive() || generation !== this.generation) return result
        if (q.op === 'run' && origin) {
            if ('executed' in result && result.executed === false) return result
            if (q.pluginId === 'db' && (q.actionId === 'execute' || q.actionId === 'status')) return result
            if (Array.isArray(q.input.argv) && q.input.argv.some(arg => arg === '--help' || arg === '-h' || arg === '--version')) return result
        }
        const code = 'code' in result ? result.code : undefined
        if (q.op === 'run' && origin && (result.ok || code === 'PLUGIN_TIMEOUT' || code === 'PLUGIN_EXITED' || code === 'PLUGIN_FAILED'
            || ('exitCode' in result && typeof result.exitCode === 'number'))) {
            const action = cliKey(q)
            const receipt = cliReceipt(result)
            const execution = this.execution(ctx, origin, binding, 'cli', q.pluginId, action,
                receipt ? receipt.positive ? 'success' : 'failed' : 'exitCode' in result && result.exitCode === 0 ? 'executed' : 'unknown')
            if (execution && origin.exposed && (code === 'PLUGIN_TIMEOUT' ||
                receipt?.failure === 'denied' || receipt?.failure === 'timeout' || receipt?.failure === 'missing')) {
                execution.status = 'unknown'
            }
            if (receipt && !receipt.positive && origin.sceneKey && origin.binding === binding) {
                put(this.stopped, origin.sceneKey, Date.now() + scenarioLimits.leaseMs)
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
        // Diagnostics never delay a search or reorder it. Only a previously
        // approved manual scene can change the list inside the catalog.
        if (this.searches.get(ctx.sessionId) !== search.id) return result
        const policy = this.read(ctx, binding)
        const offer: NonNullable<ToolLearning['offer']> = { ...search, ...(exposure && { exposure }),
            ...(multiple && exposure && { aligned: true }), search: {
                query: digest(discoveryKey(q)), multiple, items: items.map(i => reference(i, selectable(i)))
            } }
        const deliver = async (enabled: boolean) => {
            if (!enabled || !alive() || generation !== this.generation || this.searches.get(ctx.sessionId) !== search.id) return false
            const reply = await this.request({ ...ctx, offer })
            return z.object({ ok: z.literal(true) }).safeParse(reply).success
        }
        const delivered = policy.then(p => deliver(!!p?.enabled && (p.diagnostics !== false || !!exposure)))
        put(this.pending, ctx.sessionId, { ...search, path: ctx.path, binding,
            delivered, executions: 0, exposed: !!exposure, sceneKey: exposure?.applied ? sceneKey : undefined })
        return result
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
        if (row.binding !== binding || row.path !== ctx.path || at - row.at >= scenarioLimits.ticketMs ||
            this.pending.get(ctx.sessionId) !== row || row.executions >= scenarioLimits.maxExecutions) return
        // A second call makes the window ambiguous. No more traffic after that.
        row.executions++
        return { id: row.id, at, call: randomUUID(), kind, provider: digest(kind + ':' + name), action, status }
    }

    private deliver(ctx: Context, row: Pending, execution: Execution, alive: () => boolean) {
        void row.delivered.then(ok => {
            if (ok && alive() && this.pending.get(ctx.sessionId) === row) void this.request({ ...ctx, execution })
        })
    }
}
