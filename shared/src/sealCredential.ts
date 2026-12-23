import { CredentialActionSchema, CredentialInputSchema, type CredentialAction, type CredentialInput } from './credentialSchemas'

function base64(buffer: ArrayBuffer) {
    const bytes = new Uint8Array(buffer)
    let text = ''
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(text)
}

// Seal the entire grant before constructing the transport action. The Runner
// owns a different RSA key per workspace/machine; revisions prevent replay.
export async function sealCredential(publicKey: string, revision: number, input: CredentialInput, temporaryTicket?: string): Promise<CredentialAction> {
    return sealWithContext(publicKey, revision, input, temporaryTicket ? 'shapi-temp-db-v1:' + temporaryTicket : 'shapi-credentials-v1:' + revision)
}

export async function sealWithContext(publicKey: string, revision: number, input: CredentialInput, context: string) {
    const { subtle } = globalThis.crypto
    const recipient = await subtle.importKey('spki', Uint8Array.from(atob(publicKey), c => c.charCodeAt(0)),
        { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['wrapKey'])
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])
    const wrappedKey = await subtle.wrapKey('raw', key, recipient, 'RSA-OAEP')
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const encoder = new TextEncoder()
    const bytes = encoder.encode(JSON.stringify(CredentialInputSchema.parse(input)))
    try {
        const ciphertext = await subtle.encrypt({
            name: 'AES-GCM', iv, additionalData: encoder.encode(context)
        }, key, bytes)
        return CredentialActionSchema.parse({
            action: 'save', revision, wrappedKey: base64(wrappedKey), iv: base64(iv.buffer), ciphertext: base64(ciphertext)
        })
    } finally {
        bytes.fill(0)
    }
}
