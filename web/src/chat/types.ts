import type { AttachmentMetadata, MessageStatus } from '@/types/api'
import type { ThreadGoal } from '@/types/api'

export type UsageData = {
    input_tokens: number
    output_tokens: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
    context_tokens?: number
    context_window?: number
    thread_id?: string
    scope_role?: string
    service_tier?: string
}

export type AgentEvent =
    | { type: 'switch'; mode: 'local' | 'remote' }
    | { type: 'message'; message: string }
    | { type: 'error'; message: string }
    | { type: 'title-changed'; title: string }
    | { type: 'limit-reached'; endsAt: number; limitType: string }
    | { type: 'limit-warning'; /** 0–1 ratio (e.g. 0.9 = 90%), integer-precision via CLI pipe format */ utilization: number; endsAt: number; limitType: string }
    | { type: 'codex-usage-updated'; message: string }
    | { type: 'ready' }
    | { type: 'automation-heartbeat'; automationId: string; decision?: string; message: string; currentTimeIso?: string }
    | {
        type: 'task-status'
        status: 'retrying' | 'compacting' | 'compacted' | 'failed'
        source: 'codex'
        code: 'system_error' | 'authentication' | 'http_forbidden' | 'network_error' | 'usage_limit' | 'model_capacity' | 'context_window' | 'unknown'
        message: string
        retryAttempt?: number
        maxRetries?: number
        recoverable: boolean
        actionUrl?: string
        resetAtText?: string
    }
    | { type: 'api-error'; retryAttempt: number; maxRetries: number; error: unknown }
    | { type: 'turn-duration'; durationMs: number; targetMessageId?: string }
    | { type: 'microcompact'; trigger: string; preTokens: number; tokensSaved: number }
    | { type: 'compact'; trigger: string; preTokens: number }
    | { type: 'thread-goal-updated'; goal: ThreadGoal; threadId?: string; turnId?: string }
    | { type: 'thread-goal-cleared'; threadId?: string }
    | {
        type: 'codex-session-event'
        eventType: 'mcp_startup_update' | 'mcp_startup_complete' | 'skills_update_available' | 'stream_error' | 'warning'
        current?: number
        total?: number
    }
    | ({ type: string } & Record<string, unknown>)

export type ToolResultPermission = {
    date: number
    result: 'approved' | 'denied'
    mode?: string
    allowedTools?: string[]
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
}

export type ToolUse = {
    type: 'tool-call'
    id: string
    name: string
    input: unknown
    description: string | null
    startedAt?: number
    uuid: string
    parentUUID: string | null
}

export type ToolResult = {
    type: 'tool-result'
    tool_use_id: string
    content: unknown
    is_error: boolean
    completedAt?: number
    durationMs?: number
    uuid: string
    parentUUID: string | null
    permissions?: ToolResultPermission
}

export type GeneratedImageContent = {
    type: 'generated-image'
    imageId: string
    sourceImageId?: string
    fileName: string
    mimeType: string | null
    sourcePath?: string | null
    sourceMachineId?: string
    size?: number
    mtimeMs?: number
    uuid: string
    parentUUID: string | null
}

export type CodexReviewFinding = {
    title: string
    body: string
    priority: number | null
    confidenceScore: number | null
    filePath: string | null
    lineStart: number | null
    lineEnd: number | null
}

export type CodexReview = {
    findings: CodexReviewFinding[]
    overallCorrectness: string | null
    overallExplanation: string | null
    overallConfidenceScore: number | null
}

export type NormalizedAgentContent =
    | {
        type: 'text'
        dataViewId?: string
        text: string
        uuid: string
        streamId?: string
        final?: boolean
        parentUUID: string | null
    }
    | {
        type: 'reasoning'
        text: string
        uuid: string
        streamId?: string
        parentUUID: string | null
    }
    | ToolUse
    | ToolResult
    | GeneratedImageContent
    | {
        type: 'codex-review'
        review: CodexReview
        uuid: string
        parentUUID: string | null
    }
    | { type: 'summary'; summary: string }
    | { type: 'sidechain'; uuid: string; parentUUID: string | null; prompt: string }

export type NormalizedMessage = ({
    role: 'user'
    content: { type: 'text'; text: string; attachments?: AttachmentMetadata[] }
} | {
    role: 'agent'
    content: NormalizedAgentContent[]
} | {
    role: 'event'
    content: AgentEvent
}) & {
    id: string
    localId: string | null
    createdAt: number
    isSidechain: boolean
    meta?: unknown
    usage?: UsageData
    status?: MessageStatus
    originalText?: string
    invokedAt?: number | null
    model?: string | null
}

export type ToolPermission = {
    id: string
    status: 'pending' | 'approved' | 'denied' | 'canceled'
    reason?: string
    mode?: string
    allowedTools?: string[]
    decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    date?: number
    createdAt?: number | null
    completedAt?: number | null
}

export type ChatToolCall = {
    id: string
    name: string
    state: 'pending' | 'running' | 'completed' | 'error'
    input: unknown
    createdAt: number
    startedAt: number | null
    completedAt: number | null
    /** An explicit round boundary arrived before this command's result. */
    resultUnavailableAt?: number
    durationMs?: number
    description: string | null
    result?: unknown
    permission?: ToolPermission
}

export type UserTextBlock = {
    kind: 'user-text'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    text: string
    attachments?: AttachmentMetadata[]
    status?: MessageStatus
    originalText?: string
    meta?: unknown
}

export type AgentTextBlock = {
    kind: 'agent-text'
    dataViewId?: string
    id: string
    localId: string | null
    createdAt: number
    /** Most recent raw record that supplied this text (stream updates retain the first block ID). */
    sourceMessage?: { id: string; createdAt: number }
    invokedAt?: number | null
    durationMs?: number
    usage?: UsageData
    model?: string | null
    text: string
    streamId?: string
    final?: boolean
    meta?: unknown
}

export type AgentReasoningBlock = {
    kind: 'agent-reasoning'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    durationMs?: number
    usage?: UsageData
    model?: string | null
    text: string
    meta?: unknown
}

export type CodexReviewBlock = {
    kind: 'codex-review'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    durationMs?: number
    usage?: UsageData
    model?: string | null
    review: CodexReview
    meta?: unknown
}

export type CliOutputBlock = {
    kind: 'cli-output'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    durationMs?: number
    usage?: UsageData
    model?: string | null
    text: string
    source: 'user' | 'assistant'
    meta?: unknown
}

export type GeneratedImageBlock = {
    kind: 'generated-image'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    imageId: string
    fileName: string
    mimeType: string | null
    sourcePath?: string | null
    meta?: unknown
}

export type AgentEventBlock = {
    kind: 'agent-event'
    id: string
    createdAt: number
    invokedAt?: number | null
    model?: string | null
    event: AgentEvent
    meta?: unknown
}

export type ToolCallBlock = {
    kind: 'tool-call'
    id: string
    localId: string | null
    createdAt: number
    invokedAt?: number | null
    durationMs?: number
    usage?: UsageData
    model?: string | null
    tool: ChatToolCall
    children: ChatBlock[]
    meta?: unknown
}

export type ChatBlock = UserTextBlock | AgentTextBlock | AgentReasoningBlock | CodexReviewBlock | CliOutputBlock | ToolCallBlock | GeneratedImageBlock | AgentEventBlock
