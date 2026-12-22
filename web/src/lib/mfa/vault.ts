import { z } from 'zod'
import { MfaWriteSchema, type MfaSnapshot } from '@hapi/protocol/schemas'
import { MfaEntrySchema, type MfaEntry } from './totp'

const encoder = new TextEncoder()
const content = z.strictObject({
    writeToken: z.string().regex(/^[a-f0-9]{64}$/),
    entries: z.array(MfaEntrySchema).max(200)
})
export type UnlockedVault = z.infer<typeof content> & {
    key: CryptoKey
    salt: string
    revision: number
    workspaceId: string
}

function encode(bytes: Uint8Array) {
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(binary)
}

function decode(value: string) {
    return Uint8Array.from(atob(value), ch => ch.charCodeAt(0))
}

function hex(bytes: Uint8Array) {
    return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

export async function deriveVaultKey(password: string, salt: string, extractable = false) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
    return crypto.subtle.deriveKey({
        name: 'PBKDF2', salt: decode(salt), iterations: 600_000, hash: 'SHA-256'
    }, key, { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt'])
}

function params(workspaceId: string, revision: number, iv: string) {
    return {
        name: 'AES-GCM', iv: decode(iv), tagLength: 128,
        additionalData: encoder.encode(JSON.stringify(['shapi-mfa-v1', workspaceId, revision]))
    }
}

export async function openVault(snapshot: MfaSnapshot, access: string | Pick<UnlockedVault, 'workspaceId' | 'revision' | 'salt' | 'key'>): Promise<UnlockedVault> {
    const { workspaceId, revision, vault } = snapshot
    if (!vault || revision < 1) throw new Error('Missing vault')
    if (typeof access !== 'string' && (workspaceId !== access.workspaceId || vault.salt !== access.salt || revision <= access.revision)) {
        throw new Error('Vault changed')
    }
    const key = typeof access === 'string' ? await deriveVaultKey(access, vault.salt) : access.key
    const decrypted = await crypto.subtle.decrypt(params(workspaceId, revision, vault.iv), key, decode(vault.ciphertext))
    const data = content.parse(JSON.parse(new TextDecoder().decode(decrypted)))
    return { ...data, key, salt: vault.salt, workspaceId, revision }
}

// Rotate a random write capability inside every encrypted snapshot. The previous
// capability is single use; neither capability is an encryption key.
export async function sealVault(workspaceId: string, previous: UnlockedVault | null, entries: MfaEntry[], password?: string) {
    if (previous && workspaceId !== previous.workspaceId) throw new Error('Workspace changed')
    const revision = (previous?.revision ?? 0) + 1
    const salt = password !== undefined ? encode(crypto.getRandomValues(new Uint8Array(16))) : previous?.salt
    if (!salt) throw new Error('Missing salt')
    const key = password !== undefined ? await deriveVaultKey(password, salt) : previous?.key
    if (!key) throw new Error('Missing key')
    const iv = encode(crypto.getRandomValues(new Uint8Array(12)))
    const writeToken = hex(crypto.getRandomValues(new Uint8Array(32)))
    const data = content.parse({ entries, writeToken })
    const encrypted = await crypto.subtle.encrypt(params(workspaceId, revision, iv), key, encoder.encode(JSON.stringify(data)))
    const input = MfaWriteSchema.parse({
        workspaceId, revision: revision - 1,
        vault: { format: 1, salt, iv, ciphertext: encode(new Uint8Array(encrypted)) },
        writeToken: previous?.writeToken ?? null,
        nextTokenHash: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(writeToken))))
    })
    return { input, next: { ...data, workspaceId, revision, key, salt } }
}
