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
