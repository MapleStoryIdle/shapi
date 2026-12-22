import { z } from 'zod'
import { CapabilityTargetSchema, LearningDomainSchema, type CapabilityPolicyState } from './learning'

// Labels only. No prompts, commands, plugin parameters, answers or paths.
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const event = { id: z.string().uuid(), at: z.number().int().positive(), positive: z.boolean() }
const intent = z.enum(['review', 'test', 'explain', 'implement', 'design', 'general'])
const capabilityCandidate = CapabilityTargetSchema.extend({ rank: z.int().min(0).max(7) })
export const CapabilityLearningSignalSchema = z.strictObject({
    cohort: digest,
    candidates: z.array(capabilityCandidate).min(1).max(8),
    selected: capabilityCandidate,
    appliedVersion: z.int().positive().optional()
}).refine(({ candidates, selected }) =>
    new Set(candidates.map(c => c.rank)).size === candidates.length &&
    new Set(candidates.map(c => JSON.stringify([c.provider, c.action, c.revision]))).size === candidates.length &&
    candidates.some(c => c.rank === selected.rank && c.provider === selected.provider
        && c.action === selected.action && c.revision === selected.revision))
export type CapabilityLearningSignal = z.infer<typeof CapabilityLearningSignalSchema>

export const BrowserLearningSchema = z.discriminatedUnion('domain', [
    z.strictObject({ ...event, domain: z.literal('draft'), slot: z.literal('style'),
        choice: z.enum(['likely', 'rigorous', 'explore']) }),
    z.strictObject({ ...event, domain: z.literal('prompt'), slot: intent,
        choice: z.enum(['smart', 'concise', 'requirements', 'development', 'debug', 'design', 'team']) }),
    z.strictObject({ ...event, domain: z.literal('template'), slot: z.literal('library'), choice: z.string().regex(/^[a-f0-9-]{36}:\d{1,16}$/) })
])
export const TaskOutcomeSchema = z.strictObject({
    id: z.string().min(1).max(256), at: event.at, positive: event.positive, slot: intent,
    choice: z.enum(['test', 'typecheck', 'build'])
})
export const evidenceTypes = ['observed', 'verified', 'reported'] as const
export type EvidenceType = typeof evidenceTypes[number]
export const failureTypes = ['check', 'missing', 'denied', 'timeout', 'runtime', 'rejected'] as const
export type FailureType = typeof failureTypes[number]

const count = z.int().nonnegative()
export const CapabilityObservationSummarySchema = z.strictObject({
    searches: count, empty: count, reference: count, listed: count, ambiguous: count, alternatives: count,
    success: count, failed: count, executed: count, unknown: count,
    kinds: z.strictObject({ cli: count, mcp: count, api: count, skill: count })
})
export type CapabilityObservationSummary = z.infer<typeof CapabilityObservationSummarySchema>

// Both the authenticated tool stream and Runner hash this exact search input.
export function discoveryKey(q: { text?: string; intents?: string[]; pluginId?: string; actionId?: string }) {
    return JSON.stringify([q.text?.trim(), q.intents, q.pluginId, q.actionId])
}

// Runner-only observations. Never expose an identifier that lets a model vote.
const discoveryTarget = z.strictObject({
    kind: z.enum(['cli', 'api', 'mcp', 'skill', 'platform']),
    provider: digest, action: digest.optional(), available: z.boolean()
})
export const ToolLearningSchema = z.strictObject({
    sessionId: z.string().min(1).max(256), path: z.string().min(1).max(4096),
    signal: z.strictObject({ ...event, slot: digest, choice: digest,
        source: z.literal('cli'), failure: z.enum(failureTypes).optional(),
        capability: CapabilityLearningSignalSchema.optional() }).optional(),
    offer: z.strictObject({
        id: event.id, at: event.at, slot: digest,
        candidates: z.array(z.strictObject({ target: digest, choice: digest })).max(8),
        search: z.strictObject({
            query: digest, multiple: z.boolean(), items: z.array(discoveryTarget).max(8)
        }).optional()
    }).refine(v => !!v.search || v.candidates.length > 0).optional(),
    execution: z.strictObject({
        id: event.id, call: event.id, at: event.at, kind: z.enum(['cli', 'api']),
        provider: digest, action: digest, status: z.enum(['success', 'failed', 'executed', 'unknown'])
    }).optional()
}).refine(v => v.offer ? !v.signal && !v.execution : !v.signal || !v.execution || v.signal.id === v.execution.id)
// Keep the legacy evolution API backed by the unified learning contract.
export const learningDomains = LearningDomainSchema.options
export type LearningDomain = z.infer<typeof LearningDomainSchema>
export type BrowserLearning = z.infer<typeof BrowserLearningSchema>
export type TaskOutcome = z.infer<typeof TaskOutcomeSchema>
export type ToolLearning = z.infer<typeof ToolLearningSchema>
export type Recommendation = { domain: LearningDomain; slot: string; choice: string; last: number }
export type LearningStats = {
    domain: LearningDomain; positive: number; negative: number; tested: number; passed: number
    before: number; after: number; promoted: number; rolledBack: number; retired: number; active: number
}
export type Improvement = {
    domain: LearningDomain; category: FailureType; failures: number; days: number
    proposal: 'preferAlternative' | 'suppress' | 'diagnose'
    state: 'applied' | 'blocked' | 'insufficient'
    baseline: number; trial: number; sample: number
}
export type LearningReport = {
    stats: LearningStats[]; rules: Recommendation[]
    evidence?: { verified: number; reported: number }
    improvements?: Improvement[]
}
export type RecallPreset = 'default' | 'strict' | 'review'
export type RecallTrial = {
    from: RecallPreset; candidate: RecallPreset; active: RecallPreset
    status: 'insufficient' | 'unchanged' | 'promoted' | 'rejected' | 'reverted'
    train: number; positive: number; negative: number
    baseline: { hits: number; wrong: number }; trial: { hits: number; wrong: number }
}
export type LearningPolicy = { enabled: boolean; rules: Recommendation[]; capability?: CapabilityPolicyState }

// Shanghai calendar. A rule validated yesterday lives for seven complete
// serving days; midnight, not the next scheduler tick, is the cutoff.
export const learningDay = (now: number) => Math.floor((now + 8 * 3_600_000) / 86_400_000)
export const ruleLifetime = 7
export const learningMidnight = (day: number) => day * 86_400_000 - 8 * 3_600_000
export const ruleExpiry = (last: number) => learningMidnight(last + ruleLifetime + 1)
export function liveRule(last: number, now: number) {
    return Number.isSafeInteger(last) && last < learningDay(now) && now < ruleExpiry(last)
}

type Receipt = { positive: boolean; failure?: FailureType }
const failed = new Set(['failed', 'failure', 'error', 'denied', 'rejected'])
const succeeded = new Set(['success', 'succeeded', 'completed', 'done', 'passed', 'ok'])
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// A transport acknowledgement is not a business result. Only inspect bounded
// envelope fields, never infer a success from text, arbitrary rows or stdout.
export function executionReceipt(input: unknown, source: 'cli' | 'tool' | 'terminal'): Receipt | undefined {
    if (!object(input)) return
    let success = false
    let unknown = false
    let failure: FailureType | undefined
    let visited = 0
    function inspect(value: Record<string, unknown>, depth: number) {
        if (depth > 3 || ++visited > 10) { unknown = true; return }
        const code = value.exit_code ?? value.exitCode
        const status = typeof value.status === 'string' && value.status.length <= 32
            ? value.status.trim().toLowerCase() : ''
        if (value.timed_out || value.timedOut || code === 124 || status === 'timeout') failure = 'timeout'
        else if (code === 126 || code === 127) failure = code === 126 ? 'denied' : 'missing'
        else if (value.isError || value.is_error || value.error || value.success === false || value.ok === false ||
            failed.has(status) || (Number.isInteger(code) && code !== 0)) {
            failure ??= source === 'terminal' ? 'check' : 'runtime'
        }
        if (value.cancelled || value.canceled || value.aborted || value.pending || value.approval ||
            value.approvalRequired || value.approval_required || value.running || value.truncated ||
            (value.status !== undefined && !succeeded.has(status)) ||
            (code !== undefined && !Number.isInteger(code))) unknown = true
        if (value.success === true || succeeded.has(status) || (depth > 0 && value.ok === true)) success = true
        for (const key of ['structuredContent', 'result', 'data', 'output']) {
            const nested = value[key]
            if (object(nested)) inspect(nested, depth + 1)
        }
    }
    inspect(input, 0)
    if (failure) return { positive: false, failure }
    if (unknown) return
    if (source === 'terminal') success = (input.exit_code ?? input.exitCode) === 0
    return success ? { positive: true } : undefined
}

export function requestIntent(text: string): TaskOutcome['slot'] {
    const start = text.slice(0, 100)
    if (/检查|审查|排查|review|audit|inspect/i.test(start)) return 'review'
    if (/测试|验证|验收|benchmark|verify|\btest\b/i.test(start)) return 'test'
    if (/解释|为什么|分析|原因|explain|why|analy[sz]e/i.test(start)) return 'explain'
    if (/实施|接入|开发|实现|修复|implement|build|\bfix\b/i.test(start)) return 'implement'
    if (/方案|设计|规划|design|plan/i.test(start)) return 'design'
    return 'general'
}
