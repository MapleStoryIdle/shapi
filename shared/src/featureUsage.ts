import { z } from 'zod'

export const FeatureUsageSourceSchema = z.enum(['cli', 'mcp', 'pipeline', 'runner', 'other'])
export type FeatureUsageSource = z.infer<typeof FeatureUsageSourceSchema>

export const FeatureUsageStatusSchema = z.enum(['success', 'failed', 'rejected', 'cancelled', 'timeout'])
export type FeatureUsageStatus = z.infer<typeof FeatureUsageStatusSchema>

const opaqueId = z.string().trim().min(1).max(512)

/** Privacy-safe event: never include invocation arguments, provider responses, or secrets. */
export const FeatureUsageEventSchema = z.strictObject({
    id: z.uuid(),
    namespace: opaqueId,
    capabilityId: opaqueId,
    source: FeatureUsageSourceSchema,
    scope: z.enum(['global', 'workspace', 'project', 'session']),
    status: FeatureUsageStatusSchema,
    failureCode: z.string().trim().regex(/^[a-z0-9_.:-]+$/).max(128).optional(),
    provider: z.string().trim().regex(/^[a-z0-9_.:-]+$/i).max(128).optional(),
    workspaceId: opaqueId.optional(),
    userId: opaqueId.optional(),
    sessionId: opaqueId.optional(),
    runnerId: opaqueId.optional(),
    durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
    inputTokens: z.number().int().nonnegative().max(10_000_000_000).optional(),
    outputTokens: z.number().int().nonnegative().max(10_000_000_000).optional(),
    costUsd: z.number().finite().nonnegative().max(1_000_000).optional(),
    idempotencyKeyHash: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
    at: z.number().int().positive()
})
export type FeatureUsageEvent = z.infer<typeof FeatureUsageEventSchema>

export const FeatureUsageSummarySchema = z.strictObject({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    byCapability: z.array(z.strictObject({
        capabilityId: opaqueId,
        source: FeatureUsageSourceSchema,
        calls: z.number().int().nonnegative(),
        successes: z.number().int().nonnegative(),
        failures: z.number().int().nonnegative(),
        rejected: z.number().int().nonnegative(),
        averageDurationMs: z.number().nonnegative().nullable(),
        inputTokens: z.number().int().nonnegative(),
        outputTokens: z.number().int().nonnegative(),
        costUsd: z.number().nonnegative()
    }))
})
export type FeatureUsageSummary = z.infer<typeof FeatureUsageSummarySchema>
