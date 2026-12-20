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
const CapabilityPolicyStateWireSchema = z.strictObject({
    version: z.number().int().positive(),
    providers: z.array(z.strictObject({
        provider: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
        policy: z.strictObject({
            eligibleAll: z.array(z.array(z.string().trim().min(1).max(48)).max(8)).max(8).optional(),
            routeAll: z.array(z.array(z.string().trim().min(1).max(48)).max(8)).max(8).optional(),
            routeExclude: z.array(z.string().trim().min(1).max(48)).max(8).optional()
        })
    })).max(32)
})
export const LearningPolicySchema = z.strictObject({ enabled: z.boolean(), rules: z.array(LearningRuleSchema).max(64), capability: CapabilityPolicyStateWireSchema.optional() })
export const LearningEventBatchSchema = z.array(LearningEventSchema).max(64)
export type LearningEventBatch = z.infer<typeof LearningEventBatchSchema>
export function parseLearningEvent(input: unknown): LearningEvent { return LearningEventSchema.parse(input) }
