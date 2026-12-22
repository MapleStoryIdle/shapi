import { LegacyDeliverySchema } from '@hapi/protocol/schemas'
import type { AgentEvent, CodexReview, CodexReviewFinding, NormalizedAgentContent, NormalizedMessage, ToolResultPermission } from '@/chat/types'
import { AGENT_MESSAGE_PAYLOAD_TYPE, asNumber, asString, isObject } from '@hapi/protocol'
import { isClaudeChatVisibleMessage } from '@hapi/protocol/messages'

// Keep the human reply, not the internal round identifier and JSON envelope.
function readableDelivery(text: string): string {
    const index = text.lastIndexOf('<shapi-review>')
    if (index < 0 || text.length - index > 80_000) return text
    const match = /^<shapi-review>([\s\S]+)<\/shapi-review>\s*$/.exec(text.slice(index))
    if (!match) return text
    try {
        const report = LegacyDeliverySchema.safeParse(JSON.parse(match[1]))
        if (report.success) return text.slice(0, index).trimEnd() || report.data.summary
    } catch { /* Leave non-report examples intact. */ }
    return text
}

function asNonNegativeNumber(value: unknown): number | undefined {
    const number = asNumber(value)
    return number !== null && number >= 0 ? number : undefined
}

function normalizeToolResultPermissions(value: unknown): ToolResultPermission | undefined {
    if (!isObject(value)) return undefined
    const date = asNumber(value.date)
    const result = value.result
    if (date === null) return undefined
    if (result !== 'approved' && result !== 'denied') return undefined

    const mode = asString(value.mode) ?? undefined
    const allowedTools = Array.isArray(value.allowedTools)
        ? value.allowedTools.filter((tool) => typeof tool === 'string')
        : undefined
    const decision = value.decision
    const normalizedDecision = decision === 'approved' || decision === 'approved_for_session' || decision === 'denied' || decision === 'abort'
        ? decision
        : undefined

    return {
        date,
        result,
        mode,
        allowedTools,
        decision: normalizedDecision
    }
}

function normalizeAgentEvent(value: unknown): AgentEvent | null {
    if (!isObject(value) || typeof value.type !== 'string') return null
    return value as AgentEvent
}

function normalizeThreadGoal(value: unknown) {
    if (!isObject(value)) return null
    const threadId = asString(value.threadId ?? value.thread_id)
    const objective = asString(value.objective)
    const status = asString(value.status)
    if (!threadId || !objective || !status) return null
    if (status !== 'active' && status !== 'paused' && status !== 'budgetLimited' && status !== 'complete') return null
    return {
        threadId,
        objective,
        status,
        tokenBudget: asNumber(value.tokenBudget ?? value.token_budget),
        tokensUsed: asNumber(value.tokensUsed ?? value.tokens_used) ?? 0,
        timeUsedSeconds: asNumber(value.timeUsedSeconds ?? value.time_used_seconds) ?? 0,
        createdAt: asNumber(value.createdAt ?? value.created_at) ?? 0,
        updatedAt: asNumber(value.updatedAt ?? value.updated_at) ?? 0
    }
}

function normalizeCodexTokenUsage(value: unknown, data?: Record<string, unknown>) {
    const info = isObject(value) ? value : null
    if (!info) return null
    const scope = data && isObject(data.scope) ? data.scope : null
    // Codex reports both:
    // - `total`: cumulative usage for the whole session (can be millions).
    // - `last`: current turn/request usage, which matches the live context bar.
    // Prefer `last`; falling back to `total` keeps older payloads working.
    const usageSource = isObject(info.last)
        ? info.last
        : isObject(info.lastTokenUsage)
            ? info.lastTokenUsage
            : isObject(info.last_token_usage)
                ? info.last_token_usage
                : isObject(info.total)
                    ? info.total
                    : isObject(info.totalTokenUsage)
                        ? info.totalTokenUsage
                        : isObject(info.total_token_usage)
                            ? info.total_token_usage
                            : info
    const inputTokens = asNumber(usageSource.inputTokens ?? usageSource.input_tokens)
    const outputTokens = asNumber(usageSource.outputTokens ?? usageSource.output_tokens)
    if (inputTokens === null || outputTokens === null) return null

    return {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        // Codex `inputTokens` already includes cached input tokens; expose cache
        // hits for display, but use `context_tokens` to avoid double-counting.
        cache_creation_input_tokens: undefined,
        cache_read_input_tokens: asNumber(
            usageSource.cachedInputTokens
            ?? usageSource.cached_input_tokens
            ?? usageSource.cacheReadInputTokens
            ?? usageSource.cache_read_input_tokens
        ) ?? undefined,
        context_tokens: asNumber(
            info.contextTokens
            ?? info.context_tokens
            ?? usageSource.contextTokens
            ?? usageSource.context_tokens
        ) ?? inputTokens,
        context_window: asNumber(
            info.modelContextWindow
            ?? info.model_context_window
            ?? info.contextWindow
            ?? info.context_window
            ?? usageSource.contextWindow
            ?? usageSource.context_window
        ) ?? undefined,
        thread_id: asString(
            data?.thread_id
            ?? data?.threadId
            ?? scope?.thread_id
            ?? scope?.threadId
            ?? info.thread_id
            ?? info.threadId
        ) ?? undefined,
        scope_role: asString(data?.scope_role ?? data?.scopeRole ?? scope?.role) ?? undefined
    }
}

function normalizePlanStatus(value: unknown): 'pending' | 'in_progress' | 'completed' {
    const raw = typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]/g, '_') : ''
    if (raw === 'completed' || raw === 'complete' || raw === 'done') return 'completed'
    if (raw === 'in_progress' || raw === 'inprogress' || raw === 'active' || raw === 'running') return 'in_progress'
    return 'pending'
}

function normalizePlanEntries(value: unknown): Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' }> {
    const record = isObject(value) ? value : null
    const entries = Array.isArray(value)
        ? value
        : Array.isArray(record?.plan)
            ? record.plan
            : Array.isArray(record?.items)
                ? record.items
                : Array.isArray(record?.steps)
                    ? record.steps
                    : []

    const plan: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' }> = []
    for (const entry of entries) {
        if (typeof entry === 'string') {
            plan.push({ step: entry, status: 'pending' })
            continue
        }
        if (!isObject(entry)) continue
        const step = asString(entry.step)
            ?? asString(entry.content)
            ?? asString(entry.text)
            ?? asString(entry.title)
            ?? asString(entry.description)
        if (!step) continue
        plan.push({
            step,
            status: normalizePlanStatus(entry.status ?? entry.state)
        })
    }
    return plan
}

function normalizeCodexReviewFinding(value: unknown): CodexReviewFinding | null {
    if (!isObject(value)) return null
    const title = asString(value.title)
    const body = asString(value.body)
    if (!title || !body) return null

    const codeLocation = isObject(value.code_location)
        ? value.code_location
        : isObject(value.codeLocation)
            ? value.codeLocation
            : null
    const lineRange = codeLocation && isObject(codeLocation.line_range)
        ? codeLocation.line_range
        : codeLocation && isObject(codeLocation.lineRange)
            ? codeLocation.lineRange
            : null

    return {
        title,
        body,
        priority: asNumber(value.priority),
        confidenceScore: asNumber(value.confidence_score ?? value.confidenceScore),
        filePath: codeLocation ? asString(codeLocation.absolute_file_path ?? codeLocation.absoluteFilePath ?? codeLocation.path) : null,
        lineStart: lineRange ? asNumber(lineRange.start) : null,
        lineEnd: lineRange ? asNumber(lineRange.end) : null
    }
}

function normalizeCodexReviewJson(value: unknown): CodexReview | null {
    if (!isObject(value)) return null
    const hasReviewMarker = Array.isArray(value.findings)
        || 'overall_correctness' in value
        || 'overallCorrectness' in value
        || 'overall_explanation' in value
        || 'overallExplanation' in value
    if (!hasReviewMarker) return null

    const findings = Array.isArray(value.findings)
        ? value.findings
            .map(normalizeCodexReviewFinding)
            .filter((finding): finding is CodexReviewFinding => finding !== null)
        : []

    const overallCorrectness = asString(value.overall_correctness ?? value.overallCorrectness)
    const overallExplanation = asString(value.overall_explanation ?? value.overallExplanation)
    const overallConfidenceScore = asNumber(value.overall_confidence_score ?? value.overallConfidenceScore)

    if (findings.length === 0 && !overallCorrectness && !overallExplanation && overallConfidenceScore === null) {
        return null
    }

    return {
        findings,
        overallCorrectness,
        overallExplanation,
        overallConfidenceScore
    }
}

const CODE_COMMENT_PREFIX = '::code-comment{'

function decodeCodeCommentAttribute(value: string): string {
    return value.replace(/\\([\\"nrt])/g, (_match, escaped: string) => {
        if (escaped === 'n') return '\n'
        if (escaped === 'r') return '\r'
        if (escaped === 't') return '\t'
        return escaped
    })
}

function parseCodeCommentAttributes(source: string): Map<string, string> {
    const attributes = new Map<string, string>()
    const pattern = /([A-Za-z][\w-]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s]+))/g
    for (const match of source.matchAll(pattern)) {
        attributes.set(match[1], decodeCodeCommentAttribute(match[2] ?? match[3] ?? match[4] ?? ''))
    }
    return attributes
}

function normalizeCodeCommentFile(value: string): string | null {
    const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (lines.length >= 2 && /^[A-Za-z][A-Za-z0-9_+#.-]*$/.test(lines[0]) && /[\\/]/.test(lines[1])) {
        lines.shift()
    }
    const file = lines.join(' ').trim()
    return file || null
}

function parseCodeCommentLine(value: string | undefined): number | null {
    if (!value || !/^\d+$/.test(value)) return null
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function parseCodeCommentPriority(value: string | undefined): number | null {
    return value && /^[0-3]$/.test(value) ? Number(value) : null
}

function findCodeCommentEnd(message: string, contentStart: number): number {
    let quote: '"' | "'" | null = null
    let escaped = false
    for (let index = contentStart; index < message.length; index += 1) {
        const character = message[index]
        if (escaped) {
            escaped = false
            continue
        }
        if (quote && character === '\\') {
            escaped = true
            continue
        }
        if (character === '"' || character === "'") {
            quote = quote === character ? null : quote ?? character
            continue
        }
        if (character === '}' && quote === null) return index
    }
    return -1
}

function normalizeCodeCommentFinding(source: string): CodexReviewFinding | null {
    const attributes = parseCodeCommentAttributes(source)
    const title = attributes.get('title')?.trim()
    const body = attributes.get('body')?.trim()
    const filePath = normalizeCodeCommentFile(attributes.get('file') ?? '')
    if (!title || !body || !filePath) return null

    const lineStart = parseCodeCommentLine(attributes.get('start'))
    const parsedLineEnd = parseCodeCommentLine(attributes.get('end'))
    return {
        title,
        body,
        priority: parseCodeCommentPriority(attributes.get('priority')),
        confidenceScore: null,
        filePath,
        lineStart,
        lineEnd: lineStart === null ? null : parsedLineEnd ?? lineStart
    }
}

function parseCodeCommentReview(message: string): CodexReview | null {
    const findings: CodexReviewFinding[] = []
    const remaining: string[] = []
    let cursor = 0

    while (cursor < message.length) {
        const start = message.indexOf(CODE_COMMENT_PREFIX, cursor)
        if (start === -1) {
            remaining.push(message.slice(cursor))
            break
        }
        remaining.push(message.slice(cursor, start))
        const contentStart = start + CODE_COMMENT_PREFIX.length
        const end = findCodeCommentEnd(message, contentStart)
        if (end === -1) {
            remaining.push(message.slice(start))
            break
        }
        const finding = normalizeCodeCommentFinding(message.slice(contentStart, end))
        if (finding) {
            findings.push(finding)
        } else {
            remaining.push(message.slice(start, end + 1))
        }
        cursor = end + 1
    }

    if (findings.length === 0) return null
    const overallExplanation = remaining.join('').trim() || null
    return {
        findings,
        overallCorrectness: null,
        overallExplanation,
        overallConfidenceScore: null
    }
}

function parseCodexReviewMessage(message: string): CodexReview | null {
    const trimmed = message.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
            const review = normalizeCodexReviewJson(JSON.parse(trimmed) as unknown)
            if (review) return review
        } catch {
            // Fall through to directive parsing.
        }
    }
    return parseCodeCommentReview(message)
}

function normalizeAssistantOutput(
    messageId: string,
    localId: string | null,
    createdAt: number,
    data: Record<string, unknown>,
    meta?: unknown,
): NormalizedMessage | null {
    const uuid = asString(data.uuid) ?? messageId
    const parentUUID = asString(data.parentUuid) ?? null
    const isSidechain = Boolean(data.isSidechain)

    const message = isObject(data.message) ? data.message : null
    if (!message) return null

    const modelContent = message.content
    const blocks: NormalizedAgentContent[] = []

    if (typeof modelContent === 'string') {
        blocks.push({ type: 'text', text: modelContent, uuid, parentUUID })
    } else if (Array.isArray(modelContent)) {
        for (const block of modelContent) {
            if (!isObject(block) || typeof block.type !== 'string') continue
            if (block.type === 'text' && typeof block.text === 'string') {
                blocks.push({ type: 'text', text: readableDelivery(block.text), uuid, parentUUID })
                continue
            }
            if (block.type === 'thinking' && typeof block.thinking === 'string') {
                blocks.push({ type: 'reasoning', text: block.thinking, uuid, parentUUID })
                continue
            }
            if (block.type === 'tool_use' && typeof block.id === 'string') {
                const name = asString(block.name) ?? 'Tool'
                const input = 'input' in block ? (block as Record<string, unknown>).input : undefined
                const description = isObject(input) && typeof input.description === 'string' ? input.description : null
                blocks.push({ type: 'tool-call', id: block.id, name, input, description, uuid, parentUUID })
            }
        }
    }

    const usage = isObject(message.usage) ? (message.usage as Record<string, unknown>) : null
    const inputTokens = usage ? asNumber(usage.input_tokens) : null
    const outputTokens = usage ? asNumber(usage.output_tokens) : null
    const model = asString(message.model) ?? null

    return {
        id: messageId,
        localId,
        createdAt,
        model,
        role: 'agent',
        isSidechain,
        content: blocks,
        meta,
        usage: inputTokens !== null && outputTokens !== null ? {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cache_creation_input_tokens: asNumber(usage?.cache_creation_input_tokens) ?? undefined,
            cache_read_input_tokens: asNumber(usage?.cache_read_input_tokens) ?? undefined,
            service_tier: asString(usage?.service_tier) ?? undefined,
            context_window: asNumber(usage?.context_window) ?? undefined
        } : undefined
    }
}

function normalizeUserOutput(
    messageId: string,
    localId: string | null,
    createdAt: number,
    data: Record<string, unknown>,
    meta?: unknown,
): NormalizedMessage | null {
    const uuid = asString(data.uuid) ?? messageId
    const parentUUID = asString(data.parentUuid) ?? null
    const isSidechain = Boolean(data.isSidechain)

    const message = isObject(data.message) ? data.message : null
    if (!message) return null

    const messageContent = message.content

    if (isSidechain && typeof messageContent === 'string') {
        return {
            id: messageId,
            localId,
            createdAt,
            role: 'agent',
            isSidechain: true,
            content: [{ type: 'sidechain', uuid, parentUUID, prompt: messageContent }]
        }
    }

    // Handle system-injected messages that arrive as type:'user' through
    // the agent output path. Real user text goes through normalizeUserRecord.
    //
    // All string-content user messages here are system-injected (subagent
    // prompts, task notifications, system reminders, etc.).  Always emit as
    // sidechain so the uuid/parentUUID chain is preserved — the reducer uses
    // sidechain UUIDs to identify sentinel auto-replies.  Task-notification
    // summaries are extracted as events by the reducer, not here.
    if (typeof messageContent === 'string') {
        return {
            id: messageId,
            localId,
            createdAt,
            role: 'agent',
            isSidechain: true,
            content: [{ type: 'sidechain', uuid, parentUUID, prompt: messageContent }]
        }
    }

    // Sidechain user messages with array content (e.g. subagent prompts
    // that Claude Code serialised as [{type:'text', text:'...'}] instead
    // of a plain string).  Extract the text and treat as sidechain so the
    // tracer can match it to the parent Task tool call.
    if (isSidechain && Array.isArray(messageContent)) {
        const textParts = messageContent
            .filter((b: unknown) => isObject(b) && b.type === 'text' && typeof b.text === 'string')
            .map((b: Record<string, unknown>) => b.text as string)
        if (textParts.length > 0) {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: true,
                content: [{ type: 'sidechain', uuid, parentUUID, prompt: textParts.join('\n\n') }]
            }
        }
    }

    // Non-sidechain array content that is all text blocks — these are real
    // user messages that the CLI wrapped as agent output because
    // isExternalUserMessage rejects array content. Emit as role:'user' so
    // they display in the user lane.
    if (!isSidechain && Array.isArray(messageContent)) {
        const textParts = messageContent
            .filter((b: unknown) => isObject(b) && b.type === 'text' && typeof b.text === 'string')
            .map((b: Record<string, unknown>) => b.text as string)
        if (textParts.length > 0 && textParts.length === messageContent.length) {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'user',
                isSidechain: false,
                content: { type: 'text', text: textParts.join('\n\n') },
                meta
            }
        }
    }

    const blocks: NormalizedAgentContent[] = []

    if (Array.isArray(messageContent)) {
        for (const block of messageContent) {
            if (!isObject(block) || typeof block.type !== 'string') continue
            if (block.type === 'text' && typeof block.text === 'string') {
                blocks.push({ type: 'text', text: block.text, uuid, parentUUID })
                continue
            }
            if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
                const isError = Boolean(block.is_error)
                const rawContent = 'content' in block ? (block as Record<string, unknown>).content : undefined
                const embeddedToolUseResult = 'toolUseResult' in data ? (data as Record<string, unknown>).toolUseResult : null

                const permissions = normalizeToolResultPermissions(block.permissions)

                blocks.push({
                    type: 'tool-result',
                    tool_use_id: block.tool_use_id,
                    content: embeddedToolUseResult ?? rawContent,
                    is_error: isError,
                    uuid,
                    parentUUID,
                    permissions
                })
            }
        }
    }

    return {
        id: messageId,
        localId,
        createdAt,
        role: 'agent',
        isSidechain,
        content: blocks,
        meta
    }
}

export function isSkippableAgentContent(content: unknown): boolean {
    if (!isObject(content) || content.type !== 'output') return false
    const data = isObject(content.data) ? content.data : null
    if (!data) return false
    if (Boolean(data.isMeta) || Boolean(data.isCompactSummary)) return true
    return !isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })
}

export function isCodexContent(content: unknown): boolean {
    return isObject(content) && content.type === AGENT_MESSAGE_PAYLOAD_TYPE
}

export function normalizeAgentRecord(
    messageId: string,
    localId: string | null,
    createdAt: number,
    content: unknown,
    meta?: unknown,
): NormalizedMessage | null {
    if (!isObject(content) || typeof content.type !== 'string') return null

    if (content.type === 'output') {
        const data = isObject(content.data) ? content.data : null
        if (!data || typeof data.type !== 'string') return null

        // Skip meta/compact-summary messages (parity with hapi-app)
        if (data.isMeta) return null
        if (data.isCompactSummary) return null
        if (!isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })) return null

        if (data.type === 'assistant') {
            return normalizeAssistantOutput(messageId, localId, createdAt, data, meta)
        }
        if (data.type === 'user') {
            return normalizeUserOutput(messageId, localId, createdAt, data, meta)
        }
        if (data.type === 'summary' && typeof data.summary === 'string') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{ type: 'summary', summary: data.summary }],
                meta
            }
        }
        if (data.type === 'system' && data.subtype === 'api_error') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'api-error',
                    retryAttempt: asNumber(data.retryAttempt) ?? 0,
                    maxRetries: asNumber(data.maxRetries) ?? 0,
                    error: data.error
                },
                isSidechain: false,
                meta
            }
        }
        if (data.type === 'system' && data.subtype === 'turn_duration') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'turn-duration',
                    durationMs: asNumber(data.durationMs) ?? 0,
                    targetMessageId: asString(data.messageId) ?? undefined
                },
                isSidechain: false,
                meta
            }
        }
        if (data.type === 'system' && data.subtype === 'microcompact_boundary') {
            const metadata = isObject(data.microcompactMetadata) ? data.microcompactMetadata : null
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'microcompact',
                    trigger: asString(metadata?.trigger) ?? 'auto',
                    preTokens: asNumber(metadata?.preTokens) ?? 0,
                    tokensSaved: asNumber(metadata?.tokensSaved) ?? 0
                },
                isSidechain: false,
                meta
            }
        }
        if (data.type === 'system' && data.subtype === 'compact_boundary') {
            const metadata = isObject(data.compactMetadata) ? data.compactMetadata : null
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'compact',
                    trigger: asString(metadata?.trigger) ?? 'auto',
                    preTokens: asNumber(metadata?.preTokens) ?? 0
                },
                isSidechain: false,
                meta
            }
        }
        return null
    }

    if (content.type === 'event') {
        const event = normalizeAgentEvent(content.data)
        if (!event) return null
        return {
            id: messageId,
            localId,
            createdAt,
            role: 'event',
            content: event,
            isSidechain: false,
            meta
        }
    }

    if (content.type === AGENT_MESSAGE_PAYLOAD_TYPE) {
        const data = isObject(content.data) ? content.data : null
        if (!data || typeof data.type !== 'string') return null

        if (data.type === 'turn-outcome'
            && (data.outcome === 'completed' || data.outcome === 'failed' || data.outcome === 'aborted')) {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: { type: 'turn-outcome', outcome: data.outcome, turnId: asString(data.turnId ?? data.turn_id) ?? undefined },
                isSidechain: false,
                meta
            }
        }

        if (
            data.type === 'task-status'
            || data.type === 'agent-run-start'
            || data.type === 'agent-run-update'
            || data.type === 'agent-run-trace'
        ) {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: data as AgentEvent,
                isSidechain: false,
                meta
            }
        }

        if (data.type === 'data-view' && typeof data.dataId === 'string' && /^[a-f0-9-]{36}$/i.test(data.dataId)) {
            return {
                id: messageId, localId, createdAt, role: 'agent', isSidechain: false, meta,
                content: [{ type: 'text', dataViewId: data.dataId, uuid: messageId, parentUUID: null,
                    text: '[DataView] ' + (asString(data.title) ?? 'Data').slice(0, 120) + ' (' + (asNumber(data.count) ?? 0) + ')' }]
            }
        }

        if (data.type === 'generated-image') {
            const imageId = asString(data.imageId ?? data.image_id)
            if (!imageId) return null
            const uuid = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'generated-image',
                    imageId,
                    sourceImageId: asString(data.sourceImageId ?? data.source_image_id) ?? undefined,
                    fileName: asString(data.fileName ?? data.file_name) ?? 'generated-image',
                    mimeType: asString(data.mimeType ?? data.mime_type),
                    sourcePath: asString(data.sourcePath ?? data.source_path ?? data.path),
                    sourceMachineId: asString(data.sourceMachineId ?? data.source_machine_id) ?? undefined,
                    size: asNonNegativeNumber(data.size),
                    mtimeMs: asNonNegativeNumber(data.mtimeMs ?? data.mtime_ms),
                    uuid,
                    parentUUID: null
                }],
                meta
            }
        }

        if (data.type === 'codex-session-event') {
            const eventType = asString(data.eventType ?? data.event_type)
            if (
                eventType !== 'mcp_startup_update'
                && eventType !== 'mcp_startup_complete'
                && eventType !== 'skills_update_available'
                && eventType !== 'stream_error'
                && eventType !== 'warning'
            ) return null
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'codex-session-event',
                    eventType,
                    current: asNonNegativeNumber(data.current),
                    total: asNonNegativeNumber(data.total)
                },
                isSidechain: false,
                meta
            }
        }

        if (data.type === 'error' && typeof data.message === 'string') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'error',
                    message: data.message
                },
                isSidechain: false,
                meta
            }
        }

        if ((data.type === 'message' || data.type === 'message-snapshot') && typeof data.message === 'string') {
            const final = data.final === true || data.completed === true
            const usage = normalizeCodexTokenUsage(data.usage)
            const review = parseCodexReviewMessage(data.message)
            if (review) {
                return {
                    id: messageId,
                    localId,
                    createdAt,
                    role: 'agent',
                    isSidechain: false,
                    content: [{ type: 'codex-review', review, uuid: messageId, parentUUID: null }],
                    meta,
                    usage: usage ?? undefined
                }
            }
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'text',
                    text: readableDelivery(data.message),
                    uuid: messageId,
                    streamId: asString(data.streamId ?? data.stream_id ?? data.itemId ?? data.item_id) ?? undefined,
                    final: final ? true : undefined,
                    parentUUID: null
                }],
                meta,
                usage: usage ?? undefined
            }
        }

        if (data.type === 'reasoning' && typeof data.message === 'string') {
            const streamId = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{ type: 'reasoning', text: data.message, uuid: messageId, streamId, parentUUID: null }],
                meta
            }
        }

        if (data.type === 'context_compacted') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'compact',
                    trigger: asString(data.trigger) ?? 'auto',
                    preTokens: asNumber(data.preTokens ?? data.pre_tokens) ?? 0
                },
                isSidechain: false,
                meta
            }
        }

        if (data.type === 'token_count') {
            if (!isObject(data.info)) return null
            const usage = normalizeCodexTokenUsage(data.info, data)
            const scope = isObject(data.scope) ? data.scope : null
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'token-count',
                    info: data.info,
                    threadId: asString(data.thread_id ?? data.threadId ?? scope?.thread_id ?? scope?.threadId
                        ?? data.info.thread_id ?? data.info.threadId) ?? undefined,
                    scopeRole: asString(data.scope_role ?? data.scopeRole ?? scope?.role) ?? undefined
                },
                isSidechain: false,
                meta,
                usage: usage ?? undefined
            }
        }

        if (data.type === 'thread_goal_updated') {
            const goal = normalizeThreadGoal(data.goal)
            if (!goal) return null
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'thread-goal-updated',
                    threadId: asString(data.threadId ?? data.thread_id) ?? goal.threadId,
                    turnId: asString(data.turnId ?? data.turn_id) ?? undefined,
                    goal
                },
                isSidechain: false,
                meta
            }
        }

        if (data.type === 'thread_goal_cleared') {
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'event',
                content: {
                    type: 'thread-goal-cleared',
                    threadId: asString(data.threadId ?? data.thread_id) ?? undefined
                },
                isSidechain: false,
                meta
            }
        }

        if (data.type === 'tool-call' && typeof data.callId === 'string') {
            const uuid = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: data.callId,
                    name: asString(data.name) ?? 'unknown',
                    input: data.input,
                    description: null,
                    startedAt: asNonNegativeNumber(data.startedAt ?? data.started_at),
                    uuid,
                    parentUUID: null
                }],
                meta
            }
        }

        if (data.type === 'tool-call-result' && typeof data.callId === 'string') {
            const uuid = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: data.callId,
                    content: data.output,
                    is_error: Boolean(data.is_error),
                    completedAt: asNonNegativeNumber(data.completedAt ?? data.completed_at),
                    durationMs: asNonNegativeNumber(data.durationMs ?? data.duration_ms),
                    uuid,
                    parentUUID: null
                }],
                meta
            }
        }

        if (data.type === 'plan') {
            const plan = normalizePlanEntries(data.entries ?? data.items ?? data)
            if (plan.length === 0) return null
            const uuid = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [
                    {
                        type: 'tool-call',
                        id: 'cursor-plan-state',
                        name: 'update_plan',
                        input: {
                            plan,
                            source: 'cursor'
                        },
                        description: null,
                        uuid,
                        parentUUID: null
                    },
                    {
                        type: 'tool-result',
                        tool_use_id: 'cursor-plan-state',
                        content: {
                            plan,
                            source: 'cursor'
                        },
                        is_error: false,
                        uuid,
                        parentUUID: null
                    }
                ],
                meta
            }
        }

        if (data.type === 'plan_update') {
            const plan = normalizePlanEntries(data.plan ?? data.update ?? data.items ?? data.steps ?? data)
            if (plan.length === 0) return null
            const uuid = asString(data.id) ?? messageId
            return {
                id: messageId,
                localId,
                createdAt,
                role: 'agent',
                isSidechain: false,
                content: [
                    {
                        type: 'tool-call',
                        id: 'codex-plan-state',
                        name: 'update_plan',
                        input: {
                            plan,
                            source: 'codex'
                        },
                        description: null,
                        uuid,
                        parentUUID: null
                    },
                    {
                        type: 'tool-result',
                        tool_use_id: 'codex-plan-state',
                        content: {
                            plan,
                            source: 'codex',
                            status: 'updated'
                        },
                        is_error: false,
                        uuid: `${uuid}:result`,
                        parentUUID: null
                    }
                ],
                meta
            }
        }
    }

    return null
}
