import { z } from 'zod'
import { ScenarioExposureSchema, ScenarioScopeSchema } from './scenarios'

// Labels only. No prompts, commands, plugin parameters, answers or paths.
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const event = { id: z.string().uuid(), at: z.number().int().positive() }
const intent = z.enum(['review', 'test', 'explain', 'implement', 'design', 'general'])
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
    sceneContext: ScenarioScopeSchema.optional(),
    offer: z.strictObject({
        id: event.id, at: event.at,
        exposure: ScenarioExposureSchema.optional(), aligned: z.literal(true).optional(),
        search: z.strictObject({
            query: digest, multiple: z.boolean(), items: z.array(discoveryTarget).max(8)
        })
    }).refine(v => !v.aligned || (!!v.exposure && v.search.multiple)).optional(),
    execution: z.strictObject({
        id: event.id, call: event.id, at: event.at, kind: z.enum(['cli', 'api']),
        provider: digest, action: digest, status: z.enum(['success', 'failed', 'executed', 'unknown'])
    }).optional()
}).refine(v => !v.offer || !v.execution)
export type ToolLearning = z.infer<typeof ToolLearningSchema>
export type RecallPreset = 'default' | 'strict' | 'review'
export type RecallTrial = {
    from: RecallPreset; candidate: RecallPreset; active: RecallPreset
    status: 'insufficient' | 'unchanged' | 'promoted' | 'rejected' | 'reverted'
    train: number; positive: number; negative: number
    baseline: { hits: number; wrong: number }; trial: { hits: number; wrong: number }
}
export const learningDay = (now: number) => Math.floor((now + 8 * 3_600_000) / 86_400_000)
export const learningMidnight = (day: number) => day * 86_400_000 - 8 * 3_600_000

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
        if (value.executed === false || value.partial || value.cancelled || value.canceled || value.aborted || value.pending || value.approval ||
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

export function requestIntent(text: string): z.infer<typeof intent> {
    const start = text.slice(0, 100)
    if (/检查|审查|排查|review|audit|inspect/i.test(start)) return 'review'
    if (/测试|验证|验收|benchmark|verify|\btest\b/i.test(start)) return 'test'
    if (/解释|为什么|分析|原因|explain|why|analy[sz]e/i.test(start)) return 'explain'
    if (/实施|接入|开发|实现|修复|implement|build|\bfix\b/i.test(start)) return 'implement'
    if (/方案|设计|规划|design|plan/i.test(start)) return 'design'
    return 'general'
}
