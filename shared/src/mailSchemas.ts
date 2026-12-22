import { z } from 'zod'
import { SealedCredentialSchema } from './credentialSchemas'

export const mailHosts: Record<string, string> = {
    'qq.com': 'imap.qq.com', 'foxmail.com': 'imap.qq.com',
    '163.com': 'imap.163.com', '126.com': 'imap.126.com', 'yeah.net': 'imap.yeah.net'
}

export const MailRegistrationSchema = z.strictObject({
    alias: z.string().trim().regex(/^[\p{L}\p{N}_.-]{1,50}$/u),
    address: z.email().max(254).toLowerCase(),
    provider: z.enum(['qq', 'netease', 'imap']),
    host: z.hostname().max(253).toLowerCase().refine(v => v.includes('.') && /[a-z]$/.test(v)),
    port: z.int().min(1).max(65535)
}).refine(a => {
    if (a.provider === 'imap') return true
    const domain = a.address.split('@')[1]!
    return a.port === 993 && mailHosts[domain] === a.host && (a.provider === 'qq') === (a.host === 'imap.qq.com')
})
export type MailRegistration = z.infer<typeof MailRegistrationSchema>
export function mailContext(a: MailRegistration, revision: number) {
    return 'shapi-mail-v1:' + JSON.stringify([revision, a.alias, a.address, a.provider, a.host, a.port])
}

const project = z.string().trim().min(1).max(1024).regex(/^[^\x00-\x1f]+$/).nullable()
export const MailProviderSchema = z.enum(['google', 'microsoft'])
export type MailProvider = z.infer<typeof MailProviderSchema>
export const mailCallback = (provider: MailProvider) => '/mail/oauth/' + provider
const webOrigin = z.string().max(512).refine(v => {
    if (!URL.canParse(v)) return false
    const u = new URL(v)
    return u.origin === v && (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost'))
})
const state = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
const cloud = z.strictObject({
    id: z.uuid(), project, provider: MailProviderSchema, appId: z.uuid(),
    alias: MailRegistrationSchema.shape.alias, address: MailRegistrationSchema.shape.address
})
export type CloudAccount = z.infer<typeof cloud>
const account = z.union([MailRegistrationSchema.safeExtend({ id: z.uuid(), project }), cloud])
export type MailAccount = z.infer<typeof account>
const revision = z.int().nonnegative()
export const MailRegistrySchema = z.strictObject({ revision, accounts: z.array(account).max(8) })
const key = z.string().max(80).regex(/^[a-f0-9-]{36}:(?:[1-9]\d{0,9}:[1-9]\d{0,9}|o:[a-f0-9-]{36})$/)
export const MailListSchema = z.strictObject({
    op: z.literal('list'), id: z.uuid(), query: z.string().trim().max(100).regex(/^[^\x00-\x1f]*$/).default(''),
    unread: z.boolean().default(false), cursor: key.optional(), limit: z.int().min(1).max(40).default(25)
})
export const MailReadSchema = z.strictObject({ op: z.literal('read'), id: z.uuid(), message: key })
export const MailRequestSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('accounts') }),
    z.strictObject({ op: z.literal('oauthStart'), revision, provider: MailProviderSchema, origin: webOrigin, alias: MailRegistrationSchema.shape.alias }),
    z.strictObject({ op: z.literal('oauthFinish'), state, provider: MailProviderSchema, code: z.string().min(1).max(8192).regex(/^[^\s\x00-\x1f]+$/) }),
    z.strictObject({ op: z.literal('add'), revision, registration: MailRegistrationSchema, envelope: SealedCredentialSchema }),
    z.strictObject({ op: z.literal('grant'), revision, id: z.uuid(), project }),
    z.strictObject({ op: z.literal('remove'), revision, id: z.uuid() }),
    MailListSchema, MailReadSchema
])
const header = z.strictObject({
    message: key, from: z.string().max(120), email: z.string().max(254), subject: z.string().max(400),
    time: z.number().int(), unread: z.boolean()
})
export const MailResultSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('accounts'), ...MailRegistrySchema.shape, configured: z.array(MailProviderSchema).max(2).optional() }),
    z.strictObject({ kind: z.literal('authorize'), state, url: z.url().max(4096) }),
    z.strictObject({ kind: z.literal('list'), items: z.array(header).max(40), cursor: key.optional() }),
    z.strictObject({ kind: z.literal('read'), ...header.shape, text: z.string().max(64000), truncated: z.boolean() }),
    z.strictObject({ kind: z.literal('error'), code: z.enum(['cloud', 'oauth', 'reauthorize', 'connect', 'credential', 'conflict', 'project', 'busy', 'stale', 'unavailable']) })
])
export type MailRequest = z.infer<typeof MailRequestSchema>
export type MailResult = z.infer<typeof MailResultSchema>
export type MailHeader = z.infer<typeof header>
