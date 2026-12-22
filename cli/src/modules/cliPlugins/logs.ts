import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { type CredentialEntry, type LogSource as Source } from '@hapi/protocol/schemas'
import { cliResultTextGuard } from '@hapi/protocol/cliRedaction'
import { z } from 'zod'
import type { createCredentialVault } from '../credentials'
import type { CapabilityUsageMemory } from '../capabilities/usageMemory'

const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
const environment = z.enum(['dev', 'test', 'qa', 'staging'])
const search = z.strictObject({
    source: alias.optional(), business: alias.optional(), environment: environment.optional(),
    scenario: z.string().trim().min(2).max(160).optional(), lastMinutes: z.number().int().positive().optional(),
    // Optional per-request LogQL override.  The configured source query remains
    // the default, but an agent may provide a more precise query when the
    // service/label is not known in advance.
    query: z.string().trim().min(1).max(8192).optional(),
    contains: z.string().min(1).optional(),
    traceId: z.string().min(1).optional(), limit: z.number().int().positive().optional()
})
type Query = z.infer<typeof search>
type Vault = ReturnType<typeof createCredentialVault>

export function logSourceKey(s: Pick<Source, 'source' | 'business' | 'environment'>) {
    return [s.business ?? 'default', s.environment, s.source].join(':')
}

// A project override shadows its Runner default even when the local token
// is revoked. Never silently switch endpoints after a credential failure.
export function projectLogSources(rows: Source[], project: string) {
    const local = rows.filter(s => s.root === project && s.scope !== 'machine')
    const keys = new Set(local.map(logSourceKey))
    return local.concat(rows.filter(s => s.scope === 'machine' && !keys.has(logSourceKey(s))))
}

export function logCredential(s: Source, bindings: ReadonlyMap<string, CredentialEntry>) {
    const e = s.credentialId && bindings.get(s.credentialId)
    if (e && e.kind === 'token' && e.plugin === 'logs' && !e.production
        && (e.scope === 'machine' || s.scope !== 'machine' && e.root === s.root) && (e.expiresAt ?? Infinity) > Date.now()) {
        return { machine: e.scope === 'machine', alias: e.alias, env: e.env, entryId: e.id, allowProduction: false }
    }
    return undefined
}

export const logSearchLimits = { concurrency: AGENT_REQUEST_LIMIT, maxResultBytes: 100 * 1024 } as const

// Docker TTY returns plain text. Otherwise strip each eight-byte stream
// header, including headers and UTF-8 characters split across network chunks.
// A frame length never controls an allocation.
async function scan(body: ReadableStream<Uint8Array>, line: (value: string) => void) {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    const header = Buffer.alloc(8)
    let framed: boolean | undefined
    let headerBytes = 0
    let remaining = 0
    let pending = ''
    let skipping = false
    let dropped = false
    function accept(text: string) {
        let start = 0
        while (start < text.length) {
            const end = text.indexOf('\n', start)
            if (!skipping) {
                pending += text.slice(start, end < 0 ? undefined : end)
                if (pending.length > logSearchLimits.maxResultBytes) {
                    // Never expose part of a sensitive record.
                    pending = ''
                    dropped = skipping = true
                }
            }
            if (end < 0) break
            if (!skipping) line(pending)
            pending = ''
            skipping = false
            start = end + 1
        }
    }
    try {
        while (true) {
            const { value, done } = await reader.read()
            if (done) break
            if (!value.length) continue
            framed ??= value[0] === 1 || value[0] === 2
            if (!framed) {
                accept(decoder.decode(value, { stream: true }))
                continue
            }
            let offset = 0
            while (offset < value.length) {
                if (!remaining) {
                    const size = Math.min(8 - headerBytes, value.length - offset)
                    header.set(value.subarray(offset, offset + size), headerBytes)
                    offset += size
                    headerBytes += size
                    if (headerBytes < 8) break
                    if (header[0] !== 1 && header[0] !== 2) throw Error('Malformed stream')
                    remaining = header.readUInt32BE(4)
                    headerBytes = 0
                    if (!remaining) continue
                }
                const size = Math.min(remaining, value.length - offset)
                accept(decoder.decode(value.subarray(offset, offset + size), { stream: true }))
                offset += size
                remaining -= size
            }
        }
        if (headerBytes || remaining) throw Error('Incomplete stream')
        accept(decoder.decode())
        if (pending && !skipping) line(pending)
        return dropped
    } finally { await reader.cancel().catch(() => undefined) }
}

function logMessageGuard(token?: string) {
    const guard = cliResultTextGuard(token ? [token] : [])
    return (raw: string) => guard(raw).replace(/(?![\t\n])[\p{Cc}\p{Cf}]/gu, ' ')
}
async function fetchLogs(s: Source, q: Query, signal: AbortSignal, token?: string, probe = false) {
    const prefix = s.provider === 'docker' ? '' : '/api/endpoints/' + s.endpoint + '/docker'
    const url = new URL(prefix + '/containers/' + s.container + '/logs', s.origin)
    const until = Math.floor(Date.now() / 1000)
    const since = q.lastMinutes === undefined ? undefined : Math.max(0, until - 60 * q.lastMinutes)
    url.search = new URLSearchParams({ stdout: '1', stderr: '1', timestamps: '1', follow: '0',
        ...(since !== undefined && { since: String(since) }), until: String(until), tail: probe ? '1' : 'all' }).toString()
    const headers = new Headers()
    if (token) {
        if (s.provider === 'portainer') headers.set('X-API-Key', token)
        else headers.set('Authorization', 'Bearer ' + token)
    }
    const response = await fetch(url, { signal, redirect: 'error', headers, credentials: 'omit' })
    if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Error('Unavailable')
    }
    // Report the resolved source, not only the user-supplied selector.  A
    // memory-backed search intentionally omits `source` from its input.
    const envelope = { ok: true, source: s.source, entries: [], truncated: false }
    const budget = logSearchLimits.maxResultBytes - Buffer.byteLength(JSON.stringify(envelope)) - 1
    const entries = new Map<number, { entry: { time: string; message: string }; bytes: number }>()
    const guard = logMessageGuard(token)
    let total = 0
    let serial = 0
    let truncated = false
    const dropped = await scan(response.body, line => {
        const sep = line.indexOf(' ')
        if (sep < 19 || sep > 40) return
        const time = line.slice(0, sep)
        const seconds = Date.parse(time) / 1000
        if (!Number.isFinite(seconds) || since !== undefined && seconds < since || seconds >= until + 1) return
        const message = line.slice(sep + 1)
        if (q.contains && !message.includes(q.contains) || q.traceId && !message.includes(q.traceId)) return
        const entry = { time, message: guard(message) }
        const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
        if (bytes > budget) { truncated = true; return }
        entries.set(serial++, { entry, bytes })
        total += bytes
        while (total > budget || q.limit !== undefined && entries.size > q.limit) {
            const first = entries.keys().next().value!
            total -= entries.get(first)!.bytes
            entries.delete(first)
            truncated = true
        }
    })
    return { ok: true, source: s.source, entries: Array.from(entries.values(), row => row.entry), truncated: dropped || truncated } as const
}

async function fetchLoki(s: Source, q: Query, signal: AbortSignal, token?: string) {
    const path = s.provider === 'grafana'
        ? '/api/datasources/proxy/uid/' + encodeURIComponent(s.datasourceUid!) + '/loki/api/v1/query_range'
        : '/loki/api/v1/query_range'
    const end = Date.now()
    const start = end - 60 * 1000 * (q.lastMinutes ?? 60)
    const params = new URLSearchParams({ query: q.query ?? s.query!, start: String(start * 1e6), end: String(end * 1e6),
        direction: 'backward', limit: String(Math.min(q.limit ?? 1000, 1000)) })
    const headers = new Headers({ accept: 'application/json' })
    if (token) headers.set('authorization', 'Bearer ' + token)
    const response = await fetch(new URL(path + '?' + params, s.origin), { signal, redirect: 'error', headers, credentials: 'omit' })
    if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Error('Unavailable')
    }
    const body = await response.text()
    if (Buffer.byteLength(body) > 2 * 1024 * 1024) throw Error('Unavailable')
    const payload = z.object({ data: z.object({
        result: z.array(z.object({ values: z.array(z.tuple([z.string(), z.string()])) }))
    }) }).parse(JSON.parse(body))
    const envelope = { ok: true, source: s.source, entries: [], truncated: false }
    const budget = logSearchLimits.maxResultBytes - Buffer.byteLength(JSON.stringify(envelope)) - 1
    const entries: { entry: { time: string; message: string }; bytes: number }[] = []
    const guard = logMessageGuard(token)
    let total = 0
    let truncated = false
    for (const stream of payload.data.result) {
        for (const [stamp, raw] of stream.values) {
            if (q.contains && !raw.includes(q.contains) || q.traceId && !raw.includes(q.traceId)) continue
            const nanos = Number(stamp)
            if (!Number.isFinite(nanos)) continue
            const entry = { time: new Date(nanos / 1e6).toISOString(), message: guard(raw) }
            const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
            if (bytes > budget) { truncated = true; continue }
            entries.push({ entry, bytes })
            total += bytes
            if (q.limit !== undefined && entries.length >= q.limit || total > budget) { truncated = true; break }
        }
        if (truncated && (q.limit !== undefined && entries.length >= q.limit || total > budget)) break
    }
    while (total > budget && entries.length) {
        total -= entries.shift()!.bytes
        truncated = true
    }
    return { ok: true, source: s.source, entries: entries.map(row => row.entry), truncated } as const
}

function sourceInfo(s: Source) {
    return { source: s.source, business: s.business ?? 'default', environment: s.environment, provider: s.provider }
}

export async function readLogSource(vault: Vault, project: string, s: Source, bindings: ReadonlyMap<string, CredentialEntry>,
    query: Query, signal: AbortSignal, probe = false) {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)])
    const queryLogs = (secret?: string) => s.provider === 'docker' || s.provider === 'portainer'
        ? fetchLogs(s, query, timeout, secret, probe) : fetchLoki(s, query, timeout, secret)
    if (s.provider === 'grafana' && !s.credentialId) return { ok: false, code: 'NOT_AVAILABLE' } as const
    if (!s.credentialId) return queryLogs()
    const credential = logCredential(s, bindings)
    if (!credential) return { ok: false, code: 'NOT_AVAILABLE' } as const
    return vault.useCredential(project, 'logs', credential, async secret => {
        if (secret.kind !== 'token') throw Error('Token required')
        return queryLogs(secret.token)
    })
}

export async function runLogs(vault: Vault, project: string, visible: Source[], bindings: ReadonlyMap<string, CredentialEntry>,
    action: string, input: unknown, signal: AbortSignal, usage?: CapabilityUsageMemory, sessionId?: string) {
    if (action === 'sources' && z.strictObject({}).safeParse(input).success) {
        return { ok: true, sources: visible.map(s => s.source), details: visible.map(sourceInfo) } as const
    }
    const parsed = search.safeParse(input)
    if (!parsed.success || action !== 'search') return { ok: false, code: 'INVALID_INPUT' } as const
    if (!visible.length) return { ok: false, code: 'BINDING_REQUIRED',
        message: 'No usable log source. Run shapi plugin doctor logs or configure a project or Runner source in /plugins/cli.' } as const
    const scenario = parsed.data.scenario ?? parsed.data.source ?? parsed.data.business
    const remembered = !parsed.data.source && !parsed.data.business && !parsed.data.environment && usage && sessionId && scenario
        ? await usage.search(project, sessionId, 'logs', 'search', scenario).catch(() => []) : []
    const rememberedSelector = remembered.map(recipe => recipe.selector).find(selector => selector?.source || selector?.business)
    const source = parsed.data.source ?? rememberedSelector?.source
    const business = parsed.data.business ?? rememberedSelector?.business
    const env = parsed.data.environment ?? rememberedSelector?.environment
    const candidates = visible.filter(item => (!source || item.source === source)
        && (!business || (item.business ?? 'default') === business) && (!env || item.environment === env))
    if (candidates.length !== 1) return {
        ok: false, code: candidates.length > 1 && !source && !business && !env ? 'SOURCE_REQUIRED'
            : candidates.length ? 'SOURCE_AMBIGUOUS' : source || business || env || remembered.length ? 'SOURCE_UNAVAILABLE' : 'SOURCE_REQUIRED',
        sources: visible.map(item => item.source), details: visible.map(sourceInfo)
    } as const
    const s = candidates[0]
    if (!s) return { ok: false, code: 'NOT_AVAILABLE' } as const
    const result = await readLogSource(vault, project, s, bindings, parsed.data, signal)
    if (result.ok && usage && sessionId && scenario) await usage.save(project, sessionId, {
        pluginId: 'logs', actionId: 'search', scenario,
        selector: { source: s.source, ...(s.business ? { business: s.business } : {}), ...(s.environment !== 'test' ? { environment: s.environment } : {}) },
        ...(s.credentialId ? { credentialId: s.credentialId } : {})
    }).catch(() => {})
    return result
}
