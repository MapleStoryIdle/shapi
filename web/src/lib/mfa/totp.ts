import { z } from 'zod'

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function decodeBase32(raw: string): Uint8Array<ArrayBuffer> {
    const value = raw.replace(/[\s-]/g, '').toUpperCase()
    const body = value.replace(/=+$/, '')
    const padding = (8 - body.length % 8) % 8
    if (body.length < 16 || body.length > 512 || ![0, 1, 3, 4, 6].includes(padding)
        || (body !== value && value.length !== body.length + padding)) throw new Error('Invalid Base32 length')
    const bytes = new Uint8Array(Math.floor(body.length * 5 / 8))
    let acc = 0, bits = 0, offset = 0
    for (const ch of body) {
        const index = alphabet.indexOf(ch)
        if (index === -1) throw new Error('Invalid Base32 character')
        acc = (acc << 5) | index
        bits += 5
        if (bits >= 8) {
            bits -= 8
            bytes[offset++] = acc >>> bits
        }
    }
    if ((acc & ((1 << bits) - 1)) !== 0) throw new Error('Invalid Base32 padding')
    return bytes
}

const paramsSchema = z.strictObject({
    algorithm: z.enum(['SHA1', 'SHA256', 'SHA512']),
    digits: z.union([z.literal(6), z.literal(8)]),
    period: z.number().int().min(10).max(300)
})

export const MfaEntrySchema = paramsSchema.extend({
    id: z.uuid(),
    name: z.string().trim().min(1).max(96),
    account: z.string().trim().max(160),
    secret: z.string().max(512).refine(value => {
        try { decodeBase32(value); return true } catch { return false }
    })
})
export type MfaEntry = z.infer<typeof MfaEntrySchema>

export function parseTotp(input: string) {
    const raw = input.trim()
    let name = '', account = '', secret = raw
    let params: z.infer<typeof paramsSchema> = { algorithm: 'SHA1', digits: 6, period: 30 }
    if (/^otpauth:/i.test(raw)) {
        const uri = new URL(raw)
        const q = uri.searchParams
        if (uri.host.toLowerCase() !== 'totp' || uri.username || uri.password || uri.hash || q.has('counter')
            || ['secret', 'issuer', 'digits', 'period', 'algorithm'].some(key => q.getAll(key).length > 1)) {
            throw new Error('Unsupported OTP URI')
        }
        const label = decodeURIComponent(uri.pathname.slice(1)).trim()
        const colon = label.indexOf(':')
        const issuer = q.get('issuer')?.trim() || ''
        const prefix = colon > 0 ? label.slice(0, colon).trim() : ''
        if (issuer && prefix && issuer !== prefix) throw new Error('Issuer mismatch')
        name = issuer || prefix || label
        account = colon > 0 ? label.slice(colon + 1).trim() : label !== name ? label : ''
        secret = q.get('secret') ?? ''
        params = paramsSchema.parse({
            algorithm: (q.get('algorithm') ?? 'SHA1').toUpperCase().replace(/^SHA-/, 'SHA'),
            digits: Number(q.get('digits') ?? 6),
            period: Number(q.get('period') ?? 30)
        })
    }
    decodeBase32(secret)
    return { ...params, name, account, secret: secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase() }
}

// RFC 6238: 64-bit big-endian moving factor, then RFC 4226 dynamic truncation.
export async function totp(entry: Pick<MfaEntry, 'secret' | 'algorithm' | 'period' | 'digits'>, unixSeconds: number) {
    const moving = new DataView(new ArrayBuffer(8))
    moving.setBigUint64(0, BigInt(Math.floor(unixSeconds / entry.period)))
    const hash = entry.algorithm.replace('SHA', 'SHA-')
    const key = await crypto.subtle.importKey('raw', decodeBase32(entry.secret), { name: 'HMAC', hash }, false, ['sign'])
    const mac = new DataView(await crypto.subtle.sign('HMAC', key, moving.buffer))
    const offset = mac.getUint8(mac.byteLength - 1) & 0x0f
    const number = mac.getUint32(offset) & 0x7fffffff
    return String(number % (10 ** entry.digits)).padStart(entry.digits, '0')
}
