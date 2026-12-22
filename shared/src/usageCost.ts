import { z } from 'zod'
import { estimateNanoUsd } from './modelPricing'

/** Canonical token counters used by cost governance. */
export const TokenUsageSchema = z.strictObject({
    input: z.number().finite().nonnegative(),
    output: z.number().finite().nonnegative(),
    total: z.number().finite().nonnegative(),
    cached: z.number().finite().nonnegative().default(0),
    cacheWrite: z.number().finite().nonnegative().default(0),
    cacheWrite12h: z.number().finite().nonnegative().default(0)
}).refine(value => value.cached + value.cacheWrite <= value.input, { message: 'cached input exceeds input' })
    .refine(value => value.cacheWrite12h <= value.cacheWrite, { message: '12h cache writes exceed cache writes' })
    .refine(value => value.total === value.input + value.output, { message: 'total must equal input plus output' })
export type TokenUsage = z.infer<typeof TokenUsageSchema>

export const UsageRecordSchema = z.strictObject({
    sessionId: z.string().min(1),
    projectId: z.string().min(1),
    model: z.string().min(1),
    usage: TokenUsageSchema,
    costUsd: z.number().finite().nonnegative().nullable().optional()
})
export type UsageRecord = z.infer<typeof UsageRecordSchema>

/** Normalize provider counters; missing counters are treated as zero. */
export function normalizeTokenUsage(value: unknown): TokenUsage | null {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    const raw = value as Record<string, unknown>
    const number = (...keys: string[]) => {
        for (const key of keys) if (typeof raw[key] === 'number' && Number.isFinite(raw[key]) && raw[key] >= 0) return raw[key] as number
        return 0
    }
    const input = number('input', 'inputTokens', 'input_tokens')
    const output = number('output', 'outputTokens', 'output_tokens')
    const cached = number('cached', 'cachedInput', 'cachedInputTokens', 'cached_input_tokens', 'cacheRead')
    const cacheWrite = number('cacheWrite', 'cache_write_tokens', 'cacheWriteTokens')
    const cacheWrite12h = number('cacheWrite12h', 'cache_write_12h', 'cacheWrite12HTokens')
    const hasTotal = ['total', 'totalTokens', 'total_tokens'].some(key => typeof raw[key] === 'number')
    const totalRaw = number('total', 'totalTokens', 'total_tokens')
    const total = hasTotal ? totalRaw : input + output
    if (cached + cacheWrite > input) return null
    const parsed = TokenUsageSchema.safeParse({ input, output, total, cached, cacheWrite, cacheWrite12h })
    return parsed.success && total === input + output ? parsed.data : null
}

const units = ['', 'K', 'M', 'B'] as const
/** Decimal token display, with stable plain/K/M/B units. */
export function formatUsageTokens(value: number): string {
    if (!Number.isFinite(value) || value < 1000) return String(value)
    const unit = value >= 1e9 ? 3 : value >= 1e6 ? 2 : 1
    const scale = 1000 ** unit
    const precision = value < 10 * scale ? 100 : 10
    const rounded = Math.round(value / (scale / precision)) / precision
    if (rounded === 1000 && unit < 3) return `1${units[unit + 1]}`
    return `${rounded}${units[unit]}`
}
export const formatTokenUsage = formatUsageTokens

/** Estimated USD cost; null means model/counters are not priceable. */
export function estimateUsageCostUsd(model: string, usage: TokenUsage | unknown): number | null {
    const parsed = TokenUsageSchema.safeParse(usage)
    if (!parsed.success || parsed.data.total !== parsed.data.input + parsed.data.output) return null
    const nanoUsd = estimateNanoUsd(model, parsed.data)
    return nanoUsd === undefined ? null : nanoUsd / 1_000_000_000
}
export function estimateUsageCostNanoUsd(model: string, usage: TokenUsage | unknown): number | null {
    const usd = estimateUsageCostUsd(model, usage)
    return usd === null ? null : Math.round(usd * 1_000_000_000)
}

export type UsageAggregate = { tokens: number; costUsd: number; priced: boolean; sessions: number; projects: number }
export function aggregateUsage(records: readonly UsageRecord[]): UsageAggregate {
    const sessions = new Set<string>(), projects = new Set<string>()
    let tokens = 0, costUsd = 0, priced = true
    for (const record of records) {
        sessions.add(record.sessionId); projects.add(record.projectId); tokens += record.usage.total
        if (record.costUsd === null || record.costUsd === undefined) priced = false
        else costUsd += record.costUsd
    }
    return { tokens, costUsd, priced, sessions: sessions.size, projects: projects.size }
}
export const aggregateSessionProjectUsage = aggregateUsage
export function aggregateBySession(records: readonly UsageRecord[]): Map<string, UsageAggregate> {
    const groups = new Map<string, UsageRecord[]>()
    for (const record of records) groups.set(record.sessionId, [...(groups.get(record.sessionId) ?? []), record])
    return new Map(Array.from(groups, ([key, rows]) => [key, aggregateUsage(rows)]))
}
export function aggregateByProject(records: readonly UsageRecord[]): Map<string, UsageAggregate> {
    const groups = new Map<string, UsageRecord[]>()
    for (const record of records) groups.set(record.projectId, [...(groups.get(record.projectId) ?? []), record])
    return new Map(Array.from(groups, ([key, rows]) => [key, aggregateUsage(rows)]))
}

export const BudgetDecisionSchema = z.enum(['ok', 'soft', 'hard'])
export type BudgetDecision = z.infer<typeof BudgetDecisionSchema>
export function judgeBudget(spentUsd: number, softLimitUsd: number | null, hardLimitUsd: number | null): BudgetDecision {
    if (hardLimitUsd !== null && spentUsd >= hardLimitUsd) return 'hard'
    if (softLimitUsd !== null && spentUsd >= softLimitUsd) return 'soft'
    return 'ok'
}
export const evaluateBudget = judgeBudget
