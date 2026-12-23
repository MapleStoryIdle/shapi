import { z } from 'zod'
import { CapabilityTargetSchema } from './learning'

// Policy references are data, never arguments, prompts, permissions or executable code.
export const scenarioLimits = {
    version: 4, ticketMs: 600_000, maxExecutions: 2, candidates: 32, leaseMs: 15_000, windowDays: 14, trialDays: 28,
    minUnits: 3, minArms: 50, coolDays: 30, archiveDays: 90, retentionDays: 30
} as const
const label = z.string().trim().min(2).max(32).regex(/^[\p{L}\p{N} _.-]+$/u)
    .refine(v => !/(password|passwd|secret|token|credential|api[ _.-]?key|cookie|bearer|private[ _.-]?key|密码|口令|密钥|凭证|令牌|验证码|[0-9]{8}|[a-z0-9_-]{26})/i.test(v.normalize('NFKC')))
const scope = z.enum(['global', 'project', 'directory'])
const id = z.uuid()
const revision = z.int().positive()
const conditions = z.strictObject({
    system: z.enum(['git', 'folder']).optional(),
    environment: z.enum(['test', 'production']).optional()
})
const bound = z.strictObject({ machineId: z.string().min(1).max(256), path: z.string().min(1).max(512) })
export const ScenarioDefinitionSchema = z.strictObject({
    name: label, scope, when: conditions, include: z.array(label).min(2).max(6), exclude: z.array(label).max(8),
    shape: z.enum(['list', 'search', 'detail']), target: CapabilityTargetSchema.nullable(), pinned: z.boolean()
}).refine(r => new Set(r.include.map(normalizeScene)).size === r.include.length)
export type ScenarioDefinition = z.infer<typeof ScenarioDefinitionSchema>
export const ScenarioStatusSchema = z.enum(['pending', 'active', 'trial', 'paused', 'cooled', 'archived', 'rolled_back', 'rejected'])
export type ScenarioStatus = z.infer<typeof ScenarioStatusSchema>
const identity = { id, version: revision }
export const ScenarioChangeSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('settings'), epoch: z.int().nonnegative(), enabled: z.boolean(), cross: z.boolean() }),
    z.strictObject({ action: z.literal('create'), rule: ScenarioDefinitionSchema, project: bound.optional(),
        replaces: z.strictObject(identity).optional() }),
    z.strictObject({ action: z.literal('decide'), ...identity,
        decision: z.enum(['approve', 'reject', 'pause', 'resume', 'rollback', 'delete', 'trial']) })
])
export type ScenarioChange = z.infer<typeof ScenarioChangeSchema>
export const ScenarioScopeSchema = z.strictObject({
    path: z.string().min(1).max(512), root: z.string().max(512).optional(),
    commonRoot: z.string().max(512).optional(), repository: z.string().max(512).optional()
})
export const ScenarioPolicySchema = z.strictObject({
    epoch: revision, until: revision, system: z.enum(['git', 'folder']),
    rules: z.array(z.strictObject({ ...identity, rule: ScenarioDefinitionSchema,
        depth: z.int().nonnegative(), source: z.literal('manual'), arm: z.enum(['active', 'control', 'trial', 'observe']) }))
        .max(scenarioLimits.candidates)
})
export type ScenarioPolicy = z.infer<typeof ScenarioPolicySchema>
export const ScenarioExposureSchema = z.strictObject({
    ...identity, epoch: revision, arm: z.enum(['active', 'trial', 'control', 'observe']),
    applied: z.boolean(), stale: z.boolean().optional()
})
export type ScenarioExposure = z.infer<typeof ScenarioExposureSchema>
const counts = z.int().nonnegative()
export const ScenarioViewSchema = z.strictObject({
    enabled: z.boolean(), cross: z.boolean(), epoch: counts,
    items: z.array(z.strictObject({
        ...identity, rule: ScenarioDefinitionSchema, status: ScenarioStatusSchema, binding: z.string(),
        updated: counts, source: z.literal('manual'), reason: z.string(),
        seen: counts, verified: counts, failures: counts, unknown: counts, units: counts,
        trial: counts, control: counts, recommendation: z.string(),
        canResume: z.boolean(), canTrial: z.boolean(), until: counts.optional(), replaces: z.strictObject(identity).optional(),
        restricted: counts.optional()
    })).max(128)
})
export type ScenarioView = z.infer<typeof ScenarioViewSchema>

export function normalizeScene(value: string) {
    return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

export type Choice = {
    level: number; depth: number; manual: boolean
    when: Readonly<Record<string, string | undefined>>; value: string | null
}
export type Facts = Readonly<Record<string, string | undefined>>

// Conditions form a partial order: two different facts need not be comparable.
// The most local applicable exception wins, not the most popular or newest row.
export function chooseScene<T extends Choice>(choices: readonly T[], facts: Facts) {
    if (choices.length > scenarioLimits.candidates) return { reason: 'overflow' } as const
    let peers: T[] = []
    for (const c of choices) {
        if (Object.entries(c.when).some(([k, v]) => v !== undefined && facts[k] !== undefined && facts[k] !== v)) continue
        const prior = peers[0]
        const diff = prior ? c.level - prior.level || c.depth - prior.depth || Number(c.manual) - Number(prior.manual) : 1
        if (diff > 0) peers = [c]
        if (diff === 0) peers.push(c)
    }
    if (!peers.length) return { reason: 'base' } as const
    const top = peers.filter(a => !peers.some(b =>
        Object.keys(b.when).length > Object.keys(a.when).length && Object.keys(a.when).every(k => a.when[k] === b.when[k])))
    if (top.some(c => Object.keys(c.when).some(k => facts[k] === undefined))) return { reason: 'unknown' } as const
    if (top.some(c => c.value !== top[0].value)) return { reason: 'conflict' } as const
    return { reason: top[0].value === null ? 'masked' : 'selected', selected: top[0] } as const
}

export function matchScene(policy: ScenarioPolicy, text: string, shape: ScenarioDefinition['shape'], environment?: string) {
    if (policy.rules.length > scenarioLimits.candidates) return { reason: 'overflow', selected: undefined } as const
    const query = normalizeScene(text)
    const choices = policy.rules.flatMap(entry => {
        const { rule } = entry
        if (rule.shape !== shape || !rule.include.every(v => query.includes(normalizeScene(v)))
            || rule.exclude.some(v => query.includes(normalizeScene(v)))) return []
        const target = rule.target
        return [{ entry, level: rule.scope === 'global' ? 1 : rule.scope === 'project' ? 2 : 3, depth: entry.depth,
            manual: entry.source === 'manual', when: rule.when,
            value: target ? JSON.stringify([target.provider, target.action, target.revision]) : null }]
    })
    const live = choices.filter(c => c.entry.arm !== 'observe')
    return chooseScene(live.length ? live : choices, { system: policy.system, environment })
}
