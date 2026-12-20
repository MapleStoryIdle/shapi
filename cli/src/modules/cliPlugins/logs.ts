import type { CredentialEntry, LogSource as Source } from '@hapi/protocol/schemas'
import { z } from 'zod'
import type { createCredentialVault } from '../credentials'

const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
const search = z.strictObject({
    source: alias, lastMinutes: z.number().int().positive().optional(),
    contains: z.string().min(1).optional(),
    traceId: z.string().min(1).optional(), limit: z.number().int().positive().optional()
})
type Query = z.infer<typeof search>
type Vault = ReturnType<typeof createCredentialVault>

export function logCredential(s: Source, bindings: ReadonlyMap<string, CredentialEntry>) {
    const e = s.credentialId && bindings.get(s.credentialId)
    if (e && e.kind === 'token' && e.plugin === 'logs' && !e.production
        && (e.scope === 'machine' || e.root === s.root) && (e.expiresAt ?? Infinity) > Date.now()) {
        return { machine: e.scope === 'machine', alias: e.alias, env: e.env, entryId: e.id, allowProduction: false }
    }
    return undefined
}

export const logSearchLimits = { concurrency: 3, maxResultBytes: 100 * 1024 } as const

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

const sensitive = /authorization|bearer\s|password|passwd|cookie|secret|api[_-]?key|access[_-]?key|token|private key|密码|密钥|令牌|:\/\/[^/\s]+@/i
async function fetchLogs(s: Source, q: Query, signal: AbortSignal, token?: string) {
    const prefix = s.provider === 'docker' ? '' : '/api/endpoints/' + s.endpoint + '/docker'
    const url = new URL(prefix + '/containers/' + s.container + '/logs', s.origin)
    const until = Math.floor(Date.now() / 1000)
    const since = q.lastMinutes === undefined ? undefined : Math.max(0, until - 60 * q.lastMinutes)
    url.search = new URLSearchParams({ stdout: '1', stderr: '1', timestamps: '1', follow: '0',
        ...(since !== undefined && { since: String(since) }), until: String(until), tail: 'all' }).toString()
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
    const envelope = { ok: true, source: q.source, entries: [], truncated: false }
    const budget = logSearchLimits.maxResultBytes - Buffer.byteLength(JSON.stringify(envelope)) - 1
    const entries = new Map<number, { entry: { time: string; message: string }; bytes: number }>()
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
        if (sensitive.test(message) || token && message.includes(token)) return
        if (q.contains && !message.includes(q.contains) || q.traceId && !message.includes(q.traceId)) return
        const entry = { time, message: message.replace(/[\p{Cc}\p{Cf}]/gu, ' ') }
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
    return { ok: true, source: q.source, entries: Array.from(entries.values(), row => row.entry), truncated: dropped || truncated } as const
}

export async function runLogs(vault: Vault, project: string, visible: Source[], bindings: ReadonlyMap<string, CredentialEntry>,
    action: string, input: unknown, signal: AbortSignal) {
    if (!visible.length) return { ok: false, code: 'BINDING_REQUIRED' } as const
    if (action === 'sources' && z.strictObject({}).safeParse(input).success) {
        return { ok: true, sources: visible.map(s => s.source) } as const
    }
    const parsed = search.safeParse(input)
    if (!parsed.success || action !== 'search') return { ok: false, code: 'INVALID_INPUT' } as const
    const s = visible.find(item => item.source === parsed.data.source)
    if (!s) return { ok: false, code: 'NOT_AVAILABLE' } as const
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)])
    if (!s.credentialId) return fetchLogs(s, parsed.data, timeout)
    const credential = logCredential(s, bindings)
    if (!credential) return { ok: false, code: 'NOT_AVAILABLE' } as const
    return vault.useCredential(project, 'logs', credential, async secret => {
        if (secret.kind !== 'token') throw Error('Token required')
        return fetchLogs(s, parsed.data, timeout, secret.token)
    })
}
