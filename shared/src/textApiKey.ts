import type { SealedTextApiKey, TextApiSettings } from './schemas'

const curve = { name: 'ECDH', namedCurve: 'P-256' }
const encode = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)))
const decode = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0))
const utf8 = new TextEncoder()
type Endpoint = Extract<TextApiSettings, { provider: 'openai-compatible' }>

// Only the Runner holds its private key. Bind the sealed key to the exact destination
// and revision so it cannot be reused with a different API address.
function binding(settings: Endpoint, revision: string) {
    return utf8.encode(JSON.stringify([settings.baseUrl, settings.protocol, revision]))
}

export async function createTextApiKeyPair() {
    const pair = await crypto.subtle.generateKey(curve, false, ['deriveKey'])
    return { privateKey: pair.privateKey, publicKey: encode(await crypto.subtle.exportKey('raw', pair.publicKey)) }
}

async function derive(privateKey: CryptoKey, peer: string) {
    const publicKey = await crypto.subtle.importKey('raw', decode(peer), curve, false, [])
    return crypto.subtle.deriveKey({ name: 'ECDH', public: publicKey }, privateKey,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function sealTextApiKey(value: string, runnerKey: string, settings: Endpoint, revision: string): Promise<SealedTextApiKey> {
    const pair = await createTextApiKeyPair()
    const key = await derive(pair.privateKey, runnerKey)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: binding(settings, revision) },
        key, utf8.encode(value))
    return { publicKey: pair.publicKey, iv: encode(iv.buffer), ciphertext: encode(ciphertext) }
}

export async function openTextApiKey(sealed: SealedTextApiKey, privateKey: CryptoKey, settings: Endpoint, revision: string) {
    const key = await derive(privateKey, sealed.publicKey)
    const plaintext = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: decode(sealed.iv), additionalData: binding(settings, revision)
    }, key, decode(sealed.ciphertext))
    return new TextDecoder().decode(plaintext)
}
