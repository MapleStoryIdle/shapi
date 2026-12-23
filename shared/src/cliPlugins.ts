import { isProductionCredential } from './credentialSchemas'
import { CapabilityTargetSchema } from './learning'
import { MemorySearchLimitSchema } from './memorySchemas'
import { ApiCliRequestSchema, IndexStatusSchema } from './apiServices'
import { z } from 'zod'

export const AGENT_REQUEST_LIMIT = 10

const { provider: id, action, revision } = CapabilityTargetSchema.shape
const path = z.string().min(1).max(4096).regex(/^[^\x00-\x1f]+$/)
const origin = z.enum(['builtin', 'external'])
const target = { pluginId: id, actionId: action }
// Validate the envelope here, not a second, narrower copy of each command's
// inputs. The receiver validates the payload (e.g. database bind parameters).
const input = z.record(z.string(), z.unknown())
// Discovery takes literal search text, not a command or a credential.
// Check the envelope without rewriting the terms sent to the index.
const searchTerm = (max: number) => z.string().min(1).max(max).refine(value => !!value.trim(), 'Search terms cannot be blank.')
const publicText = z.string().trim().min(1).max(160).regex(/^[\p{L}\p{N} .，、。()（）_-]+$/u)
    .refine(value => !/(?:bearer |password|sk-[\w-]{12,}|api[_-]?key |[a-zA-Z0-9_-]{40,})/i.test(value))
export const DiscoveryHintsSchema = z.strictObject({
    summary: publicText, aliases: z.array(publicText.pipe(z.string().max(40))).max(8)
})
export type DiscoveryHints = z.infer<typeof DiscoveryHintsSchema>
// Owner-managed discovery metadata. Never part of a plugin manifest or grant.
export const CliPluginRoutingSchema = z.strictObject({
    recommended: z.boolean(),
    environment: z.enum(['any', 'production', 'test']),
    keywords: z.array(publicText.pipe(z.string().max(40))).max(32),
    replacement: id.nullable()
}).refine(r => !r.recommended || !r.replacement)
export type CliPluginRouting = z.infer<typeof CliPluginRoutingSchema>
// A managed CLI can patch discovery fields, never a registration or a grant.
// The Runner validates the merged value with the same schema as settings.
const metadataTarget = {
    pluginId: id, expectedRevision: revision.optional(),
    expectedProfileRevision: z.number().int().nonnegative().optional()
}
const nonemptyPatch = (patch: object) => Object.values(patch).some(value => value !== undefined)
const profilePatch = DiscoveryHintsSchema.partial().refine(nonemptyPatch)
const routingPatch = z.strictObject(CliPluginRoutingSchema.shape).partial().refine(nonemptyPatch)
    .refine(r => !r.recommended || !r.replacement)
export const SkillSourceSchema = z.strictObject({
    name: z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.:-]{0,95}$/u),
    source: z.enum(['user', 'project', 'plugin']),
    flavor: z.enum(['shared', 'codex', 'claude']),
    root: path.optional()
}).refine(s => (s.source === 'project') === !!s.root)
export type SkillSource = z.infer<typeof SkillSourceSchema>
export const CliSearchFields = {
    intents: z.array(searchTerm(100)).min(1).max(3).optional(),
    limit: MemorySearchLimitSchema,
    text: searchTerm(512).optional(), pluginId: id.optional(), actionId: action.optional(),
    detail: z.literal('usage').optional()
}
// Capability discovery is intentionally narrower than memory search. A tool
// shortlist is an execution hint, not a context dump; callers may ask for at
// most three candidates.
export const CapabilitySearchFields = { ...CliSearchFields,
    limit: z.number().int().min(1).max(3).optional(), diagnostics: z.literal(true).optional()
}
const selected = { pluginId: id, expectedRevision: revision }
const alias = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/)
const usageText = z.string().trim().min(2).max(160).regex(/^[^\x00-\x1f\x7f]+$/)
    .refine(value => !/(?:bearer\s|password\s*[:=]|passwd\s*[:=]|token\s*[:=]|api[_-]?key\s*[:=]|private\s+key|密钥|密码|令牌|:\/\/[^/\s]+@)/i.test(value))
function privateHttpHost(hostname: string) {
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true
    const octets = hostname.split('.').map(Number)
    return octets.length === 4 && octets.every(Number.isInteger) && octets.every((n, i) => n >= 0 && n <= 255)
        && (octets[0] === 10 || octets[0] === 192 && octets[1] === 168 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
}
// New sources are shared on this Runner. A supplied project root stays local,
// including existing bindings stored before the scope field was introduced.
const logFields = z.strictObject({
    scope: z.enum(['project', 'machine']).optional(), root: path.or(z.literal('')).default(''),
    source: alias, business: alias.optional(),
    environment: z.enum(['dev', 'test', 'qa', 'staging']).default('test'),
    // Loki/Grafana accepts the full LogQL selector/pipeline.  Do not reduce it
    // to a label-only expression: different services expose different labels
    // and some owners need line filters, parsers or formatting stages.
    query: z.string().trim().min(1).max(8192).optional(),
    datasourceUid: alias.optional(),
    origin: z.string().max(512).refine(value => {
        try {
            const url = new URL(value)
            return value === url.origin && (url.protocol === 'https:' ||
                url.protocol === 'http:' && privateHttpHost(url.hostname))
        } catch { return false }
    })
})
function defaultLogScope<T extends z.infer<typeof logFields>>(s: T): T {
    return s.scope ? s : { ...s, scope: s.root ? 'project' : 'machine' }
}
function validLogTarget(s: z.infer<typeof logFields> & { container?: string }) {
    return (s.scope === 'machine' ? s.root === '' : !!s.root)
        && !isProductionCredential(s.source, s.container ?? s.query ?? '') && !isProductionCredential(s.origin, s.environment)
}
export const LogSetupSchema = logFields.extend({
    provider: z.enum(['loki', 'grafana']), business: alias, query: logFields.shape.query.unwrap()
}).overwrite(defaultLogScope).refine(validLogTarget).refine(s => s.provider !== 'grafana' || !!s.datasourceUid)
export const LogSourceSchema = logFields.extend({
    provider: z.enum(['docker', 'portainer', 'loki', 'grafana']), container: alias.optional(),
    endpoint: z.number().int().positive().optional(),
    credentialId: z.uuid().optional()
}).refine(s => s.provider === 'portainer' ? !!s.endpoint && !!s.credentialId : !s.endpoint)
    .refine(s => s.provider === 'docker' || s.provider === 'portainer' ? !!s.container && !s.query && !s.datasourceUid
        : !!s.query && (s.provider === 'loki' || !!s.datasourceUid) && !s.container && (s.provider === 'loki' || !!s.credentialId))
    .overwrite(defaultLogScope).refine(validLogTarget)
export type LogSource = z.infer<typeof LogSourceSchema>
export const CliPluginRequestSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('search'), ...CapabilitySearchFields }).refine(q => q.text !== undefined
        ? !q.pluginId && !q.actionId && !q.detail
        : !q.intents && !q.limit && !q.diagnostics && !!q.pluginId && (!q.detail || !!q.actionId),
        'Use text with optional intents/limit, or pluginId with optional actionId and detail=usage. Do not mix them.'),
    z.strictObject({ op: z.literal('list'), origin: origin.optional(), offset: z.number().int().nonnegative().optional() }),
    z.strictObject({ op: z.literal('mcpIndex'), servers: z.array(z.strictObject({
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,43}$/),
        tools: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{1,47}$/)).max(96)
    })).max(24) }),
    z.strictObject({ op: z.literal('discover'), offset: z.number().int().nonnegative().optional() }),
    z.strictObject({ op: z.literal('inspect'), pluginId: id }),
    z.strictObject({ op: z.literal('import'), pluginId: id, hints: DiscoveryHintsSchema.optional() }),
    z.strictObject({ op: z.literal('update'), ...metadataTarget, hints: profilePatch.nullable() }),
    z.strictObject({ op: z.literal('routing'), ...metadataTarget, routing: routingPatch.nullable() })
        .refine(q => q.routing?.replacement !== q.pluginId),
    z.strictObject({ op: z.literal('review'), ...selected, expectedProfileRevision: z.number().int().nonnegative(),
        review: z.strictObject({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
            discoveryChecked: z.literal(true), regressionChecked: z.literal(true) }) }),
    z.strictObject({ op: z.literal('refresh'), pluginId: id }),
    z.strictObject({ op: z.literal('doctor'), pluginId: id }),
    z.strictObject({ op: z.literal('info'), pluginId: id }),
    z.strictObject({ op: z.literal('help'), ...target }),
    z.strictObject({ op: z.literal('run'), ...target, revision, input }),
    // Owner-confirmed Runner-local configuration. The binding is validated
    // again by the Runner before any credential or registry write.
    z.strictObject({ op: z.literal('configureLogs'), confirmation: z.literal('confirmed'),
        token: z.string().min(1).max(8192), binding: LogSetupSchema })
])
export type CliPluginRequest = z.infer<typeof CliPluginRequestSchema>
export const CliInvocationSchema = z.strictObject({
    cwd: path, sessionId: z.string().min(1).max(512), request: CliPluginRequestSchema.or(ApiCliRequestSchema)
})
export type CliInvocation = z.infer<typeof CliInvocationSchema>
const usageReferenceKey = z.string().regex(/^[a-z][a-zA-Z0-9_.-]{0,47}$/)
const usageReference = z.string().trim().min(1).max(160)
    .regex(/^[\p{L}\p{N} ._/@:-]+$/u)
    .refine(value => !/(?:bearer\s|password|passwd|secret|token|api[_-]?key|private\s+key|:\/\/)/i.test(value))
const usageSelector = z.record(usageReferenceKey, usageReference).refine(value => Object.keys(value).length <= 8)
export const CapabilityUsageRecipeSchema = z.strictObject({
    pluginId: id,
    actionId: action,
    scenario: usageText,
    root: path,
    selector: usageSelector.optional(),
    credentialId: z.uuid().optional(),
    updatedAt: z.number().int().positive()
})
export type CapabilityUsageRecipe = z.infer<typeof CapabilityUsageRecipeSchema>
export const CapabilityUsageMemoryRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('search'), sessionId: z.string().min(1).max(512), root: path,
        pluginId: id, actionId: action, scenario: usageText }),
    z.strictObject({ action: z.literal('save'), sessionId: z.string().min(1).max(512),
        recipe: CapabilityUsageRecipeSchema.omit({ updatedAt: true }) })
])
export const CapabilityUsageMemoryResponseSchema = z.strictObject({ recipes: z.array(CapabilityUsageRecipeSchema).max(8) })
export type CapabilityUsageMemoryRequest = z.infer<typeof CapabilityUsageMemoryRequestSchema>
export type CapabilityUsageMemoryResponse = z.infer<typeof CapabilityUsageMemoryResponseSchema>
// Owner-only review surface. Never accept command lines, directories or environment from a session.
const catalogHash = z.string().regex(/^[a-f0-9]{64}$/)
export const CliCommandGrantSchema = z.strictObject({
    catalog: catalogHash, nativeDiscovery: z.literal(true).optional(), useLocalLogin: z.boolean(), nativeSource: catalogHash.optional()
})
const logTarget = z.strictObject({
    root: path.or(z.literal('')), source: alias, business: alias, environment: z.enum(['dev', 'test', 'qa', 'staging'])
})
export const CliPluginAdminSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('list') }),
    z.strictObject({ op: z.literal('sync') }),
    z.strictObject({ op: z.literal('index'), ...selected }),
    z.strictObject({ op: z.literal('setCommands'), ...selected, grant: CliCommandGrantSchema }),
    z.strictObject({ op: z.literal('setProfile'), ...selected, expectedProfileRevision: revision.optional(),
        hints: DiscoveryHintsSchema.nullable() }),
    z.strictObject({ op: z.literal('setRouting'), ...selected, expectedProfileRevision: revision.optional(),
        routing: CliPluginRoutingSchema.nullable() }).refine(q => q.routing?.replacement !== q.pluginId),
    z.strictObject({ op: z.literal('enable'), ...selected,
        wholeCli: z.strictObject({ nativeSource: catalogHash.optional(), useLocalLogin: z.boolean() }).optional(),
        newOnly: z.literal(true).optional(), mcp: z.literal(true).optional(), skill: z.literal(true).optional(), native: z.literal(true).optional(), nativeLogin: z.literal(true).optional(), credentialId: z.uuid().optional(), followUpdates: z.boolean(), days: z.number().int().min(0).max(90) }),
    z.strictObject({ op: z.literal('bindLogs'), pluginId: z.literal('logs'), expectedRevision: revision,
        binding: LogSourceSchema, replace: logTarget.optional() }),
    z.strictObject({ op: z.literal('testLogs'), pluginId: z.literal('logs'), expectedRevision: revision, target: logTarget }),
    z.strictObject({ op: z.literal('removeLogs'), pluginId: z.literal('logs'), expectedRevision: revision, source: alias, root: path.or(z.literal('')),
        business: alias.optional(), environment: z.enum(['dev', 'test', 'qa', 'staging']).optional() }),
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
const labelFields = {
    summary: z.string().min(1).max(160), hint: DiscoveryHintsSchema.shape.summary.optional()
}
// Discovery can describe a public contract without authorizing its execution.
const availability = z.enum(['disabled', 'expired']).optional()
export const CapabilityDiscoverySourceSchema = z.enum(['cli', 'native-cli', 'mcp', 'skill', 'api', 'platform'])
export type CapabilityDiscoverySource = z.infer<typeof CapabilityDiscoverySourceSchema>
const discoveryReference = z.strictObject({
    id: z.string().min(1).max(160),
    source: CapabilityDiscoverySourceSchema,
    scope: z.enum(['runner', 'workspace', 'project', 'session']),
    via: z.enum(['plugin', 'native-mcp', 'skill-file', 'shapi-api', 'workspace-ui']),
    state: z.enum(['available', 'disabled', 'expired', 'reference-only', 'connection-unknown', 'owner-only'])
})
const reference = discoveryReference.optional()
export const CapabilityHitSchema = z.discriminatedUnion('kind', [
    // Product descriptions are discoverable but cannot be passed to help/run.
    z.strictObject({ kind: z.literal('cli-profile'), pluginId: id, origin: z.literal('external'),
        summary: labelFields.summary, executable: z.literal(false), actions: z.array(action).max(48), helpOnlyActions: z.array(action).max(48).optional(), availability, reference }),
    z.strictObject({ kind: z.literal('cli'), ...target, origin, revision, version: z.string().max(64), helpOnly: z.literal(true).optional(), availability, reference, ...labelFields }),
    ExternalMcpReferenceSchema.extend({ kind: z.literal('mcp'), pluginId: id, availability, reference, ...labelFields }),
    z.strictObject({ kind: z.literal('skill'), name: SkillSourceSchema.shape.name, path,
        source: z.enum(['managed', 'user', 'project', 'plugin']), reference, ...labelFields }),
    z.strictObject({ kind: z.literal('api'), name: z.string().min(1).max(80),
        provider: z.enum(['gitlab', 'yunxiao', 'cnb']).optional(), permission: z.enum(['read', 'confirm', 'write']),
        inherited: z.literal(true).optional(), availability, ...labelFields, reference: discoveryReference }),
    z.strictObject({ kind: z.literal('platform'), capabilityId: z.string().min(1).max(128), version: z.string().max(64),
        ...labelFields, reference: discoveryReference })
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
    status: z.enum(['candidate', 'enabled', 'disabled', 'changed', 'missing', 'conflict', 'unsupported', 'expired']),
    path: path.optional(), sha256: z.string().length(64).optional(), project: path.optional(),
    pendingWrites: z.array(DatabaseWritePreviewSchema).max(8).optional(),
    skill: SkillSourceSchema.optional(), hints: DiscoveryHintsSchema.optional(), profileRevision: revision.optional(),
    routing: CliPluginRoutingSchema.optional(),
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
const flowId = z.string().regex(/^\d{1,24}$/)
const flowStage = z.strictObject({ name: short, status: short, durationMs: z.number().nonnegative().nullable() })
const flowResult = z.strictObject({
    pluginId: z.literal('pipeline'), source: z.literal('yunxiao'), project: z.string().min(1).max(2048),
    checkedAt: z.number(), partial: z.boolean(), nextPage: z.number().int().positive().optional()
})
export const SessionCliResultSchema = z.union([
    flowResult.extend({ kind: z.literal('definitions'), items: z.array(z.strictObject({
        pipelineId: flowId, name: short, defaultBranches: z.array(short).max(8),
        envId: z.number().int().nonnegative().optional(), envName: short.optional(),
        singleSource: z.boolean(), branchMode: z.boolean()
    })).max(10) }),
    flowResult.extend({ kind: z.literal('runs'), pipelineId: flowId, name: short, items: z.array(z.strictObject({
        runId: flowId, status: short, branch: short.nullable(), sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
        startedAt: z.number().nullable(), durationMs: z.number().nonnegative().nullable(),
        failed: z.array(short).max(8), failedJobs: z.array(short).max(12),
        stages: z.array(flowStage.extend({ jobs: z.array(flowStage).max(12) })).max(12).optional()
    })).max(5) }),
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
        id: z.uuid(), name: short, enabled: z.boolean(), currentSession: z.boolean(), nextAt: z.number().nullable(),
        runCount: z.number().int().nonnegative().optional(), maxRuns: z.number().int().positive().nullable().optional(),
        completedBy: z.enum(['stopWhen', 'maxRuns']).nullable().optional(),
        onComplete: z.enum(['pause', 'delete']).optional(), hasStopWhen: z.boolean().optional(),
        startAt: z.number().nullable().optional(), endAt: z.number().nullable().optional(), lastStatus: short.nullable()
    })).max(50), plan: z.unknown().optional() }),
    z.strictObject({ pluginId: z.literal('zentao'), items: z.array(z.strictObject({
        id: z.number().int(), title: short, priority: z.number().int(), state: short, status: short, version: z.string().regex(/^[a-f0-9]{64}$/)
    })).max(20) })
])
