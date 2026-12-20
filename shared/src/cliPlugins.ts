import { isProductionCredential } from './credentialSchemas'
import { MemorySearchLimitSchema } from './memorySchemas'
import { ApiCliRequestSchema, IndexStatusSchema } from './apiServices'
import { z } from 'zod'

export const MAX_PENDING_CLI_IMPORTS = 16

const id = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const action = z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/)
const path = z.string().min(1).max(4096).regex(/^[^\x00-\x1f]+$/)
const revision = z.number().int().positive()
const origin = z.enum(['builtin', 'external'])
const target = { pluginId: id, actionId: action }
// Validate the envelope here, not a second, narrower copy of each command's
// inputs. The receiver validates the payload (e.g. database bind parameters).
const input = z.record(z.string(), z.unknown())
const safeQuery = (value: string) => !!value.trim() && !/[\x00-\x1f=;]|bearer |password|select .* from /i.test(value)
const publicText = z.string().trim().min(1).max(160).regex(/^[\p{L}\p{N} .，、。()（）_-]+$/u)
    .refine(value => !/(?:bearer |password|sk-[\w-]{12,}|api[_-]?key |[a-zA-Z0-9_-]{40,})/i.test(value))
export const DiscoveryHintsSchema = z.strictObject({
    summary: publicText, aliases: z.array(publicText.pipe(z.string().max(40))).max(8)
})
export type DiscoveryHints = z.infer<typeof DiscoveryHintsSchema>
export const SkillSourceSchema = z.strictObject({
    name: z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,95}$/u),
    source: z.enum(['user', 'project', 'plugin']),
    flavor: z.enum(['shared', 'codex', 'claude']),
    root: path.optional()
}).refine(s => (s.source === 'project') === !!s.root)
export type SkillSource = z.infer<typeof SkillSourceSchema>
export const CliSearchFields = {
    intents: z.array(z.string().trim().max(100).refine(safeQuery)).min(1).max(3).optional(),
    limit: MemorySearchLimitSchema,
    text: z.string().min(1).max(512).optional(), pluginId: id.optional(), actionId: action.optional(),
    detail: z.literal('usage').optional()
}
// Capability discovery is intentionally narrower than memory search. A tool
// shortlist is an execution hint, not a context dump; callers may ask for at
// most three candidates.
export const CapabilitySearchFields = { ...CliSearchFields,
    limit: z.number().int().min(1).max(3).optional()
}
export const CliPluginRequestSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('search'), ...CapabilitySearchFields }).refine(q => q.text !== undefined
        ? safeQuery(q.text) && !q.pluginId && !q.actionId && !q.detail
        : !q.intents && !q.limit && !!q.pluginId && (!q.detail || !!q.actionId)),
    z.strictObject({ op: z.literal('list'), origin: origin.optional(), offset: z.number().int().nonnegative().optional() }),
    z.strictObject({ op: z.literal('mcpIndex'), servers: z.array(z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,43}$/),
        tools: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{1,47}$/)).max(96)
    })).max(24) }),
    z.strictObject({ op: z.literal('discover'), offset: z.number().int().nonnegative().optional() }),
    z.strictObject({ op: z.literal('inspect'), pluginId: id }),
    z.strictObject({ op: z.literal('import'), pluginId: id, hints: DiscoveryHintsSchema.optional() }),
    z.strictObject({ op: z.literal('refresh'), pluginId: id }),
    z.strictObject({ op: z.literal('doctor'), pluginId: id }),
    z.strictObject({ op: z.literal('info'), pluginId: id }),
    z.strictObject({ op: z.literal('help'), ...target }),
    z.strictObject({ op: z.literal('run'), ...target, revision, input })
])
export type CliPluginRequest = z.infer<typeof CliPluginRequestSchema>
export const CliInvocationSchema = z.strictObject({
    cwd: path, sessionId: z.string().min(1).max(512), request: CliPluginRequestSchema.or(ApiCliRequestSchema)
})
export type CliInvocation = z.infer<typeof CliInvocationSchema>
const selected = { pluginId: id, expectedRevision: revision }
const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
export const LogSourceSchema = z.strictObject({
    root: path, source: alias, environment: z.literal('test'),
    provider: z.enum(['docker', 'portainer']), container: alias,
    origin: z.string().max(512).refine(value => {
        try {
            const url = new URL(value)
            return value === url.origin && (url.protocol === 'https:' ||
                url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))
        } catch { return false }
    }),
    endpoint: z.number().int().positive().optional(),
    credentialId: z.uuid().optional()
}).refine(s => s.provider === 'portainer' ? !!s.endpoint && !!s.credentialId : !s.endpoint)
    .refine(s => !isProductionCredential(s.source, s.container) && !isProductionCredential(s.origin, 'test'))
export type LogSource = z.infer<typeof LogSourceSchema>
// Owner-only review surface. Never accept command lines, directories or environment from a session.
const catalogHash = z.string().regex(/^[a-f0-9]{64}$/)
export const CliCommandGrantSchema = z.strictObject({
    catalog: catalogHash, nativeDiscovery: z.literal(true).optional(), useLocalLogin: z.boolean(), nativeSource: catalogHash.optional()
})
export const CliPluginAdminSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('list') }),
    z.strictObject({ op: z.literal('sync') }),
    z.strictObject({ op: z.literal('index'), ...selected }),
    z.strictObject({ op: z.literal('setCommands'), ...selected, grant: CliCommandGrantSchema }),
    z.strictObject({ op: z.literal('setProfile'), ...selected, expectedProfileRevision: revision.optional(),
        hints: DiscoveryHintsSchema.nullable() }),
    z.strictObject({ op: z.literal('rejectImport'), ...selected, importTicket: z.uuid() }),
    z.strictObject({ op: z.literal('enable'), ...selected, importTicket: z.uuid().optional(),
        wholeCli: z.strictObject({ nativeSource: catalogHash.optional(), useLocalLogin: z.boolean() }).optional(),
        newOnly: z.literal(true).optional(), mcp: z.literal(true).optional(), skill: z.literal(true).optional(), native: z.literal(true).optional(), nativeLogin: z.literal(true).optional(), credentialId: z.uuid().optional(), followUpdates: z.boolean(), days: z.number().int().min(0).max(90) }),
    z.strictObject({ op: z.literal('bindLogs'), pluginId: z.literal('logs'), expectedRevision: revision, binding: LogSourceSchema }),
    z.strictObject({ op: z.literal('removeLogs'), pluginId: z.literal('logs'), expectedRevision: revision, source: alias, root: path }),
    z.strictObject({ op: z.literal('resume'), ...selected }),
    z.strictObject({ op: z.literal('disable'), ...selected }),
    z.strictObject({ op: z.literal('unregister'), ...selected })
])
export type CliPluginAdmin = z.infer<typeof CliPluginAdminSchema>
// Only returned through the workspace owner's Web settings channel, never the Agent index.
export const DatabaseWritePreviewSchema = z.strictObject({
    ticket: z.uuid(), sessionId: z.string().min(1).max(512), directory: path,
    alias: z.string().max(80), env: z.string().max(80), database: z.string().max(256),
    driver: z.enum(['mysql', 'postgres']), connectionId: z.uuid(),
    sql: z.string().min(1).max(8192), expires: revision
})
export type DatabaseWritePreview = z.infer<typeof DatabaseWritePreviewSchema>
export const DatabaseWriteDecisionSchema = z.strictObject({
    action: z.literal('decideDatabaseWrite'), ticket: z.uuid(), sessionId: z.string().min(1).max(512),
    directory: path, approve: z.boolean()
})
export type DatabaseWriteDecision = z.infer<typeof DatabaseWriteDecisionSchema>
export const DatabaseWriteOutcomeSchema = z.strictObject({
    status: z.enum(['rejected', 'executed', 'unavailable', 'unknown']), affectedRows: z.number().int().nonnegative().optional()
})
export type DatabaseWriteOutcome = z.infer<typeof DatabaseWriteOutcomeSchema>
export const CliCategorySchema = z.enum(['database', 'observability', 'build', 'code', 'tasks', 'knowledge', 'utility'])
// A directory entry, never a launch configuration or a tool definition.
export const ExternalMcpReferenceSchema = z.strictObject({
    serverName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,43}$/),
    source: z.enum(['codex', 'mcp.json']), transport: z.enum(['stdio', 'http', 'sse'])
})
// Only generated by the Runner for an authorized, unrestricted argv action.
const nativeHelp = z.string().max(200).regex(/^shapi plugin run [a-z][a-z0-9-]* [a-z][a-z0-9.-]* --rev [1-9][0-9]* -- --help$/).optional()
const labelFields = {
    summary: z.string().min(1).max(160), hint: DiscoveryHintsSchema.shape.summary.optional()
}
export const CapabilityHitSchema = z.discriminatedUnion('kind', [
    // Product descriptions are discoverable but cannot be passed to help/run.
    z.strictObject({ kind: z.literal('cli-profile'), pluginId: id, origin: z.literal('external'),
        summary: labelFields.summary, executable: z.literal(false), nativeHelp, authorizedActions: z.array(action).max(48), helpOnlyActions: z.array(action).max(48).optional() }),
    z.strictObject({ kind: z.literal('cli'), ...target, origin, revision, nativeHelp, version: z.string().max(64), helpOnly: z.literal(true).optional(), ...labelFields }),
    ExternalMcpReferenceSchema.extend({ kind: z.literal('mcp'), pluginId: id, ...labelFields }),
    z.strictObject({ kind: z.literal('skill'), name: SkillSourceSchema.shape.name, path,
        source: z.enum(['managed', 'user', 'project', 'plugin']), ...labelFields })
])
export type CapabilityHit = z.infer<typeof CapabilityHitSchema>
export const CliPluginSummarySchema = z.strictObject({
    indexStatus: IndexStatusSchema.optional(),
    pluginId: id, origin, revision, version: z.string().max(64).optional(),
    nativeLogin: z.boolean().optional(),
    commandAccess: CliCommandGrantSchema.extend({
        needsReview: z.boolean(), canUseLocalLogin: z.boolean(), requiresOriginal: z.boolean(),
        alternative: z.strictObject({ path, sha256: catalogHash, key: catalogHash }).optional()
    }).optional(),
    importRequest: z.strictObject({
        ticket: z.uuid(), sessionId: z.string().min(1).max(512), expires: revision,
        nativeOnly: z.literal(true).optional(), allowedCommands: z.array(action).max(16).optional()
    }).optional(),
    status: z.enum(['pending', 'candidate', 'enabled', 'disabled', 'changed', 'missing', 'conflict', 'unsupported', 'expired']),
    path: path.optional(), sha256: z.string().length(64).optional(), project: path.optional(),
    pendingWrites: z.array(DatabaseWritePreviewSchema).max(8).optional(),
    skill: SkillSourceSchema.optional(), hints: DiscoveryHintsSchema.optional(), profileRevision: revision.optional(),
    configured: z.boolean().optional(), mcp: ExternalMcpReferenceSchema.optional(),
    logSources: z.array(LogSourceSchema).max(32).optional(),
    description: z.string().max(160).optional(), category: CliCategorySchema.optional(), configPath: path.optional(),
    machine: z.boolean().optional(), expires: revision.nullable().optional(), followUpdates: z.boolean().optional(),
    credentialKind: z.enum(['token', 'login']).optional(), credentialId: z.uuid().optional(),
    actions: z.array(z.strictObject({
        id: action, title: z.string().max(80), granted: z.boolean(),
        nativePrefix: z.array(z.string().max(50)).max(5).optional()
    })).max(48)
})
export type CliPluginSummary = z.infer<typeof CliPluginSummarySchema>
const short = z.string().max(160)
export const SessionCliResultSchema = z.discriminatedUnion('pluginId', [
    z.strictObject({ pluginId: z.literal('pipeline'), source: z.literal('gitlab').optional(),
        displayed: z.boolean().optional(),
        project: z.string().max(2048).optional(), mr: z.number().int().positive().optional(),
        items: z.array(z.strictObject({
            provider: short, id: short, name: short, status: short, branch: short,
            sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(), createdAt: z.number().nullable().optional(),
            failedJobs: z.array(short).max(4).optional(), partial: z.boolean().optional(),
            failed: z.array(short).max(4), checkedAt: z.number().nullable()
        })).max(8)
    }),
    z.strictObject({ pluginId: z.literal('automation'), items: z.array(z.strictObject({
        id: z.uuid(), name: short, enabled: z.boolean(), currentSession: z.boolean(), nextAt: z.number().nullable(), lastStatus: short.nullable()
    })).max(50) }),
    z.strictObject({ pluginId: z.literal('zentao'), items: z.array(z.strictObject({
        id: z.number().int(), title: short, priority: z.number().int(), state: short, status: short, version: z.string().regex(/^[a-f0-9]{64}$/)
    })).max(20) })
])
