import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { CloudAccount, MailHeader, MailResult } from '@hapi/protocol/schemas'
import { htmlText, type InboxRequest } from './imap'

export const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me'
export const graph = 'https://graph.microsoft.com/v1.0/me'
const folder = graph + '/mailFolders/inbox/messages'
const stale = { kind: 'error', code: 'stale' } as const
export class AuthExpired extends Error {}

// No redirects with bearer credentials. Bound the decompressed response too.
export async function requestText(url: string, init: RequestInit, cap = 2 * 1024 * 1024) {
    const response = await fetch(url, { ...init, credentials: 'omit', redirect: 'error' })
    if (!response.ok || !response.body) {
        await response.body?.cancel()
        if ([401, 403].includes(response.status) || response.status === 400 && url.endsWith('/token')) throw new AuthExpired()
        throw Error('Mail service unavailable')
    }
    const reader = response.body.getReader()
    let size = 0
    const chunks: Buffer[] = []
    try {
        for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > cap) throw Error('Mail response too large')
            chunks.push(Buffer.from(value))
        }
    } finally {
        await reader.cancel()
    }
    return { text: Buffer.concat(chunks).toString('utf8'), type: response.headers.get('content-type') ?? '' }
}

const googleId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const googleList = z.object({
    messages: z.array(z.object({ id: googleId })).max(40).default([]),
    nextPageToken: z.string().max(4096).optional()
})
const googleMessage = z.object({
    id: googleId, labelIds: z.array(z.string()), internalDate: z.string(),
    payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).default([]) }).passthrough()
})
const partSchema = z.object({
    mimeType: z.string(), filename: z.string().optional(),
    body: z.object({ data: z.string().optional(), size: z.number().optional() }).optional(),
    parts: z.array(z.unknown()).max(128).optional()
})

async function googleBody(payload: unknown) {
    const pending = [payload]
    let html = ''
    for (let i = 0; pending.length && i < 128; i++) {
        const part = partSchema.parse(pending.pop())
        if (part.filename || part.mimeType === 'message/rfc822') continue
        if (part.parts) pending.push(...part.parts.slice().reverse())
        if (!part.body?.data) continue
        if (part.mimeType === 'text/plain') return Buffer.from(part.body.data, 'base64url').toString()
        if (!html && part.mimeType === 'text/html') html = Buffer.from(part.body.data, 'base64url').toString()
    }
    return html ? htmlText(html) : ''
}

const graphMessage = z.object({
    id: z.string().min(1).max(1024), subject: z.string().nullish(), isRead: z.boolean(), receivedDateTime: z.string(),
    from: z.object({ emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() }) }).nullish(),
    body: z.object({ content: z.string(), contentType: z.string() }).optional()
})
const graphList = z.object({
    value: z.array(graphMessage).max(40), '@odata.nextLink': z.string().max(8192).optional()
})
const clean = (s: string | null | undefined, n: number) => (s ?? '').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n)
const excerpt = (text: string) => ({ text: text.slice(0, 64000), truncated: text.length > 64000 })

// Gmail lists IDs only. One bounded multipart request per page, never
// independent parallel requests for every row. Only headers leave this layer.
async function googleBatch(ids: string[], headers: Record<string, string>, signal: AbortSignal) {
    if (!ids.length) return []
    const boundary = 'shapi_' + randomUUID()
    const body = ids.map(id => '--' + boundary + '\r\nContent-Type: application/http\r\n\r\n'
        + 'GET /gmail/v1/users/me/messages/' + id + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject HTTP/1.1\r\n\r\n')
        .join('') + '--' + boundary + '--\r\n'
    const res = await requestText('https://gmail.googleapis.com/batch/gmail/v1', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'multipart/mixed; boundary=' + boundary }, body, signal
    })
    const marker = /boundary="?([^";\s]{1,100})/i.exec(res.type)?.[1]
    if (!marker) throw Error('Invalid batch')
    const parts = res.text.split('--' + marker)
    if (parts.length !== ids.length + 2) throw Error('Incomplete batch')
    return parts.slice(1, -1).flatMap((part, i) => {
        const status = /HTTP\/1\.[01] (\d{3})[^\n]*\n/.exec(part)
        if (status?.[1] === '404') return []
        if (!status || status[1] !== '200') throw Error('Mail batch failed')
        const row = googleMessage.parse(JSON.parse(part.slice(part.indexOf('{', status.index))))
        if (row.id !== ids[i]) throw Error('Mismatched email')
        return row.labelIds.includes('INBOX') ? [row] : []
    })
}

type Reference = { id: string; filter?: string; expires: number }
export function cloudInbox() {
    // Provider continuation URLs and arbitrary message IDs must never be
    // accepted from an Agent. References are local, opaque and short lived.
    const refs = new Map<string, Reference>()
    function remember(account: string, id: string, filter?: string) {
        if (refs.size >= 4096) refs.delete(refs.keys().next().value!)
        const key = account + ':o:' + randomUUID()
        refs.set(key, { id, filter, expires: Date.now() + 30 * 60000 })
        return key
    }
    return async (a: CloudAccount, token: string, q: InboxRequest, signal: AbortSignal): Promise<MailResult> => {
        const headers = { Authorization: 'Bearer ' + token }
        const get = async (url: string): Promise<unknown> => JSON.parse((await requestText(url, { headers, signal })).text)
        const key = q.op === 'read' ? q.message : q.cursor
        const filter = q.op === 'list' ? JSON.stringify([q.query, q.unread, q.limit]) : undefined
        const ref = key ? refs.get(key) : undefined
        if (key && (!key.startsWith(a.id + ':o:') || !ref || ref.expires <= Date.now() || ref.filter !== filter)) return stale
        const items: MailHeader[] = []
        let next: string | undefined
        const query = q.op === 'list' ? q.query.replace(/["\\]/g, ' ').trim() : ''
        if (q.op === 'list' && q.query && !query) return { kind: 'list', items }
        if (a.provider === 'google') {
            const { addressParser, decodeWords } = await import('postal-mime')
            const project = (row: z.infer<typeof googleMessage>): MailHeader => {
                const field = (name: string) => row.payload.headers.find(h => h.name.toLowerCase() === name)?.value ?? ''
                const sender = addressParser(field('from'))[0]
                return {
                    message: q.op === 'read' ? q.message : remember(a.id, row.id),
                    email: clean(sender?.address, 254), from: clean(sender?.name, 120),
                    subject: clean(decodeWords(field('subject')), 400), unread: row.labelIds.includes('UNREAD'), time: Number(row.internalDate)
                }
            }
            if (q.op === 'read') {
                const row = googleMessage.parse(await get(gmail + '/messages/' + ref!.id + '?format=full'))
                if (row.id !== ref!.id || !row.labelIds.includes('INBOX')) return stale
                return { kind: 'read', ...project(row), ...excerpt(await googleBody(row.payload)) }
            }
            const params = new URLSearchParams({ labelIds: 'INBOX', maxResults: String(q.limit) })
            if (q.unread) params.append('labelIds', 'UNREAD')
            if (query) params.set('q', '{from:"' + query + '" subject:"' + query + '"}')
            if (ref) params.set('pageToken', ref.id)
            const page = googleList.parse(await get(gmail + '/messages?' + params))
            if (page.messages.length > q.limit) throw Error('Unexpected page size')
            const rows = await googleBatch(page.messages.map(m => m.id), headers, signal)
            for (const row of rows) if (!q.unread || row.labelIds.includes('UNREAD')) items.push(project(row))
            next = page.nextPageToken
        } else {
            const fields = 'id,subject,from,isRead,receivedDateTime'
            const project = (row: z.infer<typeof graphMessage>): MailHeader => ({
                message: q.op === 'read' ? q.message : remember(a.id, row.id),
                from: clean(row.from?.emailAddress.name, 120), email: clean(row.from?.emailAddress.address, 254),
                subject: clean(row.subject, 400), unread: !row.isRead, time: Date.parse(row.receivedDateTime)
            })
            if (q.op === 'read') {
                const row = graphMessage.parse(await get(folder + '/' + encodeURIComponent(ref!.id) + '?$select=' + fields + ',body'))
                if (row.id !== ref!.id || !row.body) return stale
                const text = row.body.contentType.toLowerCase() === 'html' ? await htmlText(row.body.content) : row.body.content
                return { kind: 'read', ...project(row), ...excerpt(text) }
            }
            const params = new URLSearchParams({ '$select': fields, '$top': String(q.limit) })
            if (query) params.set('$search', '"from:' + query + ' OR subject:' + query + '"')
            else {
                params.set('$orderby', 'receivedDateTime desc')
                if (q.unread) params.set('$filter', 'receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false')
            }
            const page = graphList.parse(await get(ref?.id ?? folder + '?' + params))
            if (page.value.length > q.limit) throw Error('Unexpected page size')
            for (const row of page.value) if (!q.unread || !row.isRead) items.push(project(row))
            next = page['@odata.nextLink']
            if (next) {
                const continuation = new URL(next)
                if (continuation.origin !== 'https://graph.microsoft.com' || continuation.username || continuation.password
                    || !/^\/v1\.0\/me\/mailfolders(?:\/inbox|\('inbox'\))\/messages$/i.test(continuation.pathname)) {
                    throw Error('Unexpected continuation')
                }
            }
        }
        return { kind: 'list', items, cursor: next ? remember(a.id, next, filter) : undefined }
    }
}
