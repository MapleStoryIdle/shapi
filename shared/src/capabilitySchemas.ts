import { z } from 'zod'
import { CredentialActionSchema, CredentialErrorCodeSchema, CredentialResponseSchema } from './credentialSchemas'
import { DatabaseWebRequestSchema, DatabaseResultSchema } from './databaseSchemas'
import { CapabilityInvocationSchema } from './capabilityRegistry'

const label = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}_.-]+$/u)
const selector = z.strictObject({ alias: label.optional(), env: label.optional() })
const target = z.strictObject({ alias: label, env: label })
export const DatabaseCallSchema = z.strictObject({
    selector, entryId: z.uuid().optional(),
    request: z.union([z.strictObject({ action: z.literal('list') }), DatabaseWebRequestSchema])
})
export const DatabaseReplySchema = z.union([
    z.strictObject({ ok: z.literal(true), targets: z.array(target.extend({
        isDefault: z.boolean(), production: z.boolean(),
        connectionId: z.uuid().optional(),
        currentProject: z.boolean().optional(),
        // Web only: pin the selected grant, never a host or credential.
        binding: z.strictObject({
            id: z.uuid(), expiresAt: z.number().int().positive().nullable(), preferred: z.boolean()
        }).optional()
    })).max(100) }),
    z.strictObject({ ok: z.literal(true), target, result: DatabaseResultSchema }),
    z.strictObject({ ok: z.literal(false), error: z.union([CredentialErrorCodeSchema, z.enum([
        'db_invalid_request', 'db_readonly_only', 'db_busy', 'db_timeout', 'db_unavailable',
        'db_query_failed', 'db_result_too_large'
    ])]) })
])
export const CapabilityRequestSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('credentials'), action: CredentialActionSchema }),
    z.strictObject({ kind: z.literal('database'), cwd: z.string().min(1).max(1024), call: DatabaseCallSchema }),
    z.strictObject({ kind: z.literal('manifest'), invocation: CapabilityInvocationSchema })
])
export const ManifestCapabilityReplySchema = z.union([
    z.strictObject({ ok: z.literal(true), result: z.unknown() }),
    z.strictObject({ ok: z.literal(false), error: z.string().min(1).max(160) })
])
export const CapabilityReplySchema = z.union([CredentialResponseSchema, DatabaseReplySchema, ManifestCapabilityReplySchema])
export type CapabilityRequest = z.infer<typeof CapabilityRequestSchema>
export type CapabilityReply = z.infer<typeof CapabilityReplySchema>
export type DatabaseCall = z.infer<typeof DatabaseCallSchema>
export type DatabaseReply = z.infer<typeof DatabaseReplySchema>
