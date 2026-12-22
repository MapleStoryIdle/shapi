import { lookup } from 'node:dns/promises'
import type { ImapFlow, FetchMessageObject } from 'imapflow'
import type { MailRegistration, MailHeader, MailRequest, MailResult } from '@hapi/protocol/schemas'

export type InboxRequest = Extract<MailRequest, { op: 'read' | 'list' }>
type Inbox = Pick<ImapFlow, 'fetchAll' | 'fetchOne' | 'search'>
const maxBytes = 512 * 1024
const fields = { uid: true, flags: true, envelope: true, internalDate: true }
const stale = { kind: 'error', code: 'stale' } as const

async function bodyText(source: Buffer) {
    const { default: PostalMime } = await import('postal-mime')
    const parsed = await PostalMime.parse(source, { maxNestingDepth: 16, maxPartCount: 128, maxHeadersSize: 65536 })
    if (parsed.text || !parsed.html) return parsed.text ?? ''
    return htmlText(parsed.html)
}

export async function htmlText(html: string) {
    const { Parser } = await import('htmlparser2')
    const chunks: string[] = []
    const skip = new Set(['head', 'style', 'script', 'template', 'iframe', 'svg'])
    let hidden = 0
    new Parser({
        onopentag(name) {
            if (skip.has(name)) hidden++
            if (!hidden && /^(br|div|p|li|tr|h[1-6])$/.test(name)) chunks.push('\n')
        },
        onclosetag(name) { if (skip.has(name)) hidden-- },
        ontext(text) { if (!hidden) chunks.push(text) }
    }).end(html)
    return chunks.join('').replace(/\n\s*\n/g, '\n\n').trim()
}

function header(row: FetchMessageObject, prefix: string): MailHeader {
    const sender = row.envelope?.from?.[0]
    const clean = (v: string | undefined, n: number) => (v ?? '').replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n)
    return {
        message: prefix + row.uid, from: clean(sender?.name, 120), email: clean(sender?.address, 254),
        subject: clean(row.envelope?.subject, 400), unread: !row.flags?.has('\\Seen'),
        time: new Date(row.internalDate ?? row.envelope?.date ?? 0).getTime() || 0
    }
}

// A cursor points to the last examined UID, never a mutable sequence offset.
export async function inbox(client: Inbox, box: { exists: number; uidValidity: bigint }, request: InboxRequest): Promise<MailResult> {
    const prefix = request.id + ':' + box.uidValidity + ':'
    const key = request.op === 'read' ? request.message : request.cursor
    if (key && !key.startsWith(prefix)) return stale
    const uid = Number(key?.slice(prefix.length))
    if (request.op === 'read') {
        const row = await client.fetchOne(String(uid), { ...fields, size: true, source: { start: 0, maxLength: maxBytes } }, { uid: true })
        if (!row || row.uid !== uid || !row.source || row.source.length > maxBytes) return stale
        const text = await bodyText(row.source)
        return { kind: 'read', ...header(row, prefix), text: text.slice(0, 64000),
            truncated: text.length > 64000 || (row.size ?? row.source.length) > row.source.length }
    }
    let end = box.exists
    if (key) {
        const anchor = await client.fetchOne(String(uid), { uid: true }, { uid: true })
        if (!anchor || anchor.uid !== uid) return stale
        end = anchor.seq - 1
    }
    if (end < 1) return { kind: 'list', items: [] }
    const { limit, query, unread } = request
    let rows: FetchMessageObject[]
    let cursor: string | undefined
    if (query || unread) {
        // Bound SEARCH responses even for common terms. Sparse matches can
        // have an empty page with a continuation into older mail.
        const start = Math.max(1, end - 999)
        const matches = await client.search({
            seq: start + ':' + end, ...(unread && { seen: false }),
            ...(query && { or: [{ from: query }, { subject: query }] })
        }, { uid: true })
        if (!matches || matches.length > 1000) throw Error('Invalid search')
        const ids = matches.filter(id => !key || id < uid).sort((a, b) => b - a).slice(0, limit)
        rows = ids.length ? await client.fetchAll(ids, fields, { uid: true }) : []
        if (matches.length > limit) cursor = prefix + ids.at(-1)
        else if (start > 1) {
            const boundary = await client.fetchOne(String(start), { uid: true })
            if (!boundary) return stale
            cursor = prefix + boundary.uid
        }
    } else {
        const start = Math.max(1, end - limit + 1)
        rows = await client.fetchAll(start + ':' + end, fields)
        if (start > 1 && rows.length) cursor = prefix + Math.min(...rows.map(row => row.uid))
    }
    if (rows.length > limit || rows.some(r => key && r.uid >= uid)) return stale
    return { kind: 'list', items: rows.sort((a, b) => b.uid - a.uid).map(row => header(row, prefix)), cursor }
}

export async function publicMailHost(host: string) {
    const ip = await import('ipaddr.js')
    const addresses = await lookup(host, { all: true })
    if (!addresses.length || addresses.some(a => ip.process(a.address).range() !== 'unicast')) throw Error('Invalid mail server')
    return (addresses.find(a => a.family === 4) ?? addresses[0]!).address
}

export async function fetchMail(account: MailRegistration & { id: string; project: string | null }, password: string, request: InboxRequest, signal: AbortSignal): Promise<MailResult> {
    const [{ ImapFlow }, host] = await Promise.all([import('imapflow'), publicMailHost(account.host)])
    signal.throwIfAborted()
    // Pin the validated public address, but authenticate the original DNS name.
    const client = new ImapFlow({
        host, servername: account.host, port: account.port, secure: true, tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
        auth: { user: account.address, pass: password }, clientInfo: { name: 'SHAPI', version: '1' },
        logger: false, disableAutoIdle: true, disableCompression: true, connectionTimeout: 7000, greetingTimeout: 5000,
        socketTimeout: 10000, maxLiteralSize: maxBytes, maxResponseSize: maxBytes * 2, maxLineLength: 131072
    })
    const close = () => client.close()
    client.on('error', close)
    signal.addEventListener('abort', close, { once: true })
    try {
        await client.connect()
        const box = await client.mailboxOpen('INBOX', { readOnly: true })
        signal.throwIfAborted()
        return await inbox(client, box, request)
    } finally {
        signal.removeEventListener('abort', close)
        close()
    }
}
