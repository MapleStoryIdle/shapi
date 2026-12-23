import { z } from 'zod'
import {
    GrowthProjectSchema,
    GrowthTextSchema,
    MemoryContextSchema,
    MemoryPathSchema,
    MemoryLevelSchema,
    MemoryProfileSchema,
    MemoryScopeSchema
} from './memorySchemas'

/** Backends are adapters behind the Fabric, not alternate security domains. */
export const MemoryProviderKindSchema = z.enum([
    'builtin', 'sqlite_fts', 'openviking', 'qdrant', 'pgvector', 'external_mcp'
])
export type MemoryProviderKind = z.infer<typeof MemoryProviderKindSchema>

export const MemoryProviderCapabilitySchema = z.enum([
    'search', 'fetch', 'batch_fetch', 'ingest', 'revise', 'revoke', 'feedback', 'citations', 'versions'
])
export type MemoryProviderCapability = z.infer<typeof MemoryProviderCapabilitySchema>

export const MemoryProviderDescriptorSchema = z.strictObject({
    id: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9_.:-]*$/),
    kind: MemoryProviderKindSchema,
    capabilities: z.array(MemoryProviderCapabilitySchema).max(16).transform(value => value as readonly string[]),
    authoritative: z.boolean(),
    enabled: z.boolean()
})
// Adapter implementations may build capabilities dynamically or expose a
// readonly tuple; the schema above still validates the allowed values.
export type MemoryProviderDescriptor = Omit<z.infer<typeof MemoryProviderDescriptorSchema>, 'capabilities'> & {
    capabilities: readonly string[]
}

export const MemorySourceSchema = z.strictObject({
    provider: z.string().trim().min(1).max(80),
    kind: MemoryProviderKindSchema,
    type: z.enum(['manual', 'conversation', 'file', 'external_mcp', 'import', 'derived']),
    reference: z.string().trim().max(512).optional()
})
export type MemorySource = z.infer<typeof MemorySourceSchema>

// Hub injects sessionId after authenticating the Runner. It is deliberately
// part of the Fabric request envelope, not accepted from a persisted note.
export const MemoryFabricContextSchema = z.strictObject({
    path: MemoryPathSchema, root: MemoryPathSchema.optional(), uncertain: z.literal(true).optional(),
    repository: z.string().max(512).regex(/^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-zA-Z0-9._-]+){2,}$/).optional(),
    commonRoot: MemoryPathSchema.optional(), sessionId: z.string().trim().min(1).max(512).optional()
}).refine(ctx => (!ctx.uncertain || !ctx.root) && (!(ctx.repository || ctx.commonRoot) || !!ctx.root)
    && !(ctx.repository && ctx.commonRoot))

export const MemoryCitationSchema = z.strictObject({
    memoryId: z.uuid(),
    revision: z.number().int().positive(),
    provider: z.string().trim().min(1).max(80),
    reference: z.string().trim().max(512).optional(),
    span: z.strictObject({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).optional()
}).refine(value => !value.span || value.span.end >= value.span.start)
export type MemoryCitation = z.infer<typeof MemoryCitationSchema>

export const MemoryRecordSchema = z.strictObject({
    memoryId: z.uuid(),
    owner: z.string().trim().min(1).max(256),
    project: GrowthProjectSchema,
    scope: MemoryScopeSchema,
    binding: z.string().trim().max(512).optional(),
    // Context is a provenance snapshot, not an authorization input. The
    // request still uses the full refined MemoryContextSchema below.
    context: MemoryFabricContextSchema.optional(),
    sessionId: z.string().trim().max(512).optional(),
    content: GrowthTextSchema,
    summary: GrowthTextSchema.optional(),
    profile: MemoryProfileSchema.optional(),
    source: MemorySourceSchema,
    revision: z.number().int().positive(),
    status: z.enum(['pending', 'active', 'rejected', 'revoked', 'expired']),
    quality: z.strictObject({
        confidence: z.number().min(0).max(1),
        confirmations: z.number().int().nonnegative(),
        helpful: z.number().int().nonnegative(),
        harmful: z.number().int().nonnegative(),
        lastEvaluatedAt: z.number().int().positive().optional()
    }),
    citations: z.array(MemoryCitationSchema).max(8),
    createdAt: z.number().int().positive(),
    updatedAt: z.number().int().positive(),
    revokedAt: z.number().int().positive().optional()
}).refine(value => value.scope === 'session' ? !!value.sessionId : !value.sessionId || value.scope !== 'global')
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>

export const MemoryReferenceSchema = z.strictObject({
    memoryId: z.uuid(),
    revision: z.number().int().positive(),
    provider: z.string().trim().min(1).max(80)
})
export type MemoryReference = z.infer<typeof MemoryReferenceSchema>

export const MemoryFabricModeSchema = z.enum(['explicit_search', 'automatic_injection'])
export type MemoryFabricMode = z.infer<typeof MemoryFabricModeSchema>

export const MemoryFabricSearchRequestSchema = z.strictObject({
    owner: z.string().trim().min(1).max(256),
    project: GrowthProjectSchema,
    context: MemoryFabricContextSchema,
    query: z.string().trim().min(1).max(200),
    mode: MemoryFabricModeSchema,
    review: z.boolean().optional(),
    limit: z.number().int().min(1).max(8).default(5),
    providers: z.array(z.string().trim().min(1).max(80)).max(8).optional()
})
export type MemoryFabricSearchRequest = z.infer<typeof MemoryFabricSearchRequestSchema>

export const MemoryProviderHitSchema = z.strictObject({
    reference: MemoryReferenceSchema,
    score: z.number().finite().min(-1).max(1),
    lexicalScore: z.number().finite().min(-1).max(1).optional(),
    semanticScore: z.number().finite().min(-1).max(1).optional(),
    source: MemorySourceSchema,
    revision: z.number().int().positive(),
    excerpt: GrowthTextSchema.optional()
})
export type MemoryProviderHit = z.infer<typeof MemoryProviderHitSchema>

export const MemoryProviderSearchResultSchema = z.strictObject({
    provider: MemoryProviderDescriptorSchema,
    hits: z.array(MemoryProviderHitSchema).max(32),
    elapsedMs: z.number().finite().nonnegative(),
    degraded: z.boolean()
})
export type MemoryProviderSearchResult = z.infer<typeof MemoryProviderSearchResultSchema>

export const MemoryFabricTraceSchema = z.strictObject({
    stage: z.enum(['routing', 'provider', 'fusion', 'canonical_fetch', 'evidence', 'delivery']),
    provider: z.string().trim().min(1).max(80).optional(),
    candidates: z.number().int().nonnegative().optional(),
    accepted: z.number().int().nonnegative().optional(),
    elapsedMs: z.number().finite().nonnegative().optional(),
    reason: z.string().trim().min(1).max(120).optional()
})
export type MemoryFabricTrace = z.infer<typeof MemoryFabricTraceSchema>

export const MemoryFeedbackSchema = z.strictObject({
    reference: MemoryReferenceSchema,
    action: z.enum(['confirmed', 'used', 'irrelevant', 'corrected', 'revoked']),
    note: z.string().trim().max(200).optional(),
    at: z.number().int().positive()
})
export type MemoryFeedback = z.infer<typeof MemoryFeedbackSchema>

export const MemoryFabricDecisionSchema = z.strictObject({
    reference: MemoryReferenceSchema,
    relevance: z.number().min(0).max(1),
    answerability: z.number().min(0).max(1),
    confidence: z.number().min(0).max(1),
    accepted: z.boolean(),
    reasons: z.array(z.string().trim().min(1).max(80)).max(8)
})
export type MemoryFabricDecision = z.infer<typeof MemoryFabricDecisionSchema>

export const MemoryFabricSearchResponseSchema = z.strictObject({
    hits: z.array(MemoryProviderHitSchema).max(8),
    providers: z.array(MemoryProviderSearchResultSchema).max(8),
    decisions: z.array(MemoryFabricDecisionSchema).max(8),
    errors: z.array(z.strictObject({ provider: z.string().trim().min(1).max(80), reason: z.string().trim().min(1).max(120) })).max(8),
    providerStatus: z.array(z.strictObject({ provider: MemoryProviderDescriptorSchema,
        status: z.enum(['ready', 'failed', 'skipped']), elapsedMs: z.number().finite().nonnegative().optional(),
        reason: z.string().trim().min(1).max(120).optional() })).max(8),
    trace: z.array(MemoryFabricTraceSchema).max(32),
    elapsedMs: z.number().finite().nonnegative(),
    degraded: z.boolean()
})
export type MemoryFabricSearchResponse = z.infer<typeof MemoryFabricSearchResponseSchema>

