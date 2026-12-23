import type { Project, ProjectBoard, ProjectCreate, ProjectCommand } from '@hapi/protocol/schemas'
import { McpSettingsResultSchema, type McpSettingsRequest } from '@hapi/protocol/schemas'
import { LearningBoardSchema, type LearningPolicyChange, CapabilityObservationSummarySchema, GrowthTextSchema, RemoteHostsResultSchema, GrowthSaveResultSchema, GrowthCostsSchema, type GrowthCostPeriod } from '@hapi/protocol/schemas'
import { ScenarioViewSchema, type ScenarioChange } from '@hapi/protocol/schemas'
import { RunnerResourcesSchema, type RunnerResourceRequest } from '@hapi/protocol/schemas'
import { CreateMachineDirectoryResultSchema, type CreateMachineDirectoryRequest } from '@hapi/protocol/schemas'
import { CodexResetResultSchema, type CodexResetRequest, type CodexResetResult } from '@hapi/protocol/schemas'
import type { PredictionActivity, PredictionFeedback, PredictionMetric } from '@hapi/protocol/schemas'
import { ManagedCodexFollowUpResultSchema, type ManagedCodexFollowUpRequest, type ManagedCodexFollowUpResult } from '@hapi/protocol/schemas'
import type { GitPushReceipt, PipelineGithubAccount, PipelineConnection, PipelineConnectionInput, PipelineCardProvider, PipelineGitTarget, PipelineOverview, PipelineProvider, PipelinePush, PipelineRun } from '@hapi/protocol/schemas'
import { CodexRuntimePolicySchema, type CodexRuntimeRequest, type CodexRuntimeAdopt, type WechatStatus } from '@hapi/protocol/schemas'
import { ProxyNodesResultSchema, type ProxyNodesRequest, SystemVpnResultSchema, type SystemVpnRequest } from '@hapi/protocol/schemas'
import {
    PREDICTION_TIMEOUT_MS, PredictionUsageSchema, type PredictionPrefetch, PromptPredictionSchema, type PromptPredictionInput, TextApiPreviewSchema, TextApiResultSchema, TextApiSettingsResultSchema, type PromptOptimizeInput, type TextApiSettingsRequest
} from '@hapi/protocol/schemas'
import type { GitWorktreeRequest, GitWorktreeResult } from '@hapi/protocol/schemas'
import { SessionCleanupPreviewSchema, SessionCleanupResultSchema, type SessionCleanupRequest } from '@hapi/protocol/schemas'
import { RuleIndexSchema, RuleOptionsSchema, RuleRunSchema, RuleMatchSchema, type EventRuleConfig } from '@hapi/protocol/schemas'
import { AutomationIndexSchema, AutomationSchema, DeliveryPreviewSchema, type AutomationAction, type AutomationConfig } from '@hapi/protocol/schemas'
import type { PromptTemplate, PromptTemplateInput } from '@hapi/protocol/schemas'
import { HandoffPageSchema, HandoffTargetsSchema, type HandoffTurnsInput } from '@hapi/protocol/schemas'
import type { CreateWorkTasks, WorkConflict, WorkCoordination, WorkDay, WorkDraftInput, WorkEvidenceReviewInput, WorkHandoffInput, WorkHandoffLink, WorkPlanInput, WorkPlanNode, WorkReportStatus, WorkSchedule, WorkTask } from '@hapi/protocol/schemas'
import type { OpenLocalServiceRequest, OpenLocalServiceResponse } from '@hapi/protocol/localServices'
import type { NativeCodexSessionControlAction, NativeCodexSessionControlResponse } from '@hapi/protocol/codexSessionControl'
import type { Monitor, MonitorConfig, MonitorDetail, MonitorRequest } from '@hapi/protocol/monitoring'
import type { SessionGroup, SessionGroupInput, SessionGroupSource, SessionGroupsResponse } from '@hapi/protocol/sessionGroups'
import type { SessionLabelSource, SessionLabelsResponse } from '@hapi/protocol/sessionLabels'
import type { SessionPinSource, SessionPinsResponse } from '@hapi/protocol/sessionPins'
import type { KanbanOrder, KanbanOrderInput } from '@hapi/protocol/kanbanOrder'
import { DataCardSchema, DataPageSchema, type DataImport, type DataQuery } from '@hapi/protocol/schemas'
import { MfaSnapshotSchema, type MfaWrite } from '@hapi/protocol/schemas'
import type { AttachmentMetadata, AuthResponse, CodexLocalSessionsResponse, CodexLocalSessionContextResponse, CodexLocalSessionComposerCapabilitiesResponse, CodexLocalSessionSnapshotReadResponse, CodexLocalSessionSnapshotVersion, CodexLocalSessionStatusResponse, CodexManagedSessionTargetResponse, ArchiveCodexLocalSessionResponse, DiscardCodexLocalSessionMessageResponse, ForkCodexLocalSessionResponse, SendCodexLocalSessionMessageResponse, CodexDuplicateSessionsResponse, CodexMergeDuplicateSessionsResponse, CodexDesktopScriptResponse, CodexDesktopSyncRequest, CodexDesktopStatusResponse, CodexControlRecoveryResponse, CodexCollaborationMode, FileSearchResponse, MachinesResponse, MessagesResponse, OpenVikingContextListResponse, OpenVikingContextReadResponse, OpenVikingStatusResponse, OpenVikingMetricsResponse, OpenVikingQualityResponse, OpenVikingSearchResponse, PermissionMode, PushSubscriptionPayload, PushUnsubscribePayload, PushVapidPublicKeyResponse, DeliverShareFeedbackResponse, RevokeShareResponse, ShareContentResponse, ShareFeedbackResponse, ShareResponse, SharesResponse, SlashCommandsResponse, SkillsResponse, SpawnResponse, VisibilityPayload, HapiSessionExport, SessionResponse, SessionsResponse } from '@/types/api'
import { SkillContentResponseSchema, type SkillContentResponse } from '@hapi/protocol/schemas'
import type { CodexSubscriptionLimitsResponse, CodexModelsResponse, CursorMigrateOutcome, CursorMigrateToAcpRequest, CursorModelsResponse, DeleteUploadResponse, FileReadResponse, GitBranchResponse, GitBranchesResponse, GitCommandResponse, ListDirectoryResponse, MachineListDirectoryResponse, MachinePathsExistsResponse, MachineGitBranchCreateRequest, MachineGitBranchCommitRequest, MachineGitBranchFetchRequest, MachineGitBranchPushRequest, MachineGitBranchSwitchRequest, MachineGitBranchUpdateRequest, OpencodeModelsResponse, OpencodeReasoningEffortResponse, CreateSideSessionResponse, ReopenSessionResponse, RenameNativeCodexSessionResponse, UploadFileResponse } from '@hapi/protocol/apiTypes'
import type { AgentFlavor, ManagedSkillControlResponse, NativeCodexAttachmentDeleteResponse, NativeCodexAttachmentStageResponse } from '@hapi/protocol'
import type { FeatureUsageSummary } from '@hapi/protocol'
import {
    DecisionListResponseSchema,
    DecisionResponseSchema,
    DecisionSubmitResponseSchema,
    type DecisionSubmission,
    type DecisionRequest,
    type DecisionSubmitResponse,
} from '@hapi/protocol'
import type { CancelMessageResponse, DingTalkBindingStatus, DingTalkBotInput, DingTalkBotsResponse, DingTalkBotUpdate, DingTalkPairingRequest, DingTalkPairingView } from '@hapi/protocol/schemas'
import { readImageResponseBlob, type ImageDownloadProgressListener } from '@/lib/image-download-progress'
import {
    CodexManagedSessionTargetResponseSchema,
    CommandWatchResponseSchema,
    ZenPluginStatusSchema,
    type CommandWatchRequest,
    type CommandWatchResponse
} from '@hapi/protocol/schemas'

type ApiClientOptions = {
    baseUrl?: string
    getToken?: () => string | null
    onUnauthorized?: () => Promise<string | null>
    requestTimeoutMs?: number
    useCookieSession?: boolean
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const UPLOAD_REQUEST_TIMEOUT_MS = 5 * 60 * 1000

type MonitorsResponse = { monitors: Monitor[] }
type MonitorResponse = { monitor: MonitorDetail }
type CreateMonitorResponse = MonitorResponse & { token: string | null }
type RotateMonitorTokenResponse = { token: string }
type MonitorAcceptedResponse = { accepted: true; deferred?: boolean }
type ParseMonitorCurlResponse = { request: MonitorRequest }
export type MonitorSessionTargetResponse = {
    config: MonitorConfig
    target: { type: 'managed' | 'native-codex'; sessionId: string; title: string }
}

type ErrorPayload = {
    error?: unknown
    code?: unknown
}

function parseErrorCode(bodyText: string): string | undefined {
    try {
        const parsed = JSON.parse(bodyText) as ErrorPayload
        if (typeof parsed.code === 'string') return parsed.code
        if (typeof parsed.error === 'string') return parsed.error
        return undefined
    } catch {
        return undefined
    }
}

function parseErrorMessage(bodyText: string): string | undefined {
    try {
        const parsed = JSON.parse(bodyText) as ErrorPayload
        return typeof parsed.error === 'string' ? parsed.error : undefined
    } catch {
        return undefined
    }
}

export class ApiError extends Error {
    status: number
    code?: string
    body?: string

    constructor(message: string, status: number, code?: string, body?: string) {
        super(message)
        this.name = 'ApiError'
        this.status = status
        this.code = code
        this.body = body
    }
}

async function readPromptReply(response: Response, onPreview: (text: string) => void): Promise<{ text: string }> {
    if (!response.body || !response.headers.get('Content-Type')?.includes('application/x-ndjson')) {
        const result = TextApiResultSchema.parse(await response.json())
        if ('code' in result) throw new ApiError('Could not rewrite draft', 502, result.code)
        return result
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) throw new ApiError('Incomplete rewrite', 502, 'text_api_response')
            const frames = (pending + decoder.decode(value, { stream: true })).split('\n')
            pending = frames.pop() ?? ''
            if (pending.length > 128_000) throw new ApiError('Invalid rewrite', 502, 'text_api_response')
            for (const line of frames) {
                if (!line.trim()) continue
                const data: unknown = JSON.parse(line)
                const preview = TextApiPreviewSchema.safeParse(data)
                if (preview.success) { onPreview(preview.data.preview); continue }
                const result = TextApiResultSchema.safeParse(data)
                if (result.success && 'text' in result.data) return result.data
                const code = typeof data === 'object' && data !== null && 'code' in data && typeof data.code === 'string'
                    ? data.code : 'text_api_response'
                throw new ApiError('Could not rewrite draft', 502, code)
            }
        }
    } finally {
        void reader.cancel().catch(() => {})
    }
}

export class ApiClient {
    // Opaque, single-use provenance. Never scan or cache the user's draft.
    private readonly memoryTickets = new Map<string, string>()

    rememberQuote(sessionId: string, ticket: string) {
        this.memoryTickets.delete(sessionId)
        this.memoryTickets.set(sessionId, ticket)
        if (this.memoryTickets.size > 32) this.memoryTickets.delete(this.memoryTickets.keys().next().value!)
    }

    private quoteTicket(sessionId: string, text: string) {
        return text.includes('〔SHAPI · ') ? this.memoryTickets.get(sessionId) : undefined
    }

    async eventRules(signal?: AbortSignal) {
        return RuleIndexSchema.parse(await this.request('/api/automations/rules', { signal }))
    }

    async ruleOptions(signal?: AbortSignal, sessionId?: string) {
        const query = sessionId === undefined ? '' : '?sessionId=' + encodeURIComponent(sessionId)
        return RuleOptionsSchema.parse(await this.request('/api/automations/rules/options' + query, { signal }))
    }

    async ruleHistory(id: string, before?: number, signal?: AbortSignal) {
        const url = '/api/automations/rules/' + encodeURIComponent(id) + '/history'
        return RuleRunSchema.array().parse(await this.request(before ? url + '?before=' + before : url, { signal }))
    }

    async previewRule(config: EventRuleConfig, taskId?: string, id?: string) {
        return RuleMatchSchema.parse(await this.request('/api/automations/rules/preview' + (id ? '/' + encodeURIComponent(id) : ''), {
            method: 'POST', body: JSON.stringify({ config, taskId })
        }))
    }

    saveRule(config: EventRuleConfig, id?: string) {
        return this.request('/api/automations/rules/save' + (id ? '/' + encodeURIComponent(id) : ''), {
            method: 'POST', body: JSON.stringify(config)
        })
    }

    toggleRule(id: string, enabled: boolean) {
        return this.request('/api/automations/rules/' + encodeURIComponent(id) + '/toggle', {
            method: 'POST', body: JSON.stringify({ enabled })
        })
    }

    deleteRule(id: string) {
        return this.request('/api/automations/rules/' + encodeURIComponent(id), { method: 'DELETE' })
    }

    async getAutomations(sessionId?: string, signal?: AbortSignal) {
        const path = sessionId === undefined ? '/api/automations' : '/api/automations/session/' + encodeURIComponent(sessionId)
        return AutomationIndexSchema.parse(await this.request(path, { signal }))
    }

    async getAutomation(id: string, signal?: AbortSignal) {
        return AutomationSchema.parse(await this.request('/api/automations/' + encodeURIComponent(id), { signal }))
    }

    async previewDelivery(config: AutomationConfig, signal?: AbortSignal) {
        return DeliveryPreviewSchema.parse(await this.request('/api/automations/preview-delivery', {
            method: 'POST', body: JSON.stringify(config), signal
        }, 1))
    }

    async saveAutomation(config: AutomationConfig, id?: string) {
        return AutomationSchema.parse(await this.request('/api/automations/save' + (id ? '/' + encodeURIComponent(id) : ''), {
            method: 'POST', body: JSON.stringify(config)
        }))
    }

    async automationAction(id: string, action: AutomationAction) {
        return AutomationSchema.parse(await this.request('/api/automations/' + encodeURIComponent(id) + '/action', {
            method: 'POST', body: JSON.stringify(action)
        }))
    }

    deleteAutomation(id: string) {
        return this.request('/api/automations/' + encodeURIComponent(id), { method: 'DELETE' })
    }

    async refineMemory(target: { id: string; revision: number }) {
        const result = await this.request<{ text: string }>('/api/growth/refine', {
            method: 'POST', body: JSON.stringify({ ...target, confirm: true })
        })
        return GrowthTextSchema.parse(result.text)
    }

    async capabilityObservations(signal?: AbortSignal) {
        return CapabilityObservationSummarySchema.parse(await this.request('/api/growth/capability-observations', { signal }))
    }

    async scenarios(signal?: AbortSignal) {
        return ScenarioViewSchema.parse(await this.request('/api/growth/scenarios', { signal }))
    }

    changeScenario(input: ScenarioChange) {
        return this.request<{ ok: true }>('/api/growth/scenarios', { method: 'POST', body: JSON.stringify(input) })
    }

    getMemoryRuntime(signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').MemoryRuntime>('/api/growth/memory-runtime', { signal })
    }

    async getLearningBoard(signal?: AbortSignal) {
        return LearningBoardSchema.parse(await this.request('/api/growth/learning', { signal }))
    }

    saveLearningPolicy(input: LearningPolicyChange) {
        return this.request<{ ok: true }>('/api/growth/learning', { method: 'POST', body: JSON.stringify(input) })
    }

    async getGrowthCosts(period: GrowthCostPeriod, offset: number, signal?: AbortSignal) {
        const data = await this.request<unknown>('/api/growth/costs?period=' + period + '&offset=' + offset, { signal })
        return GrowthCostsSchema.parse(data)
    }

    getGrowth<Preview extends boolean>(activeOnly: Preview, signal?: AbortSignal, project?: import('@hapi/protocol/schemas').GrowthProject): Promise<import('@hapi/protocol/schemas').GrowthView<Preview>> {
        if (activeOnly && project) return this.request('/api/growth/active', { method: 'POST', body: JSON.stringify(project), signal })
        return this.request(activeOnly ? '/api/growth?active=1' : '/api/growth?overview=1', { signal })
    }

    memoryReview(id: string, signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').GrowthItem>('/api/growth/review/' + encodeURIComponent(id), { signal })
    }

    memoryLibrary(input: import('@hapi/protocol/schemas').MemoryLibraryRequest, signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').MemoryLibraryPage>('/api/growth/library',
            { method: 'POST', body: JSON.stringify(input), signal })
    }

    memoryCatalog(input: import('@hapi/protocol/schemas').MemoryBrowse, signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').MemoryCatalog>('/api/growth/catalog',
            { method: 'POST', body: JSON.stringify(input), signal })
    }

    checkMemory(project: import('@hapi/protocol/schemas').GrowthProject, text: string, signal?: AbortSignal, sessionId?: string) {
        return this.request<import('@hapi/protocol/schemas').MemoryCheck>('/api/growth/check',
            { method: 'POST', body: JSON.stringify({ project, text, sessionId }), signal })
    }

    testMemoryThresholds(input: import('@hapi/protocol/schemas').MemoryThresholdTest, signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').MemoryThresholdComparison>('/api/growth/threshold-test',
            { method: 'POST', body: JSON.stringify(input), signal })
    }

    memorySearchAudit(input: import('@hapi/protocol/schemas').MemoryAuditRequest) {
        return this.request<import('@hapi/protocol/schemas').MemorySearchAudit>('/api/growth/search-audit',
            { method: 'POST', body: JSON.stringify(input) })
    }

    async growthAction(action: import('@hapi/protocol/schemas').GrowthAction) {
        return GrowthSaveResultSchema.parse(await this.request<unknown>('/api/growth', { method: 'POST', body: JSON.stringify(action) }))
    }

    getProjects(signal?: AbortSignal): Promise<Project[]> {
        return this.request('/api/projects', { signal })
    }

    getProject(id: string, ticket?: string, signal?: AbortSignal, progress = false): Promise<ProjectBoard> {
        const params = new URLSearchParams()
        if (ticket) params.set('ticket', ticket)
        if (progress) params.set('progress', '1')
        return this.request('/api/projects/' + encodeURIComponent(id) + (params.size ? '?' + params : ''), { signal })
    }

    createProject(input: ProjectCreate): Promise<Project> {
        return this.request('/api/projects', { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 65000)
    }

    projectCommand(id: string, input: ProjectCommand, pm?: string): Promise<{ ticket?: string; token?: string }> {
        return this.request('/api/projects/' + encodeURIComponent(id) + (pm ? '?pm=' + encodeURIComponent(pm) : ''),
            { method: 'POST', body: JSON.stringify(input) })
    }

    getWorkDay(from: number, to: number, signal?: AbortSignal): Promise<WorkDay> {
        return this.request(`/api/workbench/day?from=${from}&to=${to}`, { signal })
    }

    getWorkConflicts(signal?: AbortSignal): Promise<{ conflicts: WorkConflict[] }> {
        return this.request('/api/workbench/conflicts', { signal })
    }

    coordinateWork(input: WorkCoordination): Promise<{ ok: true }> {
        return this.request('/api/workbench/coordinate', { method: 'POST', body: JSON.stringify(input) })
    }

    workHandoffLinks(sessionId: string, signal?: AbortSignal): Promise<{ links: WorkHandoffLink[] }> {
        return this.request('/api/workbench/links/' + encodeURIComponent(sessionId), { signal })
    }

    getBrief(day?: string, status = false, signal?: AbortSignal): Promise<import('@hapi/protocol/schemas').BriefView> {
        return this.request('/api/workbench/brief' + (status ? '?status=1' : day ? '?day=' + encodeURIComponent(day) : ''), { signal })
    }

    briefAction(input: import('@hapi/protocol/schemas').BriefAction): Promise<import('@hapi/protocol/schemas').BriefView> {
        return this.request('/api/workbench/brief', { method: 'POST', body: JSON.stringify(input) })
    }

    getWorkReport(signal?: AbortSignal): Promise<WorkReportStatus> {
        return this.request('/api/workbench/report', { signal })
    }

    setWorkReport(schedule: WorkSchedule | null): Promise<WorkReportStatus> {
        return this.request('/api/workbench/report', { method: 'POST', body: JSON.stringify(schedule) })
    }

    getWorkTasks(signal?: AbortSignal): Promise<{ tasks: WorkTask[] }> {
        return this.request('/api/workbench/tasks', { signal })
    }

    planWorkTasks(input: WorkPlanInput): Promise<{ nodes: WorkPlanNode[] }> {
        return this.request('/api/workbench/plan', { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 160_000)
    }

    approveWorkTask(id: string): Promise<{ ok: true }> {
        return this.request(`/api/workbench/tasks/${encodeURIComponent(id)}/approve`, { method: 'POST', body: '{}' })
    }

    reviewWorkTaskEvidence(id: string, input: WorkEvidenceReviewInput): Promise<{ ok: true }> {
        return this.request(`/api/workbench/tasks/${encodeURIComponent(id)}/evidence-review`, {
            method: 'POST', body: JSON.stringify(input)
        })
    }

    retryWorkTask(id: string): Promise<{ ok: true }> {
        return this.request(`/api/workbench/tasks/${encodeURIComponent(id)}/retry`, { method: 'POST', body: '{}' })
    }

    createWorkTasks(input: CreateWorkTasks): Promise<{ tasks: WorkTask[] }> {
        return this.request('/api/workbench/tasks', { method: 'POST', body: JSON.stringify(input) })
    }

    cancelWorkTask(id: string): Promise<{ ok: true }> {
        return this.request(`/api/workbench/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' })
    }

    draftWorkSummary(input: WorkDraftInput): Promise<{ text: string }> {
        return this.request('/api/workbench/draft', { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 160_000)
    }

    async workHandoffTurns(input: HandoffTurnsInput, signal?: AbortSignal) {
        return HandoffPageSchema.parse(await this.request('/api/workbench/handoff/turns', {
            method: 'POST', body: JSON.stringify(input), signal
        }))
    }

    async workHandoffTargets(sourceId: string, signal?: AbortSignal) {
        return HandoffTargetsSchema.parse(await this.request('/api/workbench/handoff/targets/' + encodeURIComponent(sourceId), { signal }))
    }

    createWorkHandoff(input: WorkHandoffInput): Promise<{ sessionId: string; queued?: boolean }> {
        return this.request('/api/workbench/handoff', { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 60_000)
    }

    async readWebPage(url: string): Promise<import('@hapi/protocol/webReader').WebReaderResponse> {
        return this.request('/api/web-reader', {
            method: 'POST',
            body: JSON.stringify({ url })
        })
    }

    async getDecisions(sessionId: string, status?: DecisionRequest['status'], signal?: AbortSignal) {
        const query = status ? `?status=${encodeURIComponent(status)}` : ''
        return DecisionListResponseSchema.parse(await this.request(
            `/api/sessions/${encodeURIComponent(sessionId)}/decisions${query}`,
            { signal, cache: 'no-store' },
        ))
    }

    async createDecision(sessionId: string, decision: DecisionRequest) {
        return DecisionResponseSchema.parse(await this.request(
            `/api/sessions/${encodeURIComponent(sessionId)}/decisions`,
            { method: 'POST', body: JSON.stringify(decision) },
        ))
    }

    async getDecision(sessionId: string, decisionId: string, signal?: AbortSignal) {
        return DecisionResponseSchema.parse(await this.request(
            `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}`,
            { signal, cache: 'no-store' },
        ))
    }

    async submitDecision(sessionId: string, decisionId: string, submission: DecisionSubmission): Promise<DecisionSubmitResponse> {
        return DecisionSubmitResponseSchema.parse(await this.request(
            `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}/submit`,
            { method: 'POST', body: JSON.stringify(submission) },
        ))
    }

    async cancelDecision(sessionId: string, decisionId: string, input: Pick<DecisionSubmission, 'requestId' | 'version' | 'clientRequestId'>): Promise<DecisionSubmitResponse> {
        return DecisionSubmitResponseSchema.parse(await this.request(
            `/api/sessions/${encodeURIComponent(sessionId)}/decisions/${encodeURIComponent(decisionId)}/cancel`,
            { method: 'POST', body: JSON.stringify({ ...input, action: 'cancel', answers: {} }) },
        ))
    }

    async openLocalService(request: OpenLocalServiceRequest): Promise<OpenLocalServiceResponse> {
        return await this.request(
            '/api/local-services/open',
            {
                method: 'POST',
                body: JSON.stringify(request)
            },
            0,
            undefined,
            60_000
        )
    }
    private token: string
    private readonly baseUrl: string | null
    private readonly getToken: (() => string | null) | null
    private readonly onUnauthorized: (() => Promise<string | null>) | null
    private readonly requestTimeoutMs: number
    private readonly useCookieSession: boolean

    constructor(token: string, options?: ApiClientOptions) {
        this.token = token
        this.baseUrl = options?.baseUrl ?? null
        this.getToken = options?.getToken ?? null
        this.onUnauthorized = options?.onUnauthorized ?? null
        this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
        this.useCookieSession = options?.useCookieSession ?? false
    }

    private buildUrl(path: string): string {
        if (!this.baseUrl) {
            return path
        }
        try {
            return new URL(path, this.baseUrl).toString()
        } catch {
            return path
        }
    }

    private async request<T>(path: string, init?: RequestInit, attempt: number = 0, overrideToken?: string | null, timeoutMs: number = this.requestTimeoutMs,
        readResponse?: (response: Response) => Promise<T>): Promise<T> {
        const headers = new Headers(init?.headers)
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined ? (overrideToken ?? liveToken ?? this.token) : (liveToken ?? this.token)
        if (authToken && !this.useCookieSession) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        if (this.useCookieSession && init?.method && !['GET', 'HEAD', 'OPTIONS'].includes(init.method.toUpperCase())) {
            const csrfToken = document.cookie
                .split('; ')
                .find((part) => part.startsWith('shapi_csrf='))
                ?.slice('shapi_csrf='.length)
            if (csrfToken) headers.set('x-csrf-token', decodeURIComponent(csrfToken))
        }
        const isFormDataBody = typeof FormData !== 'undefined' && init?.body instanceof FormData
        if (init?.body !== undefined && !headers.has('content-type') && !isFormDataBody) {
            headers.set('content-type', 'application/json')
        }

        const controller = new AbortController()
        let timedOut = false
        const timeoutId = setTimeout(() => {
            timedOut = true
            controller.abort()
        }, timeoutMs)
        const callerSignal = init?.signal
        const abortFromCaller = () => controller.abort()
        if (callerSignal) {
            if (callerSignal.aborted) {
                controller.abort()
            } else {
                callerSignal.addEventListener('abort', abortFromCaller, { once: true })
            }
        }

        try {
            const res = await fetch(this.buildUrl(path), {
                ...init,
                headers,
                credentials: this.useCookieSession ? 'include' : init?.credentials,
                signal: controller.signal
            })

            if (res.status === 401) {
                if (attempt === 0 && this.onUnauthorized) {
                    const refreshed = await this.onUnauthorized()
                    if (refreshed) {
                        this.token = refreshed
                        const retryResult = await this.request<T>(path, init, attempt + 1, refreshed, timeoutMs, readResponse)
                        if (timedOut) {
                            throw new ApiError('Request timed out. Please try again.', 408, 'request_timeout')
                        }
                        return retryResult
                    }
                }
                throw new Error('Session expired. Please sign in again.')
            }

            if (!res.ok) {
                const body = await res.text().catch(() => '')
                const code = parseErrorCode(body)
                throw new ApiError(parseErrorMessage(body) ?? 'Request could not be completed.', res.status, code, body || undefined)
            }

            return readResponse ? await readResponse(res) : (await res.json()) as T
        } catch (error) {
            if (timedOut) {
                throw new ApiError('Request timed out. Please try again.', 408, 'request_timeout')
            }
            throw error
        } finally {
            clearTimeout(timeoutId)
            callerSignal?.removeEventListener('abort', abortFromCaller)
        }
    }

    async authenticate(auth: { initData: string } | { accessToken: string }): Promise<AuthResponse> {
        const res = await fetch(this.buildUrl('/api/auth'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(auth)
        })

        if (!res.ok) {
            const body = await res.text().catch(() => '')
            const code = parseErrorCode(body)
            const detail = body ? `: ${body}` : ''
            throw new ApiError(`Auth failed: HTTP ${res.status} ${res.statusText}${detail}`, res.status, code, body || undefined)
        }

        return (await res.json()) as AuthResponse
    }

    async authenticateWebSession(): Promise<AuthResponse> {
        const res = await fetch(this.buildUrl('/api/v2/web-sessions/current'), {
            credentials: 'include',
            headers: { accept: 'application/json' }
        })
        if (!res.ok) throw new ApiError('No active web session', res.status)
        const session = await res.json() as { workspace?: { id?: unknown } }
        const workspaceId = session.workspace?.id
        return {
            token: '__cookie_session__',
            user: { id: 1, firstName: 'Web User', workspaceId: typeof workspaceId === 'string' ? workspaceId : undefined }
        }
    }

    async createWebSession(webToken: string): Promise<void> {
        const res = await fetch(this.buildUrl('/api/v2/web-sessions'), {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ webToken })
        })
        if (!res.ok) {
            const body = await res.text().catch(() => '')
            throw new ApiError(parseErrorMessage(body) ?? 'Unable to sign in', res.status, parseErrorCode(body), body || undefined)
        }
    }

    async bind(auth: { initData: string; accessToken: string }): Promise<AuthResponse> {
        const res = await fetch(this.buildUrl('/api/bind'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(auth)
        })

        if (!res.ok) {
            const body = await res.text().catch(() => '')
            const code = parseErrorCode(body)
            const detail = body ? `: ${body}` : ''
            throw new ApiError(`Bind failed: HTTP ${res.status} ${res.statusText}${detail}`, res.status, code, body || undefined)
        }

        return (await res.json()) as AuthResponse
    }

    async getSessions(): Promise<SessionsResponse> {
        return await this.request<SessionsResponse>('/api/sessions')
    }

    async getPushVapidPublicKey(): Promise<PushVapidPublicKeyResponse> {
        return await this.request<PushVapidPublicKeyResponse>('/api/push/vapid-public-key')
    }

    async getBarkSettings(): Promise<{ configured: boolean; enabled: boolean }> {
        return this.request('/api/push/bark')
    }

    async testBarkPush(): Promise<{ ok: boolean }> {
        return this.request('/api/push/bark/test', { method: 'POST' })
    }

    async saveBarkSettings(url?: string, enabled?: boolean): Promise<{ configured: boolean; enabled: boolean }> {
        return this.request('/api/push/bark', {
            method: 'PUT',
            body: JSON.stringify({ url, enabled })
        })
    }

    async subscribePushNotifications(payload: PushSubscriptionPayload): Promise<void> {
        await this.request('/api/push/subscribe', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async syncCodexSession(payload?: CodexDesktopSyncRequest): Promise<CodexDesktopScriptResponse> {
        // 中文注释：当前按钮语义已改为“从 Codex 导入到 SHAPI”；这里提交的是本地 transcript 对应的 Codex thread ID 列表。
        return await this.request<CodexDesktopScriptResponse>('/api/codex/sync-session', {
            method: 'POST',
            ...(payload ? { body: JSON.stringify(payload) } : {})
        })
    }

    async getCodexSessions(options?: { limit?: number; machineId?: string; excludeHapiInitiated?: boolean; forceRefresh?: boolean }): Promise<CodexLocalSessionsResponse> {
        const queryParams = new URLSearchParams()
        if (options?.machineId) queryParams.set('machineId', options.machineId)
        if (options?.limit) queryParams.set('limit', String(options.limit))
        if (options?.excludeHapiInitiated) queryParams.set('excludeHapiInitiated', 'true')
        if (options?.forceRefresh) queryParams.set('forceRefresh', 'true')
        const query = queryParams.size > 0 ? `?${queryParams.toString()}` : ''
        return await this.request<CodexLocalSessionsResponse>(`/api/codex/sessions${query}`)
    }

    async getCodexManagedSessionTarget(sessionId: string, machineId: string): Promise<CodexManagedSessionTargetResponse> {
        const query = new URLSearchParams({ machineId })
        const response = await this.request<unknown>(
            `/api/codex/sessions/${encodeURIComponent(sessionId)}/managed-session?${query.toString()}`
        )
        return CodexManagedSessionTargetResponseSchema.parse(response)
    }

    async getCodexSessionContext(sessionId: string, machineId: string, options: { before?: number; limit?: number; signal?: AbortSignal } = {}): Promise<CodexLocalSessionContextResponse> {
        const queryParams = new URLSearchParams({ machineId })
        if (options.before !== undefined) queryParams.set('before', String(options.before))
        if (options.limit !== undefined) queryParams.set('limit', String(options.limit))
        const path = `/api/codex/sessions/${encodeURIComponent(sessionId)}/context?${queryParams.toString()}`
        return await this.request<CodexLocalSessionContextResponse>(path, { cache: 'no-store', signal: options.signal })
    }

    async readCodexSessionFile(sessionId: string, machineId: string, path: string): Promise<FileReadResponse> {
        const queryParams = new URLSearchParams({ machineId, path })
        return await this.request<FileReadResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/file?${queryParams.toString()}`)
    }

    async browseSessionFiles(sessionId: string, request: import('@hapi/protocol/apiTypes').SessionFileBrowserRequest, signal?: AbortSignal): Promise<import('@hapi/protocol/apiTypes').SessionFileBrowserResponse> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/files`, {
            method: 'POST', signal,
            body: JSON.stringify(request)
        })
    }

    async browseCodexSessionFiles(sessionId: string, machineId: string, request: import('@hapi/protocol/apiTypes').SessionFileBrowserRequest, signal?: AbortSignal): Promise<import('@hapi/protocol/apiTypes').SessionFileBrowserResponse> {
        return this.request(`/api/codex/sessions/${encodeURIComponent(sessionId)}/files?machineId=${encodeURIComponent(machineId)}`, {
            method: 'POST', signal,
            body: JSON.stringify(request)
        })
    }

    async getCodexSessionSnapshot(
        sessionId: string,
        machineId: string,
        options: {
            before?: number
            limit?: number
            knownVersion?: CodexLocalSessionSnapshotVersion
        } = {}
    ): Promise<CodexLocalSessionSnapshotReadResponse> {
        const queryParams = new URLSearchParams({ machineId })
        if (options.before !== undefined) queryParams.set('before', String(options.before))
        if (options.limit !== undefined) queryParams.set('limit', String(options.limit))
        if (options.knownVersion) {
            queryParams.set('knownRunnerEpoch', options.knownVersion.runnerEpoch)
            queryParams.set('knownRevision', String(options.knownVersion.revision))
        }
        return await this.request<CodexLocalSessionSnapshotReadResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/snapshot?${queryParams.toString()}`)
    }

    async getCodexSessionStatus(sessionId: string, machineId: string): Promise<CodexLocalSessionStatusResponse> {
        const queryParams = new URLSearchParams({ machineId })
        return await this.request<CodexLocalSessionStatusResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/status?${queryParams.toString()}`)
    }

    async renameCodexSession(sessionId: string, machineId: string, name: string): Promise<RenameNativeCodexSessionResponse> {
        return await this.request<RenameNativeCodexSessionResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}`, { method: 'PATCH', body: JSON.stringify({ machineId, name }) }, 0, undefined, 65_000)
    }

    async archiveCodexSession(sessionId: string, payload: { machineId: string }): Promise<ArchiveCodexLocalSessionResponse> {
        return await this.request<ArchiveCodexLocalSessionResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/archive`, {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async controlCodexSession(sessionId: string, machineId: string, action: NativeCodexSessionControlAction): Promise<NativeCodexSessionControlResponse> {
        return await this.request<NativeCodexSessionControlResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/control`, { method: 'POST', body: JSON.stringify({ machineId, ...action }) })
    }

    async getCodexSessionComposerCapabilities(sessionId: string, machineId: string): Promise<CodexLocalSessionComposerCapabilitiesResponse> {
        const queryParams = new URLSearchParams({ machineId })
        return await this.request<CodexLocalSessionComposerCapabilitiesResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/composer-capabilities?${queryParams.toString()}`)
    }

    async readCodexSessionSkill(sessionId: string, machineId: string, name: string): Promise<SkillContentResponse> {
        const queryParams = new URLSearchParams({ machineId })
        const response = await this.request<unknown>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/skills/${encodeURIComponent(name)}?${queryParams.toString()}`)
        return SkillContentResponseSchema.parse(response)
    }

    async sendCodexSessionMessage(
        sessionId: string,
        payload: {
            machineId: string
            message: string
            displayMessage?: string
            clientMessageId?: string
            /** Explicit user-confirmed retry after a stale/uncertain native hand-off. */
            forceRecovery?: boolean
            expectedTurnId?: string
            /** Opaque Runner-local attachment references. */
            attachmentIds?: string[]
        },
        options?: { signal?: AbortSignal }
    ): Promise<SendCodexLocalSessionMessageResponse> {
        return await this.request<SendCodexLocalSessionMessageResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/messages`, {
            method: 'POST',
            body: JSON.stringify({ ...payload, memoryTicket: this.quoteTicket(sessionId, payload.message) }),
            signal: options?.signal
        })
    }

    async discardCodexSessionMessage(
        sessionId: string,
        payload: {
            machineId: string
            clientMessageId: string
        }
    ): Promise<DiscardCodexLocalSessionMessageResponse> {
        return await this.request<DiscardCodexLocalSessionMessageResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/messages/discard`, {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async uploadCodexSessionAttachment(sessionId: string, machineId: string, filename: string, file: Blob, mimeType: string): Promise<NativeCodexAttachmentStageResponse> {
        const form = new FormData()
        form.set('machineId', machineId)
        form.set('file', file, filename)
        form.set('filename', filename)
        form.set('mimeType', mimeType)
        return await this.request<NativeCodexAttachmentStageResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/uploads`, { method: 'POST', body: form }, 0, undefined, UPLOAD_REQUEST_TIMEOUT_MS)
    }

    async deleteCodexSessionAttachment(sessionId: string, machineId: string, attachmentId: string): Promise<NativeCodexAttachmentDeleteResponse> {
        return await this.request<NativeCodexAttachmentDeleteResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(attachmentId)}/delete`, { method: 'POST', body: JSON.stringify({ machineId }) })
    }

    async forkCodexSession(sessionId: string, payload?: { machineId?: string }): Promise<ForkCodexLocalSessionResponse> {
        return await this.request<ForkCodexLocalSessionResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/fork`, {
            method: 'POST',
            body: JSON.stringify(payload ?? {})
        })
    }

    async recoverCodexSessionControl(
        sessionId: string,
        payload: {
            machineId: string
            recoveryRequestId: string
            expectedVersion: CodexLocalSessionSnapshotVersion
        }
    ): Promise<CodexControlRecoveryResponse> {
        return await this.request<CodexControlRecoveryResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/recover-control`, { method: 'POST', body: JSON.stringify(payload) })
    }

    async getCodexSessionControlRecovery(sessionId: string, machineId: string): Promise<CodexControlRecoveryResponse> {
        return await this.request<CodexControlRecoveryResponse>(`/api/codex/sessions/${encodeURIComponent(sessionId)}/recover-control?machineId=${encodeURIComponent(machineId)}`)
    }

    async getCodexDesktopStatus(): Promise<CodexDesktopStatusResponse> {
        return await this.request<CodexDesktopStatusResponse>('/api/codex/status')
    }

    async getCodexDuplicateSessions(payload: CodexDesktopSyncRequest): Promise<CodexDuplicateSessionsResponse> {
        // 中文注释：重复会话检测只传本次用户勾选导入的 codexSessionId，避免把未选中的历史会话也纳入提示。
        return await this.request<CodexDuplicateSessionsResponse>('/api/codex/duplicate-sessions', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async mergeCodexDuplicateSessions(payload: CodexDesktopSyncRequest): Promise<CodexMergeDuplicateSessionsResponse> {
        // 中文注释：真正执行合并时沿用同一批选中 codexSessionId，保证检测范围与执行范围一致。
        return await this.request<CodexMergeDuplicateSessionsResponse>('/api/codex/merge-duplicate-sessions', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async restartCodexDesktop(): Promise<CodexDesktopScriptResponse> {
        return await this.request<CodexDesktopScriptResponse>('/api/codex/restart-desktop', {
            method: 'POST'
        })
    }

    async unsubscribePushNotifications(payload: PushUnsubscribePayload): Promise<void> {
        await this.request('/api/push/subscribe', {
            method: 'DELETE',
            body: JSON.stringify(payload)
        })
    }

    async setVisibility(payload: VisibilityPayload): Promise<void> {
        await this.request('/api/visibility', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async getSession(sessionId: string): Promise<SessionResponse> {
        return await this.request<SessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}`)
    }

    async getSessionMcpStats(sessionId: string, signal?: AbortSignal, continuing = false) {
        return this.request<import('@hapi/protocol/schemas').SessionMcpStats>(
            `/api/sessions/${encodeURIComponent(sessionId)}/mcp-stats${continuing ? '?continue=1' : ''}`,
            { signal, cache: 'no-store' }, 0, undefined, 60_000
        )
    }

    async getSessionExport(sessionId: string, options?: { signal?: AbortSignal }): Promise<HapiSessionExport> {
        return await this.request<HapiSessionExport>(`/api/sessions/${encodeURIComponent(sessionId)}/export`, { signal: options?.signal })
    }

    async getMessages(
        sessionId: string,
        options: {
            beforeSeq?: number | null
            beforeAt?: number | null
            afterSeq?: number | null
            afterAt?: number | null
            limit?: number
            signal?: AbortSignal
        }
    ): Promise<MessagesResponse> {
        const params = new URLSearchParams()
        if (options.beforeAt !== undefined && options.beforeAt !== null) {
            params.set('beforeAt', `${options.beforeAt}`)
        }
        if (options.beforeSeq !== undefined && options.beforeSeq !== null) {
            params.set('beforeSeq', `${options.beforeSeq}`)
        }
        if (options.afterAt !== undefined && options.afterAt !== null) {
            params.set('afterAt', `${options.afterAt}`)
        }
        if (options.afterSeq !== undefined && options.afterSeq !== null) {
            params.set('afterSeq', `${options.afterSeq}`)
        }
        if (options.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }

        const qs = params.toString()
        const url = `/api/sessions/${encodeURIComponent(sessionId)}/messages${qs ? `?${qs}` : ''}`
        // Message pages are the authoritative reconciliation source after an
        // SSE gap. Never let a browser/service-worker cache satisfy this read.
        return await this.request<MessagesResponse>(url, { cache: 'no-store', signal: options.signal })
    }

    async getGitStatus(sessionId: string): Promise<GitCommandResponse> {
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-status`)
    }

    async getGitBranch(sessionId: string): Promise<GitCommandResponse> {
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-branch`)
    }

    async getGitDiffNumstat(sessionId: string, staged: boolean): Promise<GitCommandResponse> {
        const params = new URLSearchParams()
        params.set('staged', staged ? 'true' : 'false')
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-diff-numstat?${params.toString()}`)
    }

    async getGitDiffFile(sessionId: string, path: string, staged?: boolean): Promise<GitCommandResponse> {
        const params = new URLSearchParams()
        params.set('path', path)
        if (staged !== undefined) {
            params.set('staged', staged ? 'true' : 'false')
        }
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-diff-file?${params.toString()}`)
    }

    async searchSessionFiles(sessionId: string, query: string, limit?: number): Promise<FileSearchResponse> {
        const params = new URLSearchParams()
        if (query) {
            params.set('query', query)
        }
        if (limit !== undefined) {
            params.set('limit', `${limit}`)
        }
        const qs = params.toString()
        return await this.request<FileSearchResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/files${qs ? `?${qs}` : ''}`)
    }

    async getGeneratedImageBlob(sessionId: string, imageId: string, attempt: number = 0, overrideToken?: string | null, onProgress?: ImageDownloadProgressListener): Promise<Blob> {
        const headers = new Headers()
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined ? (overrideToken ?? liveToken ?? this.token) : (liveToken ?? this.token)
        if (authToken) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        const res = await fetch(this.buildUrl(`/api/sessions/${encodeURIComponent(sessionId)}/generated-images/${encodeURIComponent(imageId)}`), {
            headers
        })
        if (res.status === 401 && attempt === 0 && this.onUnauthorized) {
            const refreshed = await this.onUnauthorized()
            if (refreshed) {
                this.token = refreshed
                return await this.getGeneratedImageBlob(sessionId, imageId, attempt + 1, refreshed, onProgress)
            }
        }
        if (!res.ok) {
            throw new ApiError(`HTTP ${res.status}`, res.status, undefined, await res.text().catch(() => undefined))
        }
        return await readImageResponseBlob(res, onProgress)
    }

    async getSessionFileBlob(sessionId: string, path: string, attempt: number = 0, overrideToken?: string | null): Promise<Blob> {
        const headers = new Headers()
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined ? (overrideToken ?? liveToken ?? this.token) : (liveToken ?? this.token)
        if (authToken) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        const params = new URLSearchParams()
        params.set('path', path)
        const res = await fetch(this.buildUrl(`/api/sessions/${encodeURIComponent(sessionId)}/file-blob?${params.toString()}`), {
            headers
        })
        if (res.status === 401 && attempt === 0 && this.onUnauthorized) {
            const refreshed = await this.onUnauthorized()
            if (refreshed) {
                this.token = refreshed
                return await this.getSessionFileBlob(sessionId, path, attempt + 1, refreshed)
            }
        }
        if (!res.ok) {
            throw new ApiError(`HTTP ${res.status}`, res.status, undefined, await res.text().catch(() => undefined))
        }
        return await res.blob()
    }

    async getNativeCodexAttachmentBlob(sessionId: string, machineId: string, attachmentId: string, attempt: number = 0, overrideToken?: string | null, onProgress?: ImageDownloadProgressListener): Promise<Blob> {
        const headers = new Headers()
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined ? (overrideToken ?? liveToken ?? this.token) : (liveToken ?? this.token)
        if (authToken) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        const params = new URLSearchParams()
        params.set('machineId', machineId)
        const res = await fetch(this.buildUrl(`/api/codex/sessions/${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(attachmentId)}/blob?${params.toString()}`), {
            headers,
            signal: AbortSignal.timeout(30_000)
        })
        if (res.status === 401 && attempt === 0 && this.onUnauthorized) {
            const refreshed = await this.onUnauthorized()
            if (refreshed) {
                this.token = refreshed
                return await this.getNativeCodexAttachmentBlob(sessionId, machineId, attachmentId, attempt + 1, refreshed, onProgress)
            }
        }
        if (!res.ok) {
            throw new ApiError(`HTTP ${res.status}`, res.status, undefined, await res.text().catch(() => undefined))
        }
        return await readImageResponseBlob(res, onProgress)
    }

    async getUploadedFileBlob(sessionId: string, path: string, attempt: number = 0, overrideToken?: string | null, onProgress?: ImageDownloadProgressListener): Promise<Blob> {
        const headers = new Headers()
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined ? (overrideToken ?? liveToken ?? this.token) : (liveToken ?? this.token)
        if (authToken) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        const params = new URLSearchParams()
        params.set('path', path)
        const res = await fetch(this.buildUrl(`/api/sessions/${encodeURIComponent(sessionId)}/upload/blob?${params.toString()}`), {
            headers,
            signal: AbortSignal.timeout(30_000)
        })
        if (res.status === 401 && attempt === 0 && this.onUnauthorized) {
            const refreshed = await this.onUnauthorized()
            if (refreshed) {
                this.token = refreshed
                return await this.getUploadedFileBlob(sessionId, path, attempt + 1, refreshed, onProgress)
            }
        }
        if (!res.ok) {
            throw new ApiError(`HTTP ${res.status}`, res.status, undefined, await res.text().catch(() => undefined))
        }
        return await readImageResponseBlob(res, onProgress)
    }

    async readSessionFile(sessionId: string, path: string): Promise<FileReadResponse> {
        const params = new URLSearchParams()
        params.set('path', path)
        return await this.request<FileReadResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/file?${params.toString()}`)
    }

    async listSessionDirectory(sessionId: string, path?: string): Promise<ListDirectoryResponse> {
        const params = new URLSearchParams()
        if (path) {
            params.set('path', path)
        }

        const qs = params.toString()
        return await this.request<ListDirectoryResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/directory${qs ? `?${qs}` : ''}`)
    }

    async uploadFile(sessionId: string, filename: string, file: Blob, mimeType: string): Promise<UploadFileResponse> {
        const form = new FormData()
        form.set('file', file, filename)
        form.set('filename', filename)
        form.set('mimeType', mimeType)
        return await this.request<UploadFileResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/upload`,
            {
                method: 'POST',
                body: form
            },
            0,
            undefined,
            UPLOAD_REQUEST_TIMEOUT_MS
        )
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<DeleteUploadResponse> {
        return await this.request<DeleteUploadResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/upload/delete`, {
            method: 'POST',
            body: JSON.stringify({ path })
        })
    }

    async resumeSession(sessionId: string, opts?: { permissionMode?: string }): Promise<string> {
        const response = await this.request<{ sessionId: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/resume`, {
            method: 'POST',
            ...(opts?.permissionMode !== undefined && {
                body: JSON.stringify({ permissionMode: opts.permissionMode })
            })
        })
        return response.sessionId
    }

    async createSideSession(sessionId: string): Promise<CreateSideSessionResponse> {
        return await this.request<CreateSideSessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/side-session`, { method: 'POST', body: JSON.stringify({}) })
    }

    async getSessionGroups(): Promise<SessionGroupsResponse> {
        return this.request('/api/session-groups')
    }

    getPromptTemplates(): Promise<{ templates: PromptTemplate[] }> {
        return this.request('/api/prompt-templates')
    }

    createPromptTemplate(input: PromptTemplateInput): Promise<PromptTemplate> {
        return this.request('/api/prompt-templates', { method: 'POST', body: JSON.stringify(input) })
    }

    updatePromptTemplate(id: string, input: PromptTemplateInput): Promise<PromptTemplate> {
        return this.request(`/api/prompt-templates/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) })
    }

    deletePromptTemplate(id: string): Promise<{ ok: true }> {
        return this.request(`/api/prompt-templates/${encodeURIComponent(id)}`, { method: 'DELETE' })
    }

    usePromptTemplate(id: string): Promise<PromptTemplate> {
        return this.request(`/api/prompt-templates/${encodeURIComponent(id)}/use`, { method: 'POST' })
    }

    async listDataViews(signal?: AbortSignal) {
        return DataCardSchema.array().parse(await this.request('/api/data-views', { signal, cache: 'no-store' }))
    }

    async getDataView(id: string, signal?: AbortSignal) {
        return DataCardSchema.parse(await this.request('/api/data-views/' + encodeURIComponent(id), { signal, cache: 'no-store' }))
    }

    async importDataView(input: DataImport) {
        return DataCardSchema.parse(await this.request('/api/data-views', { method: 'POST', body: JSON.stringify(input) }))
    }

    async queryDataView(id: string, query: DataQuery, signal?: AbortSignal) {
        return DataPageSchema.parse(await this.request('/api/data-views/' + encodeURIComponent(id) + '/query', {
            method: 'POST', body: JSON.stringify(query), signal
        }))
    }

    async dataViewSource(id: string, output?: { format: 'json' | 'csv'; query: DataQuery }, signal?: AbortSignal) {
        const result = await this.request<{ source: string }>('/api/data-views/' + encodeURIComponent(id)
            + (output ? '/query?export=' + output.format : '/source'), {
            ...(output ? { method: 'POST', body: JSON.stringify(output.query) } : {}), cache: 'no-store', signal
        })
        return result.source
    }

    async favoriteDataView(id: string, favorite: boolean) {
        const result = await this.request('/api/data-views/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ favorite }) })
        return DataCardSchema.nullable().parse(result)
    }

    async deleteDataView(id: string) {
        await this.request('/api/data-views/' + encodeURIComponent(id), { method: 'DELETE' })
    }


    async getMfaVault(known?: number, signal?: AbortSignal) {
        const suffix = known === undefined ? '' : `?known=${known}`
        return MfaSnapshotSchema.parse(await this.request('/api/mfa/vault' + suffix, { cache: 'no-store', signal }))
    }

    async putMfaVault(input: MfaWrite, signal?: AbortSignal) {
        return MfaSnapshotSchema.parse(await this.request('/api/mfa/vault', {
            method: 'PUT', body: JSON.stringify(input), cache: 'no-store', signal
        }))
    }

    async getKanbanOrder(): Promise<KanbanOrder> {
        return this.request('/api/kanban-order')
    }

    async setKanbanOrder(input: KanbanOrderInput): Promise<KanbanOrder> {
        return this.request('/api/kanban-order', {
            method: 'PUT',
            body: JSON.stringify(input)
        })
    }

    async getSessionPins(): Promise<SessionPinsResponse> {
        return this.request('/api/session-pins')
    }

    async setSessionPin(source: SessionPinSource, pinned: boolean): Promise<SessionPinsResponse> {
        return this.request('/api/session-pins', {
            method: 'PUT',
            body: JSON.stringify({ source, pinned })
        })
    }

    async migrateSessionPins(sources: SessionPinSource[]): Promise<SessionPinsResponse> {
        return this.request('/api/session-pins/migrate', {
            method: 'POST',
            body: JSON.stringify({ sources })
        })
    }

    async createSessionGroup(input: SessionGroupInput): Promise<{ group: SessionGroup }> {
        return this.request('/api/session-groups', {
            method: 'POST',
            body: JSON.stringify(input)
        })
    }

    async updateSessionGroup(id: string, input: SessionGroupInput): Promise<{ group: SessionGroup }> {
        return this.request(`/api/session-groups/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify(input)
        })
    }

    async assignSessionGroup(source: SessionGroupSource, groupId: string | null): Promise<{ ok: true }> {
        return this.request('/api/session-groups/assignment', {
            method: 'PUT',
            body: JSON.stringify({ source, groupId })
        })
    }

    async getSessionLabels(): Promise<SessionLabelsResponse> {
        return this.request('/api/session-labels')
    }

    async setSessionLabel(source: SessionLabelSource, label: string | null): Promise<{ ok: true }> {
        return this.request('/api/session-labels', {
            method: 'PUT',
            body: JSON.stringify({ source, label })
        })
    }

    async getMonitors(): Promise<MonitorsResponse> {
        return await this.request<MonitorsResponse>('/api/monitors')
    }

    async getMonitor(monitorId: string): Promise<MonitorResponse> {
        return await this.request<MonitorResponse>(`/api/monitors/${encodeURIComponent(monitorId)}`)
    }

    async getMonitorSessionTarget(target: { type: 'managed' | 'native-codex'; sessionId: string; machineId?: string }): Promise<MonitorSessionTargetResponse> {
        const query = new URLSearchParams({
            type: target.type,
            sessionId: target.sessionId
        })
        if (target.machineId) query.set('machineId', target.machineId)
        return await this.request<MonitorSessionTargetResponse>(`/api/monitors/session-target?${query.toString()}`)
    }

    async createMonitor(config: MonitorConfig): Promise<CreateMonitorResponse> {
        return await this.request<CreateMonitorResponse>('/api/monitors', {
            method: 'POST',
            body: JSON.stringify(config)
        })
    }

    getDingTalkBinding(sessionId: string): Promise<DingTalkBindingStatus> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk`)
    }

    retryDingTalkDelivery(sessionId: string, ticket: string): Promise<DingTalkBindingStatus> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk/retry`, {
            method: 'POST', body: JSON.stringify({ ticket })
        }, 0, undefined, 60_000)
    }

    getWechatStatus(): Promise<WechatStatus> {
        return this.request('/api/settings/wechat')
    }

    getWechatSessions(): Promise<{ sessions: { id: string; name: string }[] }> {
        return this.request('/api/settings/wechat/sessions')
    }

    changeWechat(action: 'login' | 'login/poll' | 'pairing' | 'pairing/confirm', data: { pin?: string; sessionId?: string; pairingId?: string } = {}, signal?: AbortSignal): Promise<WechatStatus> {
        return this.request(`/api/settings/wechat/${action}`, { method: 'POST', body: JSON.stringify(data), signal }, 0, undefined,
            action === 'login/poll' ? 45_000 : 15_000)
    }

    removeWechat(bindingOnly: boolean): Promise<WechatStatus> {
        return this.request(`/api/settings/wechat${bindingOnly ? '/pairing' : ''}`, { method: 'DELETE' })
    }

    getDingTalkBots(): Promise<DingTalkBotsResponse> {
        return this.request('/api/settings/dingtalk/bots')
    }

    addDingTalkBot(input: DingTalkBotInput): Promise<DingTalkBotsResponse> {
        return this.request('/api/settings/dingtalk/bots', { method: 'POST', body: JSON.stringify(input) })
    }

    updateDingTalkBot(id: string, input: DingTalkBotUpdate): Promise<DingTalkBotsResponse> {
        return this.request(`/api/settings/dingtalk/bots/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) })
    }

    deleteDingTalkBot(id: string): Promise<DingTalkBotsResponse> {
        return this.request(`/api/settings/dingtalk/bots/${encodeURIComponent(id)}`, { method: 'DELETE' })
    }

    unbindDingTalkFromSettings(bindingId: string): Promise<DingTalkBotsResponse> {
        return this.request(`/api/settings/dingtalk/bindings/${encodeURIComponent(bindingId)}`, { method: 'DELETE' })
    }

    getDingTalkPairing(sessionId: string): Promise<{ pairing: DingTalkPairingView | null }> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk/pairing`)
    }

    startDingTalkPairing(sessionId: string, input: DingTalkPairingRequest): Promise<{ pairing: DingTalkPairingView }> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk/pairing`, { method: 'POST', body: JSON.stringify(input) })
    }

    confirmDingTalkPairing(sessionId: string, pairingId: string): Promise<DingTalkBindingStatus> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk/pairing/confirm`, {
            method: 'POST', body: JSON.stringify({ pairingId, shareContext: true })
        })
    }

    unbindDingTalk(sessionId: string): Promise<DingTalkBindingStatus> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/dingtalk`, { method: 'DELETE' })
    }

    async updateMonitor(monitorId: string, config: MonitorConfig): Promise<MonitorResponse> {
        return await this.request<MonitorResponse>(`/api/monitors/${encodeURIComponent(monitorId)}`, {
            method: 'PATCH',
            body: JSON.stringify(config)
        })
    }

    async switchMonitorTargetSession(monitorId: string, sessionId: string): Promise<MonitorResponse> {
        return await this.request<MonitorResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/target-session`, {
            method: 'PUT',
            body: JSON.stringify({ sessionId })
        })
    }

    async getMonitorToken(monitorId: string): Promise<{ token: string | null }> {
        return await this.request(`/api/monitors/${encodeURIComponent(monitorId)}/token`)
    }

    async deleteMonitor(monitorId: string): Promise<{ success: boolean }> {
        return await this.request(`/api/monitors/${encodeURIComponent(monitorId)}`, { method: 'DELETE' })
    }

    async rotateMonitorToken(monitorId: string): Promise<RotateMonitorTokenResponse> {
        return await this.request<RotateMonitorTokenResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/token`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async checkMonitor(monitorId: string): Promise<MonitorAcceptedResponse> {
        return await this.request<MonitorAcceptedResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/check`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async retriggerMonitorActivity(monitorId: string, activityId: string): Promise<MonitorAcceptedResponse> {
        return await this.request<MonitorAcceptedResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/activities/${encodeURIComponent(activityId)}/retrigger`, { method: 'POST', body: JSON.stringify({}) })
    }

    async approveMonitorIncident(monitorId: string, incidentId: string, planHash: string): Promise<MonitorAcceptedResponse> {
        return await this.request<MonitorAcceptedResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/incidents/${encodeURIComponent(incidentId)}/approve`, { method: 'POST', body: JSON.stringify({ planHash }) })
    }

    async closeMonitorIncident(monitorId: string, incidentId: string): Promise<MonitorAcceptedResponse> {
        return await this.request<MonitorAcceptedResponse>(`/api/monitors/${encodeURIComponent(monitorId)}/incidents/${encodeURIComponent(incidentId)}/close`, { method: 'POST', body: JSON.stringify({}) })
    }

    async parseMonitorCurl(curl: string): Promise<ParseMonitorCurlResponse> {
        return await this.request<ParseMonitorCurlResponse>('/api/monitors/parse-curl', {
            method: 'POST',
            body: JSON.stringify({ curl })
        })
    }

    async getShares(): Promise<SharesResponse> {
        return await this.request<SharesResponse>('/api/shares')
    }

    async getManagedSkills(): Promise<ManagedSkillControlResponse> {
        return await this.request<ManagedSkillControlResponse>('/api/managed-skills')
    }

    async cacheManagedSkill(skillId: string, machineId: string): Promise<void> {
        await this.request(`/api/managed-skills/${encodeURIComponent(skillId)}/machines/${encodeURIComponent(machineId)}/cache`, { method: 'POST' })
    }

    async setManagedSkillEnabled(skillId: string, enabled: boolean): Promise<void> {
        await this.request(`/api/managed-skills/${encodeURIComponent(skillId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ enabled })
        })
    }

    async getShare(shareId: string): Promise<ShareResponse> {
        return await this.request<ShareResponse>(`/api/shares/${encodeURIComponent(shareId)}`)
    }

    async revokeShare(shareId: string): Promise<RevokeShareResponse> {
        return await this.request<RevokeShareResponse>(`/api/shares/${encodeURIComponent(shareId)}`, {
            method: 'DELETE'
        })
    }

    async getShareFeedback(shareId: string): Promise<ShareFeedbackResponse> {
        return await this.request<ShareFeedbackResponse>(`/api/shares/${encodeURIComponent(shareId)}/feedback`)
    }

    async getShareContent(shareId: string): Promise<ShareContentResponse> {
        return await this.request<ShareContentResponse>(`/api/shares/${encodeURIComponent(shareId)}/content`)
    }

    async deliverShareFeedback(shareId: string): Promise<DeliverShareFeedbackResponse> {
        return await this.request<DeliverShareFeedbackResponse>(`/api/shares/${encodeURIComponent(shareId)}/feedback/deliver`, {
            method: 'POST'
        })
    }

    async sendMessage(sessionId: string, text: string, localId?: string | null, attachments?: AttachmentMetadata[], scheduledAt?: number | null): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
            method: 'POST',
            body: JSON.stringify({
                text,
                memoryTicket: this.quoteTicket(sessionId, text),
                localId: localId ?? undefined,
                attachments: attachments ?? undefined,
                scheduledAt: scheduledAt ?? undefined
            })
        })
    }

    async cancelMessage(sessionId: string, messageId: string): Promise<CancelMessageResponse> {
        const response = await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' })
        return response as CancelMessageResponse
    }

    async abortSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async sendManagedCodexFollowUp(sessionId: string, request: ManagedCodexFollowUpRequest): Promise<ManagedCodexFollowUpResult> {
        const response = await this.request<{ status: unknown }>(`/api/sessions/${encodeURIComponent(sessionId)}/codex-follow-up`, {
            method: 'POST',
            body: JSON.stringify(request)
        })
        return ManagedCodexFollowUpResultSchema.parse(response.status)
    }

    async requestCommandWatch(sessionId: string, request: CommandWatchRequest): Promise<CommandWatchResponse> {
        const result = await this.request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/command-watch`, {
            method: 'POST',
            body: JSON.stringify(request)
        })
        return CommandWatchResponseSchema.parse(result)
    }

    async archiveSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/archive`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async releaseSessionControl(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/release-control`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async reopenSession(sessionId: string): Promise<ReopenSessionResponse> {
        return await this.request<ReopenSessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/reopen`, { method: 'POST', body: JSON.stringify({}) })
    }

    /**
     * Migrate a legacy stream-json Cursor session to ACP. See tiann/hapi#824.
     *
     * Refusals (e.g. running session, missing on-disk store, target collision)
     * are returned as structured `{ok: false, reason, message}` outcomes
     * rather than thrown - the UI surfaces the reason to the operator and the
     * underlying state on disk is unchanged.
     *
     * 401s trigger the same onUnauthorized refresh path as the shared
     * `request()` helper so an expired JWT silently re-auths instead of
     * hard-failing the migration dialog (Codex review #34 P2).
     */
    async migrateCursorSessionToAcp(sessionId: string, body: CursorMigrateToAcpRequest = {}): Promise<CursorMigrateOutcome> {
        const path = `/api/sessions/${encodeURIComponent(sessionId)}/migrate-to-acp`
        const tryOnce = async (overrideToken: string | null): Promise<Response> => {
            const headers = new Headers({ 'content-type': 'application/json' })
            const liveToken = this.getToken ? this.getToken() : null
            const authToken = overrideToken ?? liveToken ?? this.token
            if (authToken) {
                headers.set('authorization', `Bearer ${authToken}`)
            }
            return fetch(this.buildUrl(path), {
                method: 'POST',
                headers,
                body: JSON.stringify(body)
            })
        }

        let res = await tryOnce(null)
        if (res.status === 401 && this.onUnauthorized) {
            const refreshed = await this.onUnauthorized()
            if (refreshed) {
                this.token = refreshed
                res = await tryOnce(refreshed)
            }
        }
        if (res.status === 401) {
            throw new Error('Session expired. Please sign in again.')
        }
        const text = await res.text()
        let parsed: CursorMigrateOutcome | null = null
        try {
            parsed = text ? (JSON.parse(text) as CursorMigrateOutcome) : null
        } catch {
            parsed = null
        }
        if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
            return parsed
        }
        throw new Error(`HTTP ${res.status} ${res.statusText}: ${text}`)
    }

    async switchSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/switch`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permission-mode`, {
            method: 'POST',
            body: JSON.stringify({ mode })
        })
    }

    async setCollaborationMode(sessionId: string, mode: CodexCollaborationMode): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/collaboration-mode`, {
            method: 'POST',
            body: JSON.stringify({ mode })
        })
    }

    async setModel(sessionId: string, model: { provider: string; modelId: string } | string | null): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
            method: 'POST',
            body: JSON.stringify({ model })
        })
    }

    async setModelReasoningEffort(sessionId: string, modelReasoningEffort: string | null): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/model-reasoning-effort`, {
            method: 'POST',
            body: JSON.stringify({ modelReasoningEffort })
        })
    }

    async setEffort(sessionId: string, effort: string | null): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/effort`, {
            method: 'POST',
            body: JSON.stringify({ effort })
        })
    }

    async setServiceTier(sessionId: string, serviceTier: string | null): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/service-tier`, {
            method: 'POST',
            body: JSON.stringify({ serviceTier })
        })
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        modeOrOptions?:
            | 'default'
            | 'acceptEdits'
            | 'auto'
            | 'bypassPermissions'
            | 'plan'
            | {
                  mode?: 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'plan'
                  allowTools?: string[]
                  decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
                  answers?: Record<string, string[]> | Record<string, { answers: string[] }>
              }
    ): Promise<void> {
        const body = typeof modeOrOptions === 'string' || modeOrOptions === undefined ? { mode: modeOrOptions } : modeOrOptions
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}/approve`, {
            method: 'POST',
            body: JSON.stringify(body)
        })
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        options?: {
            decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
        }
    ): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}/deny`, {
            method: 'POST',
            body: JSON.stringify(options ?? {})
        })
    }

    async getMachines(): Promise<MachinesResponse> {
        return await this.request<MachinesResponse>('/api/machines')
    }

    async readDwsDocument(machineId: string, input: import('@hapi/protocol/schemas').DwsDocumentReadRequest,
        options?: { signal?: AbortSignal; retryUnauthorized?: boolean }): Promise<import('@hapi/protocol/schemas').DwsDocumentReadResult> {
        return await this.request(`/api/machines/${encodeURIComponent(machineId)}/dws/document`, {
            method: 'POST', body: JSON.stringify(input), signal: options?.signal
        }, options?.retryUnauthorized === false ? 1 : 0, undefined, 100_000)
    }

    async getCapabilityCatalog(signal?: AbortSignal): Promise<{ capabilities: Array<{
        id: string; version: string; description?: string; scopes: string[]; approval: string;
        riskLevel: 'low' | 'medium' | 'high' | 'critical';
        approvalMode: 'none' | 'write_confirmation' | 'explicit' | 'per_invocation' | 'reauth';
        timeoutMs: number; supportsDryRun: boolean
    }> }> {
        return await this.request('/api/capabilities/catalog', { signal, cache: 'no-store' })
    }

    async getCapabilityUsage(options: { from?: number; to?: number; capabilityId?: string } = {}, signal?: AbortSignal): Promise<FeatureUsageSummary> {
        const query = new URLSearchParams()
        if (options.from !== undefined) query.set('from', String(options.from))
        if (options.to !== undefined) query.set('to', String(options.to))
        if (options.capabilityId) query.set('capabilityId', options.capabilityId)
        const suffix = query.toString() ? '?' + query.toString() : ''
        return await this.request<FeatureUsageSummary>('/api/capabilities/usage' + suffix, { signal, cache: 'no-store' })
    }

    credentialAction(machineId: string, action: import('@hapi/protocol/schemas').CredentialAction) {
        return this.request<import('@hapi/protocol/schemas').CredentialResponse>(`/api/capabilities/${encodeURIComponent(machineId)}`, {
            method: 'POST', body: JSON.stringify({ kind: 'credentials', action }), cache: 'no-store'
        })
    }

    databaseCall(machineId: string, cwd: string, call: import('@hapi/protocol/schemas').DatabaseCall, signal?: AbortSignal) {
        return this.request<import('@hapi/protocol/schemas').DatabaseReply>(`/api/capabilities/${encodeURIComponent(machineId)}`, {
            method: 'POST', body: JSON.stringify({ kind: 'database', cwd, call }), signal, cache: 'no-store'
        }, 0, undefined, 25_000)
    }

    async getOpenVikingStatus(machineId: string): Promise<OpenVikingStatusResponse> {
        return await this.request<OpenVikingStatusResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/status`)
    }

    async getOpenVikingPluginSettings(): Promise<{ enabled: boolean }> {
        return await this.request<{ enabled: boolean }>('/api/plugins/openviking')
    }

    async setOpenVikingPluginEnabled(enabled: boolean): Promise<{ enabled: boolean }> {
        return await this.request<{ enabled: boolean }>('/api/plugins/openviking', {
            method: 'PUT',
            body: JSON.stringify({ enabled })
        })
    }

    async listOpenVikingContext(machineId: string, uri = 'viking://'): Promise<OpenVikingContextListResponse> {
        return await this.request<OpenVikingContextListResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/context?uri=${encodeURIComponent(uri)}`)
    }

    async readOpenVikingContext(machineId: string, uri: string): Promise<OpenVikingContextReadResponse> {
        return await this.request<OpenVikingContextReadResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/context/read?uri=${encodeURIComponent(uri)}`)
    }

    async getOpenVikingMetrics(machineId: string): Promise<OpenVikingMetricsResponse> {
        return await this.request<OpenVikingMetricsResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/metrics`)
    }

    async searchOpenViking(machineId: string, query: string, limit = 8): Promise<OpenVikingSearchResponse> {
        return await this.request<OpenVikingSearchResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/search`, { method: 'POST', body: JSON.stringify({ query, limit }) })
    }

    async getOpenVikingQuality(machineId: string): Promise<OpenVikingQualityResponse> {
        return await this.request<OpenVikingQualityResponse>(`/api/openviking/machines/${encodeURIComponent(machineId)}/quality`, { method: 'POST' })
    }

    async createMachineDirectory(machineId: string, request: CreateMachineDirectoryRequest) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/create-directory`, {
            method: 'POST', body: JSON.stringify(request)
        }, 0, undefined, 10_000)
        return CreateMachineDirectoryResultSchema.parse(result)
    }

    async listMachineDirectory(machineId: string, path: string): Promise<MachineListDirectoryResponse> {
        return await this.request<MachineListDirectoryResponse>(`/api/machines/${encodeURIComponent(machineId)}/list-directory`, {
            method: 'POST',
            body: JSON.stringify({ path })
        })
    }

    async checkMachinePathsExists(machineId: string, paths: string[]): Promise<MachinePathsExistsResponse> {
        return await this.request<MachinePathsExistsResponse>(`/api/machines/${encodeURIComponent(machineId)}/paths/exists`, {
            method: 'POST',
            body: JSON.stringify({ paths })
        })
    }

    async spawnSession(machineId: string, directory: string, agent?: AgentFlavor, model?: string, modelReasoningEffort?: string, permissionMode?: PermissionMode, sessionType?: 'simple' | 'worktree', worktreeName?: string, effort?: string, requestId?: string): Promise<SpawnResponse> {
        return await this.request<SpawnResponse>(`/api/machines/${encodeURIComponent(machineId)}/spawn`, {
            method: 'POST',
            body: JSON.stringify({
                requestId: requestId ?? crypto.randomUUID(),
                directory,
                agent,
                model,
                modelReasoningEffort,
                permissionMode,
                sessionType,
                worktreeName,
                effort
            })
        }, 0, undefined, 45_000) // 30s spawn RPC + 10s for the first heartbeat.
    }

    async textApiSettings(machineId: string, input: TextApiSettingsRequest, signal: AbortSignal) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/text-api`, {
            method: 'POST', body: JSON.stringify(input), signal
        }, 0, undefined, input.action === 'test' ? 30_000 : 15_000)
        return TextApiSettingsResultSchema.parse(result)
    }

    async getPredictionUsage(signal: AbortSignal) {
        return PredictionUsageSchema.parse(await this.request<unknown>('/api/prompt/usage', { signal }))
    }

    async configurePredictionPrefetch(options: PredictionPrefetch, signal: AbortSignal) {
        await this.request('/api/prompt/prefetch', { method: 'POST', body: JSON.stringify(options), signal })
    }

    async predictionActivity(activity: PredictionActivity) {
        await this.request('/api/prompt/activity', { method: 'POST', body: JSON.stringify(activity) }, 0)
    }

    async predictionMetric(metric: PredictionMetric) {
        await this.request('/api/prompt/metric', { method: 'POST', body: JSON.stringify(metric) }, 0)
    }

    async predictionFeedback(feedback: PredictionFeedback) {
        await this.request('/api/prompt/learning', { method: 'POST', body: JSON.stringify(feedback) }, 0)
    }

    async predictPrompt(machineId: string, input: PromptPredictionInput, signal: AbortSignal) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/prompt/predict`, {
            method: 'POST', body: JSON.stringify(input), signal
        }, 0, undefined, PREDICTION_TIMEOUT_MS.web)
        return PromptPredictionSchema.parse(result)
    }

    optimizePrompt(machineId: string, input: PromptOptimizeInput, signal: AbortSignal,
        onPreview?: (text: string) => void): Promise<{ text: string }> {
        return this.request(`/api/machines/${encodeURIComponent(machineId)}/prompt/optimize`, {
            method: 'POST',
            headers: onPreview ? { Accept: 'application/x-ndjson' } : undefined,
            body: JSON.stringify(input),
            signal
        }, 0, undefined, 38_000, onPreview ? response => readPromptReply(response, onPreview) : undefined)
    }

    async proxyNodes(machineId: string, request: ProxyNodesRequest, signal?: AbortSignal) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/proxy-nodes`, {
            method: 'POST', signal, body: JSON.stringify(request)
        }, 0, undefined, 10_000)
        return ProxyNodesResultSchema.parse(result)
    }

    async systemVpn(machineId: string, request: SystemVpnRequest) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/system-vpn`, {
            method: 'POST', body: JSON.stringify(request)
        }, 0, undefined, 28_000)
        return SystemVpnResultSchema.parse(result)
    }

    async mcpSettings(machineId: string, request: McpSettingsRequest, signal?: AbortSignal) {
        const result = await this.request<unknown>('/api/machines/' + encodeURIComponent(machineId) + '/mcp-settings', {
            method: 'POST', body: JSON.stringify(request), signal, cache: 'no-store'
        }, 0, undefined, request.action === 'mail' ? 24_000 : this.requestTimeoutMs)
        return McpSettingsResultSchema.parse(result)
    }

    async runnerResources(machineId: string, request: RunnerResourceRequest) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/resources`, {
            method: 'POST', body: JSON.stringify(request)
        })
        return RunnerResourcesSchema.parse(result)
    }

    async codexRuntime(machineId: string, request: CodexRuntimeRequest) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/codex-runtime`, {
            method: 'POST', body: JSON.stringify(request)
        })
        return CodexRuntimePolicySchema.parse(result)
    }

    async adoptCodexRuntime(machineId: string, request: CodexRuntimeAdopt) {
        const result = await this.request<{ ok: boolean }>(`/api/machines/${encodeURIComponent(machineId)}/codex-runtime/adopt`, {
            method: 'POST', body: JSON.stringify(request)
        }, 0, undefined, 120_000)
        return result.ok === true
    }

    async getMachineCodexModels(machineId: string): Promise<CodexModelsResponse> {
        return await this.request<CodexModelsResponse>(`/api/machines/${encodeURIComponent(machineId)}/codex-models`)
    }

    async getMachineCodexSubscriptionLimits(machineId: string, model?: string | null, cwd?: string | null, provider?: string | null, refresh = false): Promise<CodexSubscriptionLimitsResponse> {
        const normalizedModel = model?.trim()
        const params = new URLSearchParams()
        if (normalizedModel) params.set('model', normalizedModel)
        if (cwd) params.set('cwd', cwd)
        if (provider) params.set('provider', provider)
        if (refresh) params.set('refresh', '1')
        const query = params.size ? `?${params}` : ''
        return await this.request<CodexSubscriptionLimitsResponse>(`/api/machines/${encodeURIComponent(machineId)}/codex-subscription-limits${query}`, { cache: 'no-store' })
    }

    async getSessionCodexModels(sessionId: string): Promise<CodexModelsResponse> {
        return await this.request<CodexModelsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/codex-models`)
    }

    async getSessionCodexSubscriptionLimits(sessionId: string, refresh = false): Promise<CodexSubscriptionLimitsResponse> {
        return await this.request<CodexSubscriptionLimitsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/codex-subscription-limits${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' })
    }

    async consumeCodexReset(
        target: { sessionId: string } | { machineId: string; cwd?: string | null; provider?: string | null },
        request: CodexResetRequest
    ): Promise<CodexResetResult> {
        const path = 'sessionId' in target
            ? `/api/sessions/${encodeURIComponent(target.sessionId)}`
            : `/api/machines/${encodeURIComponent(target.machineId)}`
        const body = 'sessionId' in target ? request : { ...request, cwd: target.cwd, provider: target.provider }
        // Start at attempt 1: even a 401 must not replay a credit redemption.
        const response = await this.request<unknown>(`${path}/codex-subscription-limits/reset`, {
            method: 'POST', body: JSON.stringify(body), redirect: 'error'
        }, 1, undefined, 90_000)
        return CodexResetResultSchema.parse(response)
    }

    async getSessionOpencodeModels(sessionId: string): Promise<OpencodeModelsResponse> {
        return await this.request<OpencodeModelsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/opencode-models`)
    }

    async getSessionOpencodeReasoningEffortOptions(sessionId: string): Promise<OpencodeReasoningEffortResponse> {
        return await this.request<OpencodeReasoningEffortResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/opencode-reasoning-effort-options`)
    }

    async getSessionCursorModels(sessionId: string): Promise<CursorModelsResponse> {
        return await this.request<CursorModelsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/cursor-models`)
    }

    /** Generic Pi session endpoint — replaces per-method wrappers. */
    async callPiEndpoint<T = unknown>(sessionId: string, path: string, init?: RequestInit): Promise<T> {
        return await this.request<T>(`/api/sessions/${encodeURIComponent(sessionId)}/pi-${path}`, init)
    }

    async getMachineCursorModels(machineId: string): Promise<CursorModelsResponse> {
        return await this.request<CursorModelsResponse>(`/api/machines/${encodeURIComponent(machineId)}/cursor-models`)
    }

    async getMachineOpencodeModelsForCwd(machineId: string, cwd: string): Promise<OpencodeModelsResponse> {
        return await this.request<OpencodeModelsResponse>(`/api/machines/${encodeURIComponent(machineId)}/opencode-models?cwd=${encodeURIComponent(cwd)}`)
    }

    async resolveRemoteHosts(machineId: string, hosts: string[], signal?: AbortSignal) {
        const result = await this.request<unknown>(`/api/machines/${encodeURIComponent(machineId)}/remote-addresses`, {
            method: 'POST', body: JSON.stringify({ hosts }), signal
        }, 0, undefined, 4000)
        return RemoteHostsResultSchema.parse(result)
    }

    async getMachineGitBranch(machineId: string, cwd: string): Promise<GitBranchResponse> {
        return await this.request<GitBranchResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branch?cwd=${encodeURIComponent(cwd)}`)
    }

    async manageGitWorktrees(machineId: string, request: GitWorktreeRequest): Promise<GitWorktreeResult> {
        return await this.request<GitWorktreeResult>(`/api/machines/${encodeURIComponent(machineId)}/git-worktrees`, {
            method: 'POST',
            body: JSON.stringify(request)
        }, 0, undefined, 50_000)
    }

    async getMachineGitBranches(machineId: string, cwd: string): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches?cwd=${encodeURIComponent(cwd)}`)
    }

    async switchMachineGitBranch(machineId: string, request: MachineGitBranchSwitchRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches/switch`, { method: 'POST', body: JSON.stringify(request) })
    }

    async createMachineGitBranch(machineId: string, request: MachineGitBranchCreateRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches`, { method: 'POST', body: JSON.stringify(request) })
    }

    async commitMachineGitChanges(machineId: string, request: MachineGitBranchCommitRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches/commit`, { method: 'POST', body: JSON.stringify(request) }, 0, undefined, 75_000)
    }

    async getZenTaoStatus(signal?: AbortSignal) {
        return ZenPluginStatusSchema.parse(await this.request('/api/plugins/zentao/status', { signal }))
    }

    async zenDashboard(): Promise<import('@hapi/protocol/schemas').ZenDashboard> {
        return this.request('/api/plugins/zentao')
    }

    async zenCommand(input: import('@hapi/protocol/schemas').ZenCommand): Promise<import('@hapi/protocol/schemas').ZenResponse> {
        const result = await this.request<import('@hapi/protocol/schemas').ZenResponse>('/api/plugins/zentao', {
            method: 'POST', body: JSON.stringify(input)
        }, 0, undefined, 40_000)
        return result.kind === 'hook' ? { kind: 'hook', path: new URL(this.buildUrl(result.path), window.location.origin).href } : result
    }

    async getPipelineConnections(): Promise<{ connections: PipelineConnection[]; inherited?: import('@hapi/protocol/schemas').InheritedApi[] }> {
        return await this.request('/api/plugins/pipelines')
    }

    async getPipelineGithubAccount(runnerId: string, signal?: AbortSignal): Promise<{ account: PipelineGithubAccount }> {
        return await this.request('/api/plugins/pipelines/github/account?runnerId=' + encodeURIComponent(runnerId), { signal, cache: 'no-store' })
    }

    async savePipelineConnection(provider: PipelineCardProvider, input: PipelineConnectionInput, testOnly = false, createOnly = false): Promise<{ connection: PipelineConnection }> {
        const params = new URLSearchParams()
        if (testOnly) params.set('test', '1')
        if (createOnly) params.set('create', '1')
        return await this.request('/api/plugins/pipelines/' + provider + (params.size ? '?' + params : ''), {
            method: 'PUT', body: JSON.stringify(input)
        })
    }

    async deletePipelineConnection(provider: PipelineCardProvider, slot?: string): Promise<{ ok: boolean }> {
        return await this.request('/api/plugins/pipelines/' + provider + (slot ? '?slot=' + encodeURIComponent(slot) : ''), { method: 'DELETE' })
    }

    async savePipelineTriggerToken(provider: PipelineProvider, token: string | null): Promise<{ ok: boolean }> {
        return await this.request('/api/plugins/pipelines/' + provider + '/trigger-token', token === null
            ? { method: 'DELETE' } : { method: 'PUT', body: JSON.stringify({ token }) })
    }

    async getPipelineTargets(id: string, signal?: AbortSignal): Promise<{ targets: (PipelineGitTarget & { id: string })[]; suggestedId?: string }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-targets', { signal }, 0, undefined, 25_000)
    }

    async getPipelineBranches(id: string, target: string, search: string, signal?: AbortSignal): Promise<{ branches: string[]; hasMore: boolean }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-targets/' + encodeURIComponent(target)
            + '/branches?' + new URLSearchParams({ search }), { signal }, 0, undefined, 25_000)
    }

    async getPipelineTargetRef(id: string, target: string, signal?: AbortSignal, branch?: string): Promise<{ sha: string | null }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-targets/' + encodeURIComponent(target) + '/ref' +
            (branch ? '?' + new URLSearchParams({ branch }) : ''),
            { signal }, 0, undefined, 25_000)
    }

    async getPipelineOverview(id: string, input: { target: string; branch?: string; provider?: PipelineCardProvider; pipelineId?: string }, signal?: AbortSignal): Promise<PipelineOverview> {
        const search = new URLSearchParams({ target: input.target })
        if (input.branch) search.set('branch', input.branch)
        if (input.provider) search.set('provider', input.provider)
        if (input.pipelineId) search.set('pipelineId', input.pipelineId)
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-overview?' + search, { signal }, 0, undefined, 60_000)
    }

    async attachGithubRun(id: string, input: { project: string; runId: string }): Promise<{ ok: boolean }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipelines/github/attach',
            { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 60_000)
    }

    async displaySessionPipeline(id: string, input: {
        target: string; branch: string; provider: PipelineCardProvider; pipelineId?: string; runId: string
    }): Promise<{ ok: boolean }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-display',
            { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 60_000)
    }

    async preparePipelineTrigger(id: string, input: { target: string; branch?: string; provider: PipelineProvider; pipelineId?: string }): Promise<{
        id: string; git: GitPushReceipt; provider: PipelineProvider; pipelineName?: string
    }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-trigger/prepare',
            { method: 'POST', body: JSON.stringify(input) }, 0, undefined, 35_000)
    }

    async triggerSessionPipeline(id: string, confirmationId: string): Promise<{ git: GitPushReceipt; run: PipelineRun }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipeline-trigger',
            { method: 'POST', body: JSON.stringify({ id: confirmationId }) }, 0, undefined, 35_000)
    }

    async getSessionPipelines(id: string, signal?: AbortSignal): Promise<{ pushes: PipelinePush[] }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipelines', { signal })
    }

    async scanSessionPipelines(id: string): Promise<{ added: number; partial: boolean }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipelines/scan',
            { method: 'POST' }, 0, undefined, 60_000)
    }

    async refreshSessionPipeline(id: string, pushId: string, signal?: AbortSignal): Promise<{ push: PipelinePush }> {
        return await this.request('/api/sessions/' + encodeURIComponent(id) + '/pipelines/' + encodeURIComponent(pushId) + '/refresh',
            { method: 'POST', signal })
    }

    async pushMachineGitBranch(machineId: string, request: MachineGitBranchPushRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches/push`, { method: 'POST', body: JSON.stringify(request) }, 0, undefined, 75_000)
    }

    async fetchMachineGitBranches(machineId: string, request: MachineGitBranchFetchRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches/fetch`, { method: 'POST', body: JSON.stringify(request) }, 0, undefined, 75_000)
    }

    async updateMachineGitBranch(machineId: string, request: MachineGitBranchUpdateRequest): Promise<GitBranchesResponse> {
        return await this.request<GitBranchesResponse>(`/api/machines/${encodeURIComponent(machineId)}/git-branches/update`, { method: 'POST', body: JSON.stringify(request) }, 0, undefined, 75_000)
    }

    async getSlashCommands(sessionId: string): Promise<SlashCommandsResponse> {
        return await this.request<SlashCommandsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/slash-commands`)
    }

    async getSkills(sessionId: string): Promise<SkillsResponse> {
        return await this.request<SkillsResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/skills`)
    }

    async readSkill(sessionId: string, name: string): Promise<SkillContentResponse> {
        const response = await this.request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/skills/${encodeURIComponent(name)}`)
        return SkillContentResponseSchema.parse(response)
    }

    async renameSession(sessionId: string, name: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name })
        })
    }

    async previewSessionCleanup(days: SessionCleanupRequest['days'], signal: AbortSignal) {
        return SessionCleanupPreviewSchema.parse(await this.request<unknown>('/api/sessions/cleanup/preview', {
            method: 'POST', body: JSON.stringify({ days }), signal
        }))
    }

    async cleanupSessions(request: SessionCleanupRequest, signal: AbortSignal) {
        return SessionCleanupResultSchema.parse(await this.request<unknown>('/api/sessions/cleanup', {
            method: 'POST', body: JSON.stringify(request), signal
        }))
    }

    async deleteSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE'
        })
    }

    async fetchVoiceToken(options?: { customAgentId?: string; customApiKey?: string; voiceId?: string }): Promise<{
        allowed: boolean
        token?: string
        agentId?: string
        error?: string
    }> {
        return await this.request('/api/voice/token', {
            method: 'POST',
            body: JSON.stringify(options || {})
        })
    }

    async fetchVoices(): Promise<{
        voices: Array<{
            id: string
            name: string
            previewUrl: string
            category: string
        }>
    }> {
        return await this.request('/api/voice/voices')
    }

    async sendVoiceTelemetry(event: { stage: string; message: string; sessionId?: string; voiceId?: string; language?: string; details?: Record<string, unknown> }): Promise<void> {
        await this.request('/api/voice/telemetry', {
            method: 'POST',
            body: JSON.stringify(event)
        })
    }

    /** Return the current auth token (for WebSocket query-param auth). */
    getAuthToken(): string | null {
        return this.getToken ? this.getToken() : this.token
    }

    async fetchVoiceBackend(): Promise<{ backend: string; backends: string[] }> {
        return await this.request('/api/voice/backend')
    }

    async fetchQwenToken(): Promise<{
        allowed: boolean
        wsUrl?: string
        error?: string
    }> {
        return await this.request('/api/voice/qwen-token', {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async fetchGeminiToken(): Promise<{
        allowed: boolean
        apiKey?: string
        wsUrl?: string
        baseUrl?: string
        error?: string
    }> {
        return await this.request('/api/voice/gemini-token', {
            method: 'POST',
            body: JSON.stringify({})
        })
    }
}
