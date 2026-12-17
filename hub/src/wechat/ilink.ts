import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'

const defaultOrigin = 'https://ilinkai.weixin.qq.com'
const version = '3.0.0-beta-1'
const appHeaders = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(3 * 65536) }
const base_info = { channel_version: version, bot_agent: 'SHAPI' }
const identifier = z.string().min(1).max(256)
const contextToken = z.string().min(1).max(4096)
const resultSchema = z.object({ ret: z.number().optional(), errcode: z.number().optional() })
const qrSchema = z.object({ qrcode: z.string().min(1).max(4096), qrcode_img_content: z.string().min(1).max(4096) })
const loginSchema = z.object({
    status: z.string(), redirect_host: z.string().optional(), baseurl: z.string().optional(),
    bot_token: z.string().min(1).max(4096).optional(), ilink_bot_id: identifier.optional(), ilink_user_id: identifier.optional()
})
const updatesSchema = resultSchema.extend({
    get_updates_buf: z.string().max(32_768).optional(), msgs: z.array(z.unknown()).max(200).default([])
})
const wireId = z.union([z.number().int().nonnegative(), z.string().regex(/^\d{1,20}$/)])
    .transform(value => BigInt(value)).pipe(z.uint64())
const incoming = z.object({
    from_user_id: identifier, to_user_id: identifier.optional(), group_id: z.string().optional(),
    message_type: z.literal(1), message_state: z.number().optional(), delete_time_ms: z.number().optional(),
    message_id: wireId.optional(), seq: wireId.optional(), client_id: z.string().max(256).optional(),
    create_time_ms: z.number(), context_token: contextToken,
    item_list: z.array(z.object({ type: z.number(), text_item: z.object({ text: z.string().max(8000) }).optional() })).max(20)
})

export type WechatCredentials = { botId: string; ownerId: string; origin: string; token: string }
export type WechatMessage = { id: string; text: string; contextToken: string; createdAt: number }

export function wechatOrigin(value: string): string {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.weixin.qq.com') || url.port
        || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('Invalid WeChat server')
    }
    return url.origin
}

export function readWechatMessage(value: unknown, credentials: WechatCredentials): WechatMessage | null {
    const parsed = incoming.safeParse(value)
    if (!parsed.success) return null
    const msg = parsed.data
    if (msg.from_user_id !== credentials.ownerId || (msg.to_user_id && msg.to_user_id !== credentials.botId) || msg.group_id
        || msg.delete_time_ms || (msg.message_state !== undefined && msg.message_state !== 0 && msg.message_state !== 2)
        || msg.item_list.some(item => item.type !== 1 || !item.text_item)) return null
    const id = msg.message_id ? `id:${msg.message_id}` : msg.client_id ? `client:${msg.client_id}` : msg.seq ? `seq:${msg.seq}` : null
    const text = msg.item_list.map(item => item.text_item?.text ?? '').join('\n').trim()
    if (!id || !text || text.length > 8000) return null
    return { id, text, contextToken: msg.context_token, createdAt: msg.create_time_ms }
}

export class WechatExpiredError extends Error {}

export class WechatApi {
    constructor(private readonly request: (url: string, init: RequestInit) => Promise<Response> = fetch) {}

    private async call(origin: string, path: string, signal: AbortSignal, timeout: number, body?: object, token?: string): Promise<unknown> {
        const headers = new Headers(appHeaders)
        if (body) {
            headers.set('Content-Type', 'application/json')
            headers.set('AuthorizationType', 'ilink_bot_token')
            headers.set('X-WECHAT-UIN', Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'))
        }
        if (token) headers.set('Authorization', `Bearer ${token}`)
        const response = await this.request(`${wechatOrigin(origin)}/ilink/bot/${path}`, {
            method: body ? 'POST' : 'GET', headers, redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
            body: body ? JSON.stringify(body) : undefined
        })
        if (token && (response.status === 401 || response.status === 403)) throw new WechatExpiredError()
        if (!response.ok) throw new Error('WeChat request failed')
        // iLink may send a bare uint64. Recover the exact digits from Bun's
        // JSON reviver before rounding can reject or merge distinct messages.
        const value: unknown = JSON.parse(await response.text(), (key: string, field: unknown, context?: { source?: string }) => {
            if ((key === 'message_id' || key === 'seq') && typeof field === 'number' && !Number.isSafeInteger(field)) {
                return context?.source ?? field
            }
            return field
        })
        const result = resultSchema.parse(value)
        if (result.errcode === -14 || result.ret === -14) throw new WechatExpiredError()
        if ((result.ret ?? 0) !== 0 || (result.errcode ?? 0) !== 0) throw new Error('WeChat rejected request')
        return value
    }

    async qr(signal: AbortSignal) {
        return qrSchema.parse(await this.call(defaultOrigin, 'get_bot_qrcode?bot_type=3', signal, 10_000, { local_token_list: [] }))
    }

    async login(qr: string, origin: string | undefined, pin: string | undefined, signal: AbortSignal) {
        const params = new URLSearchParams({ qrcode: qr })
        if (pin) params.set('verify_code', pin)
        return loginSchema.parse(await this.call(origin ?? defaultOrigin, `get_qrcode_status?${params}`, signal, 24_000))
    }

    async updates(credentials: WechatCredentials, cursor: string, signal: AbortSignal) {
        const value = await this.call(credentials.origin, 'getupdates', signal, 45_000,
            { get_updates_buf: cursor, base_info }, credentials.token)
        return updatesSchema.parse(value)
    }

    async reply(credentials: WechatCredentials, context: string, text: string, signal: AbortSignal): Promise<void> {
        await this.call(credentials.origin, 'sendmessage', signal, 10_000, {
            base_info,
            msg: {
                from_user_id: '', to_user_id: credentials.ownerId, client_id: `shapi-${randomUUID()}`,
                message_type: 2, message_state: 2, context_token: context,
                item_list: [{ type: 1, text_item: { text } }]
            }
        }, credentials.token)
    }
}
