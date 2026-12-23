import { z } from 'zod'

const count = z.number().int().nonnegative()
export const TextTokenUsageSchema = z.strictObject({
    total: count, input: count.optional(), output: count.optional(),
    cached: count.optional(), cacheWrite: count.optional(), cacheWrite12h: count.optional()
})
export type TextTokenUsage = z.infer<typeof TextTokenUsageSchema>

// The effective request configuration, never the endpoint, headers or prompt.
const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/)
const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'default', 'none', 'unknown'])
export const ModelMeterSchema = z.strictObject({ model, effort })
export type ModelMeter = z.infer<typeof ModelMeterSchema>

export const GrowthCostPeriodSchema = z.enum(['day', 'week', 'month'])
export type GrowthCostPeriod = z.infer<typeof GrowthCostPeriodSchema>
const feature = z.enum(['draft', 'prefetch', 'optimize', 'habit', 'memory', 'retrieval', 'prompts', 'growth', 'brief'])
export type GrowthCostFeature = z.infer<typeof feature>
export const GrowthCostsSchema = z.strictObject({
    starts: z.array(z.iso.date()).min(1).max(12),
    end: z.iso.date(),
    injections: z.array(z.strictObject({
        start: z.iso.date(), version: count, auto: count, manual: count, messages: count, notes: count,
        duplicate: count, blocked: count, avoided: count, mcp: count, returns: count
    })).optional(),
    rows: z.array(z.strictObject({
        start: z.iso.date(), feature, model: model.nullable(), effort,
        calls: count, reported: count, detailed: count, priced: count, nanoUsd: count, tokens: count, input: count, output: count
    }))
})
export type GrowthCosts = z.infer<typeof GrowthCostsSchema>

// These are permissions to generate, never grants to run a job or connect a provider.
export const learningFeatures = ['draft', 'prefetch', 'memory', 'retrieval', 'optimize', 'prompts', 'growth'] as const
export type LearningFeature = typeof learningFeatures[number]
const dollars = z.number().min(0).max(1_000_000)
export const LearningPolicySchema = z.strictObject({
    enabled: z.boolean(),
    disabled: z.array(z.enum(learningFeatures)).max(learningFeatures.length),
    dailyCalls: count.max(1_000_000),
    dailyUsd: dollars,
    monthlyUsd: dollars,
    model: model.or(z.literal('')),
    effort: z.enum(['default', 'low', 'medium', 'high', 'xhigh'])
})
export type LearningPolicy = z.infer<typeof LearningPolicySchema>
export const LearningPolicyChangeSchema = z.strictObject({
    scope: z.enum(['personal', 'workspace']),
    revision: count,
    policy: LearningPolicySchema
}).refine(c => c.policy.disabled.every(f => (f === 'prompts' || f === 'growth') === (c.scope === 'workspace')))
export type LearningPolicyChange = z.infer<typeof LearningPolicyChangeSchema>
const policyView = z.strictObject({
    history: z.array(z.object({
        revision: count, at: count, enabled: z.boolean(), fields: z.array(LearningPolicySchema.keyof())
    })).max(10).optional(),
    revision: count, policy: LearningPolicySchema, monthNano: count, monthUnpriced: count,
    todayCalls: count, todayNano: count, todayUnpriced: count, limited: z.boolean()
})
export const LearningBoardSchema = z.strictObject({
    owner: z.boolean(), personal: policyView, workspace: policyView.optional(),
    costs: GrowthCostsSchema,
    memory: z.strictObject({
        enabled: z.boolean(), search: z.boolean(), auto: z.boolean(), night: z.boolean(), tools: z.boolean(),
        backend: z.string(), active: count, pending: count, ignored: count,
        days: z.array(z.object({ date: z.string(), added: count, approved: count, ignored: count, quotes: count })),
        last: z.object({ day: count, reviewed: count, retired: count, tested: count, searchHits: count }).optional()
    }),
    jobs: z.object({ prompts: count, growth: count, pending: count }).optional(),
    scenes: z.strictObject({ enabled: z.boolean(), cross: z.boolean(), epoch: count, active: count, pending: count, trial: count }).optional(),
    tools: z.object({ searches: count, empty: count, listed: count, alternatives: count, success: count, failed: count }).optional()
})
export type LearningBoard = z.infer<typeof LearningBoardSchema>
