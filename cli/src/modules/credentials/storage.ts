import { createCipheriv, createDecipheriv, createHash, generateKeyPair, privateDecrypt, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, chmod, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
    CredentialInputSchema, CredentialResponseSchema,
    type CredentialAction, type CredentialAudit, type CredentialEntry, type CredentialInput
} from '@hapi/protocol/schemas'

const keysSchema = z.strictObject({ storage: z.base64().length(44), publicKey: z.base64(), privateKey: z.string() })
type Keys = z.infer<typeof keysSchema>
type Grant = Exclude<CredentialInput, { kind: 'rotate' | 'projects' }>
type Success = Extract<z.infer<typeof CredentialResponseSchema>, { ok: true }>
// Migrate only local encrypted records. Keep IDs (including TLS trust) intact.
function migrateDatabase(value: unknown): unknown {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'database'
        || !('root' in value) || !('isDefault' in value) || !('expiresAt' in value)
        || !('alias' in value) || 'projects' in value) return value
    const { root, isDefault, expiresAt, ...rest } = value
    return { ...rest, projects: [{ root, alias: rest.alias, isDefault, expiresAt }] }
}
const diskView = z.preprocess(value => {
    if (value && typeof value === 'object' && 'entries' in value && Array.isArray(value.entries)) {
        return { ...value, entries: value.entries.map(migrateDatabase) }
    }
    return value
}, CredentialResponseSchema)
const stateSchema = z.strictObject({
    view: diskView,
    secrets: z.record(z.uuid(), z.base64()),
    // Revoked bindings still fence off their project from broader grants.
    fences: z.array(z.strictObject({ root: z.string(), plugin: z.string() }))
})
export type VaultState = {
    view: Success
    secrets: Record<string, string>
    fences: { root: string; plugin: string }[]
}

export async function createSealingKeys() {
    const { privateKey, publicKey } = await promisify(generateKeyPair)('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'der' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    })
    return { privateKey, publicKey: publicKey.toString('base64') }
}

async function createKeys(): Promise<Keys> {
    return { ...await createSealingKeys(), storage: randomBytes(32).toString('base64') }
}

function encrypt(key: Buffer, aad: string, value: unknown) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from(aad))
    const data = cipher.update(JSON.stringify(value), 'utf8')
    return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString('base64')
}

function decrypt(key: Buffer, aad: string, payload: Buffer): unknown {
    const cipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12))
    cipher.setAAD(Buffer.from(aad))
    cipher.setAuthTag(payload.subarray(-16))
    const raw = Buffer.concat([cipher.update(payload.subarray(12, -16)), cipher.final()])
    try {
        return JSON.parse(raw.toString('utf8'))
    } finally {
        raw.fill(0)
    }
}

export function openEnvelope(privateKey: string, action: Extract<CredentialAction, { action: 'save' }>, aad: string) {
    const key = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(action.wrappedKey, 'base64'))
    try {
        const payload = Buffer.concat([Buffer.from(action.iv, 'base64'), Buffer.from(action.ciphertext, 'base64')])
        return CredentialInputSchema.parse(decrypt(key, aad, payload))
    } finally {
        key.fill(0)
    }
}

async function read(path: string) {
    try {
        return await readFile(path, 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
}

async function atomicWrite(path: string, content: string) {
    const tmp = path + '.' + randomUUID() + '.tmp'
    try {
        await writeFile(tmp, content, { flag: 'wx', mode: 0o600 })
        await rename(tmp, path)
    } finally {
        await unlink(tmp).catch(() => {})
    }
}

// One Runner owns all mutations. Serialize revision checks and bounded audit
// updates per vault; never hold this queue during a network query.
const queues = new Map<string, Promise<void>>()
export function credentialStorage(home: string, scope: string) {
    const id = createHash('sha256').update(scope).digest('hex')
    const dir = join(home, 'plugin-credentials')
    const path = join(dir, id + '.vault')
    const keyPath = join(dir, id + '.key')
    // Runner-local trust, never supplied by the caller or a project file.
    // Grant IDs are unique and cannot be retargeted. Reload on Runner restart.
    const pins: Record<string, Promise<Record<string, string>>> = {}
    async function mysqlPin(ref: string, production: boolean) {
        const suffix = production ? '.mysql-production-pins.json' : '.mysql-pins.json'
        pins[suffix] ??= read(join(dir, id + suffix)).then(raw => {
            if (raw === undefined) return {}
            if (raw.length > 16384) throw Error('Invalid pin file')
            return z.record(z.uuid(), z.string().regex(/^[0-9a-f]{64}$/)).parse(JSON.parse(raw))
        })
        return (await pins[suffix])[ref]
    }
    async function serialized<T>(fn: () => Promise<T>): Promise<T> {
        const work = (queues.get(path) ?? Promise.resolve()).then(fn)
        const next = work.then(() => {}, () => {})
        queues.set(path, next)
        try {
            return await work
        } finally {
            if (queues.get(path) === next) queues.delete(path)
        }
    }

    async function load(create: boolean) {
        if (!scope || !home) throw Error('Missing credential scope')
        const [raw, existing] = await Promise.all([read(path), read(keyPath)])
        if (!existing && !raw && !create) return null
        if (!existing && raw !== undefined) throw Error('Missing key')
        const keys = existing === undefined ? await createKeys() : keysSchema.parse(JSON.parse(existing))
        if (existing === undefined) {
            await mkdir(dir, { recursive: true, mode: 0o700 })
            await chmod(dir, 0o700)
            await atomicWrite(keyPath, JSON.stringify(keys))
        }
        const storageKey = Buffer.from(keys.storage, 'base64')
        const parsed = raw === undefined ? undefined : stateSchema.parse(decrypt(storageKey, id, Buffer.from(raw, 'base64')))
        if (parsed && (!parsed.view.ok || parsed.view.publicKey !== keys.publicKey)) throw Error('Invalid vault')
        const state: VaultState = {
            view: parsed?.view.ok ? parsed.view : { ok: true, entries: [], audit: [], revision: 0, publicKey: keys.publicKey },
            secrets: parsed?.secrets ?? {},
            fences: parsed?.fences ?? []
        }
        return {
            state,
            open(action: Extract<CredentialAction, { action: 'save' }>, context?: string) {
                return openEnvelope(keys.privateKey, action, context ?? 'shapi-credentials-v1:' + action.revision)
            },
            store(entry: CredentialEntry, grant: Grant) {
                state.secrets[entry.id] = encrypt(storageKey, id + ':' + entry.id, grant)
            },
            reveal(entry: Pick<CredentialEntry, 'id'>): Grant {
                const raw = decrypt(storageKey, id + ':' + entry.id, Buffer.from(state.secrets[entry.id], 'base64'))
                const grant = CredentialInputSchema.parse(migrateDatabase(raw))
                if (grant.kind === 'rotate' || grant.kind === 'projects') throw Error('Invalid grant')
                return grant
            },
            async audit(action: CredentialAudit['action'], ok: boolean, ref?: string) {
                state.view.audit = [{ action, ok, at: Date.now(), id: ref }, ...state.view.audit].slice(0, 100)
                stateSchema.parse(state)
                await atomicWrite(path, encrypt(storageKey, id, state))
            }
        }
    }

    return { serialized, load, mysqlPin }
}
