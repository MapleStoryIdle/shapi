import { z } from 'zod'

/** One bounded wire contract for every learning signal. */
export const LearningDomainSchema = z.enum(['habit', 'draft', 'tool', 'prompt', 'template', 'task', 'automation'])
export type UnifiedLearningDomain = z.infer<typeof LearningDomainSchema>
export const LearningSourceSchema = z.enum(['browser', 'task', 'tool', 'automation'])
export type LearningSource = z.infer<typeof LearningSourceSchema>
export const LearningEvidenceSchema = z.enum(['observed', 'reported', 'verified'])
export type LearningEvidence = z.infer<typeof LearningEvidenceSchema>
export const LearningFailureSchema = z.enum(['check', 'missing', 'denied', 'timeout', 'runtime', 'rejected'])
export type LearningFailure = z.infer<typeof LearningFailureSchema>

const LearningKeySchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/)
const LearningEventIdSchema = z.string().regex(/^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i)

export const LearningEventSchema = z.strictObject({
    id: LearningEventIdSchema, domain: LearningDomainSchema, source: LearningSourceSchema,
    slot: LearningKeySchema, choice: LearningKeySchema, positive: z.boolean(),
    evidence: LearningEvidenceSchema, failure: LearningFailureSchema.optional(), at: z.number().int().positive()
}).superRefine((event, ctx) => {
    if (event.source === 'browser' && ['tool', 'task', 'automation'].includes(event.domain)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['domain'], message: 'browser source cannot use execution domains' })
    }
    if (event.source === 'task' && event.domain !== 'task') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['domain'], message: 'task source must use task domain' })
    if (event.source === 'tool' && event.domain !== 'tool') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['domain'], message: 'tool source must use tool domain' })
    if (event.source === 'automation' && event.domain !== 'automation') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['domain'], message: 'automation source must use automation domain' })
    if (event.positive && event.failure !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['failure'], message: 'positive event cannot have a failure' })
})
export type LearningEvent = z.infer<typeof LearningEventSchema>

export const LearningRuleSchema = z.strictObject({
    domain: LearningDomainSchema, slot: LearningKeySchema, choice: LearningKeySchema, last: z.number().int().nonnegative()
})
export type LearningRule = z.infer<typeof LearningRuleSchema>
export const CapabilityTargetSchema = z.strictObject({
    provider: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    action: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
    revision: z.number().int().positive()
})
export type CapabilityTarget = z.infer<typeof CapabilityTargetSchema>
export const CapabilityPolicyStateSchema = z.strictObject({
    version: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
    cohort: z.hash('sha256'),
    target: CapabilityTargetSchema
})
export type CapabilityPolicyState = z.infer<typeof CapabilityPolicyStateSchema>
const replayCounts = z.strictObject({ hits: z.int().nonnegative(), wrong: z.int().nonnegative() })
export const CapabilityTrialSchema = z.strictObject({
    id: z.uuid(), version: z.int().positive(), target: CapabilityTargetSchema,
    projectKey: z.string().length(10), createdAt: z.int().positive(), expiresAt: z.int().positive(),
    status: z.enum(['pending', 'active', 'rejected', 'rolled_back', 'expired']),
    eligible: z.boolean(),
    train: z.int().positive(), holdout: z.int().positive(), baseline: replayCounts, trial: replayCounts
})
export type CapabilityTrial = z.infer<typeof CapabilityTrialSchema>
export const CapabilityTrialsSchema = z.array(CapabilityTrialSchema).max(32)
export const CapabilityTrialDecisionSchema = z.strictObject({
    id: z.uuid(), version: z.int().positive(), decision: z.enum(['approve', 'reject', 'rollback'])
})
export type CapabilityTrialDecision = z.infer<typeof CapabilityTrialDecisionSchema>
export const LearningPolicySchema = z.strictObject({ enabled: z.boolean(), rules: z.array(LearningRuleSchema).max(64), capability: CapabilityPolicyStateSchema.optional() })
export const LearningEventBatchSchema = z.array(LearningEventSchema).max(64)
export type LearningEventBatch = z.infer<typeof LearningEventBatchSchema>
export function parseLearningEvent(input: unknown): LearningEvent { return LearningEventSchema.parse(input) }
