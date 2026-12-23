import { z } from 'zod'
import { deriveVaultKey } from './vault'

const lifetime = 30 * 24 * 60 * 60 * 1000
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size))
const encode = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
const schema = z.strictObject({
    credential: z.base64().min(4).max(1400),
    salt: z.base64().length(24),
    seed: z.base64().length(44),
    iv: z.base64().length(16),
    expires: z.number().int().positive(),
    wrapped: z.base64().length(64)
})
export type DeviceTrust = z.infer<typeof schema>

export function deviceScope(baseUrl: string, workspaceId: string, userId: number) {
    const url = new URL(baseUrl || '/', location.origin)
    return 'shapi:mfa:device:1:' + JSON.stringify([url.origin, url.pathname, workspaceId, userId])
}

export async function supportsDeviceTrust() {
    try {
        if (!window.isSecureContext || !navigator.credentials?.create || !navigator.credentials.get
            || !await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()) return false
        const capabilities = await PublicKeyCredential.getClientCapabilities?.()
        return capabilities?.['extension:prf'] !== false
    } catch {
        return false
    }
}

export function forgetDevice(scope: string) {
    localStorage.removeItem(scope)
}

export function readTrust(scope: string, salt: string | undefined): DeviceTrust | null {
    try {
        const raw = localStorage.getItem(scope)
        if (!raw) return null
        const parsed = schema.safeParse(JSON.parse(raw))
        const now = Date.now()
        if (parsed.success && parsed.data.expires > now && parsed.data.expires <= now + lifetime) {
            // An older tab must not erase another tab's newly rotated key.
            return parsed.data.salt === salt ? parsed.data : null
        }
        forgetDevice(scope)
    } catch {
        // Storage may be unavailable in restricted browser contexts.
    }
    return null
}

// Authenticate the deadline and scope too: editing local storage cannot renew trust.
function params(scope: string, { credential, salt, seed, expires, iv }: Omit<DeviceTrust, 'wrapped'>) {
    return {
        name: 'AES-GCM', iv: decode(iv),
        additionalData: new TextEncoder().encode(JSON.stringify([scope, credential, salt, seed, expires]))
    }
}

function wrappingKey(secret: BufferSource) {
    if (secret.byteLength !== 32) throw new Error('Invalid PRF output')
    return crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['wrapKey', 'unwrapKey'])
}

async function verify(credential: string, seed: string, signal: AbortSignal) {
    const response = await navigator.credentials.get({
        signal,
        publicKey: {
            challenge: random(32), userVerification: 'required', timeout: 60000,
            allowCredentials: [{ type: 'public-key', id: decode(credential), transports: ['internal'] }],
            extensions: { prf: { eval: { first: decode(seed) } } }
        }
    })
    if (!(response instanceof PublicKeyCredential) || encode(response.rawId) !== credential
        || response.authenticatorAttachment === 'cross-platform') throw new Error('Wrong credential')
    const secret = response.getClientExtensionResults().prf?.results?.first
    if (!secret) throw new Error('PRF unavailable')
    return wrappingKey(secret)
}

// Called only after the password has opened/created the vault. The live vault key
// stays non-extractable. Only an encrypted copy of the derived key goes to disk.
export async function trustDevice(scope: string, salt: string, password: string, signal: AbortSignal) {
    const seed = random(32)
    const response = await navigator.credentials.create({
        signal,
        publicKey: {
            rp: { name: 'SHAPI' },
            user: { id: random(32), name: 'SHAPI MFA', displayName: 'SHAPI MFA' },
            challenge: random(32), timeout: 60000,
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
            authenticatorSelection: {
                authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'required'
            },
            extensions: { prf: { eval: { first: seed } } }
        }
    })
    if (!(response instanceof PublicKeyCredential) || response.authenticatorAttachment === 'cross-platform') {
        throw new Error('Missing platform credential')
    }
    const prf = response.getClientExtensionResults().prf
    if (!prf?.enabled && !prf?.results?.first) throw new Error('PRF unavailable')
    const credential = encode(response.rawId)
    // Some platforms enable PRF at registration but return its output only on get.
    const key = prf.results?.first ? await wrappingKey(prf.results.first) : await verify(credential, encode(seed.buffer), signal)
    const metadata = {
        salt, credential, seed: encode(seed.buffer), iv: encode(random(12).buffer), expires: Date.now() + lifetime
    }
    const copy = await deriveVaultKey(password, salt, true)
    const wrapped = await crypto.subtle.wrapKey('raw', copy, key, params(scope, metadata))
    signal.throwIfAborted()
    const record = schema.parse({ ...metadata, wrapped: encode(wrapped) })
    localStorage.setItem(scope, JSON.stringify(record))
    return record
}

export async function deviceKey(scope: string, record: DeviceTrust, signal: AbortSignal) {
    const check = () => {
        signal.throwIfAborted()
        const current = readTrust(scope, record.salt)
        if (current?.wrapped !== record.wrapped || current.expires !== record.expires) throw new Error('Device trust expired')
    }
    check()
    const key = await verify(record.credential, record.seed, signal)
    const result = await crypto.subtle.unwrapKey('raw', decode(record.wrapped), key, params(scope, record),
        'AES-GCM', false, ['encrypt', 'decrypt'])
    check()
    return result
}
