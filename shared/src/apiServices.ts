import { z } from 'zod'
import { SealedCredentialSchema } from './credentialSchemas'

const name = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}_. -]+$/u)
const key = z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/)
const path = z.string().max(4096).regex(/^\/(?!\/)[^?#\\\x00-\x1f\x7f]*$/)
const baseUrl = z.string().trim().max(2048).refine(raw => {
    try {
        const url = new URL(raw)
        return !/[?#\\\s]/.test(raw) && !url.username && !url.password &&
            (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
    } catch { return false }
})
export const cnbPreset = {
    baseUrl: 'https://api.cnb.cool', docs: '/swagger.json',
    description: 'CNB 云原生构建 代码仓库 合并请求 PR Issue 流水线'
} as const
export const isCnbServiceName = (value: string) => /^cnb(?:-|$)/i.test(value.trim())
export const ApiServiceSchema = z.strictObject({
    provider: z.enum(['gitlab', 'yunxiao', 'cnb']).optional(),
    id: z.uuid(), name, description: z.string().trim().max(180), baseUrl, docs: path.optional(),
    permission: z.enum(['read', 'confirm', 'write']), enabled: z.boolean(),
    auth: z.discriminatedUnion('type', [
        z.strictObject({ type: z.literal('none') }),
        z.strictObject({ type: z.enum(['basic', 'bearer']), credentialId: z.uuid() }),
        z.strictObject({ type: z.literal('header'), credentialId: z.uuid(),
            header: key.refine(v => /^(?:x-[a-z\d-]+|private-token|api-key|apikey|authorization|token|access-token)$/i.test(v)
                && !/^x-(?:forwarded|original|rewrite|http|method|real-ip)/i.test(v)) })
    ])
}).refine(s => s.provider !== 'cnb' || (s.baseUrl.replace(/\/$/, '') === cnbPreset.baseUrl && s.auth.type === 'bearer'))
export type ApiService = z.infer<typeof ApiServiceSchema>
export const ApiRegistrySchema = z.strictObject({
    revision: z.number().int().nonnegative(), services: z.array(ApiServiceSchema).max(100)
})
export const ApiAdminSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('list') }),
    z.strictObject({ op: z.literal('save'), revision: z.number().int(), service: ApiServiceSchema }),
    z.strictObject({ op: z.literal('index'), revision: z.number().int(), id: z.uuid() }),
    z.strictObject({ op: z.literal('remove'), revision: z.number().int(), id: z.uuid() }),
    z.strictObject({ op: z.literal('decide'), ticket: z.uuid(), allow: z.boolean() })
])
export type ApiAdmin = z.infer<typeof ApiAdminSchema>
export const IndexStatusSchema = z.strictObject({
    checkedAt: z.number().int().nonnegative(), count: z.number().int().min(0).max(4096),
    added: z.array(z.string().max(64)).max(5)
})
export const ApiPanelSchema = ApiRegistrySchema.extend({
    indexes: z.record(z.uuid(), IndexStatusSchema).optional(),
    blockedInheritance: z.array(z.enum(['gitlab', 'yunxiao'])).max(2).optional(),
    pending: z.array(z.strictObject({ ticket: z.uuid(), service: name, session: z.string(), preview: z.string().max(12000),
        expires: z.number().int() })).max(16),
    error: z.enum(['stale', 'credential', 'duplicate', 'invalid', 'expired', 'document']).optional()
})
export type ApiPanel = z.infer<typeof ApiPanelSchema>
export const ApiListSchema = z.strictObject({ search: z.string().max(160).optional() })
export const ApiInfoSchema = z.strictObject({
    service: name, metadata: z.boolean().optional(), search: z.string().max(160).optional(), operation: z.string().max(1024).optional(),
    page: z.number().int().positive().optional()
})
export const ApiRequestSchema = z.strictObject({
    service: name, path, method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    query: z.record(key, z.union([z.string(), z.number(), z.boolean()])).optional(),
    body: z.unknown().optional(), ticket: z.uuid().optional()
})
export type ApiRequest = z.infer<typeof ApiRequestSchema>
// A registration can never point at a pre-existing credential, replace a service,
// or grant write access. Bind the sealed credential to this exact destination.
export const ApiRegistrationSchema = z.strictObject({
    service: name, baseUrl, docs: path.optional(), description: z.string().trim().max(180).default('')
}).refine(s => {
    if (!URL.canParse(s.baseUrl)) return false
    const url = new URL(s.baseUrl)
    if (url.protocol !== 'https:' || /^(gitlab|yunxiao)$/i.test(s.service)) return false
    if (isCnbServiceName(s.service) || url.hostname === 'api.cnb.cool') {
        return s.baseUrl === cnbPreset.baseUrl && s.docs === cnbPreset.docs
    }
    return !/\/api\/v4\/?$/i.test(s.baseUrl)
})
export type ApiRegistration = z.infer<typeof ApiRegistrationSchema>
export function registrationContext(s: ApiRegistration, revision: number) {
    return 'shapi-api-register-v1:' + JSON.stringify([revision, s.service, s.baseUrl, s.docs, s.description])
}
export const ApiCliRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ op: z.literal('api'), action: z.literal('registrationKey'), args: z.strictObject({}) }),
    z.strictObject({ op: z.literal('api'), action: z.literal('register'), args: z.strictObject({
        registration: ApiRegistrationSchema, envelope: SealedCredentialSchema
    }) }),
    z.strictObject({ op: z.literal('api'), action: z.literal('list'), args: ApiListSchema }),
    z.strictObject({ op: z.literal('api'), action: z.literal('info'), args: ApiInfoSchema }),
    z.strictObject({ op: z.literal('api'), action: z.literal('request'), args: ApiRequestSchema })
])
export type ApiCliRequest = z.infer<typeof ApiCliRequestSchema>

// Virtual entries: never persist a copy of the connection or its credentials on a Runner.
export const InheritedApiSchema = z.strictObject({
    name: z.enum(['gitlab', 'yunxiao']), baseUrl: z.string().url().max(530),
    permission: z.enum(['read', 'write']), description: z.string().max(180)
})
export type InheritedApi = z.infer<typeof InheritedApiSchema>
export const InheritedCatalogSchema = z.strictObject({ services: z.array(InheritedApiSchema).max(2) })

export function apiProvider(s: ApiService) {
    if (s.provider) return s.provider
    if (s.baseUrl.replace(/\/$/, '') === cnbPreset.baseUrl) return 'cnb'
    const header = s.auth.type === 'header' ? s.auth.header.toLowerCase() : ''
    if (header === 'x-yunxiao-token' || /^yunxiao$/i.test(s.name) || /^https:\/\/openapi-rdc\.aliyuncs\.com(?:\/|$)/i.test(s.baseUrl)) return 'yunxiao'
    if (/^gitlab$/i.test(s.name) || /\/api\/v4\/?$/i.test(s.baseUrl) && (header === 'private-token' || /gitlab/i.test(s.baseUrl))) return 'gitlab'
    return undefined
}

export function shadowsApi(services: ApiService[], provider: string) {
    return services.some(s => s.name.toLowerCase() === provider || apiProvider(s) === provider)
}
