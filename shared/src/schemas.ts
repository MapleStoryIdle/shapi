import { GrowthTextSchema, MemoryPathSchema, MemoryScopeSchema } from './memorySchemas'
import { ApiRequestSchema } from './apiServices'
import { ModelMeterSchema, TextTokenUsageSchema } from './growthCosts'
import { z } from 'zod'
import { MonitorScheduleSchema } from './monitoring'

// v1 fixes the KDF and cipher in the Web client. Hub never receives the plaintext.
export const MfaEnvelopeSchema = z.strictObject({
    format: z.literal(1),
    salt: z.base64().length(24).endsWith('=='),
    iv: z.base64().length(16).regex(/^[A-Za-z0-9+/]+$/),
    ciphertext: z.base64().min(100).max(512 * 1024)
})
const mfaRevision = z.number().int().min(0).max(2147483647)
export const MfaSnapshotSchema = z.strictObject({
    workspaceId: z.string().min(1).max(128),
    revision: mfaRevision,
    // Null for a new vault or an unchanged conditional read.
    vault: MfaEnvelopeSchema.nullable()
})
export const MfaWriteSchema = MfaSnapshotSchema.extend({
    vault: MfaEnvelopeSchema,
    // Only a device which decrypted the previous revision can replace it.
    writeToken: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    nextTokenHash: z.string().regex(/^[a-f0-9]{64}$/)
}).refine(input => (input.writeToken === null) === (input.revision === 0))
export type MfaEnvelope = z.infer<typeof MfaEnvelopeSchema>
export type MfaSnapshot = z.infer<typeof MfaSnapshotSchema>
export type MfaWrite = z.infer<typeof MfaWriteSchema>

// Codex app-server reports reset expiry in epoch seconds. A missing detail
// list is not the same as a zero balance; the server may cap the list.
export const CodexResetCreditsSchema = z.object({
    availableCount: z.number().int().nonnegative(),
    credits: z.array(z.object({
        id: z.string().min(1).max(2048),
        resetType: z.string(),
        status: z.string(),
        expiresAt: z.number().int().nonnegative().max(253402300799).nullable()
    })).nullish()
})
const resetRef = z.string().regex(/^[a-f0-9]{64}$/)
export const CodexResetBankSchema = z.object({
    availableCount: z.number().int().nonnegative(),
    credits: z.array(z.object({
        ref: resetRef,
        expiresAt: z.number().int().nonnegative().max(253402300799).nullable()
    }).strict())
}).strict()
export type CodexResetBank = z.infer<typeof CodexResetBankSchema>
export const CodexResetRequestSchema = z.object({
    confirmed: z.literal(true),
    creditRef: resetRef,
    idempotencyKey: z.string().uuid()
}).strict()
export const CodexResetRpcSchema = CodexResetRequestSchema.extend({
    cwd: z.string().max(8192).nullish(),
    provider: z.string().max(256).nullish()
})
export type CodexResetRequest = z.infer<typeof CodexResetRequestSchema>
export type CodexResetRpc = z.infer<typeof CodexResetRpcSchema>
export const CodexResetOutcomeSchema = z.enum(['reset', 'nothingToReset', 'noCredit', 'alreadyRedeemed'])
export const CodexResetResultSchema = z.object({
    outcome: CodexResetOutcomeSchema.or(z.enum(['changed', 'unavailable', 'unknown', 'busy']))
})
export type CodexResetResult = z.infer<typeof CodexResetResultSchema>

export const SESSION_CLEANUP_BATCH_SIZE = 100
const SessionCleanupDaysSchema = z.union([z.literal(7), z.literal(30)])
const SessionCleanupTargetSchema = z.object({
    id: z.string().min(1).max(256),
    revision: z.string().min(1).max(160)
}).strict()
export const SessionCleanupPreviewRequestSchema = z.object({ days: SessionCleanupDaysSchema }).strict()
export const SessionCleanupPreviewSchema = z.object({
    days: SessionCleanupDaysSchema,
    protectedCount: z.number().int().nonnegative(),
    targets: z.array(SessionCleanupTargetSchema.extend({ title: z.string(), updatedAt: z.number() }))
})
export const SessionCleanupRequestSchema = SessionCleanupPreviewRequestSchema.extend({
    targets: z.array(SessionCleanupTargetSchema).min(1).max(SESSION_CLEANUP_BATCH_SIZE)
        .refine(items => new Set(items.map(item => item.id)).size === items.length)
})
export const SessionCleanupResultSchema = z.object({ deleted: z.array(z.string()) })
export type SessionCleanupPreview = z.infer<typeof SessionCleanupPreviewSchema>
export type SessionCleanupRequest = z.infer<typeof SessionCleanupRequestSchema>

export const PromptTemplateInputSchema = z.object({
    title: z.string().trim().min(1).max(120),
    content: z.string().max(16_000).refine(value => value.trim().length > 0),
    projectPath: z.string().min(1).max(4096).nullable(),
    pinned: z.boolean()
}).strict()
export const PromptTemplateSchema = PromptTemplateInputSchema.extend({
    id: z.string().min(1),
    lastUsedAt: z.number().int().nonnegative().nullable(),
    updatedAt: z.number().int().nonnegative()
})
export type PromptTemplateInput = z.infer<typeof PromptTemplateInputSchema>
export type PromptTemplate = z.infer<typeof PromptTemplateSchema>

export const PromptOptimizeModeSchema = z.enum(['smart', 'concise', 'requirements', 'development', 'debug', 'design', 'team'])
const promptOptimizeText = z.string().max(16_000).refine(text => text.trim().length > 0)
export const PromptOptimizeInputSchema = z.object({
    text: promptOptimizeText,
    mode: PromptOptimizeModeSchema,
    context: z.array(z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(1_000)
    }).strict()).max(6).optional()
}).strict()
export type PromptOptimizeMode = z.infer<typeof PromptOptimizeModeSchema>
export type PromptOptimizeInput = z.infer<typeof PromptOptimizeInputSchema>

// The model must finish its JSON before parsing. Allow transport overhead on
// each outer deadline so a slow but complete reply is not cancelled in flight.
export const PREDICTION_TIMEOUT_MS = { runner: 45_000, hub: 48_000, web: 52_000 } as const
export const PredictionDirectionSchema = z.enum(['likely', 'rigorous', 'explore'])
export const PredictionModeSchema = z.enum(['smart', 'personal', 'professional', 'creative'])
export const PredictionStyleSchema = z.enum(['brief', 'concise', 'detailed'])
const predictionCount = z.number().int().nonnegative()
export const PredictionIntentSchema = z.enum(['implement', 'review', 'test', 'design', 'explain'])
export const ClosingIntentSchema = z.enum(['commitPush', 'push', 'merge', 'mergePush', 'deploy', 'testDeploy', 'hybridDeploy'])
export type ClosingIntent = z.infer<typeof ClosingIntentSchema>
export const ClosingCountsSchema = z.partialRecord(ClosingIntentSchema, predictionCount)
export type ClosingCounts = z.infer<typeof ClosingCountsSchema>
export const ClosingPhaseSchema = z.enum(['changed', 'verified', 'committed', 'pushed', 'ciRunning', 'ciPassed', 'deployed', 'blocked'])
export type ClosingPhase = z.infer<typeof ClosingPhaseSchema>
const predictionProject = z.string().regex(/^[a-f0-9]{64}$/)
export const PredictionProfileSchema = z.strictObject({
    habit: PredictionIntentSchema.optional(),
    closing: ClosingIntentSchema.optional()
})
export type PredictionProfile = z.infer<typeof PredictionProfileSchema>
export const PredictionFeedbackSchema = z.discriminatedUnion('action', [
    z.strictObject({
        action: z.literal('sample'), project: predictionProject, machineId: z.string().min(1).max(256),
        intent: z.union([PredictionIntentSchema, ClosingIntentSchema]), edited: z.boolean(), accepted: z.boolean().optional(),
        phase: ClosingPhaseSchema.optional()
    }),
    z.strictObject({ action: z.literal('forget'), project: predictionProject.optional() })
])
export type PredictionFeedback = z.infer<typeof PredictionFeedbackSchema>
const PredictionHistorySchema = z.strictObject({
    intents: z.partialRecord(PredictionIntentSchema, predictionCount).default({}),
    closing: z.array(z.strictObject({ day: predictionCount, counts: ClosingCountsSchema })).max(7).optional(),
    switched: predictionCount.default(0),
    replaced: predictionCount.default(0),
    likely: predictionCount.default(0),
    rigorous: predictionCount.default(0),
    explore: predictionCount.default(0),
    edited: predictionCount.default(0),
    ignored: predictionCount.default(0),
    characters: predictionCount.default(0)
})
const memoryOptIn = { useMemories: z.boolean().optional() }
export const PredictionSettingsSchema = z.strictObject({
    ...memoryOptIn,
    enabled: z.boolean().default(false),
    mode: PredictionModeSchema.default('smart'),
    style: PredictionStyleSchema.default('concise'),
    prefetch: z.boolean().default(true),
    learn: z.boolean().default(false),
    nightly: z.boolean().optional(),
    projects: z.boolean().default(false),
    muted: z.array(z.string()).default([]),
    history: z.record(z.string(), PredictionHistorySchema).default({})
})
export type PredictionSettings = z.infer<typeof PredictionSettingsSchema>
const PredictionOptions = z.strictObject({
    ...memoryOptIn,
    workspaceId: z.string().min(1).max(256),
    userId: z.number().int(),
    mode: PredictionModeSchema,
    style: PredictionStyleSchema,
    preferred: PredictionDirectionSchema.optional(),
    habit: PredictionIntentSchema.optional(),
    typicalLength: z.number().int().min(1).max(500).optional()
})
export const PredictionPrefetchSchema = PredictionOptions.extend({
    enabled: z.boolean(),
    nightly: z.boolean().optional(),
    projects: z.boolean(),
    muted: z.array(z.string().max(1024)).max(1000)
})
export type PredictionPrefetch = z.infer<typeof PredictionPrefetchSchema>
export const PromptPredictionInputSchema = PredictionOptions.extend({
    // Managed paths always come from the Hub session, never from the browser.
    memoryPath: MemoryPathSchema.optional(),
    learningProject: predictionProject.optional(),
    // On-demand turns need an identity without disclosing native transcript IDs.
    opaqueTurn: z.string().min(1).max(128).optional(),
    refresh: z.literal(true).optional(),
    managed: z.strictObject({ sessionId: z.string().min(1).max(256), replyId: z.string().min(1).max(512) }).optional(),
    context: z.array(z.strictObject({
        role: z.enum(['assistant', 'user']),
        text: z.string().trim().min(1).max(1200)
    })).max(8),
    projectHint: z.string().trim().min(1).max(180).optional(),
    rememberProject: z.boolean()
}).refine(input => !input.memoryPath || (input.useMemories && !input.managed))
    .refine(input => input.context.length
    ? !input.projectHint && input.context.at(-1)?.role === 'assistant'
        && input.context.reduce((n, row) => n + row.text.length, 0) <= 8000
    : Boolean(input.projectHint))
export const PredictionActivitySchema = PredictionOptions.pick({ workspaceId: true, userId: true }).extend({
    sessionId: z.string().min(1).max(256), state: z.enum(['active', 'typing', 'away'])
})
export type PredictionActivity = z.infer<typeof PredictionActivitySchema>
const predictionSource = z.enum(['local', 'prefetch', 'demand'])
export const PredictionMetricSchema = PredictionOptions.pick({ workspaceId: true, userId: true }).extend({
    turn: z.string().regex(/^[a-f0-9-]{16,64}$/i),
    source: predictionSource, event: z.enum(['viewed', 'shown', 'sent', 'edited', 'ignored', 'cache']),
    withMemory: z.literal(true).optional(), personalized: z.boolean().optional()
})
export type PredictionMetric = z.infer<typeof PredictionMetricSchema>

export const PromptPredictionSchema = z.strictObject({
    references: z.array(z.strictObject({ scope: MemoryScopeSchema, text: GrowthTextSchema })).max(3).optional(),
    prefetched: z.literal(true).optional(),
    cached: z.literal(true).optional(),
    phase: ClosingPhaseSchema.optional(),
    learned: PredictionProfileSchema.optional(),
    suggestions: z.array(z.strictObject({
        type: PredictionDirectionSchema,
        text: z.string().trim().min(2).max(300),
        reason: z.string().trim().min(1).max(240),
        tips: z.array(z.string().trim().min(1).max(100)).max(3).default([])
    })).max(3),
    projectHint: z.string().trim().max(180).optional()
})
export type PromptPredictionInput = z.infer<typeof PromptPredictionInputSchema>
export type PromptPrediction = z.infer<typeof PromptPredictionSchema>

// Shared editable fields only. File paths, environment names and plaintext keys are Runner-local.
const textApiModel = z.string().trim().regex(/^[a-zA-Z0-9][A-Za-z0-9._:/-]{0,127}$/)
const textApiOptions = {
    models: z.partialRecord(z.enum(['optimize', 'predict', 'daily', 'summary', 'handoff', 'plan']), textApiModel).optional(),
    stream: z.boolean().default(true),
    effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional()
}
export const TextApiBaseUrlSchema = z.url({ protocol: /^https?$/ }).max(2048).refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || local) && !url.username && !url.password && !/[?#]/.test(value)
})
export const MagpieSettingsSchema = z.strictObject({
    provider: z.literal('magpie'),
    model: textApiModel.default('gpt-6.2-sol'),
    ...textApiOptions
})
export const CustomTextApiSettingsSchema = z.strictObject({
    provider: z.literal('openai-compatible'),
    protocol: z.enum(['responses', 'chat-completions']),
    baseUrl: TextApiBaseUrlSchema,
    model: textApiModel,
    ...textApiOptions
})
export const TextApiSettingsSchema = z.discriminatedUnion('provider', [MagpieSettingsSchema, CustomTextApiSettingsSchema])
export type TextApiSettings = z.infer<typeof TextApiSettingsSchema>

const textApiPublicKey = z.base64().length(88)
const textApiRevision = z.string().regex(/^[a-f0-9]{64}$/)
const sealedTextApiKey = z.strictObject({
    publicKey: textApiPublicKey,
    iv: z.base64().length(16),
    ciphertext: z.base64().min(24).max(22_000)
})
export type SealedTextApiKey = z.infer<typeof sealedTextApiKey>
export const TextApiSettingsRequestSchema = z.union([
    z.strictObject({ action: z.literal('get') }),
    z.strictObject({
        action: z.enum(['save', 'test']),
        settings: TextApiSettingsSchema,
        revision: textApiRevision,
        credential: z.union([z.literal('keep'), z.literal('none'), sealedTextApiKey])
    })
])
export type TextApiSettingsRequest = z.infer<typeof TextApiSettingsRequestSchema>
const textApiErrors = [
    'text_api_config', 'text_api_auth', 'text_api_unavailable', 'text_api_rate_limit', 'text_api_response'
] as const
export type TextApiErrorCode = typeof textApiErrors[number]
export const TextApiSettingsResultSchema = z.union([
    z.strictObject({ settings: TextApiSettingsSchema, hasKey: z.boolean(), publicKey: textApiPublicKey, revision: textApiRevision }),
    z.strictObject({ elapsedMs: z.number().int().nonnegative() }),
    z.strictObject({ code: z.enum([
        'runner_offline', 'runner_update_required', 'settings_busy', 'settings_changed', 'settings_write_failed',
        'settings_timeout', ...textApiErrors
    ]) })
])
export type TextApiSettingsResult = z.infer<typeof TextApiSettingsResultSchema>

// Generation requests may not override the Runner endpoint or credentials.
export const TextApiRequestIdSchema = z.object({ requestId: z.uuid() }).strict()
export const TextApiInputSchema = z.union([
    PromptOptimizeInputSchema.extend({ kind: z.literal('optimize') }),
    z.object({
        kind: z.enum(['daily', 'summary', 'handoff', 'plan', 'predict']),
        instructions: z.string().trim().min(1).max(4_000),
        text: z.string().trim().min(1).max(18_000),
        model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/).optional(),
        effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional()
    }).strict()
])
export const TextApiRpcRequestSchema = TextApiRequestIdSchema.extend({ input: TextApiInputSchema, preview: z.boolean().optional() })
export const TextApiPreviewSchema = z.object({ preview: z.string().max(240) }).strict()
export const TextApiPreviewEventSchema = TextApiPreviewSchema.extend(TextApiRequestIdSchema.shape)
const tokenCount = z.number().int().nonnegative()
export const PredictionFailureSchema = z.enum([
    'timeout', 'offline', 'busy', 'config', 'auth', 'rateLimit', 'response', 'unavailable'
])
export type PredictionFailure = z.infer<typeof PredictionFailureSchema>
export const LearningUsageSchema = z.strictObject({
    date: z.iso.date(), samples: tokenCount, model: z.boolean(), usage: TextTokenUsageSchema.optional()
})
export type LearningUsage = z.infer<typeof LearningUsageSchema>
export const PredictionDaySchema = z.strictObject({
    ignored: tokenCount.optional(), memoryShown: tokenCount.optional(), memoryUsed: tokenCount.optional(),
    guidedShown: tokenCount.optional(), guidedUsed: tokenCount.optional(),
    baselineShown: tokenCount.optional(), baselineUsed: tokenCount.optional(),
    date: z.iso.date(), source: predictionSource,
    viewed: tokenCount.default(0), shown: tokenCount.default(0), sent: tokenCount.default(0), edited: tokenCount.default(0),
    cache: tokenCount.default(0), calls: tokenCount.default(0), empty: tokenCount.default(0), failed: tokenCount.default(0),
    cancelled: tokenCount.default(0), reported: tokenCount.default(0), detailed: tokenCount.default(0),
    tokens: tokenCount.default(0), input: tokenCount.default(0), output: tokenCount.default(0),
    nanoUsd: tokenCount.optional(), priced: tokenCount.optional(),
    smallRequests: tokenCount.default(0), smallInput: tokenCount.default(0)
})
export type PredictionDay = z.infer<typeof PredictionDaySchema>
export const PredictionUsageSchema = z.strictObject({
    profiles: z.array(z.strictObject({ id: predictionProject, profile: PredictionProfileSchema })).max(50).optional(),
    days: z.array(PredictionDaySchema).max(42).optional(),
    nightly: z.array(LearningUsageSchema).max(7).optional(),
    attempts: tokenCount, prefetch: tokenCount, success: tokenCount, empty: tokenCount,
    failed: tokenCount, cancelled: tokenCount, reported: tokenCount, detailed: tokenCount,
    tokens: tokenCount, input: tokenCount, output: tokenCount,
    nanoUsd: tokenCount.optional(), priced: tokenCount.optional(),
    lastFailure: z.strictObject({ reason: PredictionFailureSchema, at: tokenCount }).optional()
})
export type PredictionUsage = z.infer<typeof PredictionUsageSchema>
export const TextApiResultSchema = z.union([
    z.object({ text: promptOptimizeText, meter: ModelMeterSchema.optional(), usage: TextTokenUsageSchema.optional() }).strict(),
    z.object({ code: z.enum([
        'learning_paused', 'invalid_prompt', 'optimizer_busy', 'optimizer_cancelled', 'optimizer_timeout', 'optimizer_failed',
        ...textApiErrors
    ]), meter: ModelMeterSchema.optional(), usage: TextTokenUsageSchema.optional() }).strict()
])
export type TextApiInput = z.infer<typeof TextApiInputSchema>
export type TextApiResult = z.infer<typeof TextApiResultSchema>

export const PipelineProviderSchema = z.enum(['gitlab', 'yunxiao'])
// Trigger, project and CLI contracts remain limited to GitLab / Flow.
export const PipelineCardProviderSchema = z.enum([...PipelineProviderSchema.options, 'github', 'cnb'])
export type PipelineCardProvider = z.infer<typeof PipelineCardProviderSchema>
// An account reference is public metadata. Authentication stays inside the approved Runner plugin.
export const PipelineGithubAccountSchema = z.strictObject({
    id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    login: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/)
})
export type PipelineGithubAccount = z.infer<typeof PipelineGithubAccountSchema>
export const PipelineConnectionInputSchema = z.object({
    githubAccount: PipelineGithubAccountSchema.optional(),
    // Additional slots are strictly read-only and never inherit API or trigger grants.
    slot: z.uuid().optional(),
    name: z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    gitHost: z.string().trim().toLowerCase().max(255).regex(/^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?$/).optional(),
    scope: z.string().trim().min(1).max(1024).regex(/^[^\\\s/?#*\x00-\x1f]+(?:\/[^\\\s/?#*\x00-\x1f]+)*(?:\/\*)?$/)
        .refine(value => value.includes('/') && !value.split('/').some(part => part === '.' || part === '..')).optional(),
    cardEnabled: z.boolean().optional(),
    baseUrl: z.url({ protocol: /^https?$/ }).max(512),
    organizationId: z.string().trim().regex(/^[\w-]{1,128}$/).optional(),
    runnerId: z.string().min(1).max(256).optional(),
    token: z.string().trim().regex(/^[\x21-\x7e]{1,4096}$/).optional()
}).strict()
export const PipelineConnectionSchema = PipelineConnectionInputSchema.omit({ token: true }).extend({
    provider: PipelineCardProviderSchema,
    writeTokenConfigured: z.boolean().optional()
})
export const PipelineBranchSchema = z.string().min(1).max(512).refine(value =>
    !value.startsWith('-') && !/[\s\x00-\x1f\x7f~^:?*\[\\]/.test(value) &&
    !value.includes('..') && !value.includes('@{') && !value.endsWith('.') &&
    value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')))
export const PipelineChoiceSchema = z.object({
    repo: z.string(), branch: PipelineBranchSchema,
    provider: PipelineCardProviderSchema.optional(), pipelineId: z.string().regex(/^\d{1,24}$/).optional()
})
export type PipelineChoice = z.infer<typeof PipelineChoiceSchema>
const pipelineBranch = PipelineBranchSchema
const pipelineSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const mrProject = z.string().max(2048).regex(/^(?:[1-9]\d*|[\w-][\w.-]*(?:\/[\w-][\w.-]*)+)$/)
export const SessionPipelineQuerySchema = z.strictObject({
    display: z.boolean().optional(),
    mr: z.union([z.number(), z.string().regex(/^!?[1-9]\d{0,15}$/).transform(s => Number(s.replace(/^!/, '')))])
        .pipe(z.number().int().positive()).optional(),
    branch: PipelineBranchSchema.optional(),
    sha: z.string().toLowerCase().regex(/^(?:[a-f0-9]{7,40}|[a-f0-9]{64})$/).optional(),
    project: mrProject.optional()
}).refine(q => q.mr ? !q.branch && !q.sha : !!(q.branch || q.sha))
export type SessionPipelineQuery = z.infer<typeof SessionPipelineQuerySchema>
const flowId = z.string().regex(/^[1-9]\d{0,23}$/)
export const YunxiaoPipelineQuerySchema = z.strictObject({
    provider: z.literal('yunxiao'),
    project: mrProject.optional(),
    pipelineName: z.string().trim().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    pipelineId: flowId.optional(),
    runId: flowId.optional(),
    branch: PipelineBranchSchema.optional(),
    sha: z.string().toLowerCase().regex(/^(?:[a-f0-9]{7,40}|[a-f0-9]{64})$/).optional(),
    status: z.enum(['running', 'success', 'failed', 'waiting', 'canceled']).optional(),
    page: z.number().int().min(1).max(1000).optional(),
    display: z.literal(false).optional()
}).refine(q => {
    if (!q.pipelineId) return !q.runId && !q.sha
    if (q.pipelineName) return false
    if (q.runId) return !q.page && !q.status && !q.branch && !q.sha
    return q.status !== 'waiting' && q.status !== 'canceled'
})
export type YunxiaoPipelineQuery = z.infer<typeof YunxiaoPipelineQuerySchema>
const automationOperation = z.enum(['pause', 'resume', 'run', 'create', 'delete'])
const automationPlanRequest = z.union([
    z.strictObject({ operation: z.literal('plan'), config: z.unknown() }),
    z.strictObject({ operation: z.literal('create'), config: z.unknown(), planId: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.literal('confirmed') })
])
const pipelineTrigger = z.strictObject({
    branch: PipelineBranchSchema, project: mrProject.optional(), provider: PipelineProviderSchema.default('gitlab'),
    pipelineId: z.string().regex(/^\d{1,24}$/).optional()
}).refine(t => (t.provider === 'yunxiao') === !!t.pipelineId)
const cliSession = {
    sessionId: z.string().min(1).max(512), directory: z.string().min(1).max(4096).regex(/^[^\x00-\x1f]+$/)
}
export const SessionCliRequestSchema = z.discriminatedUnion('pluginId', [
    z.strictObject({ ...cliSession, pluginId: z.literal('api'), request: ApiRequestSchema.optional() }),
    z.strictObject({ ...cliSession, pluginId: z.literal('pipeline'),
        query: z.union([SessionPipelineQuerySchema.safeExtend({ provider: z.literal('gitlab').optional() }),
            YunxiaoPipelineQuerySchema]).optional(), trigger: pipelineTrigger.optional()
    }).refine(r => !r.query || !r.trigger),
    z.strictObject({ ...cliSession, pluginId: z.literal('automation'),
        automation: z.union([
            z.strictObject({ id: z.uuid(), operation: automationOperation.exclude(['create', 'delete']) }),
            z.strictObject({ id: z.uuid(), operation: z.literal('delete'), confirmation: z.literal('confirmed') }),
            automationPlanRequest
        ]).optional() }),
    z.strictObject({ ...cliSession, pluginId: z.literal('zentao'), bugId: z.number().int().positive().safe().optional(),
        mutation: z.lazy(() => zenMutation).optional() }).refine(r => !r.bugId || !r.mutation),
])
export const SessionCliExecutionFailureSchema = z.strictObject({
    code: z.enum(['PIPELINE_NOT_CONFIGURED', 'PIPELINE_REF_UNAVAILABLE', 'PIPELINE_SOURCE_MISMATCH',
        'PIPELINE_ACCESS_DENIED', 'PIPELINE_REJECTED', 'PIPELINE_UNAVAILABLE', 'REPOSITORY_NOT_LINKED',
        'REPOSITORY_REQUIRED', 'RUNNER_UNAVAILABLE', 'AUTOMATION_UNAVAILABLE', 'AUTOMATION_BUSY', 'AUTOMATION_PLAN_MISMATCH',
        'AUTOMATION_INVALID_CONFIG', 'AUTOMATION_INVALID_SCHEDULE', 'AUTOMATION_INVALID_SOURCE', 'AUTOMATION_LIMIT',
        'ACTION_OUTCOME_UNKNOWN', 'SESSION_UNAVAILABLE', 'ZENTAO_CONFLICT', 'ZENTAO_UNAVAILABLE', 'ZENTAO_UNSUPPORTED']),
    projects: z.array(mrProject).max(64).optional()
})
export const PipelineQueryFailureSchema = z.strictObject({
    code: z.enum(['GITLAB_NOT_CONFIGURED', 'GITLAB_ACCESS_DENIED', 'GITLAB_NOT_FOUND', 'GITLAB_UNAVAILABLE',
        'YUNXIAO_NOT_CONFIGURED', 'YUNXIAO_ACCESS_DENIED', 'YUNXIAO_NOT_FOUND', 'YUNXIAO_UNAVAILABLE',
        'PIPELINE_SOURCE_MISMATCH', 'SESSION_UNAVAILABLE',
        'REPOSITORY_NOT_LINKED', 'REPOSITORY_REQUIRED', 'RUNNER_UNAVAILABLE']),
    projects: z.array(z.string().max(2048)).max(64).optional()
})
export const PipelineGitTargetSchema = z.object({
    cwd: z.string().min(1).max(4096),
    host: z.string().min(1).max(512),
    project: z.string().min(3).max(2048),
    remote: z.string().min(1).max(256).regex(/^[\w][\w./-]*$/),
    branch: pipelineBranch,
    localBranch: pipelineBranch
})
export const GitPushReceiptSchema = z.object({
    host: z.string().min(1).max(512),
    project: z.string().min(3).max(2048),
    branch: z.string().min(1).max(512),
    sha: pipelineSha
})
export const PIPELINE_RECENT_WINDOW_MS = 10 * 60_000
// Relative checkout names only. Never accept paths or credential-bearing remote URLs from a PM.
const projectDir = z.string().min(1).max(255).refine(s => s === '.' ||
    (!s.startsWith('.') && s === s.trim() && !/[\\\/:\x00-\x1f]/.test(s)))
export const ProjectRepositorySchema = z.strictObject({
    dir: projectDir, branch: PipelineBranchSchema.optional(),
    origin: PipelineGitTargetSchema.pick({ host: true, project: true }).optional()
})
export type ProjectRepository = z.infer<typeof ProjectRepositorySchema>
const projectRepositories = z.array(ProjectRepositorySchema).max(33)
const pipelineRef = z.object({ git: GitPushReceiptSchema, pushedAt: z.number().int().positive() })
export const PipelineGitProbeSchema = z.object({
    cwd: z.string().min(1).max(4096),
    target: PipelineGitTargetSchema.optional(),
    branchSearch: z.string().max(512).optional(),
    verifyBranch: pipelineBranch.optional(),
    recent: z.literal(true).optional(),
    inventory: z.literal(true).optional()
}).strict().refine(input => input.inventory ? !input.target && !input.recent && input.branchSearch === undefined && !input.verifyBranch
    : !input.target ? input.branchSearch === undefined && !input.verifyBranch
    : !input.recent && !(input.branchSearch !== undefined && input.verifyBranch))
export const PipelineGitProbeResultSchema = z.object({
    repositories: projectRepositories.optional(),
    recentRefs: z.array(pipelineRef).max(10).optional(),
    targets: z.array(PipelineGitTargetSchema).max(64),
    branches: z.array(pipelineBranch).max(100).optional(),
    hasMore: z.boolean().optional(),
    remoteSha: pipelineSha.nullable().optional()
})
const githubActionId = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,24}$/)]).transform(String)
export const GithubActionStateSchema = z.object({ status: z.string(), conclusion: z.string().nullish() })
export const GithubActionRunSchema = GithubActionStateSchema.extend({
    id: githubActionId, workflow_id: githubActionId, display_title: z.string().nullish(), name: z.string().nullish(), event: z.string(), head_sha: GitPushReceiptSchema.shape.sha,
    head_branch: z.string().nullable(), repository: z.object({ full_name: z.string() }),
    html_url: z.string().nullish(), created_at: z.string(), run_started_at: z.string().nullish(), updated_at: z.string().nullish()
})
const githubStep = GithubActionStateSchema.extend({
    name: z.string(), started_at: z.string().nullish(), completed_at: z.string().nullish()
})
export const GithubActionJobSchema = githubStep.extend({
    id: githubActionId.optional(), steps: z.array(githubStep).nullish()
})
export const GithubRunLinkSchema = z.strictObject({
    project: z.string().regex(/^[\w-]{1,100}\/[\w.-]{1,100}$/).refine(p => !['.', '..'].includes(p.split('/')[1])),
    runId: z.string().regex(/^[1-9]\d{0,23}$/)
})
export type GithubRunLink = z.infer<typeof GithubRunLinkSchema>
export function parseGithubRunLink(input: string, project?: string): GithubRunLink | undefined {
    const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/?(?:[?#][^\s]*)?$/.exec(input.trim())
    if (match && project && match[1].toLowerCase() !== project.toLowerCase()) return
    return GithubRunLinkSchema.safeParse(match ? { project: match[1], runId: match[2] } : { project, runId: input.trim() }).data
}
export const GithubCliReadSchema = z.strictObject({
    provider: z.literal('github'),
    origin: z.literal('https://api.github.com'),
    githubAccount: z.union([z.literal('current'), PipelineGithubAccountSchema]),
    path: z.string().min(1).max(512),
    query: z.string().max(4096)
})
export type GithubCliRead = z.infer<typeof GithubCliReadSchema>
const PipelineTokenReadSchema = z.object({
    inherited: ApiRequestSchema.optional(),
    provider: PipelineCardProviderSchema,
    origin: z.string().max(512),
    path: z.string().min(1).max(8192),
    query: z.string().max(4096),
    token: z.string().regex(/^[\x21-\x7e]{1,4096}$/),
    trigger: z.object({
        branch: pipelineBranch,
        /** The exact code source key returned by Flow, not a destination URL. */
        source: z.string().min(1).max(2048).optional(),
        branchMode: z.boolean().optional()
    }).strict().optional()
}).strict()
export const PipelineReadRequestSchema = z.union([PipelineTokenReadSchema, GithubCliReadSchema])
export const PipelineReadResponseSchema = z.object({ status: z.number().int().min(0).max(599), body: z.unknown().optional() })
export type PipelineReadRequest = z.infer<typeof PipelineTokenReadSchema> |
    (GithubCliRead & { token?: never; trigger?: never; inherited?: never })
export type PipelineReadResponse = z.infer<typeof PipelineReadResponseSchema>
export const AgentPipelinePushSchema = z.object({
    launchId: z.string().uuid().optional(),
    sid: z.string().min(1).max(256),
    refs: z.array(pipelineRef).max(10),
    github: GithubRunLinkSchema.extend({ startedAt: z.number().int().positive() }).optional()
}).strict().refine(v => v.github ? !v.refs.length : v.refs.length > 0)
export type AgentPipelinePush = z.infer<typeof AgentPipelinePushSchema>
export const PipelineStatusSchema = z.enum(['queued', 'running', 'waiting', 'success', 'failed', 'canceled', 'skipped', 'unknown'])
export const SessionCliExecutionSchema = z.discriminatedUnion('pluginId', [
    z.strictObject({ pluginId: z.literal('pipeline'), executed: z.literal(true), provider: PipelineProviderSchema,
        project: mrProject, branch: PipelineBranchSchema, sha: pipelineSha, runId: z.string().min(1).max(128), status: PipelineStatusSchema }),
    z.strictObject({ pluginId: z.literal('zentao'), executed: z.literal(true), id: z.number().int().positive(),
        status: z.string().max(40), version: z.string().regex(/^[a-f0-9]{64}$/) }),
    z.strictObject({ pluginId: z.literal('automation'), executed: z.literal(true), id: z.uuid(),
        operation: automationOperation, enabled: z.boolean(), nextAt: z.number().nullable() })
])
const PipelineStepSchema = z.object({
    failedJobId: z.string().regex(/^\d{1,24}$/).optional(),
    name: z.string(),
    status: PipelineStatusSchema,
    startedAt: z.number().optional(),
    durationMs: z.number().nonnegative().optional()
})
export type PipelineStep = z.infer<typeof PipelineStepSchema>
export const PipelineRunSchema = z.object({
    provider: PipelineCardProviderSchema,
    sha: pipelineSha.optional(),
    connectionId: z.string(),
    id: z.string(),
    pipelineId: z.string().optional(),
    name: z.string(),
    status: PipelineStatusSchema,
    url: z.string().nullable(),
    startedAt: z.number().nullable(),
    finishedAt: z.number().optional(),
    durationMs: z.number().nullable(),
    stages: z.array(PipelineStepSchema.extend({ jobs: z.array(PipelineStepSchema).optional() }))
})
export const PipelinePushSchema = z.object({
    id: z.string(),
    // A displayed Flow run can identify its repository and branch without a commit.
    git: GitPushReceiptSchema.extend({ sha: pipelineSha.or(z.literal('')) }),
    pushedAt: z.number(),
    pushStartedAt: z.number(),
    checkedAt: z.number().nullable(),
    discovering: z.boolean(),
    blockedProviders: z.array(PipelineCardProviderSchema),
    runs: z.array(PipelineRunSchema),
    // Only automatic display entries are replaceable by later lookups.
    queryStartedAt: z.number().optional(),
    origin: z.enum(['manual', 'scan', 'display']).optional()
}).refine(push => !!push.git.sha || (push.origin === 'display' && push.runs.length === 1 && push.runs[0].provider === 'yunxiao'))
export type PipelineProvider = z.infer<typeof PipelineProviderSchema>
export type PipelineConnection = z.infer<typeof PipelineConnectionSchema>
export type PipelineConnectionInput = z.infer<typeof PipelineConnectionInputSchema>
export type GitPushReceipt = z.infer<typeof GitPushReceiptSchema>
export type PipelineStatus = z.infer<typeof PipelineStatusSchema>
export type PipelineRun = z.infer<typeof PipelineRunSchema>
export type PipelinePush = z.infer<typeof PipelinePushSchema>
export type PipelineGitTarget = z.infer<typeof PipelineGitTargetSchema>
export type PipelineGitProbe = z.infer<typeof PipelineGitProbeSchema>
export type PipelineGitProbeResult = z.infer<typeof PipelineGitProbeResultSchema>
export type PipelineOverview = {
    providers: { provider: PipelineCardProvider; triggerEnabled: boolean; pipelines: { id: string; name: string; canTrigger: boolean }[] }[]
    runs: PipelineRun[]
    partial: boolean
}

export function pipelineIsFinal(status: PipelineStatus): boolean {
    return status === 'success' || status === 'failed' || status === 'canceled' || status === 'skipped'
}
import { CodexTokenUsageSchema } from './codexUsage'
import { AgentFlavorSchema, CODEX_COLLABORATION_MODES, PERMISSION_MODES } from './modes'
import { NativeCodexSessionControlsSchema } from './codexSessionControl'

export const PermissionModeSchema = z.enum(PERMISSION_MODES)
export const CodexCollaborationModeSchema = z.enum(CODEX_COLLABORATION_MODES)

export const CodexManagedSessionTargetResponseSchema = z.object({
    success: z.literal(true),
    sessionId: z.string().nullable()
})
export type CodexManagedSessionTargetResponse = z.infer<typeof CodexManagedSessionTargetResponseSchema>
export const SessionEndReasonSchema = z.enum(['completed', 'terminated', 'error', 'handoff'])
/** Browser-only handoff after a queued message has been cancelled for editing. */
export const QueuedMessageEditSchema = z.object({
    id: z.string(),
    text: z.string(),
    pendingSchedule: z.union([
        z.object({ type: z.literal('absolute'), ms: z.number().finite() }),
        z.object({ type: z.literal('preset'), preset: z.enum(['+5m', '+30m', '+1h', '+4h']) })
    ]).nullable()
})
export type SessionEndReason = z.infer<typeof SessionEndReasonSchema>

const MetadataSummarySchema = z.object({
    text: z.string(),
    updatedAt: z.number()
})

const SessionCapabilitiesSchema = z.object({
    terminal: z.boolean().optional()
})

const worktreePath = z.string().min(1).max(4096).refine(value => !value.includes('\0'))
const worktreeCwd = z.string().trim().pipe(worktreePath)
const worktreeBranch = z.string().trim().min(1).max(128).regex(/^[^-\s\x00-\x1f][^\s\x00-\x1f]*$/)
const worktreeHead = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const worktreeTarget = {
    cwd: worktreeCwd,
    path: worktreePath,
    branch: z.string().min(1).max(1024).nullable(),
    head: worktreeHead
}
const worktreeReview = z.string().regex(/^[a-f0-9]{64}$/)
export const GitWorktreeRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('list'), cwd: worktreeCwd }),
    z.strictObject({ action: z.literal('create'), cwd: worktreeCwd, branch: worktreeBranch }),
    z.strictObject({ action: z.literal('remove'), ...worktreeTarget }),
    z.strictObject({ action: z.literal('prune'), ...worktreeTarget }),
    z.strictObject({ action: z.literal('forceRemove'), ...worktreeTarget, review: worktreeReview }),
    z.strictObject({
        action: z.literal('saveBranch'), cwd: worktreeCwd, path: worktreePath, head: worktreeHead,
        branch: worktreeBranch, attach: z.boolean()
    })
])
export type GitWorktreeRequest = z.infer<typeof GitWorktreeRequestSchema>

// Only the Hub can supply the set of live directories, never the browser.
export const GitWorktreeRpcRequestSchema = z.object({
    request: GitWorktreeRequestSchema,
    activeDirectories: z.array(worktreePath)
}).strict()
export type GitWorktreeRpcRequest = z.infer<typeof GitWorktreeRpcRequestSchema>

const GitWorktreeSchema = z.object({
    path: worktreePath,
    branch: z.string().nullable(),
    head: z.string().nullable(),
    primary: z.boolean(),
    current: z.boolean(),
    locked: z.boolean(),
    bare: z.boolean(),
    prunable: z.boolean(),
    inUse: z.boolean(),
    status: z.enum(['clean', 'modified', 'ignored', 'unavailable']),
    nested: z.boolean().optional(),
    missing: z.boolean().optional(),
    // Absent: not checked. Null: no local branch retains this detached commit.
    retainedBy: z.string().nullable().optional(),
    changes: z.strictObject({
        modified: z.number().int().nonnegative(),
        ignored: z.number().int().nonnegative(),
        review: worktreeReview
    }).optional()
})
export type GitWorktree = z.infer<typeof GitWorktreeSchema>
export const GitWorktreeResultSchema = z.union([
    z.object({ success: z.literal(true), worktrees: z.array(GitWorktreeSchema) }),
    z.object({ success: z.literal(true), path: worktreePath }),
    z.object({
        success: z.literal(false),
        error: z.string(),
        code: z.enum(['protected', 'inUse', 'changed', 'ignored', 'unavailable', 'runnerUpdate', 'offline', 'unretained', 'reviewChanged', 'nested', 'branchExists']).optional()
    })
])
export type GitWorktreeResult = z.infer<typeof GitWorktreeResultSchema>

export const WorktreeMetadataSchema = z.object({
    basePath: z.string(),
    branch: z.string(),
    name: z.string(),
    worktreePath: z.string().optional(),
    createdAt: z.number().optional()
})

export type WorktreeMetadata = z.infer<typeof WorktreeMetadataSchema>

export const SideSessionMetadataSchema = z.object({
    parentSessionId: z.string(),
    parentCodexThreadId: z.string().optional(),
    childCodexThreadId: z.string(),
    createdAt: z.number(),
    mode: z.literal('fork_context')
})

export type SideSessionMetadata = z.infer<typeof SideSessionMetadataSchema>

export const CodexForkMetadataSchema = z.object({
    sourceCodexSessionId: z.string(),
    createdAt: z.number(),
    mode: z.literal('native_fork')
})

export type CodexForkMetadata = z.infer<typeof CodexForkMetadataSchema>

export const MonitorSessionMetadataSchema = z.object({
    monitorId: z.string(),
    incidentId: z.string(),
    sourceSession: z.object({
        type: z.enum(['managed', 'native-codex']),
        sessionId: z.string()
    }),
    createdAt: z.number(),
    mode: z.literal('isolated-trigger')
})

export type MonitorSessionMetadata = z.infer<typeof MonitorSessionMetadataSchema>

export const CodexCliVersionSchema = z.string().max(64).regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/)
const resourceSessionId = z.string().min(1).max(512)
const resourceMinutes = z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60), z.literal(120)])
export const RunnerResourceRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('status') }),
    z.strictObject({ action: z.literal('timeout'), minutes: resourceMinutes }),
    z.strictObject({ action: z.literal('protect'), sessionId: resourceSessionId, enabled: z.boolean() }),
    z.strictObject({ action: z.literal('sleep'), sessionId: resourceSessionId.optional() })
])
export type RunnerResourceRequest = z.infer<typeof RunnerResourceRequestSchema>
export const RunnerResourcePolicySchema = z.strictObject({
    machineId: resourceSessionId,
    minutes: resourceMinutes,
    protectedIds: z.array(resourceSessionId).max(4096),
    release: z.strictObject({ at: z.number().int().nonnegative(), sessionId: resourceSessionId.optional() }).optional()
})
export type RunnerResourcePolicy = z.infer<typeof RunnerResourcePolicySchema>
export const RunnerResourcesSchema = z.strictObject({
    policy: RunnerResourcePolicySchema,
    runnerBytes: z.number().nonnegative().optional(),
    sessions: z.array(z.strictObject({
        sessionId: resourceSessionId,
        memoryBytes: z.number().nonnegative(),
        cpuPercent: z.number().nonnegative(),
        breakdown: z.strictObject({
            shapiBytes: z.number().nonnegative(), codexBytes: z.number().nonnegative(), otherBytes: z.number().nonnegative()
        }).optional(),
        sleeping: z.boolean()
    }))
})
export type RunnerResources = z.infer<typeof RunnerResourcesSchema>

export const CodexRuntimeRequestSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('status') }).strict(),
    z.object({ action: z.literal('automatic'), enabled: z.boolean() }).strict(),
    z.object({ action: z.literal('switch') }).strict()
])
export type CodexRuntimeRequest = z.infer<typeof CodexRuntimeRequestSchema>
export const CodexRuntimeAdoptSchema = z.object({
    sessionId: z.string().min(1).max(200),
    threadId: z.string().min(1).max(200),
    version: CodexCliVersionSchema
}).strict()
export type CodexRuntimeAdopt = z.infer<typeof CodexRuntimeAdoptSchema>
export const CodexRuntimePolicySchema = z.object({
    machineId: z.string().min(1),
    installed: CodexCliVersionSchema.nullable(),
    automatic: z.boolean(),
    requestedAt: z.number().int().nonnegative(),
    requestedVersion: CodexCliVersionSchema.nullable(),
    checkedAt: z.number().int().nonnegative()
}).strict()
export type CodexRuntimePolicy = z.infer<typeof CodexRuntimePolicySchema>

const releaseVersion = z.string().regex(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/)
export const SessionUpgradeProbeSchema = z.object({
    sessionId: z.string().min(1).max(256),
    launchId: z.string().uuid(),
    pid: z.number().int().positive(),
    directory: z.string().min(1).max(4096),
    flavor: z.enum(['codex', 'claude']),
    threadId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
    version: releaseVersion,
    hibernate: z.literal(true).optional()
}).strict()
export type SessionUpgradeProbe = z.infer<typeof SessionUpgradeProbeSchema>

export const MetadataSchema = z.object({
    // Version of the live session wrapper, not the daemon or the native agent.
    runnerVersion: z.string().optional(),
    path: z.string(),
    host: z.string(),
    version: z.string().optional(),
    name: z.string().optional(),
    os: z.string().optional(),
    summary: MetadataSummarySchema.optional(),
    machineId: z.string().optional(),
    claudeSessionId: z.string().optional(),
    codexSessionId: z.string().optional(),
    codexCliVersion: CodexCliVersionSchema.nullish(),
    managedCodexRuntime: z.boolean().optional(),
    codexHibernated: z.boolean().optional(),
    codexSwitchState: z.enum(['waiting', 'switching', 'failed']).nullish(),
    lastArchivedCodexThread: z.object({ id: z.string(), archivedAt: z.number() }).optional(),
    codexTokenUsage: CodexTokenUsageSchema.nullish(),
    codexModelProvider: z.string().nullish(),
    geminiSessionId: z.string().optional(),
    opencodeSessionId: z.string().optional(),
    cursorSessionId: z.string().optional(),
    cursorSessionProtocol: z.enum(['acp', 'stream-json']).optional(),
    // Drives the web `CursorMigrationBanner`:
    //   'in_progress' = legacy-to-ACP transplant currently running; banner shows spinner + "Upgrading..."
    //   'ambiguous'   = migrator refused to transplant (ambiguous source drawer OR size mismatch);
    //                   banner switches to "Manual review needed" until the operator resolves on disk.
    //   undefined     = no migration in flight; banner hidden.
    // tiann/hapi#873.
    cursorMigrationState: z.enum(['in_progress', 'ambiguous']).optional(),
    kimiSessionId: z.string().optional(),
    piSessionId: z.string().optional(),
    tools: z.array(z.string()).optional(),
    slashCommands: z.array(z.string()).optional(),
    homeDir: z.string().optional(),
    happyHomeDir: z.string().optional(),
    happyLibDir: z.string().optional(),
    happyToolsDir: z.string().optional(),
    startedFromRunner: z.boolean().optional(),
    /** Random ownership marker assigned by the Runner that launched this process. */
    runnerLaunchId: z.string().uuid().optional(),
    hostPid: z.number().optional(),
    hapiMcpUrl: z.string().url().optional(),
    startedBy: z.enum(['runner', 'terminal']).optional(),
    /**
     * Durable ownership of a managed agent session.  `desktop` means SHAPI
     * intentionally released the runner and must remain read-only until an
     * explicit future reclaim flow changes it.
     */
    controlOwner: z.enum(['shapi', 'external']).optional(),
    lifecycleState: z.string().optional(),
    lifecycleStateSince: z.number().optional(),
    archivedBy: z.string().optional(),
    archiveReason: z.string().optional(),
    preferredPermissionMode: PermissionModeSchema.optional(),
    flavor: z.string().nullish(),
    capabilities: SessionCapabilitiesSchema.optional(),
    worktree: WorktreeMetadataSchema.optional(),
    sideSession: SideSessionMetadataSchema.optional(),
    codexFork: CodexForkMetadataSchema.optional(),
    monitorSession: MonitorSessionMetadataSchema.optional(),
    // Cached Pi model list — written by CLI, read by web (inactive session fallback).
    // Minimal shape: each entry must have modelId; other fields (provider, name, etc.) pass through.
    piAvailableModels: z.array(z.object({ modelId: z.string() }).passthrough()).optional(),
    // Pi-selected model with provider identity. The legacy `session.model`
    // field stores only modelId (shared across all flavors); this preserves
    // the provider so web can resolve the exact model when two providers
    // share a modelId.
    piSelectedModel: z.object({ provider: z.string(), modelId: z.string() }).nullable().optional()
})

export type Metadata = z.infer<typeof MetadataSchema>

// Codex emits these on agentMessage.delivery = "async", not as an approval RPC.
export const CodexAsyncQuestionsSchema = z.array(z.object({
    title: z.string().trim().min(1),
    options: z.array(z.string().trim().min(1)).min(1).nullish()
})).min(1)

export function asyncQuestionReplyId(prefix: 'native-answer' | 'codex-answer', callId: string): string {
    const id = `${prefix}:${callId}`
    if (id.length <= 160 && /^[a-zA-Z0-9._-]+$/.test(callId)) return id

    // Stable across retries/remounts, including tool IDs the native outbox cannot accept verbatim.
    let hash = 0xcbf29ce484222325n
    for (let index = 0; index < callId.length; index++) {
        hash = BigInt.asUintN(64, (hash ^ BigInt(callId.charCodeAt(index))) * 0x100000001b3n)
    }
    return `${prefix}:hash:${hash.toString(16)}`
}

const codexQuestionReply = z.array(z.object({
    questionItemId: z.string(),
    question: z.string().trim().min(1),
    answer: z.string().trim().min(1)
}).strict()).min(1)
const codexQuestionId = z.tuple([z.literal('request_user_input_async'), z.string().min(1), z.int().nonnegative()])

/** Only a single, well-formed question group can bypass the normal message queue. */
export function parseCodexAsyncReply(text: string): { callId: string } | null {
    const open = '<send_user_message_question_reply>'
    const close = '</send_user_message_question_reply>'
    const raw = text.trim()
    if (!raw.startsWith(open) || !raw.endsWith(close)) return null
    try {
        const parsed = codexQuestionReply.safeParse(JSON.parse(raw.slice(open.length, -close.length)))
        if (!parsed.success) return null
        let callId: string | undefined
        const seen = new Set<number>()
        for (const item of parsed.data) {
            const id = codexQuestionId.safeParse(JSON.parse(item.questionItemId))
            if (!id.success) return null
            const [, group, index] = id.data
            if ((callId !== undefined && group !== callId) || seen.has(index)) return null
            callId = group
            seen.add(index)
        }
        return callId ? { callId } : null
    } catch {
        return null
    }
}

export const AgentStateRequestSchema = z.object({
    tool: z.string(),
    arguments: z.unknown(),
    createdAt: z.number().nullish()
})

export type AgentStateRequest = z.infer<typeof AgentStateRequestSchema>

export const AgentStateCompletedRequestSchema = z.object({
    tool: z.string(),
    arguments: z.unknown(),
    createdAt: z.number().nullish(),
    completedAt: z.number().nullish(),
    status: z.enum(['canceled', 'denied', 'approved']),
    reason: z.string().optional(),
    mode: z.string().optional(),
    decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).optional(),
    allowTools: z.array(z.string()).optional(),
    // Flat format: Record<string, string[]> (AskUserQuestion)
    // Nested format: Record<string, { answers: string[] }> (request_user_input)
    answers: z.union([
        z.record(z.string(), z.array(z.string())),
        z.record(z.string(), z.object({ answers: z.array(z.string()) }))
    ]).optional()
})

export type AgentStateCompletedRequest = z.infer<typeof AgentStateCompletedRequestSchema>

export const CodexSubagentStateSchema = z.object({
    id: z.string(),
    cardId: z.string().optional(),
    threadId: z.string().optional(),
    turnId: z.string().optional(),
    type: z.string().optional(),
    title: z.string().optional(),
    summary: z.string().optional(),
    status: z.string(),
    statusText: z.string().optional(),
    activity: z.string().optional(),
    activityKind: z.string().optional(),
    model: z.string().optional(),
    modelReasoningEffort: z.string().optional(),
    startedAt: z.number(),
    updatedAt: z.number(),
    completedAt: z.number().optional()
})

export type CodexSubagentState = z.infer<typeof CodexSubagentStateSchema>

export const COMMAND_TIMEOUT_MIN_MINUTES = 1
export const COMMAND_TIMEOUT_MAX_MINUTES = 240

const CommandTimeoutMinutesSchema = z.number().int().min(COMMAND_TIMEOUT_MIN_MINUTES).max(COMMAND_TIMEOUT_MAX_MINUTES)
export const CommandWatchKindSchema = z.enum(['read', 'command', 'typecheck', 'test', 'build'])
export type CommandWatchKind = z.infer<typeof CommandWatchKindSchema>

export const CommandTimeoutPolicySchema = z.object({
    autoStop: z.boolean(),
    read: CommandTimeoutMinutesSchema,
    command: CommandTimeoutMinutesSchema,
    typecheck: CommandTimeoutMinutesSchema,
    test: CommandTimeoutMinutesSchema,
    build: CommandTimeoutMinutesSchema
}).strict()
export type CommandTimeoutPolicy = z.infer<typeof CommandTimeoutPolicySchema>

export const DEFAULT_COMMAND_TIMEOUT_POLICY: CommandTimeoutPolicy = {
    autoStop: false,
    read: 2,
    command: 5,
    typecheck: 10,
    test: 15,
    build: 30
}

const CommandWatchTargetSchema = z.object({
    callId: z.string().min(1),
    turnId: z.string().min(1),
    deadlineAt: z.number().finite()
})

export const CommandWatchSchema = CommandWatchTargetSchema.extend({
    kind: CommandWatchKindSchema,
    startedAt: z.number().finite(),
    lastOutputAt: z.number().finite(),
    phase: z.enum(['running', 'quiet', 'warning', 'overdue', 'stopping', 'unconfirmed', 'stopped', 'ended']),
    autoStop: z.boolean()
})
export type CommandWatch = z.infer<typeof CommandWatchSchema>

export const CommandWatchRequestSchema = z.union([
    z.object({ action: z.literal('configure'), policy: CommandTimeoutPolicySchema }).strict(),
    CommandWatchTargetSchema.extend({ action: z.enum(['extend', 'stop']) }).strict()
])
export type CommandWatchRequest = z.infer<typeof CommandWatchRequestSchema>

export const CommandWatchResponseSchema = z.union([
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), reason: z.enum(['stale', 'unavailable', 'failed']) })
])
export type CommandWatchResponse = z.infer<typeof CommandWatchResponseSchema>

export const CodexLocalSessionActiveTurnIdSchema = z.string().trim().min(1).max(512)
export const MANAGED_CODEX_FOLLOW_UP_ID_PREFIX = 'codex-steer:'
export const ManagedCodexFollowUpRequestSchema = z.object({
    expectedTurnId: CodexLocalSessionActiveTurnIdSchema,
    clientMessageId: z.string().regex(/^codex-steer:[a-zA-Z0-9-]{1,128}$/),
    text: z.string().trim().min(1).refine(text => !text.startsWith('/') && parseCodexAsyncReply(text) === null)
}).strict()
export type ManagedCodexFollowUpRequest = z.infer<typeof ManagedCodexFollowUpRequestSchema>

export const ManagedCodexFollowUpResultSchema = z.enum(['accepted', 'queued', 'unconfirmed'])
export type ManagedCodexFollowUpResult = z.infer<typeof ManagedCodexFollowUpResultSchema>

export const CodexAgentStateSchema = z.object({
    steerableTurnId: CodexLocalSessionActiveTurnIdSchema.optional(),
    activeSubagentId: z.string().nullable().optional(),
    subagents: z.record(z.string(), CodexSubagentStateSchema).optional(),
    commandWatch: z.object({
        policy: CommandTimeoutPolicySchema,
        items: z.array(CommandWatchSchema)
    }).optional(),
    updatedAt: z.number().optional()
})

export type CodexAgentState = z.infer<typeof CodexAgentStateSchema>

export const AgentStateSchema = z.object({
    controlledByUser: z.boolean().nullish(),
    requests: z.record(z.string(), AgentStateRequestSchema).nullish(),
    completedRequests: z.record(z.string(), AgentStateCompletedRequestSchema).nullish(),
    codex: CodexAgentStateSchema.optional()
})

export type AgentState = z.infer<typeof AgentStateSchema>

export const TodoItemSchema = z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
    priority: z.enum(['high', 'medium', 'low']).optional().default('medium'),
    id: z.string().optional().default(''),
    activeForm: z.string().optional()
})

export type TodoItem = z.infer<typeof TodoItemSchema>

export const TodosSchema = z.array(TodoItemSchema)

export const TeamMemberSchema = z.object({
    name: z.string(),
    agentType: z.string().optional(),
    status: z.enum(['active', 'idle', 'shutdown']).optional()
})

export type TeamMember = z.infer<typeof TeamMemberSchema>

export const TeamTaskSchema = z.object({
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    status: z.enum(['pending', 'in_progress', 'completed', 'blocked']).optional(),
    owner: z.string().optional()
})

export type TeamTask = z.infer<typeof TeamTaskSchema>

export const TeamMessageSchema = z.object({
    from: z.string(),
    to: z.string(),
    summary: z.string(),
    type: z.enum(['message', 'broadcast', 'shutdown_request', 'shutdown_response']),
    timestamp: z.number()
})

export type TeamMessage = z.infer<typeof TeamMessageSchema>

export const TeamStateSchema = z.object({
    teamName: z.string(),
    description: z.string().optional(),
    members: z.array(TeamMemberSchema).optional(),
    tasks: z.array(TeamTaskSchema).optional(),
    messages: z.array(TeamMessageSchema).optional(),
    updatedAt: z.number().optional()
})

export type TeamState = z.infer<typeof TeamStateSchema>

export const ThreadGoalStatusSchema = z.enum(['active', 'paused', 'budgetLimited', 'complete'])
export type ThreadGoalStatus = z.infer<typeof ThreadGoalStatusSchema>

export const ThreadGoalSchema = z.object({
    threadId: z.string(),
    objective: z.string(),
    status: ThreadGoalStatusSchema,
    tokenBudget: z.number().nullable().optional(),
    tokensUsed: z.number().optional().default(0),
    timeUsedSeconds: z.number().optional().default(0),
    createdAt: z.number().optional().default(0),
    updatedAt: z.number().optional().default(0)
})

export type ThreadGoal = z.infer<typeof ThreadGoalSchema>

export const AttachmentMetadataSchema = z.object({
    id: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    size: z.number(),
    path: z.string(),
    previewUrl: z.string().optional()
})

export type AttachmentMetadata = z.infer<typeof AttachmentMetadataSchema>

export const DecryptedMessageSchema = z.object({
    id: z.string(),
    seq: z.number().nullable(),
    localId: z.string().nullable(),
    content: z.unknown(),
    createdAt: z.number(),
    invokedAt: z.number().nullable().optional(),
    scheduledAt: z.number().nullable().optional()
})

export type DecryptedMessage = z.infer<typeof DecryptedMessageSchema>

export const SessionMessageJumpTargetSchema = z.object({
    id: z.string().min(1).max(512),
    createdAt: z.number().nonnegative(),
    role: z.enum(['user', 'assistant']).optional(),
    text: z.string().max(512).optional(),
    anchor: z.string().min(1).max(512).optional(),
    streamId: z.string().min(1).max(512).optional(),
    historyPosition: z.object({ seq: z.number(), at: z.number() }).optional()
})
export type SessionMessageJumpTarget = z.infer<typeof SessionMessageJumpTargetSchema>

const mcpCount = z.number().int().nonnegative()
const McpCallSummarySchema = z.object({
    target: SessionMessageJumpTargetSchema,
    status: z.enum(['success', 'error', 'pending']),
    durationMs: z.number().nonnegative().nullable(),
    inputTokens: mcpCount.nullable(),
    outputTokens: mcpCount.nullable()
})
export const SessionMcpStatsSchema = z.object({
    indexing: z.object({ through: mcpCount, total: mcpCount.positive() }).optional(),
    tools: z.array(z.object({
        server: z.string().min(1).max(256),
        name: z.string().min(1).max(512),
        count: mcpCount,
        success: mcpCount,
        errors: mcpCount,
        inputTokens: mcpCount.nullable(),
        outputTokens: mcpCount.nullable(),
        inputs: mcpCount,
        outputs: mcpCount,
        averageMs: z.number().nonnegative().nullable(),
        recent: z.array(McpCallSummarySchema).max(5)
    })).max(1024)
})
export type SessionMcpStats = z.infer<typeof SessionMcpStatsSchema>

export const CodexTurnConfigSchema = z.object({
    model: z.string().min(1).max(160),
    reasoningEffort: z.string().nullable(),
    serviceTier: z.string().nullable()
})
export type CodexTurnConfig = z.infer<typeof CodexTurnConfigSchema>

export const RemoteIpSchema = z.union([z.ipv4(), z.ipv6()])
export const RemoteHostSchema = z.union([
    z.string().min(1).max(253).regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/).refine(value => !value.includes('..')),
    z.ipv6()
])
export const RemoteHostsRequestSchema = z.strictObject({ hosts: z.array(RemoteHostSchema).min(1).max(12) })
export const RemoteHostsResultSchema = z.array(z.strictObject({ host: RemoteHostSchema, ip: RemoteIpSchema })).max(12)
export type RemoteHostsRequest = z.infer<typeof RemoteHostsRequestSchema>
export type RemoteHostAddress = z.infer<typeof RemoteHostsResultSchema>[number]

const LiveOperationSchema = z.enum(['browser', 'computer', 'remote']).nullable()

export const SessionSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    lastMessageAt: z.number().optional(),
    active: z.boolean(),
    activeAt: z.number(),
    metadata: MetadataSchema.nullable(),
    metadataVersion: z.number(),
    agentState: AgentStateSchema.nullable(),
    agentStateVersion: z.number(),
    thinking: z.boolean(),
    endedWithError: z.boolean().optional(),
    thinkingAt: z.number(),
    liveOperation: LiveOperationSchema.optional(),
    backgroundTaskCount: z.number().optional(),
    todos: TodosSchema.optional(),
    teamState: TeamStateSchema.optional(),
    model: z.string().nullable().optional().default(null),
    modelReasoningEffort: z.string().nullable().optional().default(null),
    effort: z.string().nullable().optional().default(null),
    serviceTier: z.string().nullable().optional().default(null),
    permissionMode: PermissionModeSchema.optional(),
    collaborationMode: CodexCollaborationModeSchema.optional()
})

export type Session = z.infer<typeof SessionSchema>

export const DingTalkGroupIdSchema = z.string().trim().min(1).max(256).regex(/^[A-Za-z0-9_+/=:-]+$/)
export const DingTalkStaffIdSchema = z.string().trim().min(1).max(256)

export const DingTalkBotIdSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/)
export const DingTalkBotInputSchema = z.object({
    clientId: DingTalkBotIdSchema,
    name: z.string().trim().min(1).max(64),
    clientSecret: z.string().trim().min(1).max(512)
})
export const DingTalkBotUpdateSchema = DingTalkBotInputSchema.omit({ clientId: true }).partial({ clientSecret: true })
export type DingTalkBotInput = z.infer<typeof DingTalkBotInputSchema>
export type DingTalkBotUpdate = z.infer<typeof DingTalkBotUpdateSchema>
export type DingTalkBotSummary = { id: string; name: string; connected: boolean }
export const DingTalkBindingModeSchema = z.enum(['group', 'direct'])
export type DingTalkBindingMode = z.infer<typeof DingTalkBindingModeSchema>
export const DingTalkBindingIdSchema = z.string().min(1).max(128)
export type DingTalkLinkedSession = {
    bindingId: string
    sessionId: string
    sessionName: string
    archived: boolean
    botId: string | null
    mode: DingTalkBindingMode
    name: string
}
export type DingTalkBotsResponse = { bots: DingTalkBotSummary[]; bindings: DingTalkLinkedSession[]; canManage: boolean }
export const DingTalkPairingRequestSchema = z.object({ botId: DingTalkBotIdSchema, mode: DingTalkBindingModeSchema })
export type DingTalkPairingRequest = z.infer<typeof DingTalkPairingRequestSchema>
export const DingTalkPairingConfirmSchema = z.object({ pairingId: z.string().uuid(), shareContext: z.literal(true) })
export type DingTalkPairingView = {
    id: string
    mode: DingTalkBindingMode
    botId: string
    expiresAt: number
} & ({ state: 'waiting'; code: string } | { state: 'claimed'; name: string })
export const BotDeliveryReceiptSchema = z.strictObject({
    channel: z.enum(['dingtalk', 'wechat']),
    mode: z.enum(['group', 'direct']),
    target: z.string().min(1).max(160),
    at: z.number().int().positive().max(8_640_000_000_000_000)
})
export type BotDeliveryReceipt = z.infer<typeof BotDeliveryReceiptSchema>

export const DingTalkDeliverySchema = z.strictObject({
    at: z.number().int().nonnegative(),
    kind: z.enum(['answer', 'notice', 'test']),
    channel: z.enum(['text', 'card']),
    state: z.enum(['accepted', 'retrying', 'failed', 'unknown']),
    retries: z.number().int().min(0).max(2),
    reason: z.enum(['network', 'timeout', 'limited', 'server', 'rejected', 'invalid', 'expired', 'cancelled', 'queueFull']).optional(),
    code: z.number().int().optional()
})
export type DingTalkDelivery = z.infer<typeof DingTalkDeliverySchema>
export const DingTalkRetrySchema = z.strictObject({ ticket: z.uuid() })
export const DingTalkFailureSchema = DingTalkRetrySchema.extend({
    delivery: DingTalkDeliverySchema,
    expiresAt: z.number().int().nonnegative(),
    retryAt: z.number().int().nonnegative()
})
export type DingTalkFailure = z.infer<typeof DingTalkFailureSchema>
export const DingTalkBindingStatusSchema = z.object({
    failures: z.array(DingTalkFailureSchema).max(32).optional(),
    delivery: DingTalkDeliverySchema.optional(),
    binding: z.object({ botId: DingTalkBotIdSchema, mode: DingTalkBindingModeSchema, name: z.string() }).nullable(),
    audience: DingTalkBindingModeSchema.nullable(),
    eligible: z.boolean()
})
export type DingTalkBindingStatus = z.infer<typeof DingTalkBindingStatusSchema>

// Decode archived delivery messages for transcript display only.
export const LegacyDeliverySchema = z.object({
    summary: z.string().trim().min(1).max(6000),
    changes: z.array(z.string().trim().min(1).max(1000)).max(30).default([]),
    checks: z.array(z.object({
        name: z.string().trim().min(1).max(500),
        result: z.enum(['passed', 'failed', 'unverified'])
    }).strict()).max(30).default([]),
    risks: z.array(z.string().trim().min(1).max(1000)).max(20).default([]),
    status: z.literal('ready_for_review'),
    round: z.string().uuid()
})

export const SessionPatchSchema = z.object({
    liveOperation: LiveOperationSchema.optional(),
    endedWithError: z.boolean().optional(),
    active: z.boolean().optional(),
    thinking: z.boolean().optional(),
    thinkingAt: z.number().optional(),
    activeAt: z.number().optional(),
    updatedAt: z.number().optional(),
    lastMessageAt: z.number().optional(),
    model: z.string().nullable().optional(),
    modelReasoningEffort: z.string().nullable().optional(),
    effort: z.string().nullable().optional(),
    serviceTier: z.string().nullable().optional(),
    permissionMode: PermissionModeSchema.optional(),
    collaborationMode: CodexCollaborationModeSchema.optional(),
    backgroundTaskCount: z.number().optional()
}).strict()

export type SessionPatch = z.infer<typeof SessionPatchSchema>

const SystemVpnNameSchema = z.string().min(1).max(256).refine(name =>
    name.trim() === name && !/tailscale|[\p{Cc}]/iu.test(name)
)
export const SystemVpnRequestSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('status') }).strict(),
    z.object({ action: z.literal('connect'), name: SystemVpnNameSchema }).strict(),
    z.object({ action: z.literal('disconnect'), name: SystemVpnNameSchema }).strict()
])
export const SystemVpnResultSchema = z.union([
    z.object({ profiles: z.array(z.object({ name: SystemVpnNameSchema, connected: z.boolean() })).max(128) }),
    z.object({ error: z.enum(['busy', 'unavailable', 'unconfirmed']) })
])
export type SystemVpnRequest = z.infer<typeof SystemVpnRequestSchema>
export type SystemVpnResult = z.infer<typeof SystemVpnResultSchema>

// The workspace browser hides dot entries. Only accept one visible, portable path segment.
export const WorkspaceFolderNameSchema = z.string().trim().min(1).max(255)
    .refine(name => !name.startsWith('.') && !name.endsWith('.') && !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name))
export const CreateMachineDirectoryRequestSchema = z.object({
    path: z.string().min(1).max(4096).refine(path => !path.includes('\0')),
    name: WorkspaceFolderNameSchema
}).strict()
export const CreateMachineDirectoryResultSchema = z.discriminatedUnion('success', [
    z.object({ success: z.literal(true) }),
    z.object({ success: z.literal(false), error: z.enum(['invalid', 'exists', 'denied', 'unavailable', 'failed']) })
])
export type CreateMachineDirectoryRequest = z.infer<typeof CreateMachineDirectoryRequestSchema>
export type CreateMachineDirectoryResult = z.infer<typeof CreateMachineDirectoryResultSchema>

export const ProxyNameSchema = z.string().min(1).max(256).refine(name =>
    name !== '.' && name !== '..' && !/[\u0000-\u001f\u007f]/.test(name))
export const ProxyNodesRequestSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('list'), group: ProxyNameSchema.optional() }).strict(),
    z.object({ action: z.literal('test'), group: ProxyNameSchema, names: z.array(ProxyNameSchema).min(1).max(4) }).strict(),
    z.object({ action: z.literal('select'), group: ProxyNameSchema, name: ProxyNameSchema }).strict()
])
const ProxyDelaySchema = z.number().int().positive().max(65_535).nullable()
export const ProxyNodesResultSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('list'),
        groups: z.array(ProxyNameSchema).max(512),
        group: ProxyNameSchema.nullable(),
        selected: ProxyNameSchema.nullable(),
        selectable: z.boolean(),
        nodes: z.array(z.object({
            name: ProxyNameSchema,
            testable: z.boolean(),
            delayMs: ProxyDelaySchema.optional()
        })).max(4096)
    }),
    z.object({
        action: z.literal('test'),
        samples: z.array(z.object({ name: ProxyNameSchema, delayMs: ProxyDelaySchema })).max(4)
    }),
    z.object({ action: z.literal('select'), selected: ProxyNameSchema }),
    z.object({ action: z.literal('error'), error: z.enum(['unavailable', 'changed', 'busy', 'unconfirmed']) })
])
export type ProxyNodesRequest = z.infer<typeof ProxyNodesRequestSchema>
export type ProxyNodesResult = z.infer<typeof ProxyNodesResultSchema>

export const MachineMetadataSchema = z.object({
    host: z.string(),
    platform: z.string(),
    happyCliVersion: z.string(),
    runnerVersion: z.string().optional(),
    displayName: z.string().optional(),
    homeDir: z.string().optional(),
    /** Absolute CODEX_HOME advertised by a runner for native thread affinity. */
    codexHome: z.string().optional(),
    /** Runner can publish native Codex transcript invalidations into the Hub SSE stream. */
    nativeCodexRealtime: z.boolean().optional(),
    systemVpn: z.boolean().optional(),
    proxyNodes: z.boolean().optional(),
    managedCodexRuntime: z.boolean().optional(),
    happyHomeDir: z.string().optional(),
    happyLibDir: z.string().optional(),
    workspaceRoots: z.array(z.string()).optional(),
    managedSkills: z.record(z.string(), z.object({
        version: z.string(),
        sha256: z.string(),
        state: z.enum(['ready', 'missing', 'outdated', 'conflict', 'error'])
    }).strict()).optional()
})

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>

export const RunnerStateSchema = z.object({
    sessionUpgradeVersion: releaseVersion.optional(),
    status: z.union([z.enum(['running', 'shutting-down']), z.string()]),
    pid: z.number().optional(),
    httpPort: z.number().optional(),
    startedAt: z.number().optional(),
    shutdownRequestedAt: z.number().optional(),
    shutdownSource: z.union([z.enum(['mobile-app', 'cli', 'os-signal', 'unknown']), z.string()]).optional(),
    lastSpawnError: z.object({
        message: z.string(),
        pid: z.number().optional(),
        exitCode: z.number().nullable().optional(),
        signal: z.string().nullable().optional(),
        at: z.number()
    }).nullable().optional()
})

export type RunnerState = z.infer<typeof RunnerStateSchema>

export const MachineHealthDiskSchema = z.object({
    path: z.string(),
    totalBytes: z.number().nonnegative(),
    freeBytes: z.number().nonnegative(),
    usedPercent: z.number().min(0).max(100)
}).strict()

export const MachineHealthNetworkInterfaceSchema = z.object({
    name: z.string(),
    address: z.string(),
    family: z.string()
}).strict()

export const MachineAgentCliStatusSchema = z.object({
    id: z.string(),
    label: z.string(),
    command: z.string(),
    available: z.boolean()
}).strict()

export const MachineShapiProcessCountsSchema = z.object({
    total: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    sleeping: z.number().int().nonnegative(),
    other: z.number().int().nonnegative()
}).strict()

export const MachineShapiResourcesSchema = z.object({
    cpuPercent: z.number().min(0).max(100),
    memoryBytes: z.number().int().nonnegative(),
    memoryPercent: z.number().min(0).max(100),
    diskBytes: z.number().int().nonnegative().optional(),
    diskPath: z.string().optional(),
    processes: MachineShapiProcessCountsSchema
}).strict()

export const MachineHealthSchema = z.object({
    collectedAt: z.number(),
    cpuCount: z.number().int().positive().optional(),
    load1m: z.number().nonnegative().optional(),
    cpuPercent: z.number().min(0).max(100).optional(),
    memoryPercent: z.number().min(0).max(100).optional(),
    uptimeSeconds: z.number().nonnegative().optional(),
    disk: MachineHealthDiskSchema.optional(),
    shapi: MachineShapiResourcesSchema.optional(),
    networkInterfaces: z.array(MachineHealthNetworkInterfaceSchema).optional(),
    agentCli: z.array(MachineAgentCliStatusSchema).optional()
}).strict()

export type MachineHealth = z.infer<typeof MachineHealthSchema>

export const MachineSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    active: z.boolean(),
    activeAt: z.number(),
    metadata: MachineMetadataSchema.nullable(),
    metadataVersion: z.number(),
    runnerState: RunnerStateSchema.nullable(),
    runnerStateVersion: z.number(),
    health: MachineHealthSchema.nullable().optional()
})

export type Machine = z.infer<typeof MachineSchema>

export const MachinePatchSchema = z.object({
    active: z.boolean().optional(),
    activeAt: z.number().optional(),
    updatedAt: z.number().optional()
}).strict()

export type MachinePatch = z.infer<typeof MachinePatchSchema>

export const SessionUpdatedDataSchema = z.union([SessionSchema, SessionPatchSchema])
export type SessionUpdatedData = z.infer<typeof SessionUpdatedDataSchema>

export const MachineUpdatedDataSchema = z.union([MachineSchema, MachinePatchSchema, z.null()])
export type MachineUpdatedData = z.infer<typeof MachineUpdatedDataSchema>

const SessionEventBaseSchema = z.object({
    namespace: z.string().optional()
})

const SessionChangedSchema = SessionEventBaseSchema.extend({
    sessionId: z.string()
})

const MachineChangedSchema = SessionEventBaseSchema.extend({
    machineId: z.string()
})

export const CodexLocalSessionListUpdateSchema = z.object({
    id: z.string(),
    title: z.string(),
    lastUserMessage: z.string().nullable().optional(),
    cwd: z.string().nullable().optional(),
    modifiedAt: z.number().finite(),
    originator: z.string().nullable().optional(),
    cliVersion: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    modelReasoningEffort: z.string().nullable().optional(),
    runState: z.enum(['idle', 'processing', 'unknown']).optional(),
    runStartedAt: z.number().finite().optional(),
    liveOperation: LiveOperationSchema.optional(),
    waitingForUserInput: z.boolean().optional(),
    controlledByCodexSsh: z.boolean().optional()
}).strict()

export type CodexLocalSessionListUpdate = z.infer<typeof CodexLocalSessionListUpdateSchema>

export const CodexLocalSessionSnapshotVersionSchema = z.object({
    runnerEpoch: z.string().min(1).max(200),
    revision: z.number().int().positive()
}).strict()

export const CodexLocalSessionDirectSendProgressSchema = z.object({
    phase: z.enum(['launching', 'matching', 'connected', 'retrying', 'reasoning']),
    startedAt: z.number().finite(),
    phaseStartedAt: z.number().finite(),
    history: z.array(z.object({
        phase: z.enum(['launching', 'matching', 'connected', 'retrying', 'reasoning']),
        startedAt: z.number().finite()
    }).strict()).max(32).optional(),
    transport: z.enum(['app-server', 'exec-resume']),
    attempt: z.number().int().positive().optional()
}).strict()

export const NativeCodexSteerMessageIdSchema = z.string().regex(/^native-steer-[a-zA-Z0-9-]{1,128}$/)

export const CodexLocalSessionDirectSendRecoveryReasonSchema = z.enum([
    'codex_timeout',
    'session_status_unknown',
    'launch_failed',
    'runner_restarted',
    'review_guard_failed',
    'external_writer_active',
    'queue_unsupported'
])
export type CodexLocalSessionDirectSendRecoveryReason = z.infer<typeof CodexLocalSessionDirectSendRecoveryReasonSchema>

export const CodexLocalSessionQueueWaitingReasonSchema = z.enum([
    'runtime_unavailable',
    'session_not_loaded',
    'external_writer_active',
    'desktop_queue',
    'history_sync'
])
export type CodexLocalSessionQueueWaitingReason = z.infer<typeof CodexLocalSessionQueueWaitingReasonSchema>

export const CodexLocalSessionQueuedMessageSchema = z.object({
    id: z.string(),
    text: z.string(),
    queuedAt: z.number().finite(),
    cancelBlocked: z.boolean().optional(),
    recoveryRequired: z.boolean().optional(),
    recoveryReason: CodexLocalSessionDirectSendRecoveryReasonSchema.optional()
}).strict()

const CodexLocalSessionRealtimeQueuedMessageSchema = z.object({
    id: z.string().min(1).max(160),
    cancelBlocked: z.boolean().optional(),
    recoveryRequired: z.boolean().optional(),
    recoveryReason: CodexLocalSessionDirectSendRecoveryReasonSchema.optional()
}).strict()

export const CodexLocalSessionRealtimeStatusSchema = z.object({
    success: z.literal(true),
    queueWaitingReason: CodexLocalSessionQueueWaitingReasonSchema.optional(),
    queueWaitingClientMessageId: z.string().min(1).max(160).optional(),
    controls: NativeCodexSessionControlsSchema.optional(),
    status: z.enum(['idle', 'processing', 'unknown']),
    activeTurnId: CodexLocalSessionActiveTurnIdSchema.optional(),
    waitingForUserInput: z.boolean().optional(),
    controlledByCodexSsh: z.boolean().optional(),
    stalledSince: z.number().finite().optional(),
    startedAt: z.number().finite().optional(),
    activeClientMessageId: z.string().min(1).max(160).optional(),
    deliveryReceipts: z.array(z.object({
        id: z.string().min(1).max(160),
        state: z.enum(['accepted', 'delivered'])
    }).strict()).max(100).optional(),
    progress: CodexLocalSessionDirectSendProgressSchema.optional(),
    lastError: z.string().optional(),
    lastErrorAt: z.number().finite().optional(),
    lastErrorClientMessageId: z.string().optional(),
    lastErrorCode: CodexLocalSessionDirectSendRecoveryReasonSchema.optional(),
    // Up to 50 local entries plus one acknowledged Desktop queue receipt.
    queuedMessageRefs: z.array(CodexLocalSessionRealtimeQueuedMessageSchema).max(51).optional()
}).strict()

/** Global SSE invalidation only; transcript bodies must use snapshot RPC. */
export const CodexLocalSessionRealtimeSnapshotSchema = z.object({
    version: CodexLocalSessionSnapshotVersionSchema,
    revision: z.number().int().positive(),
    status: CodexLocalSessionRealtimeStatusSchema,
    timing: z.object({
        cache: z.enum(['hit', 'miss']),
        durationMs: z.number().finite().nonnegative()
    }).strict()
}).strict()

export const MihomoSelectionSchema = z.object({
    node: z.string().min(1).max(200),
    delayMs: z.number().int().min(1).max(65_535).optional()
})
export type MihomoSelection = z.infer<typeof MihomoSelectionSchema>

export const MihomoTrafficSchema = z.object({
    uploadBps: z.number().int().nonnegative(),
    downloadBps: z.number().int().nonnegative()
})
export type MihomoTraffic = z.infer<typeof MihomoTrafficSchema>

export const MihomoStatusSchema = z.object({
    selection: MihomoSelectionSchema.optional(),
    traffic: MihomoTrafficSchema.optional()
})
export type MihomoStatus = z.infer<typeof MihomoStatusSchema>

export const MihomoStatusPayloadSchema = z.object({
    machineId: z.string().min(1).max(200),
    status: MihomoStatusSchema.nullable()
})
export const MihomoStatusEventSchema = MihomoStatusPayloadSchema.extend({
    type: z.literal('mihomo-status'),
    namespace: z.string().optional()
})

export const SyncEventSchema = z.discriminatedUnion('type', [
    MihomoStatusEventSchema,
    SessionEventBaseSchema.extend({
        type: z.literal('kanban-order-updated')
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-pins-updated')
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-groups-updated')
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-labels-updated')
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-push-channels-updated')
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-added'),
        data: z.unknown().optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-updated'),
        data: SessionUpdatedDataSchema.optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-removed'),
        sessionId: z.string()
    }),
    SessionChangedSchema.extend({
        type: z.literal('message-received'),
        message: DecryptedMessageSchema
    }),
    SessionChangedSchema.extend({
        type: z.literal('bot-reply-delivered'),
        messageId: z.string(),
        receipt: BotDeliveryReceiptSchema
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-dingtalk-changed')
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-pipelines-changed')
    }),
    SessionChangedSchema.extend({
        type: z.literal('messages-invalidated')
    }),
    SessionChangedSchema.extend({
        type: z.literal('scheduled-matured')
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-ended'),
        reason: SessionEndReasonSchema.optional()
    }),
    MachineChangedSchema.extend({
        type: z.literal('machine-updated'),
        data: MachineUpdatedDataSchema.optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('toast'),
        data: z.object({
            title: z.string(),
            body: z.string(),
            sessionId: z.string(),
            url: z.string(),
            kind: z.enum(['success', 'info', 'warning', 'error']).optional()
        })
    }),
    SessionChangedSchema.extend({
        type: z.literal('messages-consumed'),
        // Queue cancellation can replay a persisted receipt. Only the CLI socket is a fresh acknowledgement.
        source: z.literal('runner').optional(),
        localIds: z.array(z.string()),
        invokedAt: z.number(),
        codexTurnConfig: CodexTurnConfigSchema.optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('message-cancelled'),
        messageId: z.string(),
        localId: z.string().optional()
    }),
    MachineChangedSchema.extend({
        type: z.literal('codex-session-updated'),
        /** Native Codex thread id; deliberately separate from SHAPI sessionId. */
        codexSessionId: z.string(),
        modifiedAt: z.number().optional(),
        /** Sanitized list-row update from a current runner. */
        summary: CodexLocalSessionListUpdateSchema.optional(),
        /** Version/status invalidation only; transcript data stays on snapshot RPC. */
        snapshot: CodexLocalSessionRealtimeSnapshotSchema.optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('heartbeat'),
        data: z.object({
            timestamp: z.number()
        }).optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('connection-changed'),
        data: z.object({
            status: z.string(),
            subscriptionId: z.string().optional(),
            /** Identifies one Hub process so SSE ids may safely restart at 1. */
            streamEpoch: z.string().min(1).optional()
        }).optional()
    }),
])

export type SyncEvent = z.infer<typeof SyncEventSchema>

export const CancelMessageResponseSchema = z.discriminatedUnion('status', [
    z.object({ status: z.literal('cancelled'), localId: z.string().nullable() }),
    z.object({ status: z.literal('invoked'), message: DecryptedMessageSchema }),
])

export type CancelMessageResponse = z.infer<typeof CancelMessageResponseSchema>


export const NativeCodexAttachmentReadRequestSchema = z.object({
    type: z.literal('native-codex-attachment'),
    sessionId: z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/),
    attachmentId: z.string().regex(/^[a-f0-9]{32}$/)
})

export type NativeCodexAttachmentReadRequest = z.infer<typeof NativeCodexAttachmentReadRequestSchema>

export const SkillNameSchema = z.string().min(1).max(128).regex(/^[a-z0-9][\w:-]*$/i)

export const SkillContentResponseSchema = z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), content: z.string() }),
    z.object({ success: z.literal(false), error: z.string() }),
])

export type SkillContentResponse = z.infer<typeof SkillContentResponseSchema>

export const WechatLoginStateSchema = z.enum(['waiting', 'scanned', 'pin', 'expired', 'already-linked', 'failed'])
export type WechatLoginState = z.infer<typeof WechatLoginStateSchema>
export const WechatLoginPollSchema = z.object({ pin: z.string().regex(/^\d{4,8}$/).optional() })
export const WechatPairingRequestSchema = z.object({ sessionId: z.string().min(1).max(200) })
export const WechatPairingConfirmSchema = z.object({ pairingId: z.string().uuid() })

export type WechatStatus = {
    connection: 'disconnected' | 'connecting' | 'connected' | 'expired' | 'error'
    binding: { sessionId: string; name: string } | null
    login: { state: WechatLoginState; image: string | null; expiresAt: number } | null
    pairing: { id: string; code: string; claimed: boolean; expiresAt: number; sessionName: string } | null
}

const workSessionId = z.string().min(1).max(256)
const workDayBounds = {
    from: z.number().int().nonnegative(),
    to: z.number().int().positive()
}
// Local calendar days may span a DST transition.
function validWorkWindow({ from, to }: { from: number; to: number }): boolean {
    const span = to - from
    return span >= 23 * 60 * 60 * 1000 && span <= 25 * 60 * 60 * 1000
}
export const WorkWindowSchema = z.object(workDayBounds).strict().refine(validWorkWindow)
const handoffPosition = z.strictObject({ at: z.number().int().nonnegative(), seq: z.number().int().nonnegative() })
export const HandoffTurnsInputSchema = z.strictObject({
    sourceSessionId: workSessionId,
    before: handoffPosition.optional(),
    latestOnly: z.boolean().optional(),
    replyId: z.string().min(1).max(512).optional()
})
export type HandoffTurnsInput = z.infer<typeof HandoffTurnsInputSchema>
export const HandoffPageSchema = z.strictObject({
    turns: z.array(handoffPosition.extend({
        id: workSessionId, request: z.string(), reply: z.string(), files: z.array(z.string()), partial: z.boolean()
    })),
    next: handoffPosition.nullable()
})
export type HandoffPage = z.infer<typeof HandoffPageSchema>
export type HandoffTurn = HandoffPage['turns'][number]
export const HandoffTargetsSchema = z.array(z.strictObject({
    id: workSessionId, flavor: AgentFlavorSchema, title: z.string(), machineId: workSessionId, path: z.string(),
    busy: z.boolean(), sameProject: z.boolean(), updatedAt: z.number()
}))
export type HandoffTarget = z.infer<typeof HandoffTargetsSchema>[number]
export const WorkDraftInputSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('daily'), sourceSessionId: workSessionId, ...workDayBounds,
        locale: z.enum(['zh-CN', 'en']).optional(),
        audience: z.enum(['personal', 'report']).optional()
    }).strict().refine(validWorkWindow),
    z.object({
        kind: z.literal('summary'), sourceSessionId: workSessionId,
        locale: z.enum(['zh-CN', 'en']).optional()
    }).strict(),
    z.object({
        kind: z.literal('handoff'), sourceSessionId: workSessionId,
        range: z.union([z.literal('all'), z.array(workSessionId).min(1).max(100)]).optional(),
        locale: z.enum(['zh-CN', 'en']).optional()
    }).strict()
])
export type WorkDraftInput = z.infer<typeof WorkDraftInputSchema>

export const WorkHandoffInputSchema = z.object({
    destination: z.strictObject({
        id: workSessionId, flavor: AgentFlavorSchema, machineId: workSessionId, path: z.string().min(1).max(4096),
        confirmCrossProject: z.boolean()
    }).optional(),
    sourceSessionId: workSessionId,
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(16_000),
    nextInstruction: z.string().trim().min(1).max(4_000).optional()
}).strict()
export type WorkHandoffInput = z.infer<typeof WorkHandoffInputSchema>
export type WorkHandoffLink = { source: string; destination: string }
export const WorkCoordinationSchema = z.object({
    machineId: workSessionId, path: z.string().min(1).max(4096),
    ownerId: workSessionId, notifyId: workSessionId,
    requestId: z.string().uuid(),
    locale: z.enum(['zh-CN', 'en'])
}).strict().refine(input => input.ownerId !== input.notifyId)
export type WorkCoordination = z.infer<typeof WorkCoordinationSchema>
export const WorkScheduleSchema = z.object({
    sourceSessionId: workSessionId,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timeZone: z.string().min(1).max(80).refine(zone => {
        try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
    }),
    audience: z.enum(['personal', 'report']),
    locale: z.enum(['zh-CN', 'en'])
}).strict()
export type WorkSchedule = z.infer<typeof WorkScheduleSchema>
export type WorkReportStatus = {
    schedule: WorkSchedule | null
    day: string | null
    status: 'running' | 'ready' | 'empty' | 'failed' | null
    text: string | null
}

const workTaskKey = z.string().trim().min(1).max(64)
export const WorkWorkerSchema = z.object({
    model: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/),
    effort: z.enum(['low', 'medium', 'high', 'xhigh']),
    readOnly: z.boolean()
}).strict()
export const RuleEventSchema = z.enum(['task.completed', 'task.failed', 'task.uncertain', 'pipeline.failed'])
export const EventRuleConfigSchema = z.strictObject({
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean(),
    scope: z.strictObject({ kind: z.enum(['project', 'session']), sourceSessionId: workSessionId }),
    event: RuleEventSchema,
    conditions: z.strictObject({ nodeKey: z.string().trim().min(1).max(64).optional(), hasResult: z.boolean() }),
    action: z.union([
        z.strictObject({ kind: z.literal('notify') }),
        z.strictObject({ kind: z.enum(['review', 'diagnose']), consent: z.literal(true), model: WorkWorkerSchema.shape.model.optional() })
    ]),
    locale: z.enum(['zh-CN', 'en'])
}).refine(c => !c.conditions.hasResult || c.event === 'task.completed')
    .refine(c => c.event === 'pipeline.failed'
        ? c.action.kind === 'diagnose' && !c.conditions.nodeKey
        : c.action.kind === 'notify' || (c.action.kind === 'review' && c.event === 'task.completed'))
export type EventRuleConfig = z.infer<typeof EventRuleConfigSchema>
export const EventRuleSchema = z.object({
    id: z.string().uuid(), version: z.number().int().positive(), config: EventRuleConfigSchema,
    machineId: workSessionId, path: z.string(), title: z.string()
})
export type EventRule = z.infer<typeof EventRuleSchema>
export const RuleRunSchema = z.object({
    id: z.number().int(), ruleId: z.string(), version: z.number().int(), taskId: z.string(),
    at: z.number().int(), event: RuleEventSchema, hits: z.number().int().positive(),
    output: z.string().nullable().optional(), sessionId: z.string().nullable(), pushId: z.string().nullable(),
    status: z.enum(['queued', 'sending', 'attempted', 'unconfigured', 'failed', 'uncertain', 'skipped', 'done', 'empty'])
})
export type RuleRun = z.infer<typeof RuleRunSchema>
export const RuleIndexSchema = z.object({ rules: z.array(EventRuleSchema), latest: z.array(RuleRunSchema) })
export const RuleOptionsSchema = z.object({
    sources: z.array(z.object({ id: workSessionId, title: z.string(), machineId: workSessionId, path: z.string() })),
    samples: z.array(z.object({ id: workSessionId, nodeKey: z.string(), event: RuleEventSchema, at: z.number() }))
})
export const RulePreviewSchema = z.strictObject({ config: EventRuleConfigSchema, taskId: workSessionId.optional() })
export const RuleMatchSchema = z.object({
    reason: z.enum(['match', 'scope', 'event', 'nodeKey', 'hasResult']), overlaps: z.array(z.string())
})
export const RuleToggleSchema = z.strictObject({ enabled: z.boolean() })

export const AutomationKindSchema = z.enum(['yesterday', 'progress', 'session', 'prompts', 'weekly', 'growth'])
export const AutomationConfigSchema = z.strictObject({
    name: z.string().trim().min(1).max(80),
    kind: AutomationKindSchema,
    schedule: MonitorScheduleSchema,
    sourceSessionId: workSessionId,
    machineId: workSessionId,
    path: z.string().min(1).max(4096),
    projectOnly: z.boolean(),
    locale: z.enum(['zh-CN', 'en']),
    prompt: z.string().trim().max(8000),
    model: WorkWorkerSchema.shape.model.optional(),
    newSession: z.boolean(),
    autoSend: z.boolean(),
    autoSave: z.boolean(),
    notify: z.boolean(),
    retries: z.number().int().min(0).max(3),
    enabled: z.boolean(),
    stopWhen: z.string().trim().min(1).max(500).nullable().default(null),
    maxRuns: z.number().int().min(1).max(100000).nullable().default(null),
    onComplete: z.enum(['pause', 'delete']).default('pause'),
    startAt: z.number().int().positive().nullable().default(null),
    endAt: z.number().int().positive().nullable().default(null)
}).refine(c => c.kind !== 'session' || (c.prompt.length > 0 && (!c.newSession || c.model)))
    .refine(c => !c.stopWhen || c.kind === 'session', {
        message: 'stopWhen requires kind=session', path: ['stopWhen']
    })
    .refine(c => !c.stopWhen || c.prompt.length + c.stopWhen.length <= 7500, {
        message: 'prompt and stopWhen together must not exceed 7500 characters', path: ['stopWhen']
    })
    .refine(c => c.onComplete !== 'delete' || !!c.stopWhen || !!c.maxRuns, {
        message: 'delete requires stopWhen or maxRuns', path: ['onComplete']
    })
    .refine(c => c.startAt === null || c.endAt === null || c.endAt > c.startAt, {
        message: 'endAt must be after startAt', path: ['endAt']
    })
export type AutomationConfig = z.infer<typeof AutomationConfigSchema>
export const AutomationPlanSchema = z.strictObject({
    planId: z.string().regex(/^[a-f0-9]{64}$/), config: AutomationConfigSchema,
    nextAt: z.number().int().positive().nullable()
})
export type AutomationPlan = z.infer<typeof AutomationPlanSchema>
export const DeliveryPreviewSchema = AutomationPlanSchema.extend({
    from: z.int(), to: z.int(), partial: z.boolean(),
    accepted: z.int().nonnegative(), pending: z.int().nonnegative(),
    rework: z.int().nonnegative(), unresolved: z.int().nonnegative(),
    notificationExample: z.string().max(200).nullable()
})
export type DeliveryPreview = z.infer<typeof DeliveryPreviewSchema>
export const AutomationRunSchema = z.strictObject({
    id: z.string().uuid(), at: z.number().int(), manual: z.boolean(),
    status: z.enum(['running', 'retry', 'approval', 'waiting', 'done', 'empty', 'failed', 'cancelled']),
    attempt: z.number().int(), retryAt: z.number().int().optional(),
    taskId: z.string().optional(), text: z.string(), error: z.string().optional(),
    tokens: tokenCount.optional(), nanoUsd: tokenCount.optional(), missingUsage: z.boolean().optional(),
    proposals: z.array(PromptTemplateInputSchema).max(3), saved: z.number().int()
})
export type AutomationRun = z.infer<typeof AutomationRunSchema>
export const AutomationSchema = z.strictObject({
    id: z.string().uuid(), config: AutomationConfigSchema, nextAt: z.number().int().nullable(),
    runCount: z.number().int().nonnegative().default(0),
    completedBy: z.enum(['stopWhen', 'maxRuns']).optional(),
    runs: z.array(AutomationRunSchema).max(20)
})
export type Automation = z.infer<typeof AutomationSchema>
export const AutomationIndexSchema = z.strictObject({
    items: z.array(AutomationSchema),
    sources: z.array(z.object({
        id: z.string(), title: z.string(), machineId: z.string(), path: z.string(),
        model: z.string().nullable(), online: z.boolean()
    }))
})
export type AutomationIndex = z.infer<typeof AutomationIndexSchema>
export const AutomationActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('toggle'), enabled: z.boolean() }),
    z.strictObject({ action: z.literal('run') }),
    z.strictObject({ action: z.literal('approve'), runId: z.string().uuid() }),
    z.strictObject({ action: z.literal('cancel'), runId: z.string().uuid() }),
    z.strictObject({ action: z.literal('collect'), runId: z.string().uuid(), content: z.string().min(2).max(300) })
])
export type AutomationAction = z.infer<typeof AutomationActionSchema>

export const WorkPlanInputSchema = z.object({
    sourceSessionId: workSessionId,
    planner: WorkWorkerSchema.pick({ model: true, effort: true }).optional(),
    goal: z.string().trim().min(1).max(4_000),
    template: z.enum(['feature', 'bug', 'review', 'economy']),
    locale: z.enum(['zh-CN', 'en'])
}).strict()
export type WorkPlanInput = z.infer<typeof WorkPlanInputSchema>
// The planner suggests a graph only. It cannot supply a session ID, model,
// permission mode or an executable request.
export const WorkSuggestionSchema = z.object({
    nodes: z.array(z.object({
        key: workTaskKey,
        role: z.enum(['design', 'build', 'verify']),
        prompt: z.string().trim().min(1).max(8_000),
        dependsOn: z.array(workTaskKey).max(5),
        approvalRequired: z.boolean()
    }).strict()).min(1).max(6)
}).strict().refine(({ nodes }) => {
    const seen = new Set<string>()
    for (const node of nodes) {
        if (seen.has(node.key) || new Set(node.dependsOn).size !== node.dependsOn.length
            || node.dependsOn.some(key => !seen.has(key))) return false
        seen.add(node.key)
    }
    return true
})
export const WorkPlanNodeSchema = z.object({
    key: workTaskKey,
    prompt: z.string().trim().min(1).max(8_000),
    dependsOn: z.array(workTaskKey).max(15),
    worker: WorkWorkerSchema,
    approvalRequired: z.boolean()
}).strict()
export type WorkPlanNode = z.infer<typeof WorkPlanNodeSchema>
export const WorkAcceptanceSchema = z.strictObject({
    criteria: z.string().trim().min(1).max(1_000),
    deliverables: z.string().trim().min(1).max(1_000)
})
export type WorkAcceptance = z.infer<typeof WorkAcceptanceSchema>

export const WORK_EVIDENCE_MAX_LENGTH = 8_000
const workEvidenceItem = z.string().trim().min(1).max(400)
export const WorkEvidenceBodySchema = z.strictObject({
    receipt: z.uuid(),
    status: z.enum(['delivered', 'blocked', 'failed']),
    result: z.string().trim().min(1).max(1_200),
    verification: z.array(workEvidenceItem).min(1).max(3),
    deliverables: z.array(workEvidenceItem).max(3),
    problem: z.string().trim().min(1).max(500).nullable()
}).refine(evidence => evidence.status === 'delivered'
    ? evidence.problem === null && evidence.deliverables.length > 0
    : evidence.problem !== null)
export type WorkEvidence = Omit<z.infer<typeof WorkEvidenceBodySchema>, 'receipt'> & {
    messageId: string
    turnId: string
    at: number
}

export const WorkEvidenceReviewInputSchema = z.strictObject({
    evidenceId: z.uuid(),
    decision: z.enum(['accepted', 'rework']),
    note: z.string().trim().min(1).max(600).optional()
})
export type WorkEvidenceReviewInput = z.infer<typeof WorkEvidenceReviewInputSchema>
export type WorkEvidenceReview = Omit<WorkEvidenceReviewInput, 'evidenceId'> & { at: number }

export const CreateWorkTasksSchema = z.object({
    requestId: z.string().uuid(),
    batchTitle: z.string().trim().min(1).max(160).optional(),
    nodes: z.array(WorkPlanNodeSchema.extend({
        sessionId: workSessionId,
        worker: WorkWorkerSchema.optional(),
        approvalRequired: z.boolean().optional(),
        acceptance: WorkAcceptanceSchema.optional()
    }).strict()).min(1).max(16)
}).strict()
export type CreateWorkTasks = z.infer<typeof CreateWorkTasksSchema>
export type WorkTask = CreateWorkTasks['nodes'][number] & {
    id: string
    batchId: string
    batchTitle?: string
    state: 'approval' | 'waiting' | 'dispatching' | 'running' | 'completed' | 'failed' | 'blocked' | 'cancelled' | 'uncertain'
    sourceSessionId?: string
    result?: string | null
    evidence?: WorkEvidence
    review?: WorkEvidenceReview
    createdAt: number
    updatedAt: number
    error: string | null
}

export function workTaskReviewStage(task: WorkTask): 'pending' | 'accepted' | 'rework' | null {
    if (!task.acceptance || task.state !== 'completed' || task.evidence?.status !== 'delivered') return null
    return task.review?.decision ?? 'pending'
}

export function workTaskStatus(task: WorkTask): WorkTask['state'] | 'awaiting-acceptance' | 'rework-requested' {
    if (task.state !== 'completed' || !task.acceptance) return task.state
    switch (workTaskReviewStage(task)) {
        case 'accepted': return 'completed'
        case 'pending': return 'awaiting-acceptance'
        case 'rework': return 'rework-requested'
        default: return 'uncertain'
    }
}

export const isWorkTaskDelivered = (task: WorkTask): boolean => workTaskStatus(task) === 'completed'

export type WorkDay = {
    from: number
    to: number
    truncated: boolean
    sessions: {
        sessionId: string
        title: string
        path: string
        machineId?: string | null
        requests: number
        completed: number
        failed: number
        files: string[]
        lastRequest: string | null
        lastReply: string | null
    }[]
    samples: {
        sessionId: string
        at: number
        queueMs: number | null
        firstReplyMs: number | null
        totalMs: number | null
        outcome?: 'completed' | 'failed' | 'aborted'
        /** Configured when the Runner acknowledged this prompt, not a provider-reported model. */
        configuredModel?: string
        reasoningEffort?: string | null
        serviceTier?: string | null
    }[]
}
export type WorkConflict = { path: string; machineId: string; sessionIds: string[]; at: number }

const gitViewerPath = z.string().min(1).max(4096).refine(value =>
    !/^(?:[a-z]:|[/\\])/i.test(value) && !/[\x00-\x1f]/.test(value)
    && !value.split(/[/\\]/).some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase()))
)
const gitViewerCommit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const sourceVersion = z.string().regex(/^[a-f0-9]{64}$/)
const sourcePosition = z.number().int().nonnegative().max(2_097_152)

export const CodeNavigationSchema = z.strictObject({
    resolution: z.enum(['exact', 'candidates', 'partial', 'stale', 'notFound']),
    targets: z.array(z.strictObject({
        path: z.string().min(1).max(4096),
        line: sourcePosition.min(1),
        column: sourcePosition,
        version: sourceVersion,
        text: z.string().max(240)
    })).max(20)
})
export type CodeNavigation = z.infer<typeof CodeNavigationSchema>

export const SessionFileBrowserRequestSchema = z.union([
    z.strictObject({
        action: z.literal('navigate'),
        mode: z.enum(['definition', 'implementation', 'super']),
        path: z.string().min(1).max(4096),
        line: sourcePosition.min(1),
        column: sourcePosition,
        name: z.string().max(160).regex(/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u),
        sourceVersion
    }),
    z.object({ action: z.literal('history'), path: gitViewerPath }).strict(),
    z.object({ action: z.literal('revision'), path: gitViewerPath, commit: gitViewerCommit }).strict(),
    z.object({
        action: z.literal('blame'), path: gitViewerPath,
        line: z.number().int().positive().max(2_097_152), commit: gitViewerCommit.optional()
    }).strict(),
    z.object({
        action: z.enum(['directory', 'changes', 'diff', 'read']),
        path: z.string().max(4096).default(''),
        staged: z.boolean().optional()
    }).strict(),
    z.object({
        action: z.literal('search'),
        mode: z.enum(['file', 'text']),
        query: z.string().min(1).max(160).regex(/^[^\0\r\n]+$/),
        matchCase: z.boolean().optional(),
        word: z.boolean().optional()
    }).strict()
])
export type SessionFileBrowserRequest = z.infer<typeof SessionFileBrowserRequestSchema>

export const DATA_VIEW_LIMIT = 8 * 1024 * 1024
const dataField = z.string().min(1).max(256)
export const DisplayDataSchema = z.object({
    path: z.string().min(1).max(4096).describe('Local JSON or CSV file, at most 8 MiB'),
    title: z.string().trim().min(1).max(120).optional(),
    view: z.enum(['auto', 'table', 'json', 'detail', 'chart', 'compare']).optional(),
    primaryColumns: z.array(dataField).max(20).optional(),
    groupBy: dataField.optional(),
    totalRows: z.number().int().nonnegative().optional().describe('Total result count when exporting only a sample'),
    metrics: z.array(z.object({ label: z.string().min(1).max(40), value: z.string().max(60) })).max(4).optional()
})
export const DataImportSchema = DisplayDataSchema.omit({ path: true }).extend({
    title: z.string().trim().min(1).max(120),
    format: z.enum(['json', 'csv']),
    source: z.string().min(1).max(DATA_VIEW_LIMIT)
}).strict()
export const DataCardSchema = DataImportSchema.omit({ source: true }).extend({
    id: z.uuid(), sessionId: z.string().nullable(), createdAt: z.number(), favorite: z.boolean(),
    count: z.number().int().nonnegative(), columns: z.array(dataField).max(256),
    previewGroup: dataField.optional(),
    preview: z.array(z.object({ label: z.string().max(128), value: z.number() })).max(5)
})
export const DataQuerySchema = z.object({
    offset: z.number().int().min(0).max(50000).optional(),
    search: z.string().max(256).optional(),
    sort: dataField.optional(),
    desc: z.boolean().optional(),
    filters: z.array(z.object({ key: dataField, value: z.string().max(512), exact: z.boolean() })).max(12).optional(),
    group: dataField.optional(),
    measures: z.array(dataField).max(4).optional()
}).strict()
export const DataPageSchema = z.object({
    count: z.number().int().nonnegative(),
    rows: z.array(z.object({ index: z.number(), row: z.record(z.string(), z.unknown()) })),
    series: z.array(z.object({ label: z.string(), values: z.array(z.number()) })),
    moreGroups: z.boolean(),
    measures: z.array(z.string()),
    group: z.string().optional()
})
export type DisplayData = z.infer<typeof DisplayDataSchema>
export type DataImport = z.infer<typeof DataImportSchema>
export type DataCard = z.infer<typeof DataCardSchema>
export type DataQuery = z.infer<typeof DataQuerySchema>
export type DataPage = z.infer<typeof DataPageSchema>

// Personal daily briefs. Calendar boundaries and clocks use Asia/Shanghai.
const briefDate = z.iso.date()
const briefClock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const briefMachine = z.string().trim().min(1).max(256)
export const DwsBriefRequestSchema = z.strictObject({
    day: briefDate, probe: z.boolean().default(false)
})
export type DwsBriefRequest = z.infer<typeof DwsBriefRequestSchema>
export const DwsBriefResultSchema = z.strictObject({
    state: z.enum(['ok', 'partial', 'unavailable', 'offline', 'upgrade']),
    todoRestricted: z.boolean().optional(),
    items: z.array(z.strictObject({
        kind: z.enum(['sent', 'at', 'direct', 'doc', 'todo', 'done']),
        text: z.string().min(1).max(180), at: z.number().int().optional(),
        due: z.number().int().optional()
    })).max(240)
})
export type DwsBriefResult = z.infer<typeof DwsBriefResultSchema>
const dwsDocumentUrl = z.url({ protocol: /^https?$/ }).max(2048)
export const DwsDocumentReadRequestSchema = z.strictObject({
    url: dwsDocumentUrl,
    password: z.string().min(1).max(512).optional()
})
export type DwsDocumentReadRequest = z.infer<typeof DwsDocumentReadRequestSchema>
export const DwsDocumentReadResultSchema = z.strictObject({
    state: z.enum(['ok', 'partial', 'unavailable', 'offline', 'upgrade']),
    url: dwsDocumentUrl.optional(),
    title: z.string().min(1).max(512).optional(),
    content: z.string().max(1_900_000).optional()
})
export type DwsDocumentReadResult = z.infer<typeof DwsDocumentReadResultSchema>
export const briefSections = ['projects', 'pending', 'ding', 'automation', 'prompts', 'learning', 'usage'] as const
export const BriefSettingsSchema = z.strictObject({
    enabled: z.boolean().default(true),
    time: briefClock.default('03:20'),
    popup: z.boolean().default(true),
    remind: briefClock.default('07:00'),
    sections: z.array(z.enum(briefSections)).max(7).default([...briefSections]),
    aiMachine: briefMachine.nullable().default(null),
    model: z.string().trim().regex(/^([a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99})?$/).default(''),
    dwsMachine: briefMachine.nullable().default(null),
    dwsAi: z.boolean().default(false)
}).refine(v => !v.dwsAi || Boolean(v.dwsMachine && v.aiMachine))
export type BriefSettings = z.infer<typeof BriefSettingsSchema>
export const BriefActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('settings'), settings: BriefSettingsSchema }),
    z.strictObject({ action: z.literal('probe'), machine: briefMachine }),
    z.strictObject({ action: z.literal('generate') }),
    z.strictObject({ action: z.enum(['read', 'claim']), day: briefDate }),
    z.strictObject({ action: z.literal('feedback'), id: z.string().regex(/^[a-f0-9]{24}$/),
        value: z.enum(['keep', 'wrong', 'forget', 'later', 'ignore', 'undo']) })
])
export type BriefAction = z.infer<typeof BriefActionSchema>
export type BriefItem = { id: string; text: string; tag: string; session?: string; messageId?: string; seq?: number; at?: number }
export type BriefDay = {
    day: string; generated: number; summary: string; sessions: number; limited: boolean
    projects: { name: string; count: number; items: BriefItem[] }[]
    pending: BriefItem[]; automation: BriefItem[]; prompts: BriefItem[]; habits: BriefItem[]
    learning: { rules: number; calls: number; tokens?: number; missing: number; accepted?: number; shown?: number }
    usage: { name: string; tokens: number; nanoUsd?: number }[]
    zentao?: ZenDaily & { source: string }
    ding?: { state: DwsBriefResult['state']; todoRestricted?: boolean; counts: Record<string, number>; items: BriefItem[] }
    ai?: { state: 'ok' | 'offline' | 'failed'; summary?: string; tokens?: number; nanoUsd?: number; suggestions?: string[] }
}
export type BriefView = {
    settings: BriefSettings; yesterday: string; unread: boolean; eligible: boolean; busy: boolean
    history: string[]; days: BriefDay[]; kept: string[]
    claimed?: boolean; probe?: DwsBriefResult['state']
}

export * from './memorySchemas'
export * from './memoryFabric'
export * from './memoryLibrary'

// No caller-supplied principal, SQL, prompt, note contents or model endpoints.
export const MemoryHistoryEvaluationSchema = z.strictObject({
    project: z.strictObject({ machineId: z.string().trim().min(1).max(256), path: MemoryPathSchema }),
    sessionIds: z.array(z.string().trim().min(1).max(128)).min(2).max(4)
        .refine(ids => new Set(ids).size === ids.length),
    testFrom: z.number().int().positive(),
    evaluation: z.strictObject({
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        gold: z.array(z.array(z.string().regex(/^n[1-9]\d{0,2}$/)).max(16)).min(2).max(64)
    }).optional()
})
export type MemoryHistoryEvaluation = z.infer<typeof MemoryHistoryEvaluationSchema>
export * from './mcpSettings'
export * from './apiServices'
export * from './mailSchemas'
export * from './cliPlugins'
export * from './growthCosts'

// ZenTao: only the Runner owns the endpoint and credentials. Never accept a URL in an RPC.
const ztId = z.number().int().positive().safe()
const ztAccount = z.string().trim().min(1).max(100).regex(/^[^\s\x00-\x1f,]+$/)
const ztHash = z.string().regex(/^[a-f0-9]{64}$/)
export const ZenProfileSchema = z.strictObject({
    id: ztHash, account: ztAccount, baseUrl: z.string().max(500),
    writes: z.array(z.enum(['assign', 'resolve', 'comment'])).max(3)
})
export const ZenBugSchema = z.strictObject({
    id: ztId, product: ztId, story: z.number().int().nonnegative(), title: z.string().max(1000),
    assignedTo: z.string().max(100), openedBy: z.string().max(100),
    status: z.string().max(40), resolution: z.string().max(80),
    priority: z.number().int(), severity: z.number().int(),
    steps: z.string().max(16000), history: z.array(z.string().max(2000)).max(10),
    edited: z.string().max(64), version: ztHash
})
const zenChange = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('assign'), account: ztAccount }),
    z.strictObject({ op: z.literal('comment'), comment: z.string().trim().min(1).max(2000) }),
    z.strictObject({ op: z.literal('resolve'), account: ztAccount, comment: z.string().trim().min(1).max(2000),
        resolution: z.enum(['fixed', 'bydesign', 'notrepro']), build: z.string().regex(/^(trunk|[1-9]\d{0,9})$/) })
])
const zenMutation = z.strictObject({ id: ztId, version: ztHash, change: zenChange })
const zenWrite = zenMutation.extend({ op: z.literal('write') })
const zenPage = z.number().int().min(1).max(10000)
const zenRead = z.strictObject({ op: z.literal('bug'), id: ztId })
export const zenPageSize = 10
const zenBrowse = z.strictObject({
    op: z.literal('browse'), product: ztId.nullable(), page: zenPage,
    order: z.enum(['asc', 'desc']).default('desc'), mine: z.boolean().default(false),
    status: z.enum(['all', 'active', 'resolved', 'closed']).default('all'),
    assignee: ztAccount.optional(), story: ztId.optional(), keyword: z.string().trim().max(100).optional(), refresh: z.boolean().optional()
})
export type ZenBrowse = z.infer<typeof zenBrowse>
const zenDailyCount = z.number().int().nonnegative()
export const ZenDailySchema = z.strictObject({
    state: z.enum(['ok', 'partial', 'offline', 'unavailable']),
    total: zenDailyCount, opened: zenDailyCount, assigned: zenDailyCount, resolved: zenDailyCount,
    activated: zenDailyCount, closed: zenDailyCount, pending: zenDailyCount,
    items: z.array(z.strictObject({ id: ztId, title: z.string().max(120), pending: z.boolean(),
        actions: z.array(z.enum(['opened', 'assigned', 'resolved', 'activated', 'closed', 'updated'])).max(6) })).max(8)
})
export type ZenDaily = z.infer<typeof ZenDailySchema>
export function zenDailySummary(d: ZenDaily) {
    if (d.state === 'offline') return '禅道设备离线'
    if (d.state === 'unavailable') return '禅道数据暂不可用'
    if (!d.total) return d.state === 'partial' ? '禅道数据不完整' : '禅道无相关 Bug 变动'
    return ['禅道 ' + d.total + ' 个 Bug 有变动', d.opened && '新增 ' + d.opened, d.assigned && '转入 ' + d.assigned,
        d.resolved && '解决 ' + d.resolved, d.activated && '重新激活 ' + d.activated, d.closed && '关闭 ' + d.closed,
        d.pending && '当日待处理 ' + d.pending, d.state === 'partial' && '数据不完整'].filter(Boolean).join(' · ')
}
export const TestBranchSchema = PipelineBranchSchema.refine(v => !/^(HEAD|@)$/i.test(v) && !v.startsWith('refs/'))
export const DEFAULT_TEST_BRANCH = 'test'
const zenBranch = TestBranchSchema.refine(v => !/^(master|main|test)$/i.test(v))
const zenRepo = z.string().trim().max(260).refine(v => v === '.' ||
    v.split('/').every(part => !!part && !part.startsWith('.') && !/[\\:\x00-\x1f]/.test(part)))
export const ZenFlowSchema = z.strictObject({
    mode: z.enum(['confirm', 'auto']), branch: zenBranch, testBranch: TestBranchSchema.optional(),
    repo: zenRepo, model: WorkWorkerSchema.shape.model
}).refine(flow => flow.branch !== (flow.testBranch ?? DEFAULT_TEST_BRANCH))
export type ZenFlow = z.infer<typeof ZenFlowSchema>
const zenGit = z.strictObject({
    op: z.literal('git'), cwd: z.string().min(1).max(4096), branch: zenBranch, testBranch: TestBranchSchema, repo: zenRepo,
    step: z.enum(['prepare', 'staged', 'verify']), base: pipelineSha.optional(), testBase: pipelineSha.optional(),
    diff: ztHash.optional(), origin: ztHash.optional()
}).refine(git => git.branch !== git.testBranch)
export type ZenGit = z.infer<typeof zenGit>
const zenProof = z.strictObject({
    kind: z.literal('git'), testBranch: TestBranchSchema, base: pipelineSha, testBase: pipelineSha, origin: ztHash, root: z.string().min(1).max(4096),
    diff: ztHash.optional(), commit: pipelineSha.optional(), test: pipelineSha.optional()
})
export type ZenProof = z.infer<typeof zenProof>
export const ZenStepSchema = z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('fix'), summary: z.string().trim().min(1).max(600) }),
    z.strictObject({ decision: z.literal('blocked'), summary: z.string().trim().min(1).max(600) }),
    z.strictObject({ decision: z.literal('tested'), summary: z.string().trim().min(1).max(500), tests: z.string().trim().min(1).max(500) }),
    z.strictObject({ decision: z.literal('approved'), summary: z.string().trim().min(1).max(600) }),
    z.strictObject({ decision: z.literal('rework'), summary: z.string().trim().min(1).max(600) }),
    z.strictObject({ decision: z.literal('delivered'), summary: z.string().trim().min(1).max(260) })
])
const zenCatalog = z.strictObject({ op: z.literal('catalog'), product: ztId.optional() })
export const ZenRpcSchema = z.strictObject({
    profile: ztHash.nullable(),
    request: z.discriminatedUnion('op', [
        z.strictObject({ op: z.literal('daily'), from: z.number().int().nonnegative(), to: z.number().int().positive(),
            assignees: z.array(ztAccount).min(1).max(32) }),
        z.strictObject({ op: z.literal('probe') }), zenGit, zenRead, zenWrite, zenBrowse, zenCatalog,
        z.strictObject({ op: z.literal('products'), page: zenPage })
    ])
})
const zenProduct = z.strictObject({ id: ztId, name: z.string().max(500) })
const zenSummary = ZenBugSchema.pick({ id: true, title: true, status: true, assignedTo: true, priority: true,
    severity: true, product: true, story: true }).extend({ opened: z.number().int().nonnegative(), storyTitle: z.string().max(300).optional() })
export type ZenCard = z.infer<typeof zenSummary>
export const ZenReplySchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('catalog'), items: z.array(zenProduct).max(2000), partial: z.boolean() }),
    zenProof, z.strictObject({ kind: z.literal('daily'), daily: ZenDailySchema }),
    z.strictObject({ kind: z.literal('profile'), profile: ZenProfileSchema }),
    z.strictObject({ kind: z.literal('bug'), bug: ZenBugSchema }),
    z.strictObject({ kind: z.literal('products'), items: z.array(zenProduct).max(100) }),
    z.strictObject({
        kind: z.literal('browse'), items: z.array(zenSummary).max(zenPageSize), products: z.array(zenProduct).max(500),
        total: z.number().int().nonnegative().nullable(), hasMore: z.boolean(), partial: z.boolean()
    }),
    z.strictObject({ kind: z.literal('error'), code: z.enum(['config', 'auth', 'unavailable', 'unsupported', 'conflict', 'uncertain', 'invalid']) })
])
const zenSkill = z.enum(['analysis', 'bc-analysis'])
const zenName = z.string().trim().min(1).max(100)
const zenBinding = z.strictObject({
    revision: ztHash, scope: z.enum(['bug', 'story', 'product']), name: zenName, auto: z.boolean(), skill: zenSkill,
    replace: z.boolean().optional()
})
export const ZenRoutesSchema = z.strictObject({
    model: WorkWorkerSchema.shape.model.optional(),
    presets: z.array(z.strictObject({ sessionId: workSessionId, skill: zenSkill, flow: ZenFlowSchema })).max(50).optional(),
    assignees: z.array(ztAccount).min(1).max(32),
    rules: z.array(z.strictObject({
        name: zenName, enabled: z.boolean().optional(), product: ztId.nullable(), story: ztId.nullable(),
        keyword: z.string().trim().max(100), sessionId: workSessionId, auto: z.boolean(),
        skill: zenSkill, flow: ZenFlowSchema.optional()
    })).max(50)
})
export const ZenCommandSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('connect'), machineId: workSessionId }),
    z.strictObject({ op: z.literal('enable'), enabled: z.boolean() }),
    z.strictObject({ op: z.literal('rotate') }),
    z.strictObject({ op: z.literal('routes'), routes: ZenRoutesSchema, revision: ztHash.optional() }),
    z.strictObject({ op: z.literal('products'), page: zenPage }),
    zenCatalog, zenRead, zenBrowse, zenWrite.extend({ confirmed: z.literal(true).optional() }),
    z.strictObject({ op: z.literal('queue'), id: ztId, sessionId: workSessionId, version: ztHash, flow: ZenFlowSchema.optional(), binding: zenBinding.optional() }),
    z.strictObject({ op: z.literal('continue'), id: ztId, requestId: z.string().uuid() }),
    z.strictObject({ op: z.literal('cancel'), id: ztId }),
    z.strictObject({ op: z.literal('retry'), id: ztId })
]).refine(input => input.op !== 'write' || input.change.op === 'resolve' || input.confirmed === true)
export const ZenHookSchema = z.object({
    objectType: z.literal('bug'), objectID: z.union([ztId, z.string().regex(/^[1-9]\d{0,14}$/).transform(Number)]),
    action: z.enum(['opened', 'assigned', 'edited', 'resolved', 'closed', 'activated', 'confirmed', 'bugconfirmed', 'commented', 'deleted'])
})
export type ZenProfile = z.infer<typeof ZenProfileSchema>
export type ZenBug = z.infer<typeof ZenBugSchema>
export type ZenRpc = z.infer<typeof ZenRpcSchema>
export type ZenReply = z.infer<typeof ZenReplySchema>
export type ZenCommand = z.infer<typeof ZenCommandSchema>
export type ZenRoutes = z.infer<typeof ZenRoutesSchema>
export function zenMatches(rule: ZenRoutes['rules'][number], bug: Pick<ZenBug, 'product' | 'story' | 'title'>) {
    return rule.enabled !== false && (!rule.product || rule.product === bug.product) && (!rule.story || rule.story === bug.story)
        && bug.title.includes(rule.keyword)
}
export type ZenRule = ZenRoutes['rules'][number]
export function zenRank(rule: ZenRule) {
    return (rule.story ? 4 : rule.product ? 2 : 0) + Number(!!rule.keyword)
}
export function zenRulesFor(routes: ZenRoutes, bug: Pick<ZenBug, 'product' | 'story' | 'title'>) {
    return routes.rules.filter(r => zenMatches(r, bug)).sort((a, b) => zenRank(b) - zenRank(a))
}
export function zenSaveRule(routes: ZenRoutes, rule: ZenRule, index: number) {
    const rules = routes.rules.slice()
    if (index < 0) rules.push(rule)
    else rules[index] = rule
    const presets = rule.flow ? [{ sessionId: rule.sessionId, skill: rule.skill, flow: rule.flow },
        ...(routes.presets ?? []).filter(p => p.sessionId !== rule.sessionId)].slice(0, 50) : routes.presets
    return { ...routes, rules, presets }
}
export type ZenJob = {
    direct?: boolean,
    bug: ZenBug, sessionId: string | null, manual: boolean, rule: string, skill: ZenRoutes['rules'][number]['skill'],
    flow?: ZenFlow, stage?: 'analyze' | 'fix' | 'review' | 'deliver' | 'resolve',
    cwd?: string, proof?: ZenProof, rework?: number, history?: string[], resolutionNote?: string,
    state: 'approval' | 'blocked' | 'review' | 'unmatched' | 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'uncertain' | 'ignored',
    requestId: string | null, result: string | null, updated: number
}
export const ZenPluginStatusSchema = z.strictObject({ configured: z.boolean(), enabled: z.boolean() })
export type ZenDashboard = {
    revision?: string,
    profile: ZenProfile | null, machineId: string | null, enabled: boolean, routes: ZenRoutes,
    jobs: (Omit<ZenJob, 'bug'> & { bug: Omit<ZenCard, 'opened'> & { version: string }, position?: number })[], events: { id: number, action: string, at: number, status: string }[],
    targets: { id: string, title: string, writable?: boolean, linkOnly?: boolean, cwd?: string }[], pending: number, failed: number[]
}
export type ZenResponse = ZenReply | { kind: 'ok' } | { kind: 'hook', path: string }

export * from './credentialSchemas'
export * from './databaseSchemas'
export * from './capabilitySchemas'

// Project members are roles, never arbitrary session IDs supplied by a model or an inbound hook.
export const ProjectRoleSchema = z.enum(['pm', 'analyst', 'architect', 'frontend', 'backend', 'developer', 'qa'])
export type ProjectRole = z.infer<typeof ProjectRoleSchema>
const projectDeveloper = ProjectRoleSchema.extract(['frontend', 'backend', 'developer'])
export const ProjectStageSchema = z.enum(['intake', 'analysis', 'design', 'assign', 'develop', 'review', 'qa', 'release'])
export type ProjectStage = z.infer<typeof ProjectStageSchema>
const projectText = z.string().trim().min(1)
const projectSummary = projectText.max(700)
const projectPlan = z.array(z.strictObject({ role: projectDeveloper, task: projectText.max(180), repo: projectDir.optional() })).min(1).max(6)
export const ProjectResultSchema = z.discriminatedUnion('decision', [
    z.strictObject({ decision: z.literal('guidance'), summary: projectSummary, proposal: projectSummary.optional() }),
    z.strictObject({ decision: z.literal('proceed'), risk: z.literal('routine'), summary: projectSummary }),
    z.strictObject({ decision: z.literal('escalate'), summary: projectSummary }),
    z.strictObject({ decision: z.literal('intake'), summary: projectSummary, title: projectText.max(120),
        kind: z.enum(['requirement', 'bug']), tests: projectText.max(700).optional(), testBranch: TestBranchSchema.optional() }),
    z.strictObject({ decision: z.literal('done'), summary: projectSummary }),
    z.strictObject({ decision: z.literal('assign'), summary: projectText.max(300), tasks: projectPlan }),
    z.strictObject({ decision: z.literal('tested'), summary: projectSummary, evidence: projectSummary }),
    z.strictObject({ decision: z.literal('approved'), summary: projectSummary, evidence: projectSummary }),
    z.strictObject({ decision: z.literal('rework'), summary: projectSummary, task: z.number().int().min(1).max(6) }),
    z.strictObject({ decision: z.literal('ask'), summary: projectSummary, to: ProjectRoleSchema }),
    z.strictObject({ decision: z.literal('blocked'), summary: projectSummary }),
    z.strictObject({ decision: z.literal('release'), summary: projectSummary, rollback: projectText.max(350), verify: projectText.max(350) })
])
export type ProjectResult = z.infer<typeof ProjectResultSchema>
const projectEventId = projectText.max(120)
const projectInput = z.strictObject({
    eventId: projectEventId, kind: z.enum(['requirement', 'bug']), title: projectText.max(120),
    content: projectText.max(2400), tests: z.string().trim().max(1600).default('')
})
const projectSource = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('dws'), partial: z.boolean() }),
    z.strictObject({ kind: z.literal('logs'), reproduction: projectText.max(1000) })
])
const projectSourcedInput = projectInput.extend({ source: projectSource.optional() })
const projectSourceMatches = (input: z.infer<typeof projectSourcedInput>) => !input.source ||
    (!!input.tests && input.kind === (input.source.kind === 'dws' ? 'requirement' : 'bug'))
const projectTestInput = z.strictObject({
    eventId: projectEventId, kind: z.literal('testcase'), target: projectEventId, content: projectText.max(1600)
})
export const ProjectInputSchema = z.discriminatedUnion('kind', [
    projectInput, projectTestInput
])
const projectCommandInput = z.discriminatedUnion('kind', [
    projectSourcedInput.refine(projectSourceMatches), projectTestInput
])
export type ProjectInput = z.infer<typeof projectCommandInput>
const projectPipeline = z.strictObject({
    repo: projectDir,
    testBranch: TestBranchSchema.default(DEFAULT_TEST_BRANCH),
    provider: PipelineProviderSchema, host: projectText.max(512), project: projectText.max(2048),
    pipelineId: z.string().regex(/^\d{1,24}$/).optional()
}).refine(r => (r.provider === 'yunxiao') === !!r.pipelineId)
export const ProjectAutomationSchema = z.enum(['manual', 'assisted', 'delegated'])
export type ProjectAutomation = z.infer<typeof ProjectAutomationSchema>
export const ProjectSchema = z.strictObject({
    automation: ProjectAutomationSchema.optional(), delegationId: z.string().uuid().optional(),
    boundPm: z.boolean().optional(),
    id: z.string().uuid(), name: projectText.max(80), path: projectText.max(4096), machineId: workSessionId,
    sourceSessionId: workSessionId, model: WorkWorkerSchema.shape.model, members: z.partialRecord(ProjectRoleSchema, workSessionId),
    repositories: projectRepositories.optional(),
    pipelines: z.array(projectPipeline.safeExtend({ connectionId: projectText, approval: z.string().uuid() })).max(33).optional()
})
export type Project = z.infer<typeof ProjectSchema>
/** The user's bound control chat is distinct from the read-only worker. */
export function projectPmId(p: Project) {
    return p.boundPm ? p.sourceSessionId : p.members.pm
}
const projectMilestoneKind = z.enum(['created', 'start', 'received', 'reply', 'done', 'approve', 'rework', 'blocked', 'resume', 'cancel', 'accept', 'escalate'])
export type ProjectMilestoneKind = z.infer<typeof projectMilestoneKind>
const projectState = z.enum(['inbox', 'running', 'approval', 'blocked', 'acceptance', 'completed', 'cancelled'])
export const ProjectTicketSchema = projectSourcedInput.extend({
    blocker: z.strictObject({
        kind: z.enum(['decision', 'session', 'lock', 'result', 'uncertain', 'rework', 'scope', 'limit']),
        role: ProjectRoleSchema,
        advice: projectSummary.optional(), proposal: projectSummary.optional(), pmError: z.string().optional()
    }).optional(),
    pmReview: z.strictObject({ gate: z.enum(['approval', 'acceptance']), delegationId: z.string().uuid() }).optional(),
    created: z.number().optional(),
    pmRequest: z.boolean().optional(), testBranch: TestBranchSchema.optional(), repositories: projectRepositories.optional(),
    id: z.string().uuid(), external: z.boolean(), stage: ProjectStageSchema, state: projectState,
    updated: z.number(), version: z.number().int(), tasks: projectPlan.or(z.tuple([])), cursor: z.number().int(),
    reworks: z.number().int(), questions: z.number().int(), question: z.strictObject({
        from: ProjectRoleSchema.or(z.literal('owner')), to: ProjectRoleSchema, text: projectSummary,
        returnTo: z.enum(['approval', 'blocked', 'acceptance']).optional()
    }).optional(),
    issues: z.array(z.strictObject({
        stage: z.enum(['qa', 'review']), task: z.number(), text: projectSummary, closed: z.boolean()
    })),
    history: z.array(z.strictObject({
        milestone: projectMilestoneKind.optional(),
        at: z.number(), stage: ProjectStageSchema, from: ProjectRoleSchema.or(z.enum(['owner', 'hub'])),
        to: ProjectRoleSchema.or(z.literal('owner')).optional(), text: z.string(), evidence: z.string().optional(), taskId: z.string().optional()
    })),
    taskId: z.string().optional(), reason: z.string().optional()
}).refine(projectSourceMatches)
export type ProjectTicket = z.infer<typeof ProjectTicketSchema>
export const ProjectCreateSchema = z.union([z.strictObject({ pmSessionId: workSessionId }), z.strictObject({
    name: ProjectSchema.shape.name, sourceSessionId: workSessionId, model: WorkWorkerSchema.shape.model
})])
export type ProjectCreate = z.infer<typeof ProjectCreateSchema>
export const ProjectCommandSchema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('automation'), level: ProjectAutomationSchema, previous: ProjectAutomationSchema,
        confirmEdits: z.boolean() }).refine(c => c.confirmEdits === (c.level === 'delegated')),
    z.strictObject({ op: z.literal('pm'), eventId: projectEventId, text: projectText.max(2400), pmSessionId: workSessionId.optional() }),
    z.strictObject({ op: z.literal('syncRepositories') }),
    z.strictObject({ op: z.literal('input'), input: projectCommandInput, sourceSessionId: workSessionId.optional() })
        .refine(c => Boolean('source' in c.input && c.input.source) === Boolean(c.sourceSessionId)),
    z.strictObject({ op: z.literal('update'), name: ProjectSchema.shape.name, sourceSessionId: workSessionId,
        previousSource: workSessionId, replaceOffline: z.boolean(), boundPm: z.boolean().optional() }),
    z.strictObject({ op: z.enum(['start', 'approve', 'resume', 'accept', 'cancel', 'consult']), ticket: z.string().uuid(),
        version: z.number().int().nonnegative(), note: projectText.max(700).optional() }),
    z.strictObject({ op: z.enum(['rotate', 'revoke']) }),
    z.strictObject({ op: z.literal('disablePipeline'), approval: z.string().uuid() }),
    z.strictObject({ op: z.literal('enablePipeline'), target: projectPipeline, confirmTestBranch: z.literal(true) })
])
export type ProjectCommand = z.infer<typeof ProjectCommandSchema>
export type ProjectMilestone = {
    seq: number; ticket: string; title: string; at: number; kind: ProjectMilestoneKind;
    stage: ProjectStage; author: ProjectTicket['history'][number]['from']; summary: string; report?: true
}
export type ProjectCost = {
    role: ProjectRole; turns: number; reported: number; priced: number; input: number; output: number;
    cached: number; pricedTokens: number; nanoUsd: number
}
export type ProjectBoard = {
    recovery?: {
        role: ProjectRole
        unavailable?: 'source' | 'member' | 'busy' | 'locked' | 'limit'
        pmUnavailable: boolean
    }
    live?: {
        ticket: string; title: string; stage: ProjectStage; role: ProjectRole; state: ProjectTicket['state']
        from?: ProjectRole | 'owner'
        phase?: WorkTask['state']; task?: string; at: number; review: boolean; note?: string; report?: true
    }
    itemMilestones?: ProjectMilestone[]
    costs?: { project: ProjectCost[]; ticket: ProjectCost[] }
    milestones?: ProjectMilestone[]
    project: Project; hookEnabled: boolean
    tickets: (Pick<ProjectTicket, 'id' | 'title' | 'kind' | 'stage' | 'state' | 'updated' | 'external'> & { report?: true })[]
    selected?: ProjectTicket
    zen: { id: number; title: string; state: string; stage?: string }[]
    deliveries: { bug: number; repo: string; branch: string; sha: string; status: string; run?: string }[]
}
export * from './evolution'
export * from './learning'
export * from './scenarios'
export * from './featureUsage'
