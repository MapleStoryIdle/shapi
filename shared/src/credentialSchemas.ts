import { z } from 'zod'

const revision = z.number().int().nonnegative()
const label = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}_.-]+$/u)
const grant = {
    root: z.string().min(1).max(1024).regex(/^[^\x00-\x1f]+$/),
    plugin: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    alias: label,
    env: label,
    isDefault: z.boolean(),
    production: z.boolean(),
    expiresAt: z.number().int().positive().nullable()
}
const pluginGrant = { ...grant, scope: z.enum(['project', 'machine']).optional(), root: grant.root.or(z.literal('')) }
function validScope(v: { scope?: 'project' | 'machine'; root: string; isDefault: boolean; production: boolean }) {
    return v.scope === 'machine' ? v.root === '' && !v.isDefault && !v.production : !!v.root
}
const driver = z.enum(['mysql', 'postgres'])
const secret = z.string().min(1).max(8192)
const login = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f]+$/)

const project = z.strictObject({
    root: grant.root, alias: label, isDefault: grant.isDefault, expiresAt: grant.expiresAt
})
const projects = z.array(project).max(24)
const connection = {
    kind: z.literal('database'), plugin: z.literal('database'), driver, alias: label,
    env: label, production: grant.production, projects
}
export type DatabaseProject = z.infer<typeof project>

// Browser and Runner only. Neither Hub nor machine RPC accepts this object as input.
export const CredentialInputSchema = z.discriminatedUnion('kind', [
    z.strictObject({
        ...connection,
        host: z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.:_-]+$/),
        port: z.number().int().min(1).max(65535),
        database: login, username: login, password: secret, tls: z.boolean()
    }),
    z.strictObject({ ...pluginGrant, kind: z.literal('login'), username: login, password: secret }),
    z.strictObject({ ...pluginGrant, kind: z.literal('token'), token: secret }),
    z.strictObject({ kind: z.literal('projects'), id: z.uuid(), projects }),
    z.strictObject({ kind: z.literal('rotate'), id: z.uuid(), secret })
]).refine(v => v.kind === 'projects' || v.kind === 'rotate' || v.kind === 'database' || (v.plugin !== 'database' && validScope(v)))

const entry = z.discriminatedUnion('kind', [
    z.strictObject({ ...connection, id: z.uuid() }),
    z.strictObject({ ...pluginGrant, id: z.uuid(), kind: z.enum(['login', 'token']) }).refine(validScope)
])
const audit = z.strictObject({
    at: z.number().int().positive(), action: z.enum(['save', 'projects', 'rotate', 'revoke', 'list', 'use']),
    id: z.uuid().optional(), ok: z.boolean()
})
export const CredentialErrorCodeSchema = z.enum([
    'credential_denied', 'credential_ambiguous', 'credential_production', 'credential_expired',
    'credential_invalid', 'credential_conflict', 'credential_unavailable'
])
export const SealedCredentialSchema = z.strictObject({
    action: z.literal('save'), revision,
    wrappedKey: z.base64().length(344), iv: z.base64().length(16), ciphertext: z.base64().min(24).max(81920)
})
export const CredentialActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.enum(['status', 'list']) }),
    SealedCredentialSchema,
    z.strictObject({ action: z.literal('revoke'), revision, id: z.uuid() })
])
export const CredentialResponseSchema = z.discriminatedUnion('ok', [
    z.strictObject({
        ok: z.literal(true), revision, publicKey: z.base64().max(1024),
        entries: z.array(entry).max(100), audit: z.array(audit).max(100)
    }),
    z.strictObject({ ok: z.literal(false), error: CredentialErrorCodeSchema })
])

export type CredentialInput = z.infer<typeof CredentialInputSchema>
export type CredentialEntry = z.infer<typeof entry>
export type CredentialAudit = z.infer<typeof audit>
export type CredentialErrorCode = z.infer<typeof CredentialErrorCodeSchema>
export type CredentialAction = z.infer<typeof CredentialActionSchema>
export type CredentialResponse = z.infer<typeof CredentialResponseSchema>

export function isProductionCredential(env: string, alias: string): boolean {
    return /prod|(^|[_.-])(prd|live)([_.-]|$)|生产|线上|正式/i.test(env + '-' + alias)
}
