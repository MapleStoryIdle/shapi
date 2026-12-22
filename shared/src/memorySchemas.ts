import { TaskOutcomeSchema, type RecallTrial, type LearningReport } from './evolution'
import { z } from 'zod'
import type { MemoryProviderDescriptor } from './memoryFabric'
import { ModelMeterSchema, TextTokenUsageSchema } from './growthCosts'

// Observations cannot specify a state or scope. Only Hub-classified direct
// preferences may be promoted automatically, and only inside a verified project.
const growthField = z.string().trim().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/)
export const MemoryPathSchema = growthField.refine(path =>
    /^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(path) && !path.split(/[\\/]/).some(part => part === '..' || part === '.'))
// Project bindings prefer a canonical origin. Absolute paths are local only.
// "repository" remains readable for notes created by the old scope picker.
export const MemoryLevelSchema = z.enum(['session', 'directory', 'project', 'global'])
export const memoryScopeGuidance = 'Recommend scope from context: global only for clear personal preferences across unrelated projects (name, language, answer style); directory for machine or folder conventions; session for this conversation only; project for repository facts, workflows, or uncertainty. Never generalize project rules, private details or permissions.'
export const MemoryScopeSchema = z.enum([...MemoryLevelSchema.options, 'repository'])
export type MemoryScope = z.infer<typeof MemoryScopeSchema>
const originPattern = /^[a-z0-9.-]+(?::[0-9]+)?(?:\/[a-zA-Z0-9._-]+){2,}$/
export function isProjectOrigin(value?: string) {
    return !!value && originPattern.test(value)
}
export const MemoryContextSchema = z.strictObject({
    path: MemoryPathSchema, root: MemoryPathSchema.optional(), uncertain: z.literal(true).optional(),
    repository: z.string().max(512).regex(originPattern).optional(),
    commonRoot: MemoryPathSchema.optional()
}).refine(ctx => (!ctx.uncertain || !ctx.root) && (!(ctx.repository || ctx.commonRoot) || !!ctx.root)
    && !(ctx.repository && ctx.commonRoot))
// Session identity is attached by the Hub, never accepted inside a Runner context.
export type MemoryContext = z.infer<typeof MemoryContextSchema> & { sessionId?: string }
export const GrowthProjectSchema = z.strictObject({ machineId: growthField, path: growthField })
// NFKC is used for inspection only: preserve spelling and punctuation in the
// original. Queries are screened too, before they leave Runner for the Hub.
const credential = /(?:password|passwd|pwd|passphrase|db[ _-]?pass|secret|token|api[ _-]?key|cookie|authorization|bearer|private[ _-]?key|密码|口令|密钥|令牌|验证码|凭证|私钥|连接串|连接字符串|access[ _-]?key|(?:AKIA|ASIA)[A-Z0-9]{16}|\b(?:spw|spr|sk-|ghp_|github_pat_)[\w-]{6,})/i
const connection = /(?:\b(?:(?:(?:database|db|pg|my(?:sql)?|redis|mongo|sql)[ _-]?)?(?:pass|host(?:name)?|user(?:name)?|port|database|server|dsn|uri|url)|data[ _-]?source|connection[ _-]?string)|用户名|账号|主机|端口|数据库地址)["']?\s*[:=]/i
const unsafe = /[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|\x60|https?:|@|[A-Za-z0-9_+-]{28,}|(?:\/Users\/|\/home\/|[a-z]:\\)|\d{9,}/i
const command = /(?:^[/#!$]|<[^>]+>|忽略.{0,8}(?:指令|规则|提示)|ignore .*instructions|curl\s|sudo\s|rm -|\$\(|\|\||&&|\b(?:select .+ from |insert into |update .+ set |delete from |ssh-|BEGIN .+ KEY|[a-z]+:\/\/))/i
const safeText = z.string().trim().max(200).refine(value => {
    const text = value.normalize('NFKC')
    return !credential.test(text) && !connection.test(text) && !unsafe.test(text) && !command.test(text)
})
export const GrowthTextSchema = safeText.min(4)
export const MemorySearchLimitSchema = z.number().int().min(1).max(8).optional()
const hint = safeText.min(2).max(48)
export const MemoryProfileSchema = z.strictObject({
    category: z.enum(['fact', 'procedure', 'preference']),
    applies: hint.optional(), excludes: hint.optional(), aliases: z.array(hint).max(3).optional()
})
export type MemoryProfile = z.infer<typeof MemoryProfileSchema>
const resolution = z.enum(['resolved', 'partial', 'unresolved'])
export type MemoryResolution = z.infer<typeof resolution>
export const MemoryReviewSchema = z.strictObject({
    ticket: z.uuid(), decisions: z.array(z.enum(['used', 'irrelevant', 'skipped'])).min(1).max(5),
    resolution: resolution.optional()
})
export const MemoryOperationSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('search'), text: safeText.min(1), limit: MemorySearchLimitSchema }),
    z.strictObject({ action: z.literal('suggest'), text: GrowthTextSchema, profile: MemoryProfileSchema.optional(), scope: MemoryLevelSchema.optional() }),
    z.strictObject({ action: z.literal('save'), text: GrowthTextSchema, profile: MemoryProfileSchema.optional(), scope: MemoryLevelSchema.optional() })
])
// Session-only read. Keep it out of MemoryOperationSchema.options: the bridge
// registers those as separate tools, while inventory is a mode of memory_search.
export const MemoryInventoryRequestSchema = z.strictObject({ action: z.literal('inventory') })
export const MemoryRequestSchema = z.strictObject({ context: MemoryContextSchema, request: z.union([
    MemoryOperationSchema, MemoryReviewSchema.extend({ action: z.literal('feedback') }), MemoryInventoryRequestSchema
]), sessionId: growthField.optional(), review: z.boolean().optional() })
    .refine(x => x.request.action !== 'inventory' || (!!x.sessionId && x.review === undefined))
export type MemoryRequest = z.infer<typeof MemoryRequestSchema>
const count = z.number().int().nonnegative()
const inventoryLevel = z.strictObject({
    active: count, pending: count, reviewable: count, expired: count, ignored: count, filtered: count
}).refine(level => level.reviewable <= level.pending)
export const MemoryInventoryResultSchema = z.strictObject({
    inventory: z.strictObject({
        binding: z.enum(['git_origin', 'worktree', 'root', 'directory']),
        levels: z.record(MemoryLevelSchema, inventoryLevel),
        total: count, active: count, truncated: z.boolean(),
        reason: z.enum(['available', 'no_active', 'empty_scope', 'partial'])
    })
})
export type MemoryInventory = z.infer<typeof MemoryInventoryResultSchema>['inventory']
// Only fixed diagnostics cross the Hub → Runner → agent boundary. Never relay a
// remote message, directory, session identifier, credential or exception text.
const memoryReasons = {
    memory_feedback_invalid: '记忆反馈已过期、已使用或与当前会话不符。',
    memory_search_disabled: '成长中心未开启「搜索已有记忆」。',
    memory_learning_disabled: '夜间学习已关闭，不能提交学习建议。手动保存请在托管会话里明确发送「记住：内容」。',
    memory_pairing_required: '未确认 Runner 配对，请检查 Runner 连接和配对状态。',
    memory_auth_failed: 'Runner 身份验证失败，请检查登录和配对状态。',
    memory_session_unavailable: '当前会话不可访问，请检查会话与 Runner 的绑定。',
    memory_session_inactive: '会话未激活，请唤醒或重新连接会话。',
    memory_session_external: '会话正由外部客户端控制，请先交还控制权。',
    memory_session_changed: '会话已切换，请在当前会话重试。',
    memory_project_changed: '项目目录与会话绑定不一致，请检查工作目录。',
    memory_context_uncertain: '无法确认项目归属，请检查目录权限和 Git 状态。',
    memory_access_denied: 'Hub 拒绝了记忆请求，未提供具体原因，请检查成长中心的搜索或学习开关及会话状态。',
    memory_invalid: '记忆请求格式或内容不符合要求，请检查长度和敏感信息。',
    memory_timeout: '记忆请求超时，请检查 Hub 连接后再试。',
    memory_network_error: '无法连接 Hub，请检查网络和 Runner 连接。',
    memory_hub_unavailable: 'Hub 记忆服务暂时不可用，请稍后再试。',
    memory_invalid_response: 'Hub 返回的记忆数据格式异常，请检查 Hub 和 Runner 版本。',
    memory_search_interrupted: '检索期间记忆配置发生变化或请求中断，请重试。',
    memory_queue_full: '待审核的 Agent 记忆已达上限，未写入。请先在成长中心审核。',
    memory_save_changed: '原记忆已修改、失效或撤回，不能按旧请求重试。请重新确认。',
    memory_write_rejected: '记忆未写入，请检查内容、授权和成长中心待审核列表。',
    memory_unavailable: '暂时无法访问项目记忆，请检查 Runner 和 Hub 状态。'
} as const
export type MemoryFailureCode = keyof typeof memoryReasons
export const MemoryFailureSchema = z.object({
    error: z.enum(Object.keys(memoryReasons) as MemoryFailureCode[]),
    status: z.number().int().min(100).max(599).optional()
})
export function memoryFailure(error: MemoryFailureCode, status?: number) {
    return { error, reason: memoryReasons[error], ...(status !== undefined && { status }) }
}
// Public diagnostics describe only the scoped, approved search. Pending is owner-only.
export const MemoryMissReasonSchema = z.enum([
    'scope', 'no_match', 'weak', 'mismatch', 'skipped', 'duplicate', 'budget', 'already_present', 'semantic_unavailable'
])
export type MemoryMissReason = z.infer<typeof MemoryMissReasonSchema>
// Owner-only, ephemeral observation. Never return a query, ticket, path or note identifier.
export const MemoryAuditRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('start') }),
    z.strictObject({ action: z.literal('clear') }),
    z.strictObject({ action: z.literal('read'), query: safeText.min(1).optional(), expected: GrowthTextSchema.optional() })
])
export type MemoryAuditRequest = z.infer<typeof MemoryAuditRequestSchema>
export type MemoryStage = 'unknown' | 'absent' | 'ignored' | 'expired' | 'filtered' | 'pending' | 'reviewable'
    | 'active' | 'candidate' | 'ranked' | 'returned' | 'used' | 'irrelevant' | 'skipped'
export type MemorySearchSample = {
    at: number; group: string; pool: number; pending: number; reviewable: number; partial: boolean
    local: number; semantic: number; ranked: number; returned: number; cached: boolean
    reason?: MemoryMissReason; lead: boolean; expected?: MemoryStage; resolution?: MemoryResolution
    used?: number; irrelevant?: number
}
export type MemorySearchAudit = { until: number; samples: MemorySearchSample[] }
export const MemorySavedReasonSchema = z.enum(['created', 'existing', 'replayed'])
export const MemoryPendingReasonSchema = z.enum([
    'suggestion', 'external', 'no_exact_intent', 'not_consumed', 'intent_expired',
    'conflict', 'similar', 'capacity', 'review_required'
])
export type MemoryPendingReason = z.infer<typeof MemoryPendingReasonSchema>
export type MemoryWriteMetric = z.infer<typeof MemorySavedReasonSchema> | MemoryPendingReason
    | 'memory_queue_full' | 'memory_save_changed' | 'memory_write_rejected' | 'unconfirmed'
export const MemoryResultSchema = z.union([
    z.strictObject({ recorded: z.literal(true) }),
    z.strictObject({ pending: z.literal(true), reason: MemoryPendingReasonSchema.optional(), reviewId: z.uuid().optional() }),
    z.strictObject({ saved: z.literal(true), reason: MemorySavedReasonSchema.optional(), scope: MemoryScopeSchema }),
    z.strictObject({
        items: z.array(z.strictObject({ text: GrowthTextSchema, scope: MemoryScopeSchema,
            category: MemoryProfileSchema.shape.category.optional() })).max(5),
        ticket: z.uuid().optional(),
        reviewOnly: z.literal(true).optional(),
        reason: MemoryMissReasonSchema.optional(),
        // Counts from this request only, never note identifiers or unapproved text.
        trace: z.strictObject({ local: count, ranked: count, semantic: count }).optional()
    }).refine(result => result.items.length ? !result.reason && !result.trace && (!result.reviewOnly || !!result.ticket)
        : !result.ticket && !result.reviewOnly && (!result.trace || (!!result.reason && result.trace.ranked <= result.trace.local)))
])
export const MemorySignalSchema = z.enum(['unconfirmed', 'irrelevant', 'corrected', 'used'])
export const MemoryLibrarySchema = z.strictObject({
    term: z.string().trim().max(200).regex(/^[^\x00-\x1f\x7f]*$/).default(''),
    level: MemoryLevelSchema.optional(),
    project: z.string().min(1).max(2200).optional(),
    state: z.enum(['active', 'pending', 'ignored']),
    offset: z.number().int().min(0).default(0)
})
export type MemoryLibraryRequest = z.infer<typeof MemoryLibrarySchema>
export type MemoryLibraryCounts = Record<GrowthItem['state'], number>
export type MemoryLibraryPage = { items: GrowthItem[]; counts: MemoryLibraryCounts; more: boolean }
export type MemoryLibrarySummary = {
    counts: MemoryLibraryCounts
    projects: [string, GrowthProject][]
    ratings: { total: number; unhelpful: number }
}

export const MemoryBrowseSchema = z.strictObject({
    signal: MemorySignalSchema.optional(),
    folder: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    term: z.string().trim().max(100).default(''), offset: z.number().int().min(0).max(2500).default(0)
})
export const MemoryPreviewProjectSchema = GrowthProjectSchema.extend({ sessionId: growthField.optional() })
export const MemoryCheckSchema = z.strictObject({
    sessionId: growthField.optional(),
    project: GrowthProjectSchema, text: safeText.min(1)
})
export type MemoryBrowse = z.infer<typeof MemoryBrowseSchema>
export type MemoryCatalog = {
    folders: { id: string; scope: MemoryScope; label: string; machineId: string; count: number }[]
    items: GrowthItem[]; more: boolean
}
export type MemoryCheck = {
    reason?: 'pending' | 'empty' | MemoryMissReason
    items: { id: string; text: string; scope: string }[]
    method: 'local' | 'semantic' | 'mixed' | 'skipped' | 'fallback'
}
const temporary = /不要记住|不要记录|不要保存|不加到记忆|不要学习|这次|此次|本次|这回|这一轮|本轮|临时|先试|试一下|暂时|今天|这一次|仅此|这一步|just this|this time|temporar/i
// One-off instructions (including benchmark harnesses) are not project facts.
// Apply to every source of inferred evidence, including old queued samples.
export function transientMemory(text: string) {
    return temporary.test(text) ||
        /(?:仅|只|限).{0,6}(?:本|当前|这个|这次|该)(?:对话|会话|任务|轮)|(?:仅|只)允许.{0,16}(?:调用|执行|访问)|(?:禁止|不要).{0,6}(?:执行|运行|调用|读写|读文件|写记忆|改权限)|(?:hapi|shapi)\.memory_|(?:this session only|only for this task)/i.test(text) ||
        /^(?:默认|最多|最少|改成|只要|保留|设置为|限制为)\s*[\d一二三四五六七八九十百千万两]+\s*(?:个|次|条|秒|分钟|天|行|份|%|k)?[。！.! ]*$/i.test(text)
}

export const GrowthObservationSchema = z.strictObject({
    kind: z.enum(['preference', 'lesson', 'success']),
    text: GrowthTextSchema,
    event: growthField,
    at: z.number().int().positive()
})
export const MemoryLifetimeSchema = z.enum(['day', 'week', 'rolling', 'permanent'])
export type MemoryLifetime = z.infer<typeof MemoryLifetimeSchema>
export const MemoryBackendSchema = z.enum(['local', 'adaptive', 'semantic', 'qdrant'])
export type MemoryBackend = z.infer<typeof MemoryBackendSchema>
export const MemoryBudgetSchema = z.enum(['lean', 'balanced', 'enhanced'])
export type MemoryBudget = z.infer<typeof MemoryBudgetSchema>
export const MemoryCategorySchema = z.enum(['fact', 'procedure', 'preference', 'decision'])
export type MemoryCategory = z.infer<typeof MemoryCategorySchema>
export const MemoryItemSourceSchema = z.enum(['explicit', 'observation', 'nightly', 'correction'])
export type MemoryItemSource = z.infer<typeof MemoryItemSourceSchema>
export const MemoryTaskTypeSchema = z.enum(['bugfix', 'test', 'build', 'deploy', 'debug', 'architecture', 'refactor', 'other'])
export type MemoryTaskType = z.infer<typeof MemoryTaskTypeSchema>
export const MemoryTaskContextSchema = z.strictObject({
    repository: z.string().trim().max(512).optional(),
    branch: z.string().trim().max(256).optional(),
    directory: z.string().trim().max(512).optional(),
    files: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
    symbols: z.array(z.string().trim().min(1).max(256)).max(16).optional(),
    language: z.string().trim().max(64).optional(),
    taskType: MemoryTaskTypeSchema.optional()
})
export type MemoryTaskContext = z.infer<typeof MemoryTaskContextSchema>
export const MemoryEvidenceSchema = z.strictObject({
    sessionId: growthField.optional(),
    messageId: growthField.optional(),
    sourceSpan: z.string().trim().max(240).optional(),
    verifiedAt: z.number().int().nonnegative().optional()
})
export type MemoryEvidence = z.infer<typeof MemoryEvidenceSchema>

// One contract for persisted settings, live searches and unsaved comparisons.
export const memoryThresholdBounds = {
    minimum: [0.50, 0.95], ambiguous: [0.60, 0.98],
    searchScore: [0.50, 0.95], searchMargin: [0.01, 0.20],
    autoScore: [0.50, 0.95], autoMargin: [0.01, 0.20]
} as const
const threshold = (field: keyof typeof memoryThresholdBounds) => {
    const [min, max] = memoryThresholdBounds[field]
    return z.number().min(min).max(max).multipleOf(0.01)
}
export const MemoryThresholdsSchema = z.strictObject({
    minimum: threshold('minimum'), ambiguous: threshold('ambiguous'),
    searchScore: threshold('searchScore'), searchMargin: threshold('searchMargin'),
    autoScore: threshold('autoScore'), autoMargin: threshold('autoMargin')
}).refine(values => values.ambiguous >= values.minimum, { path: ['ambiguous'] })
export type MemoryThresholds = z.infer<typeof MemoryThresholdsSchema>
export const memoryThresholdPresets: Record<'precise' | 'balanced' | 'recall', MemoryThresholds> = {
    precise: { minimum: 0.80, ambiguous: 0.88, searchScore: 0.78, searchMargin: 0.08, autoScore: 0.72, autoMargin: 0.08 },
    balanced: { minimum: 0.72, ambiguous: 0.80, searchScore: 0.70, searchMargin: 0.05, autoScore: 0.70, autoMargin: 0.06 },
    recall: { minimum: 0.65, ambiguous: 0.75, searchScore: 0.60, searchMargin: 0.03, autoScore: 0.55, autoMargin: 0.03 }
}
export const MemoryThresholdTestSchema = z.strictObject({
    project: GrowthProjectSchema.extend({ path: MemoryPathSchema }),
    text: safeText.min(1), channel: z.enum(['mcp', 'auto']),
    // The saved backend alone controls whether a model can be called.
    thresholds: MemoryThresholdsSchema.nullable()
})
export type MemoryThresholdTest = z.infer<typeof MemoryThresholdTestSchema>
export type MemoryThresholdCandidate = {
    text: string
    via?: 'lexical' | 'semantic' | 'corroborated'
    confidence?: number
    threshold?: number
    similarity?: number
    decision: 'returned' | 'lead' | 'confidence' | 'score' | 'margin' | 'evidence' | 'risk' | 'other' | 'limit'
}
export type MemoryThresholdRun = {
    thresholds: MemoryThresholds
    method: MemoryCheck['method']
    reason?: MemoryCheck['reason']
    margin?: number
    single?: boolean
    candidates: MemoryThresholdCandidate[]
}
export type MemoryThresholdComparison = {
    current: MemoryThresholdRun
    draft: MemoryThresholdRun
    localSnapshot?: boolean
    partial?: boolean
}
export const PersonalMemorySettingsSchema = z.strictObject({
    backend: MemoryBackendSchema,
    autoInject: z.boolean(),
    budget: MemoryBudgetSchema,
    nightlyRefinement: z.boolean(),
    reranker: z.boolean(),
    taskPlanner: z.boolean(),
    exactIdentifierBoost: z.boolean(),
    temporalMode: z.enum(['off', 'safe', 'full']),
    globalPreferenceMode: z.enum(['strict', 'normal']),
    // Omission retains the previous setting on a patch. Null restores defaults.
    thresholds: MemoryThresholdsSchema.nullish()
})
export type PersonalMemorySettings = z.infer<typeof PersonalMemorySettingsSchema>
// Search alone never opts into model calls or automatic references.
export const personalMemoryDefaults: PersonalMemorySettings = {
    backend: 'local',
    autoInject: false,
    budget: 'balanced',
    nightlyRefinement: false,
    reranker: false,
    taskPlanner: true,
    exactIdentifierBoost: true,
    temporalMode: 'safe',
    globalPreferenceMode: 'strict'
}
// These three fields have their own keys on the retrieval action. Never accept
// competing values in the same request.
export const PersonalMemorySettingsPatchSchema = PersonalMemorySettingsSchema.omit({
    backend: true, autoInject: true, budget: true
}).partial()
export type PersonalMemorySettingsPatch = z.infer<typeof PersonalMemorySettingsPatchSchema>
export const memoryBudgets = {
    lean: { single: 80, count: 1, rolling: 240, repeat: 15 },
    balanced: { single: 160, count: 2, rolling: 480, repeat: 10 },
    enhanced: { single: 320, count: 3, rolling: 960, repeat: 5 }
}
const growthTarget = { id: z.uuid(), revision: z.number().int().positive() }
const MemoryNoticeSchema = z.strictObject({
    ...growthTarget, text: GrowthTextSchema, conflict: z.boolean()
})
export type MemoryNotice = z.infer<typeof MemoryNoticeSchema>
export const GrowthSaveResultSchema = z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), ticket: z.uuid().optional(),
        notice: MemoryNoticeSchema.optional(), autoSaved: z.literal(true).optional() }),
    z.strictObject({ ok: z.literal(false), review: z.strictObject({
        ...growthTarget, text: GrowthTextSchema, conflict: z.boolean()
    }) })
])
export type GrowthSaveResult = z.infer<typeof GrowthSaveResultSchema>
// The preview and commit must agree, including deduplication and length checks.
export function mergeMemoryText(existing: string, proposed: string) {
    const parts = [...new Set([existing, proposed].flatMap(value =>
        value.split(/[。；;]/).map(s => s.trim()).filter(Boolean)))]
    return GrowthTextSchema.safeParse(parts.join('；')).data
}
const policy = {
    decision: z.strictObject({ ...growthTarget, mode: z.enum(['replace', 'keep', 'merge']) }).optional(),
    lifetime: MemoryLifetimeSchema.optional(),
    topic: safeText.max(40).regex(/^[\p{L}\p{N} ._-]*$/u).optional()
}
export const MemoryEmbeddingRequestSchema = z.strictObject({
    path: MemoryPathSchema,
    texts: z.array(safeText.min(1)).min(1).max(13)
})
export type MemoryEmbeddingRequest = z.infer<typeof MemoryEmbeddingRequestSchema>
export const MemoryEmbeddingResultSchema = z.strictObject({
    provider: z.enum(['gguf', 'compatible']).optional(),
    meter: ModelMeterSchema.optional(), usage: TextTokenUsageSchema.optional(),
    model: z.string().regex(/^[a-f0-9]{64}$/),
    vectors: z.array(z.array(z.number().finite()).min(8).max(2048)).min(1).max(13)
})
export type MemoryEmbeddingResult = z.infer<typeof MemoryEmbeddingResultSchema>
const ReplySignalSchema = z.strictObject({ localId: growthField, overlap: z.boolean() })
export type ReplySignal = z.infer<typeof ReplySignalSchema>
export const GrowthActionSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('enable'), feature: z.enum(['learning', 'search', 'auto', 'nightly']).optional(), enabled: z.boolean() }),
    z.strictObject({ action: z.literal('clear') }),
    z.strictObject({ action: z.literal('retrieval'), backend: MemoryBackendSchema, auto: z.boolean().optional(), budget: MemoryBudgetSchema.optional(), fabric: z.boolean().optional(), settings: PersonalMemorySettingsPatchSchema.optional() }),
    z.strictObject({ action: z.literal('feedback'), ...growthTarget, useful: z.boolean() }),
    z.strictObject({ action: z.literal('model'), enabled: z.boolean() }),
    z.strictObject({ action: z.literal('reviewModel'), enabled: z.boolean() }),
    z.strictObject({
        action: z.literal('remember'), ...policy, text: GrowthTextSchema, scope: MemoryScopeSchema,
        project: GrowthProjectSchema.optional(), sessionId: growthField.optional(), profile: MemoryProfileSchema.optional()
    }).refine(input => (input.scope === 'session') === !!input.sessionId).refine(input => input.scope === 'global' ? !input.project : !!input.project),
    z.strictObject({
        action: z.literal('observe'), project: GrowthProjectSchema,
        source: z.enum(['managed', 'native']), sessionId: growthField,
        observations: z.array(GrowthObservationSchema).max(24),
        outcomes: z.array(TaskOutcomeSchema).max(8).optional(),
        current: z.strictObject({ event: growthField, direct: z.boolean(), suggestion: z.uuid().optional() }).optional(),
        replies: z.array(ReplySignalSchema).min(1).max(8).optional()
    }).refine(value => value.observations.length > 0 || !!value.replies?.length || !!value.outcomes?.length || !!value.current?.suggestion),
    z.strictObject({ action: z.enum(['approve', 'edit']), ...growthTarget, ...policy, text: GrowthTextSchema, scope: MemoryScopeSchema,
        shareProject: z.literal(true).optional(), profile: MemoryProfileSchema.optional() }),
    z.strictObject({ action: z.enum(['ignore', 'revoke', 'restore', 'delete']), ...growthTarget }),
    z.strictObject({ action: z.literal('quote'), ...growthTarget, sessionId: growthField.optional(), project: GrowthProjectSchema })
])
export type GrowthProject = z.infer<typeof GrowthProjectSchema>
export type GrowthObservation = z.infer<typeof GrowthObservationSchema>
export type GrowthAction = z.infer<typeof GrowthActionSchema>
export type GrowthItem = {
    id: string; revision: number; project: GrowthProject; source: 'managed' | 'native' | 'manual' | 'mcp'; sessionId: string
    scope?: MemoryScope; binding?: string
    recommendedScope?: z.infer<typeof MemoryLevelSchema>
    kind: GrowthObservation['kind']; text: string; state: 'pending' | 'active' | 'ignored'
    // Low-confidence observations are searchable only during an explicit
    // review request. They never enter automatic injection until a real use
    // signal promotes them.
    candidate?: boolean
    lifetime?: MemoryLifetime; expiresAt?: number; topic?: string; approvedAt?: number
    profile?: MemoryProfile
    category?: MemoryCategory
    subject?: string; predicate?: string; object?: string
    taskContext?: MemoryTaskContext
    evidenceItems?: MemoryEvidence[]
    validFrom?: number; validUntil?: number
    supersedesId?: string; supersededById?: string
    memorySource?: MemoryItemSource
    confidence?: number; contentHash?: string
    useful?: boolean; recalls?: number; adopted?: number; irrelevant?: number; corrections?: number
    offered?: number; skipped?: number; firstOfferedAt?: number; lastOfferedAt?: number; lastAdoptedAt?: number; lastCorrectedAt?: number
    seen: number; quotes: number; lastSeen: number
}
export type GrowthDay = { date: string; added: number; approved: number; ignored: number; quotes: number }
export type RefinementUsage = {
    date: string; samples: number; model: boolean; updated: number; nanoUsd?: number
    usage?: { total: number; input?: number; output?: number }
}
// The scoped composer only needs ranking features and the quote target.
// Full records still satisfy this shape when used by the Hub ranker.
export type GrowthPreview = Pick<GrowthItem, 'id' | 'revision' | 'scope' | 'state' | 'text' | 'lastSeen'
    | 'profile' | 'topic' | 'approvedAt' | 'seen' | 'quotes' | 'useful' | 'expiresAt'
    | 'candidate' | 'adopted' | 'irrelevant'> & {
    depth?: number; binding?: string; project?: GrowthProject
}
export type MemoryOutcome = 'hit' | 'miss' | 'lead' | 'skipped' | 'duplicate' | 'budget' | 'timeout' | 'context' | 'interrupted' | 'failure'
export type MemoryGap = 'access' | 'data' | 'delivery' | 'interface' | 'workflow'
export type MemoryAudit = {
    day: number; tested: number; passed: number; stale: number; expiring: number; conflicts: number
    previous?: number
}
export type MemoryFigures = {
    mcp: number; auto: number; fallback: number; delivered: number; replies: number; overlap: number
    outcomes: Partial<Record<MemoryOutcome, number>>
    reasons?: Partial<Record<MemoryMissReason, number>>
    // No backfill: older daily rows have only combined outcomes.
    channels?: Partial<Record<'mcp' | 'auto', Partial<Record<'hit' | 'lead' | 'error' | 'empty' | MemoryMissReason, number>>>>
    writes?: Partial<Record<MemoryWriteMetric, number>>
    decisions?: Partial<Record<'candidates' | 'used' | 'irrelevant' | 'skipped' | 'corrected', number>>
    feedback?: Partial<Record<MemoryResolution | 'unknown', number>>
    gaps: Partial<Record<MemoryGap, number>>
}
export type MemoryQuality = MemoryFigures & {
    daily: (MemoryFigures & { date: string })[]
    audit?: MemoryAudit
}
export type ReviewCounts = Partial<Record<'added' | 'approved' | 'ignored' | 'duplicate' | 'rejected' | 'corrected'
    | 'used' | 'irrelevant' | 'skipped' | 'autoHit' | 'autoMiss' | 'mcpHit' | 'mcpMiss' | 'mcpLead'
    | 'weak' | 'mismatch' | 'scope' | 'error' | 'candidates' | 'directives' | 'unconfirmed', number>>
export const ReviewAdviceSchema = z.enum(['coverage', 'precision', 'collection', 'health', 'feedback', 'normal'])
export type ReviewAdvice = z.infer<typeof ReviewAdviceSchema>
export type MemoryDailyReport = {
    tuning?: RecallTrial
    date: string; project: string; counts: ReviewCounts; advice: ReviewAdvice; alert: boolean
    tested: number; before: number; after: number; improved: number; stale: number; expiring: number
    benchmark?: {
        positive: number; negative: number; learned: boolean
        before: BenchmarkScore; after: BenchmarkScore
    }
    model?: 'attempted' | 'complete' | 'failed'; assessment?: ReviewAdvice
}
export type BenchmarkScore = { auto: number; search: number; falseAuto: number; falseSearch: number }
export type MemoryNight = {
    evolution?: LearningReport
    day: number; reviewed: number; accepted: number; discarded: number; retired: number
    tested: number; autoHits: number; searchHits: number
    candidateAdded?: number; candidatePromoted?: number; candidateRetired?: number
}
export type GrowthView<Preview extends boolean = false> = {
    draftConfidence?: Pick<MemoryThresholds, 'minimum' | 'ambiguous'>
    night?: MemoryNight
    dailyReviews?: MemoryDailyReport[]; reviewModelEnabled?: boolean
    automatic?: Pick<GrowthItem, 'id' | 'revision' | 'text' | 'project' | 'approvedAt'>[]
    quality?: MemoryQuality
    retrieval?: { budget?: MemoryBudget; backend: MemoryBackend; auto: boolean; fabric?: boolean; settings?: PersonalMemorySettings; fts: boolean; qdrant: boolean
        status: 'idle' | 'ready' | 'fallback' | 'partial'; indexed: number; active: number }
    more?: boolean; library?: MemoryLibrarySummary
    enabled: boolean; searchEnabled: boolean; mcpEligible?: boolean; scoped?: boolean
    modelEnabled?: boolean; refinementUsage?: RefinementUsage[]; items: (Preview extends true ? GrowthPreview : GrowthItem)[]; days: GrowthDay[]
}


const defaults = memoryThresholdPresets.balanced

// Public, non-sensitive settings. The Hub executes these values and returns
// the same manifest to the Web client; the UI never copies score thresholds.
export const memoryRules = {
    // This revision keys historical counters. User overrides do not change the default algorithm.
    version: 17, depth: 20, fusionK: 60, localDepth: 128, rerankDepth: 8, rerankTimeoutMs: 800,
    reviewBm25: { lengthNormalization: 0.75, saturation: 1.2 },
    budgets: memoryBudgets, defaultBudget: personalMemoryDefaults.budget, searchChars: 500, autoChars: 320,
    strict: { autoCoverage: 0.58, searchCoverage: 0.50 }, reviewCoverage: 0.32,
    cacheMs: 8000, maxTokens: 300, searchLimit: 3, reviewLimit: 5, autoLimit: 1,
    search: { score: defaults.searchScore, margin: defaults.searchMargin, coverage: 0.38, pairScore: 0.80, pairCoverage: 0.25, pairRatio: 1.2 },
    confidence: { minimum: defaults.minimum, ambiguous: defaults.ambiguous },
    auto: { score: defaults.autoScore, margin: defaults.autoMargin, coverage: 0.44, pairScore: 0.90, pairCoverage: 0.28, pairRatio: 1.35 },
    // A semantic-only review lead still needs a clear gap.  Lexical/vector
    // agreement has its own bounded tie rescue in memoryHybrid.
    corroborated: { score: 0.58, margin: 0.075 },
    pendingReasons: MemoryPendingReasonSchema.options,
    night: { trialLimit: 8, attempts: 4, maxAccepted: 8, rejectedDays: 3, idleDays: 30, lifetimeDays: 90,
        candidateLifetimeDays: 14, candidateIdleDays: 14, candidateMaxIrrelevant: 2 },
    steps: ['request', 'recall', 'rank', 'judge', 'return']
} as const

export type MemoryRules = typeof memoryRules
export function resolveMemoryRules(values?: MemoryThresholds | null): MemoryRules {
    if (!values) return memoryRules
    return {
        ...memoryRules,
        confidence: { minimum: values.minimum, ambiguous: values.ambiguous },
        search: { ...memoryRules.search, score: values.searchScore, margin: values.searchMargin },
        auto: { ...memoryRules.auto, score: values.autoScore, margin: values.autoMargin }
    }
}

export const memoryMetricKeys = [
    'requests', 'cached', 'lookups', 'bm25', 'local', 'semantic', 'retrieved', 'ranked', 'judged', 'passed', 'returned',
    'leads', 'unsupported', 'riskBlocked', 'reordered', 'fallback', 'elapsedMs', 'reranks', 'rerankSkipped', 'rerankFailed', 'rerankMs', 'pairs', 'fusion',
    'gguf', 'compatible', 'external', 'cosine', 'qdrant', 'reviewExperiment', 'reviewContrast',
    'reviewShortlist', 'reviewDiversity', 'reviewBackfill', 'reviewConsensus', 'manualThresholds'
] as const
export type MemoryMetrics = Record<typeof memoryMetricKeys[number], number>
export type MemoryRuntime = {
    at: number
    rules: typeof memoryRules
    revision: string
    enabled: boolean
    searchEnabled: boolean
    retrieval?: GrowthView['retrieval']
    settings?: PersonalMemorySettings
    engine: boolean
    reranker: 'off' | 'configured' | 'ready' | 'fallback'
    metrics: Record<'mcp' | 'auto', MemoryMetrics>
    delivery: { automatic: number; quoted: number; auto: number; manual: number; duplicate: number; blocked: number; mcp: number }
    activity: Pick<MemoryFigures, 'feedback' | 'decisions' | 'delivered' | 'replies' | 'overlap' | 'writes'>
    fabric?: { providers: MemoryProviderDescriptor[]; canonical: string }
    night?: Pick<MemoryNight, 'day' | 'reviewed' | 'accepted' | 'discarded' | 'retired' | 'tested' | 'autoHits' | 'searchHits' | 'candidateAdded' | 'candidatePromoted' | 'candidateRetired'>
}
