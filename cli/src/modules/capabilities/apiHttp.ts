import { parseCliJson, protectCliResult } from '@hapi/protocol/cliRedaction'
import type { ApiRequest, ApiService } from '@hapi/protocol/schemas'
import { z } from 'zod'

// Only relative paths underneath the registered prefix. Check encoded
// separators and traversal too, including a second decoding by a reverse proxy.
export function serviceUrl(base: string, path: string, query?: ApiRequest['query']) {
    const root = new URL(base)
    const prefix = root.pathname.replace(/\/+$/, '') + '/'
    let decoded = path
    for (let i = 0; i < 4; i++) {
        if (!decoded.startsWith('/') || decoded.includes('//') || /[?#\\\x00-\x1f\x7f]/.test(decoded)
            || decoded.split('/').some(p => /^\.{1,2}(?:;|$)/.test(p))) throw Error('Invalid path')
        if (!decoded.includes('%')) break
        if (i === 3) throw Error('Invalid encoding')
        decoded = decodeURIComponent(decoded)
    }
    const url = new URL(prefix + path.slice(1), root)
    if (url.origin !== root.origin || !url.pathname.startsWith(prefix)) throw Error('Invalid path')
    for (const [key, value] of Object.entries(query ?? {})) {
        if (/^(?:_?method|.*method.?override|private_token|access_token|api_key|authorization)$/i.test(key)) throw Error('Invalid query')
        url.searchParams.set(key, String(value))
    }
    return url
}

type Secret = { kind: 'login'; username: string; password: string } | { kind: 'token'; token: string }
export async function sendApi(service: ApiService, input: ApiRequest, signal: AbortSignal, secret?: Secret) {
    const url = serviceUrl(service.baseUrl, input.path, input.query)
    // CNB Git endpoints reject a comma-separated Accept list with HTTP 406.
    const headers = new Headers({ accept: url.origin === 'https://api.cnb.cool'
        ? 'application/json' : 'application/json, text/plain, */*' })
    const secrets: string[] = []
    if (service.auth.type === 'basic' && secret?.kind === 'login') {
        const encoded = Buffer.from(secret.username + ':' + secret.password).toString('base64')
        secrets.push(encoded, secret.password)
        headers.set('Authorization', 'Basic ' + encoded)
    } else if (service.auth.type === 'bearer' && secret?.kind === 'token') {
        secrets.push(secret.token)
        headers.set('Authorization', 'Bearer ' + secret.token)
    } else if (service.auth.type === 'header' && secret?.kind === 'token') {
        secrets.push(secret.token)
        headers.set(service.auth.header, secret.token)
    } else if (service.auth.type !== 'none' || secret) throw Error('Invalid binding')
    const method = input.method ?? 'GET'
    const body = input.body === undefined ? undefined : JSON.stringify(input.body)
    if (body !== undefined) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, { method, headers, body, signal, redirect: 'manual', credentials: 'omit' })
    if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        return { ok: false, status: response.status, error: 'api_redirect_blocked' }
    }
    const reader = response.body?.getReader()
    let text = ''
    if (reader) {
        const decoder = new TextDecoder()
        let bytes = 0
        try {
            while (true) {
                const chunk = await reader.read()
                if (chunk.done) break
                bytes += chunk.value.byteLength
                if (bytes > 2 * 1024 * 1024) return { ok: false, status: response.status, error: 'api_response_too_large' }
                text += decoder.decode(chunk.value, { stream: true })
            }
            text += decoder.decode()
        } finally { await reader.cancel().catch(() => {}) }
    }
    let data: unknown = text
    if (text) {
        try { data = parseCliJson(text) } catch { /* retain text */ }
    }
    return { ok: response.ok, status: response.status, ...protectCliResult(data, secrets) }
}

const spec = z.object({
    openapi: z.string().optional(), swagger: z.string().optional(),
    paths: z.record(z.string(), z.record(z.string(), z.unknown()))
})

// Never follow servers, links, or remote references from an untrusted spec.
export async function describeApi(value: unknown, search?: string, operation?: string, page = 1,
    observe?: (path: string, operationId: string, summary: string) => void) {
    if (typeof value === 'string') {
        const { parse } = await import('yaml')
        value = parse(value, { maxAliasCount: 0, schema: 'failsafe', logLevel: 'silent' })
    }
    const doc = spec.parse(value)
    if (!doc.openapi && doc.swagger !== '2.0') throw Error('Unknown format')
    const items: { operation: string; summary: string }[] = []
    let selected: { operation: string; parameters: unknown; definition: object } | undefined
    let total = 0
    const term = search?.toLowerCase()
    for (const [path, definition] of Object.entries(doc.paths)) {
        for (const [method, entry] of Object.entries(definition)) {
            if (!/^(get|head|post|put|patch|delete)$/.test(method) || !entry || typeof entry !== 'object') continue
            const id = method.toUpperCase() + ' ' + path
            if (operation === id) selected = { operation: id, parameters: definition.parameters, definition: entry }
            const summary = 'summary' in entry && typeof entry.summary === 'string' ? entry.summary.slice(0, 160) : ''
            const operationId = 'operationId' in entry && typeof entry.operationId === 'string' ? entry.operationId : ''
            observe?.(path, operationId, summary)
            if (term && !(id + ' ' + summary + ' ' + operationId).toLowerCase().includes(term)) continue
            if (++total > (page - 1) * 30 && items.length < 30) items.push({ operation: id, summary })
        }
    }
    if (operation) return selected ?? { error: 'api_operation_not_found' }
    return { version: doc.openapi ?? doc.swagger, total, page, hasMore: total > page * 30, items }
}
