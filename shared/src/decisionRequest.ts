import { z, ZodError, type ZodIssue } from 'zod'

/**
 * Structured choices shown by an agent.  IDs are opaque to the UI, but are
 * deliberately restricted so they are safe to use as DOM keys and map keys.
 */
export const DecisionIdSchema = z.string().trim().min(1).max(128)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)

export const DecisionRiskSchema = z.enum(['low', 'medium', 'high'])
export const DecisionSubmitPolicySchema = z.enum(['instant', 'review', 'explicit_confirm'])
export const DecisionStepModeSchema = z.enum(['single', 'multi', 'text', 'confirm'])
export const DecisionStatusSchema = z.enum(['pending', 'submitted', 'canceled', 'expired', 'failed'])

export const DecisionOptionSchema = z.strictObject({
    id: DecisionIdSchema,
    label: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1_000).nullable().default(null),
    recommended: z.boolean().default(false),
    disabled: z.boolean().default(false)
})
export type DecisionOption = z.infer<typeof DecisionOptionSchema>

const decisionCount = z.number().int().min(0).max(32)

export const DecisionStepSchema = z.strictObject({
    id: DecisionIdSchema,
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2_000).nullable().default(null),
    mode: DecisionStepModeSchema,
    required: z.boolean().default(true),
    options: z.array(DecisionOptionSchema).max(32).default([]),
    minSelected: decisionCount.optional(),
    maxSelected: decisionCount.optional(),
    allowOther: z.boolean().default(false),
    placeholder: z.string().trim().max(300).nullable().default(null),
    confirmLabel: z.string().trim().min(1).max(80).nullable().default(null)
}).superRefine((step, ctx) => {
    if (new Set(step.options.map(option => option.id)).size !== step.options.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Option IDs must be unique' })
    }

    const minSelected = step.minSelected ?? (step.required && (step.mode === 'single' || step.mode === 'multi') ? 1 : 0)
    const maxSelected = step.maxSelected ?? (step.mode === 'single' ? 1 : step.mode === 'multi' ? step.options.length : 0)
    if (minSelected > maxSelected) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['minSelected'], message: 'minSelected cannot exceed maxSelected' })
    }
    if (maxSelected > step.options.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxSelected'], message: 'maxSelected cannot exceed option count' })
    }

    if (step.mode === 'single' || step.mode === 'multi') {
        if (step.options.length === 0) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Choice steps need at least one option' })
        }
        if (step.mode === 'single' && maxSelected > 1) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxSelected'], message: 'Single-choice steps allow at most one option' })
        }
    } else {
        if (step.options.length > 0) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['options'], message: 'Text and confirm steps cannot have options' })
        }
        if (step.allowOther) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allowOther'], message: 'Text and confirm steps cannot allowOther' })
        }
        if ((step.minSelected ?? 0) !== 0 || (step.maxSelected ?? 0) !== 0) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['minSelected'], message: 'Text and confirm steps cannot select options' })
        }
    }
})
export type DecisionStep = z.infer<typeof DecisionStepSchema>

export const DecisionStepAnswerSchema = z.strictObject({
    selectedIds: z.array(DecisionIdSchema).max(32).default([]),
    text: z.string().max(10_000).nullable().default(null),
    /** Only confirm steps may set this to true.  `null` means untouched. */
    confirmed: z.boolean().nullable().default(null)
})
export type DecisionStepAnswer = z.infer<typeof DecisionStepAnswerSchema>

export const DecisionRequestSchema = z.strictObject({
    id: z.string().uuid(),
    version: z.number().int().positive().max(1_000).default(1),
    sessionId: z.string().trim().min(1).max(256),
    callId: z.string().trim().min(1).max(256).nullable().default(null),
    source: z.enum(['agent', 'compatibility']).default('agent'),
    title: z.string().trim().min(1).max(160),
    summary: z.string().trim().max(4_000).nullable().default(null),
    risk: DecisionRiskSchema.default('low'),
    submitPolicy: DecisionSubmitPolicySchema.default('review'),
    steps: z.array(DecisionStepSchema).min(1).max(12),
    status: DecisionStatusSchema.default('pending'),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative().nullable().default(null),
    resolvedAt: z.number().int().nonnegative().nullable().default(null),
    /** Answers are retained with resolved requests so the chat history is self-describing. */
    resolvedAnswers: z.record(z.string(), DecisionStepAnswerSchema).nullable().default(null)
}).superRefine((request, ctx) => {
    if (new Set(request.steps.map(step => step.id)).size !== request.steps.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['steps'], message: 'Step IDs must be unique' })
    }
    if (request.expiresAt !== null && request.expiresAt <= request.createdAt) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['expiresAt'], message: 'expiresAt must be after createdAt' })
    }
    if (request.status === 'pending' && request.resolvedAt !== null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['resolvedAt'], message: 'Pending decisions cannot have resolvedAt' })
    }
    if (request.status === 'pending' && request.resolvedAnswers !== null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['resolvedAnswers'], message: 'Pending decisions cannot have resolvedAnswers' })
    }
    if (request.status !== 'pending' && request.resolvedAt === null) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['resolvedAt'], message: 'Resolved decisions need resolvedAt' })
    }
})
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>

export const DecisionSubmissionSchema = z.strictObject({
    requestId: z.string().uuid(),
    version: z.number().int().positive().max(1_000),
    clientRequestId: z.string().uuid(),
    action: z.enum(['submit', 'cancel']),
    answers: z.record(z.string(), DecisionStepAnswerSchema).default({})
})
export type DecisionSubmission = z.infer<typeof DecisionSubmissionSchema>

export const DecisionListResponseSchema = z.strictObject({
    decisions: z.array(DecisionRequestSchema)
})
export type DecisionListResponse = z.infer<typeof DecisionListResponseSchema>

export const DecisionResponseSchema = z.strictObject({
    decision: DecisionRequestSchema
})
export type DecisionResponse = z.infer<typeof DecisionResponseSchema>

export const DecisionSubmitResponseSchema = z.strictObject({
    ok: z.literal(true),
    decisionId: z.string().uuid(),
    status: z.enum(['accepted', 'already_resolved']),
    acceptedAt: z.number().int().nonnegative()
})
export type DecisionSubmitResponse = z.infer<typeof DecisionSubmitResponseSchema>

function issue(path: (string | number)[], message: string): ZodIssue {
    return { code: z.ZodIssueCode.custom, path, message }
}

/**
 * Validate a user answer against the exact request that is still pending.
 * Zod can validate the wire shape, while this function enforces step IDs,
 * option IDs, cardinality, and required steps without trusting the browser.
 */
export function validateDecisionSubmission(request: DecisionRequest, input: unknown): DecisionSubmission {
    const submission = DecisionSubmissionSchema.parse(input)
    const issues: ZodIssue[] = []
    if (submission.requestId !== request.id) issues.push(issue(['requestId'], 'Decision ID does not match the pending request'))
    if (submission.version !== request.version) issues.push(issue(['version'], 'Decision version is stale'))

    const steps = new Map(request.steps.map(step => [step.id, step]))
    for (const stepId of Object.keys(submission.answers)) {
        if (!steps.has(stepId)) issues.push(issue(['answers', stepId], 'Unknown decision step'))
    }
    if (submission.action === 'cancel') {
        if (issues.length) throw new ZodError(issues)
        return submission
    }

    for (const step of request.steps) {
        const answer = submission.answers[step.id] ?? { selectedIds: [], text: null, confirmed: null }
        const selected = answer.selectedIds
        const selectedSet = new Set(selected)
        if (selectedSet.size !== selected.length) issues.push(issue(['answers', step.id, 'selectedIds'], 'Duplicate option IDs'))
        const options = new Set(step.options.map(option => option.id))
        for (const optionId of selected) {
            if (!options.has(optionId)) issues.push(issue(['answers', step.id, 'selectedIds'], 'Unknown option ID'))
        }

        const text = answer.text?.trim() ?? ''
        const answerCount = selected.length + (step.allowOther && text ? 1 : 0)
        const minSelected = step.minSelected ?? (step.required && (step.mode === 'single' || step.mode === 'multi') ? 1 : 0)
        const maxSelected = step.maxSelected ?? (step.mode === 'single' ? 1 : step.mode === 'multi' ? step.options.length : 0)
        if (answerCount < minSelected) issues.push(issue(['answers', step.id, 'selectedIds'], 'A required choice is missing'))
        if (answerCount > maxSelected) issues.push(issue(['answers', step.id, 'selectedIds'], 'Too many options selected'))
        if (step.mode === 'single' && answerCount > 1) issues.push(issue(['answers', step.id, 'selectedIds'], 'Only one option may be selected'))

        if (step.mode === 'confirm') {
            if (answer.confirmed !== true && step.required) {
                issues.push(issue(['answers', step.id, 'confirmed'], 'Confirmation is required'))
            }
            if (answer.confirmed === false && step.required) {
                issues.push(issue(['answers', step.id, 'confirmed'], 'Confirmation was declined'))
            }
            if (text) issues.push(issue(['answers', step.id, 'text'], 'Confirm steps do not accept text'))
        } else if (answer.confirmed !== null) {
            issues.push(issue(['answers', step.id, 'confirmed'], 'Only confirm steps accept confirmation'))
        }
        if ((step.mode === 'text' || step.allowOther) && step.required && !text && selected.length === 0) {
            issues.push(issue(['answers', step.id, 'text'], 'A text answer is required'))
        }
        if (step.mode !== 'text' && !step.allowOther && text) {
            issues.push(issue(['answers', step.id, 'text'], 'Text is not allowed for this step'))
        }
        if (step.mode === 'confirm' && selected.length > 0) {
            issues.push(issue(['answers', step.id, 'selectedIds'], 'Confirm steps do not accept option IDs'))
        }
    }

    if (request.risk === 'high' || request.submitPolicy === 'explicit_confirm') {
        const confirmed = request.steps.some(step => step.mode === 'confirm' && submission.answers[step.id]?.confirmed === true)
        if (!confirmed) {
            issues.push(issue(['answers'], 'An explicit confirmation is required for this decision'))
        }
    }

    if (issues.length) throw new ZodError(issues)
    return submission
}
