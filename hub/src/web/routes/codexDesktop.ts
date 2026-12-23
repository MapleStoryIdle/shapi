import { nativeChannel } from '../../store/memoryInjections'
import { z } from 'zod'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir, hostname, platform } from 'node:os'
import type { OperationKind } from '@hapi/protocol/operation'
import { AGENT_MESSAGE_PAYLOAD_TYPE } from '@hapi/protocol'
import {
    normalizeCodexUserMessageContent,
    normalizeCodexUserMessageText
} from '@hapi/protocol/codexUserMessage'
import { parseNativeCodexAttachmentPrompt } from '@hapi/protocol/nativeCodexAttachments'
import {
    getLatestCodexSessionConfig,
    MAX_NATIVE_CODEX_ATTACHMENT_BYTES,
    NativeCodexSessionControlActionSchema,
    getCodexTranscriptUserInputState,
    isHapiInitiatedCodexSession,
    parseCodexTranscriptImportData,
    readLocalCodexSessionSummary,
    type CodexImportedMessageContent,
    type CodexLocalSessionComposerCapabilitiesRpcResponse,
    type CodexLocalSessionData as RunnerCodexLocalSessionData,
    type CodexLocalSessionPlan,
    type CodexLocalSessionReadTiming,
    type CodexLocalSessionSubagent,
    type CodexLocalSessionSnapshotReadOptions,
    type CodexLocalSessionSnapshotVersion,
    type CodexLocalSessionStatusRpcResponse,
    type ArchiveCodexLocalSessionRpcResponse,
    type DiscardCodexLocalSessionMessageRpcResponse,
    type SendCodexLocalSessionMessageRpcResponse
} from '@hapi/protocol/codexTranscript'
import { Hono } from 'hono'
import { RenameNativeCodexSessionRequestSchema } from '@hapi/protocol/apiTypes'
import { asyncQuestionReplyId, CodexLocalSessionActiveTurnIdSchema, NativeCodexSteerMessageIdSchema, parseCodexAsyncReply, SkillNameSchema } from '@hapi/protocol/schemas'
import type { Machine, SyncEngine } from '../../sync/syncEngine'
import type { Store, StoredMessage } from '../../store'
import type { WebAppEnv } from '../middleware/auth'
import { ensureManagedSkillCached, warmIntegrationSkill, findManagedSkillInvocation, isManagedSkillEnabled, mergeEnabledManagedSkills, readEnabledManagedSkillMarkdown } from '../../managedSkills'

type ScriptLogKind = 'sync' | 'restart'

const DIRECT_IMPORT_COMMAND = 'direct-import'
const RESTART_SCRIPT_ENV_NAME = 'HAPI_CODEX_RESTART_SCRIPT'
const RESTART_SCRIPT_DEFAULT_FILE = 'Restart-CodexDesktop.ps1'
const RESTART_SCRIPT_ARGS = ['-Apply']
const RESTART_SCRIPT_MESSAGE = 'Codex Desktop restart script started'

type ScriptLaunchResponse = {
    success: true
    message: string
    pid: number
    command: string
    script?: string
    cwd: string
    output?: string
    codexDesktopRunning?: boolean
    codexClientAvailable?: boolean
    syncedCount?: number
    sessionIds?: string[]
} | {
    success: false
    error: string
    script?: string
    cwd: string
    output?: string
    codexDesktopRunning?: boolean
    codexClientAvailable?: boolean
    syncedCount?: number
    sessionIds?: string[]
}

type CodexDesktopStatus = {
    running: boolean
    clientAvailable: boolean
}

type CodexDesktopStatusResponse = {
    success: true
    codexDesktopRunning: boolean
    codexClientAvailable: boolean
}

type CodexLocalSessionSummary = {
    id: string
    title: string
    lastUserMessage?: string | null
    cwd?: string | null
    file: string
    modifiedAt: number
    originator?: string | null
    cliVersion?: string | null
    model?: string | null
    modelReasoningEffort?: string | null
    runState?: 'idle' | 'processing' | 'unknown'
    liveOperation?: OperationKind | null
    waitingForUserInput?: boolean
    controlledByCodexSsh?: boolean
    /** Hub-resolved SHAPI owner for this native thread on the selected machine. */
    managedSessionId?: string | null
}

type CodexTranscriptFileCandidate = {
    file: string
    modifiedAt: number
    size: number
}

type CodexLocalSessionsResponse = {
    success: true
    sessions: CodexLocalSessionSummary[]
}

type CodexLocalSessionContextMessage = {
    id: string
    createdAt: number
    position?: number
    content: CodexImportedMessageContent
}

type CodexLocalSessionContextResponse = {
    modelProvider?: string | null
    tokenUsage?: import('@hapi/protocol/codexUsage').CodexTokenUsage | null
    success: true
    session: Pick<CodexLocalSessionSummary, 'id' | 'title' | 'cwd' | 'modifiedAt' | 'model' | 'modelReasoningEffort' | 'controlledByCodexSsh' | 'cliVersion' | 'liveOperation'>
    messages: CodexLocalSessionContextMessage[]
    /** Direct native child threads; parent pagination never includes them. */
    subagents?: CodexLocalSessionSubagent[]
    page: {
        limit: number
        nextBefore: number | null
        hasMore: boolean
    }
}

type CodexLocalSessionSnapshotResponse = CodexLocalSessionContextResponse & {
    unchanged: false
    status: Extract<CodexLocalSessionStatusRpcResponse, { success: true }>
    plan?: CodexLocalSessionPlan | null
    /** Missing only when a pre-conditional-read runner answers the RPC. */
    version?: CodexLocalSessionSnapshotVersion
    revision: number
    timing: CodexLocalSessionReadTiming
}

type CodexLocalSessionSnapshotUnchangedResponse = {
    success: true
    unchanged: true
    status: Extract<CodexLocalSessionStatusRpcResponse, { success: true }>
    version: CodexLocalSessionSnapshotVersion
    revision: number
    session?: CodexLocalSessionContextResponse['session']
    timing: CodexLocalSessionReadTiming
}

type ForkCodexLocalSessionResponse = {
    type: 'success'
    sessionId: string
    session?: unknown
} | {
    type: 'error'
    code?: 'hub_unavailable' | 'invalid_fork_request' | 'runner_offline' | 'not_native_session' | 'session_read_failed' | 'session_not_found' | 'workspace_missing' | 'codex_home_unavailable' | 'fork_spawn_failed'
    message: string
}

type DirectCodexLocalSessionTarget = {
    type: 'success'
    machine: Machine
} | {
    type: 'error'
    status: 404 | 409 | 502 | 503
    message: string
}

type RecoverCodexControlRequest = {
    machineId: string
    recoveryRequestId: string
    expectedVersion: { runnerEpoch: string; revision: number }
}

function parseRecoverCodexControlRequest(value: unknown): RecoverCodexControlRequest | null {
    const record = asRecord(value)
    const machineId = typeof record?.machineId === 'string' ? parseCodexRunnerMachineId(record.machineId) : null
    const recoveryRequestId = typeof record?.recoveryRequestId === 'string' ? record.recoveryRequestId.trim() : ''
    const version = asRecord(record?.expectedVersion)
    const revision = version?.revision
    if (!machineId || !/^[a-zA-Z0-9:._-]{1,200}$/.test(recoveryRequestId) || typeof version?.runnerEpoch !== 'string' || !version.runnerEpoch || typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) return null
    return { machineId, recoveryRequestId, expectedVersion: { runnerEpoch: version.runnerEpoch, revision } }
}

type CodexTranscriptImportData = CodexLocalSessionSummary & {
    messages: CodexImportedMessageContent[]
}

type ImportCandidate = {
    sessionId: string
    active: boolean
    updatedAt: number
    metadata: Record<string, unknown> | null
}

type ImportTargetSelection = {
    sessionId: string | null
    comparablePrefixCount: number
}

type SyncSessionRequestParseResult = {
    sessionIds: string[]
    error?: string
}

type CodexDuplicateSessionGroup = {
    codexSessionId: string
    hapiSessionIds: string[]
    canonicalSessionId?: string
    removedSessionIds?: string[]
}

type CodexDuplicateSessionsResponse = {
    success: true
    duplicates: CodexDuplicateSessionGroup[]
} | {
    success: false
    error: string
}

type CodexMergeDuplicateSessionsResponse = {
    success: true
    merged: CodexDuplicateSessionGroup[]
    mergedCount: number
} | {
    success: false
    error: string
}

type DuplicateSessionGroupCandidate = {
    codexSessionId: string
    sessions: ImportCandidate[]
}

const CODEX_DESKTOP_NOT_FOUND_ERROR = '尝试重启codex客户端失败，未安装/找不到codex客户端'
const SCRIPT_TIMEOUT_ERROR = '执行超时'
const NO_SYNC_SESSION_SELECTED_ERROR = '未选择需要导入的 Codex 会话'
const CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR = 'Codex transcript import is not available outside the default namespace'
const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000
const DEFAULT_CODEX_SESSION_SCAN_LIMIT = 500
const DEFAULT_RECENT_CODEX_SESSION_LIMIT = 5
const DEFAULT_RECENT_CODEX_CONTEXT_PAGE_LIMIT = 50
const CODEX_SESSION_SUMMARY_FULL_READ_MAX_BYTES = 512 * 1024

function resolveLocalPath(pathValue: string): string {
    return isAbsolute(pathValue) ? pathValue : resolve(process.cwd(), pathValue)
}

function getScriptRoot(): string {
    const configured = process.env.HAPI_CODEX_SCRIPT_ROOT?.trim()
    return configured ? resolveLocalPath(configured) : process.cwd()
}

function getDefaultScriptPath(defaultFile: string): string {
    const configuredRoot = process.env.HAPI_CODEX_SCRIPT_ROOT?.trim()
    if (configuredRoot) {
        return join(resolveLocalPath(configuredRoot), defaultFile)
    }

    const cwd = process.cwd()
    const candidateRoots = [
        cwd,
        resolve(cwd, '..'),
        resolve(cwd, '..', '..')
    ]

    for (const root of candidateRoots) {
        const candidate = join(root, defaultFile)
        if (existsSync(candidate)) {
            return candidate
        }
    }

    return join(getScriptRoot(), defaultFile)
}

function getRestartScriptPath(): string {
    const configured = process.env[RESTART_SCRIPT_ENV_NAME]?.trim()
    return configured ? resolveLocalPath(configured) : getDefaultScriptPath(RESTART_SCRIPT_DEFAULT_FILE)
}

function getWorkspace(scriptPath: string): string {
    const configured = process.env.HAPI_CODEX_WORKSPACE?.trim()
    return configured ? resolveLocalPath(configured) : dirname(scriptPath)
}

function getDirectImportWorkspace(): string {
    const configured = process.env.HAPI_CODEX_WORKSPACE?.trim()
    return configured ? resolveLocalPath(configured) : process.cwd()
}

function expandHomePath(pathValue: string): string {
    return pathValue.replace(/^~(?=$|[\\/])/, homedir())
}

function getCodexHome(): string {
    const configured = process.env.CODEX_HOME?.trim()
    return configured ? resolveLocalPath(expandHomePath(configured)) : join(homedir(), '.codex')
}

/** Codex transcripts read here live on the Hub host, never on an arbitrary runner. */
function getCodexTranscriptHost(): string {
    return process.env.HAPI_HOSTNAME?.trim() || hostname()
}

function getCodexSessionRoots(): string[] {
    const codexHome = getCodexHome()
    // 中文注释：当前 direct import 只从 sessions 目录解析 transcript，避免把 archived_sessions 中暂不参与导入的会话展示给用户。
    return [join(codexHome, 'sessions')]
}

function collectJsonlFiles(root: string, files: CodexTranscriptFileCandidate[]): void {
    if (!existsSync(root)) return
    let entries
    try {
        entries = readdirSync(root, { withFileTypes: true })
    } catch {
        return
    }

    for (const entry of entries) {
        const fullPath = join(root, entry.name)
        if (entry.isDirectory()) {
            collectJsonlFiles(fullPath, files)
            continue
        }
        if (entry.isFile() && fullPath.toLowerCase().endsWith('.jsonl')) {
            try {
                const stats = statSync(fullPath)
                files.push({
                    file: fullPath,
                    modifiedAt: stats.mtimeMs,
                    size: stats.size
                })
            } catch {
                // The transcript can disappear while Codex rotates sessions.
            }
        }
    }
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function asString(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * Read the last native turn lifecycle from a host-local Codex transcript.
 * Keep the Hub-side scanner aligned with the runner/shared scanner: the
 * no-machineId path is used by the native session list and must expose the
 * same processing state as the runner RPC path.
 */
function getCodexTranscriptRunState(content: string): 'idle' | 'processing' | 'unknown' {
    let state: 'idle' | 'processing' | 'unknown' = 'unknown'
    for (const line of content.split(/\r?\n/)) {
        if (!line) continue
        try {
            const record = asRecord(JSON.parse(line))
            if (record?.type !== 'event_msg') continue
            const payload = asRecord(record.payload)
            const eventType = asString(payload?.type)
            if (eventType === 'task_started') {
                state = 'processing'
            } else if (eventType === 'task_complete' || eventType === 'turn_aborted' || eventType === 'task_failed') {
                state = 'idle'
            }
        } catch {
            // Ignore a partially-written final transcript line.
        }
    }
    return state
}

function extractCodexText(value: unknown): string {
    if (typeof value === 'string') {
        return value.trim()
    }
    if (Array.isArray(value)) {
        return value
            .map((item) => {
                const record = asRecord(item)
                if (record?.type === 'text' && typeof record.text === 'string') return record.text
                if (record?.type === 'input_text' && typeof record.text === 'string') return record.text
                if (record?.type === 'output_text' && typeof record.text === 'string') return record.text
                return null
            })
            .filter((part): part is string => Boolean(part))
            .join(' ')
            .trim()
    }
    const record = asRecord(value)
    if (record?.type === 'text' && typeof record.text === 'string') {
        return record.text.trim()
    }
    if (record?.type === 'input_text' && typeof record.text === 'string') {
        return record.text.trim()
    }
    if (record?.type === 'output_text' && typeof record.text === 'string') {
        return record.text.trim()
    }
    return ''
}

function truncateText(value: string, maxLength: number): string {
    return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value
}

function inferSessionIdFromFileName(filePath: string): string | null {
    const match = /([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/.exec(filePath)
    return match?.[1] ?? null
}

function extractCodexChangedTitle(record: Record<string, unknown>): string | null {
    const type = typeof record.type === 'string' ? record.type : null
    if (type === 'response_item') {
        const payload = asRecord(record.payload)
        if (payload?.type === 'function_call' && payload.name === 'change_title') {
            const argumentsText = typeof payload.arguments === 'string' ? payload.arguments : null
            if (!argumentsText) return null
            try {
                const parsedArguments = JSON.parse(argumentsText) as { title?: unknown }
                return typeof parsedArguments.title === 'string' && parsedArguments.title.trim()
                    ? parsedArguments.title.trim()
                    : null
            } catch {
                return null
            }
        }
    }

    if (type === 'event_msg') {
        const payload = asRecord(record.payload)
        if (payload?.type === 'mcp_tool_call_end') {
            const invocation = asRecord(payload.invocation)
            const argumentsRecord = asRecord(invocation?.arguments)
            if (invocation?.tool === 'change_title' && typeof argumentsRecord?.title === 'string' && argumentsRecord.title.trim()) {
                return argumentsRecord.title.trim()
            }
        }
    }

    return null
}

function getLatestCodexChangedTitle(lines: string[]): string | null {
    // 中文注释：Codex 会在 transcript 中记录 change_title 调用；这里从后往前取最后一次成功设置的标题，作为弹窗主标题显示。
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        try {
            const parsed = JSON.parse(lines[index])
            const record = asRecord(parsed)
            if (!record) continue
            const title = extractCodexChangedTitle(record)
            if (title) {
                return title
            }
        } catch {
            continue
        }
    }
    return null
}

function getLatestCodexUserMessage(lines: string[]): string | null {
    // 中文注释：弹窗副标题展示最近一次真实用户提问，不再显示路径，便于用户按会话内容而不是目录来识别。
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        try {
            const parsed = JSON.parse(lines[index])
            const record = asRecord(parsed)
            if (!record || record.type !== 'response_item') continue
            const payload = asRecord(record.payload)
            if (payload?.type !== 'message' || payload.role !== 'user') continue
            const text = getCodexUserMessageDisplayText(payload.content)
            if (text) {
                return truncateText(text, 140)
            }
        } catch {
            continue
        }
    }
    return null
}

/** Keep a native Runner's attachment path out of Hub-side list metadata. */
function getCodexUserMessageDisplayText(content: unknown): string | null {
    const text = normalizeCodexUserMessageContent(content)
    if (!text) return null
    return parseNativeCodexAttachmentPrompt(text)?.text ?? text
}

function getCodexSessionTitle(
    cwd: string | null | undefined,
    sessionId: string,
    changedTitle: string | null,
    firstUserMessage: string | null
): string {
    if (changedTitle) {
        return truncateText(changedTitle, 80)
    }

    if (firstUserMessage) {
        return truncateText(firstUserMessage, 80)
    }

    if (cwd) {
        const parts = cwd.split(/[\\/]+/).filter(Boolean)
        if (parts.length > 0) {
            return parts[parts.length - 1]
        }
    }

    return sessionId.slice(0, 8)
}

function isSubagentSource(value: unknown): boolean {
    const record = asRecord(value)
    return record ? Object.prototype.hasOwnProperty.call(record, 'subagent') : false
}

function parseCodexLocalSession(
    filePath: string,
    knownModifiedAt?: number,
    knownSize?: number
): CodexLocalSessionSummary | null {
    if (knownSize !== undefined && knownSize > CODEX_SESSION_SUMMARY_FULL_READ_MAX_BYTES) {
        return readLocalCodexSessionSummary(filePath, knownModifiedAt, knownSize)
    }

    let content: string
    try {
        content = readFileSync(filePath, 'utf-8')
    } catch {
        return null
    }

    const allLines = content.split(/\r?\n/).filter(Boolean)
    const headLines = allLines.slice(0, 200)
    let sessionId: string | null = null
    let cwd: string | null = null
    let originator: string | null = null
    let cliVersion: string | null = null
    let firstUserMessage: string | null = null

    for (const line of headLines) {
        let parsed: unknown
        try {
            parsed = JSON.parse(line)
        } catch {
            continue
        }

        const record = asRecord(parsed)
        const type = typeof record?.type === 'string' ? record.type : null
        if (type === 'session_meta') {
            const payload = asRecord(record?.payload)
            if (payload) {
                if (isSubagentSource(payload.source)) {
                    return null
                }
                if (!sessionId && typeof payload.id === 'string') {
                    sessionId = payload.id
                }
                if (!cwd && typeof payload.cwd === 'string') {
                    cwd = payload.cwd
                }
                if (!originator && typeof payload.originator === 'string') {
                    originator = payload.originator
                }
                if (!cliVersion && typeof payload.cli_version === 'string') {
                    cliVersion = payload.cli_version
                }
            }
        }

        if (!firstUserMessage && type === 'response_item') {
            const payload = asRecord(record?.payload)
            if (payload?.type === 'message' && payload.role === 'user') {
                const text = getCodexUserMessageDisplayText(payload.content)
                if (text) {
                    firstUserMessage = text
                }
            }
        }
    }

    const changedTitle = getLatestCodexChangedTitle(allLines)
    const lastUserMessage = getLatestCodexUserMessage(allLines)
    const config = getLatestCodexSessionConfig(allLines)

    sessionId = sessionId ?? inferSessionIdFromFileName(filePath)
    if (!sessionId) return null

    const modifiedAt = knownModifiedAt ?? (() => {
        try {
            return statSync(filePath).mtimeMs
        } catch {
            // Fall back to current time if stat fails during a concurrent file change.
            return Date.now()
        }
    })()

    return {
        id: sessionId,
        title: getCodexSessionTitle(cwd, sessionId, changedTitle, firstUserMessage),
        lastUserMessage,
        cwd,
        file: filePath,
        modifiedAt,
        originator,
        cliVersion,
        model: config.model,
        modelReasoningEffort: config.modelReasoningEffort,
        runState: getCodexTranscriptRunState(content),
        waitingForUserInput: getCodexTranscriptUserInputState(allLines).waiting
    }
}

function listCodexTranscriptFilesByRecency(): CodexTranscriptFileCandidate[] {
    const files: CodexTranscriptFileCandidate[] = []
    for (const root of getCodexSessionRoots()) {
        collectJsonlFiles(root, files)
    }
    return files.sort((left, right) => right.modifiedAt - left.modifiedAt)
}

function listLocalCodexSessions(
    limit = DEFAULT_CODEX_SESSION_SCAN_LIMIT,
    options: { excludeHapiInitiated?: boolean } = {}
): CodexLocalSessionSummary[] {
    const sessions: CodexLocalSessionSummary[] = []
    const seenSessionIds = new Set<string>()
    // Stat every file cheaply, then only read enough newest rollouts to fill
    // the requested page instead of every transcript.
    for (const candidate of listCodexTranscriptFilesByRecency()) {
        const session = parseCodexLocalSession(candidate.file, candidate.modifiedAt, candidate.size)
        if (!session) continue
        if (seenSessionIds.has(session.id)) continue
        if (options.excludeHapiInitiated && isHapiInitiatedCodexSession(session)) continue
        seenSessionIds.add(session.id)
        sessions.push(session)
        if (sessions.length >= limit) break
    }
    return sessions
}

function findLocalCodexSession(sessionId: string): CodexLocalSessionSummary | null {
    for (const candidate of listCodexTranscriptFilesByRecency()) {
        const inferredId = inferSessionIdFromFileName(candidate.file)
        if (inferredId && inferredId !== sessionId) continue
        const session = parseCodexLocalSession(candidate.file, candidate.modifiedAt, candidate.size)
        if (session?.id === sessionId) return session
    }
    return null
}

function createCodexTranscriptContextMessages(
    sessionId: string,
    messages: CodexImportedMessageContent[],
    startIndex = 0,
    fallbackCreatedAt = Date.now()
): CodexLocalSessionContextMessage[] {
    return messages.map((content, index) => ({
        // The imported transcript does not retain SHAPI store row IDs. Stable
        // local IDs keep React/thread reconciliation intact across pages.
        id: `codex-local:${sessionId}:${startIndex + index}`,
        createdAt: content.createdAt ?? fallbackCreatedAt,
        position: startIndex + index,
        content
    }))
}

function createRunnerCodexSessionContextResponse(
    data: RunnerCodexLocalSessionData,
    revision: number,
    version?: CodexLocalSessionSnapshotVersion
): CodexLocalSessionContextResponse & { revision: number; version?: CodexLocalSessionSnapshotVersion } {
    const { session, importedMessages, subagents } = data
    return {
        success: true,
        tokenUsage: data.tokenUsage ?? null,
        modelProvider: data.modelProvider ?? null,
        session: createRunnerCodexSessionDisplaySummary(session),
        messages: createCodexTranscriptContextMessages(session.id, importedMessages, data.startIndex, session.modifiedAt),
        subagents,
        page: data.page,
        revision,
        ...(version === undefined ? {} : { version })
    }
}

function createRunnerCodexSessionDisplaySummary(
    session: Pick<
        CodexLocalSessionSummary,
        'id' | 'title' | 'cwd' | 'modifiedAt' | 'model' | 'modelReasoningEffort' | 'controlledByCodexSsh' | 'cliVersion' | 'liveOperation'
    >
): CodexLocalSessionContextResponse['session'] {
    return {
        id: session.id,
        title: session.title,
        cwd: session.cwd,
        modifiedAt: session.modifiedAt,
        model: session.model,
        modelReasoningEffort: session.modelReasoningEffort,
        cliVersion: session.cliVersion,
        liveOperation: session.liveOperation,
        controlledByCodexSsh: session.controlledByCodexSsh ?? false
    }
}

function paginateCodexTranscriptMessages(
    messages: CodexImportedMessageContent[],
    limit: number,
    before?: number
): { messages: CodexImportedMessageContent[]; startIndex: number; page: CodexLocalSessionContextResponse['page'] } {
    const endIndex = Math.min(Math.max(0, before ?? messages.length), messages.length)
    const startIndex = Math.max(0, endIndex - limit)
    return {
        messages: messages.slice(startIndex, endIndex),
        startIndex,
        page: {
            limit,
            nextBefore: startIndex > 0 ? startIndex : null,
            hasMore: startIndex > 0
        }
    }
}

function getCodexTranscriptContextPage(
    summary: CodexLocalSessionSummary,
    limit: number,
    before?: number
): { messages: CodexLocalSessionContextMessage[]; page: CodexLocalSessionContextResponse['page'] } {
    const transcript = parseCodexTranscriptImportData(summary)
    const transcriptPage = paginateCodexTranscriptMessages(transcript?.messages ?? [], limit, before)
    return {
        messages: createCodexTranscriptContextMessages(summary.id, transcriptPage.messages, transcriptPage.startIndex, summary.modifiedAt),
        page: transcriptPage.page
    }
}

function parseCodexSessionLimit(value: string | undefined): number | null {
    if (value === undefined) return null
    const parsed = Number(value)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) return null
    return parsed
}

function parseExcludeHapiInitiated(value: string | undefined): boolean | null {
    if (value === undefined || value === 'false') return false
    if (value === 'true') return true
    return null
}

function parseForceRefresh(value: string | undefined): boolean | null {
    if (value === undefined || value === 'false') return false
    if (value === 'true') return true
    return null
}

function parseCodexContextPageLimit(value: string | undefined): number | null {
    if (value === undefined) return DEFAULT_RECENT_CODEX_CONTEXT_PAGE_LIMIT
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : null
}

function parseCodexContextBefore(value: string | undefined): number | null | undefined {
    if (value === undefined) return undefined
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

function parseKnownCodexSnapshotVersion(
    runnerEpochValue: string | undefined,
    revisionValue: string | undefined
): CodexLocalSessionSnapshotVersion | null | undefined {
    const runnerEpoch = runnerEpochValue?.trim()
    // A revision without a runner epoch is from the previous protocol. It is
    // deliberately treated as an unconditional read, never as a match.
    if (!runnerEpoch) return undefined
    if (runnerEpoch.length > 200 || revisionValue === undefined) return null
    const revision = Number(revisionValue)
    return Number.isSafeInteger(revision) && revision >= 1
        ? { runnerEpoch, revision }
        : null
}

function parseCodexRunnerMachineId(value: string | undefined): string | null {
    const machineId = value?.trim()
    return machineId ? machineId : null
}

function parseForkCodexLocalSessionRequest(value: unknown): { machineId: string } | null {
    if (value === null || value === undefined) return null
    const record = asRecord(value)
    if (!record) return null
    const machineId = record.machineId
    if (typeof machineId !== 'string' || !machineId.trim()) return null
    return { machineId: machineId.trim() }
}

function parseSendCodexLocalSessionMessageRequest(value: unknown): {
    machineId: string
    message: string
    memoryTicket?: string
    displayMessage?: string
    clientMessageId?: string
    forceRecovery?: boolean
    attachmentIds?: string[]
    expectedTurnId?: string
} | null {
    const record = asRecord(value)
    if (!record) return null
    const machineId = typeof record.machineId === 'string' ? record.machineId.trim() : ''
    const attachmentIds = record.attachmentIds === undefined
        ? []
        : Array.isArray(record.attachmentIds)
            ? record.attachmentIds.map((value) => typeof value === 'string' ? value.trim() : '')
            : null
    if (
        !machineId
        || attachmentIds === null
        || attachmentIds.length > 10
        || attachmentIds.some((attachmentId) => !/^[a-f0-9]{32}$/.test(attachmentId))
        || new Set(attachmentIds).size !== attachmentIds.length
    ) return null
    const suppliedMessage = typeof record.message === 'string' ? record.message.trim() : ''
    const message = suppliedMessage || (attachmentIds.length > 0 ? 'Please review the attached file.' : '')
    if (!message) return null
    const displayMessage = typeof record.displayMessage === 'string' ? record.displayMessage.trim() : ''
    const clientMessageId = typeof record.clientMessageId === 'string' ? record.clientMessageId.trim() : ''
    if (record.forceRecovery !== undefined && typeof record.forceRecovery !== 'boolean') return null
    const turn = CodexLocalSessionActiveTurnIdSchema.optional().safeParse(record.expectedTurnId)
    if (!turn.success || (turn.data !== undefined && (
        !NativeCodexSteerMessageIdSchema.safeParse(clientMessageId).success || attachmentIds.length > 0
        || record.forceRecovery === true || message.startsWith('/') || parseCodexAsyncReply(message) !== null
    ))) return null
    return {
        machineId,
        ...(turn.data === undefined ? {} : { expectedTurnId: turn.data }),
        memoryTicket: z.uuid().safeParse(record.memoryTicket).data,
        message,
        ...(displayMessage ? { displayMessage } : {}),
        ...(clientMessageId ? { clientMessageId } : {}),
        ...(record.forceRecovery === true ? { forceRecovery: true } : {}),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {})
    }
}

type FormFileLike = {
    name?: string
    type?: string
    size?: number
    arrayBuffer: () => Promise<ArrayBuffer>
}

function isFormFileLike(value: unknown): value is FormFileLike {
    return value !== null
        && typeof value === 'object'
        && typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function'
}

function parseDiscardCodexLocalSessionMessageRequest(value: unknown): {
    machineId: string
    clientMessageId: string
} | null {
    const record = asRecord(value)
    if (!record) return null
    const machineId = typeof record.machineId === 'string' ? record.machineId.trim() : ''
    const clientMessageId = typeof record.clientMessageId === 'string' ? record.clientMessageId.trim() : ''
    if (!machineId || !clientMessageId) return null
    return { machineId, clientMessageId }
}

function parseArchiveCodexLocalSessionRequest(value: unknown): { machineId: string } | null {
    const record = asRecord(value)
    if (!record) return null
    const machineId = typeof record.machineId === 'string' ? record.machineId.trim() : ''
    return machineId ? { machineId } : null
}

function getOnlineCodexRunner(engine: SyncEngine, namespace: string, machineId: string): Machine | null {
    return engine.getOnlineMachinesByNamespace(namespace).find((machine) => machine.id === machineId) ?? null
}

function normalizeComparablePath(pathValue: string, options?: { caseInsensitive?: boolean }): string {
    let normalized = pathValue.trim().replace(/\\/g, '/').replace(/\/+/g, '/')
    if (normalized.length > 1) {
        normalized = normalized.replace(/\/+$/, '')
    }
    return options?.caseInsensitive ? normalized.toLowerCase() : normalized
}

function shouldCompareCaseInsensitive(...pathValues: string[]): boolean {
    return pathValues.some((pathValue) => /^[a-z]:[\\/]/i.test(pathValue) || pathValue.includes('\\'))
}

function isPathInsideWorkspaceRoot(pathValue: string, rootValue: string): boolean {
    if (!pathValue.trim() || !rootValue.trim()) {
        return false
    }

    const caseInsensitive = shouldCompareCaseInsensitive(pathValue, rootValue)
    const path = normalizeComparablePath(pathValue, { caseInsensitive })
    const root = normalizeComparablePath(rootValue, { caseInsensitive })
    if (!path || !root) {
        return false
    }
    if (path === root) {
        return true
    }
    if (root === '/') {
        return path.startsWith('/')
    }
    return path.startsWith(`${root}/`)
}

function machineOwnsCodexCwd(machine: Machine, cwd: string): boolean {
    const workspaceRoots = machine.metadata?.workspaceRoots ?? []
    // 未配置 workspace roots 的 runner 保持项目既有的“任意目录可 spawn”语义；
    // 此时它能运行 fork，只是在多个未限定 runner 同时在线时仍由调用方要求
    // 显式选择，避免错误地挑中另一台机器。
    if (workspaceRoots.length === 0) {
        return true
    }
    return workspaceRoots.some((workspaceRoot) => isPathInsideWorkspaceRoot(cwd, workspaceRoot))
}

function machineCanUseLocalCodexSession(machine: Machine): boolean {
    // The selected runner supplied the transcript itself. workspaceRoots only
    // scopes discovery and the file browser; an explicit native Codex session
    // may legitimately use a worktree under CODEX_HOME.
    return typeof machine.metadata?.codexHome === 'string'
}

function resolveDirectCodexLocalSessionTarget(options: {
    engine: SyncEngine | null
    namespace: string
    machineId: string
}): DirectCodexLocalSessionTarget {
    const engine = options.engine
    if (!engine) {
        return { type: 'error', status: 503, message: 'SHAPI hub is not connected' }
    }
    const machine = getOnlineCodexRunner(engine, options.namespace, options.machineId)
    if (!machine) {
        return { type: 'error', status: 409, message: 'Selected runner is not online' }
    }
    if (!machineCanUseLocalCodexSession(machine)) {
        return {
            type: 'error',
            status: 409,
            message: 'Selected runner does not advertise a Codex transcript home'
        }
    }
    return { type: 'success', machine }
}

function findHapiManagedCodexSession(
    engine: SyncEngine,
    namespace: string,
    machineId: string,
    codexSessionId: string
) {
    return engine.getSessionsByNamespace(namespace)
        .filter((session) => (
            session.metadata?.flavor === 'codex'
            && session.metadata.machineId === machineId
            && session.metadata.controlOwner !== 'external'
            && (
                session.id === codexSessionId
                || session.metadata.codexSessionId === codexSessionId
            )
        ))
        .sort((left, right) => (
            Number(right.active) - Number(left.active)
            || right.updatedAt - left.updatedAt
            || left.id.localeCompare(right.id)
        ))[0]
}

function findActiveHapiManagedCodexSession(
    engine: SyncEngine,
    namespace: string,
    machineId: string,
    codexSessionId: string
) {
    const session = findHapiManagedCodexSession(engine, namespace, machineId, codexSessionId)
    return session?.active ? session : undefined
}

function hasReleasedHapiManagedCodexSession(
    engine: SyncEngine,
    namespace: string,
    machineId: string,
    codexSessionId: string
): boolean {
    return engine.getSessionsByNamespace(namespace).some((session) => (
        session.metadata?.flavor === 'codex'
        && session.metadata.machineId === machineId
        && session.metadata.controlOwner === 'external'
        && (
            session.id === codexSessionId
            || session.metadata.codexSessionId === codexSessionId
        )
    ))
}

function resolveRecoveredManagedSession(
    engine: SyncEngine,
    namespace: string,
    machineId: string,
    codexSessionId: string,
    managedSessionId: string | undefined
) {
    if (!managedSessionId) return null
    const session = engine.getSession(managedSessionId)
    if (!session || session.namespace !== namespace || !session.active) return null
    if (session.metadata?.flavor !== 'codex' || session.metadata?.machineId !== machineId) return null
    if (session.id !== codexSessionId && session.metadata?.codexSessionId !== codexSessionId) return null
    return session
}

function resolveImportMachineId(
    cwd: string | null | undefined,
    namespace: string,
    engine: SyncEngine | null
): string | undefined {
    if (!cwd || !engine) {
        return undefined
    }

    const matches = engine.getOnlineMachinesByNamespace(namespace)
        .filter((machine) => machineOwnsCodexCwd(machine, cwd))
    const machineIds = Array.from(new Set(matches.map((machine) => machine.id)))
    return machineIds.length === 1 ? machineIds[0] : undefined
}

function buildImportedSessionMetadata(
    data: CodexTranscriptImportData,
    existingMetadata?: Record<string, unknown> | null,
    resolvedMachineId?: string
): Record<string, unknown> {
    const now = Date.now()
    const path = data.cwd ?? (typeof existingMetadata?.path === 'string' ? existingMetadata.path : dirname(data.file))
    const host = typeof existingMetadata?.host === 'string' ? existingMetadata.host : getCodexTranscriptHost()
    const osValue = typeof existingMetadata?.os === 'string' ? existingMetadata.os : platform()
    const summaryText = data.lastUserMessage ?? data.title
    const machineId = typeof existingMetadata?.machineId === 'string'
        ? existingMetadata.machineId
        : resolvedMachineId

    return {
        ...(existingMetadata ?? {}),
        path,
        host,
        os: osValue,
        name: data.title,
        summary: summaryText
            ? {
                text: summaryText,
                updatedAt: now
            }
            : existingMetadata?.summary,
        flavor: 'codex',
        codexSessionId: data.id,
        ...(machineId ? { machineId } : {}),
        lifecycleState: typeof existingMetadata?.lifecycleState === 'string'
            ? existingMetadata.lifecycleState
            : 'imported',
        lifecycleStateSince: typeof existingMetadata?.lifecycleStateSince === 'number'
            ? existingMetadata.lifecycleStateSince
            : now
    }
}

function stableSerialize(value: unknown): string {
    if (value === null || value === undefined) {
        return String(value)
    }
    if (typeof value === 'string') {
        return JSON.stringify(value)
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return JSON.stringify(value)
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableSerialize(item)).join(',')}]`
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>
        const keys = Object.keys(record).sort()
        return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`
    }
    return JSON.stringify(value)
}

function normalizeComparableAgentData(value: unknown): unknown {
    const record = asRecord(value)
    if (!record) {
        return value
    }

    const normalized = { ...record }
    if ('id' in normalized) {
        delete normalized.id
    }
    return normalized
}

function normalizeComparableContent(content: unknown): string | null {
    const record = asRecord(content)
    if (!record) {
        return null
    }

    if (record.role === 'user') {
        const body = asRecord(record.content)
        if (body?.type !== 'text' || typeof body.text !== 'string') {
            return null
        }
        // Sessions imported before Codex scaffold normalization can still
        // contain the raw wrapper. Compare its visible request so a later
        // sync reuses the same SHAPI session instead of creating a fork.
        const text = normalizeCodexUserMessageText(body.text)
        if (!text) return null
        return stableSerialize({
            role: 'user',
            text
        })
    }

    if (record.role === 'agent') {
        const body = asRecord(record.content)
        if (!body || body.type !== AGENT_MESSAGE_PAYLOAD_TYPE) {
            return null
        }
        return stableSerialize({
            role: 'agent',
            data: normalizeComparableAgentData(body.data)
        })
    }

    return null
}

function getComparableStoredMessageKey(message: StoredMessage): string {
    // 中文注释：重复会话合并时优先按标准 user/agent 结构去重；遇到非标准消息再回退到稳定序列化，确保不会遗漏相同内容。
    return normalizeComparableContent(message.content) ?? stableSerialize(message.content)
}

function collectImportCandidates(
    store: Store,
    namespace: string,
    getSyncEngine?: () => SyncEngine | null
): ImportCandidate[] {
    const engineSessions = getSyncEngine?.()?.getSessionsByNamespace(namespace) ?? []
    if (engineSessions.length > 0) {
        return engineSessions.map((session) => ({
            sessionId: session.id,
            active: session.active,
            updatedAt: session.updatedAt,
            metadata: asRecord(session.metadata)
        }))
    }

    return store.sessions.getSessionsByNamespace(namespace).map((session) => ({
        sessionId: session.id,
        active: session.active,
        updatedAt: session.updatedAt,
        metadata: asRecord(session.metadata)
    }))
}

function selectImportTargetSession(
    store: Store,
    candidates: ImportCandidate[],
    codexSessionId: string,
    importedComparableMessages: string[]
): ImportTargetSelection {
    const relatedCandidates = candidates
        .filter((candidate) => candidate.metadata?.codexSessionId === codexSessionId)
        .sort((a, b) => b.updatedAt - a.updatedAt)

    if (relatedCandidates.some((candidate) => candidate.active)) {
        throw new Error('当前会话仍处于活跃状态，请等待会话结束后重试')
    }

    let bestSessionId: string | null = null
    let bestPrefixCount = -1

    for (const candidate of relatedCandidates) {
        const comparableMessages = store.messages.getAllMessages(candidate.sessionId)
            .map((message) => normalizeComparableContent(message.content))
            .filter((value): value is string => value !== null)

        if (comparableMessages.length > importedComparableMessages.length) {
            continue
        }

        let prefixMatches = true
        for (let index = 0; index < comparableMessages.length; index += 1) {
            if (comparableMessages[index] !== importedComparableMessages[index]) {
                prefixMatches = false
                break
            }
        }

        if (!prefixMatches) {
            continue
        }

        if (comparableMessages.length > bestPrefixCount) {
            bestPrefixCount = comparableMessages.length
            bestSessionId = candidate.sessionId
        }
    }

    return {
        sessionId: bestSessionId,
        comparablePrefixCount: Math.max(0, bestPrefixCount)
    }
}

function listDuplicateCodexSessionGroups(
    store: Store,
    namespace: string,
    codexSessionIds: string[],
    getSyncEngine?: () => SyncEngine | null
): DuplicateSessionGroupCandidate[] {
    const requestedSessionIds = new Set(codexSessionIds)
    if (requestedSessionIds.size === 0) {
        return []
    }

    const groups = new Map<string, ImportCandidate[]>()
    for (const candidate of collectImportCandidates(store, namespace, getSyncEngine)) {
        const codexSessionId = typeof candidate.metadata?.codexSessionId === 'string'
            ? candidate.metadata.codexSessionId
            : null
        if (!codexSessionId || !requestedSessionIds.has(codexSessionId)) {
            continue
        }

        const existing = groups.get(codexSessionId)
        if (existing) {
            existing.push(candidate)
        } else {
            groups.set(codexSessionId, [candidate])
        }
    }

    return Array.from(groups.entries())
        .map(([codexSessionId, sessions]) => ({
            codexSessionId,
            sessions: sessions.sort((a, b) => b.updatedAt - a.updatedAt)
        }))
        .filter((group) => group.sessions.length > 1)
}

async function mergeDuplicateCodexSessionGroups(options: {
    store: Store
    namespace: string
    codexSessionIds: string[]
    getSyncEngine?: () => SyncEngine | null
}): Promise<CodexMergeDuplicateSessionsResponse> {
    const groups = listDuplicateCodexSessionGroups(
        options.store,
        options.namespace,
        options.codexSessionIds,
        options.getSyncEngine
    )
    if (groups.length === 0) {
        return {
            success: true,
            merged: [],
            mergedCount: 0
        }
    }

    const merged: CodexDuplicateSessionGroup[] = []
    for (const group of groups) {
        const result = await mergeSingleDuplicateCodexSessionGroup({
            group,
            store: options.store,
            namespace: options.namespace,
            getSyncEngine: options.getSyncEngine
        })
        merged.push(result)
    }

    return {
        success: true,
        merged,
        mergedCount: merged.length
    }
}

async function mergeSingleDuplicateCodexSessionGroup(options: {
    group: DuplicateSessionGroupCandidate
    store: Store
    namespace: string
    getSyncEngine?: () => SyncEngine | null
}): Promise<CodexDuplicateSessionGroup> {
    const engine = options.getSyncEngine?.() ?? null
    const sessionStates = options.group.sessions
        .map((candidate) => ({
            ...candidate,
            storedMessages: options.store.messages.getAllMessages(candidate.sessionId),
        }))
        .map((candidate) => ({
            ...candidate,
            comparableKeys: candidate.storedMessages.map((message) => getComparableStoredMessageKey(message))
        }))
        .sort((a, b) => {
            if (b.comparableKeys.length !== a.comparableKeys.length) {
                return b.comparableKeys.length - a.comparableKeys.length
            }
            if (b.updatedAt !== a.updatedAt) {
                return b.updatedAt - a.updatedAt
            }
            return a.sessionId.localeCompare(b.sessionId)
        })

    if (sessionStates.some((candidate) => candidate.active)) {
        throw new Error('当前会话仍处于活跃状态，请等待会话结束后重试')
    }

    const canonical = sessionStates[0]
    if (!canonical) {
        throw new Error(`No duplicate SHAPI session found for Codex thread: ${options.group.codexSessionId}`)
    }

    const knownKeys = new Set(canonical.comparableKeys)
    const removedSessionIds: string[] = []
    const appendedMessages: StoredMessage[] = []
    let latestActivity = canonical.updatedAt

    for (const source of sessionStates.slice(1)) {
        latestActivity = Math.max(latestActivity, source.updatedAt)
        for (const message of source.storedMessages) {
            const comparableKey = getComparableStoredMessageKey(message)
            if (knownKeys.has(comparableKey)) {
                continue
            }

            const copied = options.store.messages.copyMessageToSession(canonical.sessionId, {
                content: message.content,
                createdAt: message.createdAt,
                localId: message.localId,
                invokedAt: message.invokedAt,
                scheduledAt: message.scheduledAt
            })
            knownKeys.add(comparableKey)
            appendedMessages.push(copied)
            latestActivity = Math.max(latestActivity, copied.invokedAt ?? copied.createdAt)
        }

        if (engine) {
            await engine.deleteSession(source.sessionId)
        } else {
            const deleted = options.store.sessions.deleteSession(source.sessionId, options.namespace)
            if (!deleted) {
                throw new Error(`Failed to delete duplicate SHAPI session: ${source.sessionId}`)
            }
        }
        removedSessionIds.push(source.sessionId)
    }

    if (appendedMessages.length > 0) {
        emitImportedMessageEvents(engine, canonical.sessionId, appendedMessages)
    }

    if (engine) {
        engine.recordSessionActivity(canonical.sessionId, latestActivity)
        // 中文注释：即使这次只是删除重复分身、没有新增消息，也主动刷新 canonical 会话，确保左侧列表立刻收敛到合并后的状态。
        engine.handleRealtimeEvent({
            type: 'session-updated',
            sessionId: canonical.sessionId
        })
    } else {
        options.store.sessions.touchSessionUpdatedAt(canonical.sessionId, latestActivity, options.namespace)
    }

    return {
        codexSessionId: options.group.codexSessionId,
        hapiSessionIds: sessionStates.map((candidate) => candidate.sessionId),
        canonicalSessionId: canonical.sessionId,
        removedSessionIds
    }
}

function emitImportedMessageEvents(
    engine: SyncEngine | null,
    sessionId: string,
    appendedMessages: StoredMessage[]
): void {
    if (!engine) {
        return
    }

    // 中文注释：只有追加到已有 SHAPI 会话时才逐条广播新增消息，确保当前打开的会话右侧消息区能立即刷新到最新 transcript。
    for (const message of appendedMessages) {
        engine.handleRealtimeEvent({
            type: 'message-received',
            sessionId,
            message: {
                id: message.id,
                seq: message.seq,
                localId: message.localId ?? null,
                content: message.content,
                createdAt: message.createdAt,
                invokedAt: message.invokedAt
            }
        })
    }
}

function getPathExts(): string[] {
    if (process.platform !== 'win32') {
        return ['']
    }
    const fromEnv = (process.env.PATHEXT ?? '')
        .split(';')
        .map(ext => ext.trim().toLowerCase())
        .filter(Boolean)
    return Array.from(new Set(['', '.exe', '.cmd', '.bat', '.ps1', ...fromEnv]))
}

function findOnPath(commandName: string): string | null {
    if (commandName.includes('\\') || commandName.includes('/')) {
        return existsSync(commandName) ? commandName : null
    }

    const pathDirs = (process.env.PATH ?? '')
        .split(process.platform === 'win32' ? ';' : ':')
        .map(part => part.trim())
        .filter(Boolean)
    const extensions = getPathExts()

    for (const dir of pathDirs) {
        for (const ext of extensions) {
            const candidate = join(dir, commandName.endsWith(ext) ? commandName : `${commandName}${ext}`)
            if (existsSync(candidate)) {
                return candidate
            }
        }
    }

    return null
}

function getCodexLauncherCandidates(): string[] {
    return [
        process.env.HAPI_CODEX_COMMAND?.trim() ?? '',
        findOnPath('codex') ?? '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'codex.exe') : ''
    ].filter(Boolean)
}

function isCodexLauncherAvailable(): boolean {
    return getCodexLauncherCandidates().some(candidate => {
        try {
            return existsSync(candidate)
        } catch {
            return false
        }
    })
}

function isCodexDesktopPath(pathValue: string): boolean {
    return /\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\(?:Codex|resources\\codex)\.exe$/i.test(pathValue)
}

function isCodexDesktopPackageInstalled(): boolean {
    if (process.platform !== 'win32') {
        return false
    }

    const command = [
        "$package = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue",
        "if ($package) { 'true' } else { 'false' }"
    ].join('\n')

    for (const shell of ['pwsh', 'powershell.exe']) {
        try {
            const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-Command', command], {
                encoding: 'utf-8',
                timeout: 5000,
                windowsHide: true
            })
            if (result.status === 0) {
                return result.stdout.trim().toLowerCase().includes('true')
            }
        } catch {
            // Try next shell.
        }
    }

    return false
}

function isCodexDesktopInstallAvailable(): boolean {
    if (process.platform !== 'win32') {
        return isCodexLauncherAvailable()
    }

    if (isCodexDesktopPackageInstalled()) {
        return true
    }

    return getCodexLauncherCandidates().some(candidate => {
        try {
            return isCodexDesktopPath(candidate) && existsSync(candidate)
        } catch {
            return false
        }
    })
}

function isCodexDesktopRunning(): boolean {
    if (process.platform !== 'win32') {
        return false
    }

    const command = [
        "$targets = @(Get-CimInstance Win32_Process | Where-Object {",
        "    ($_.Name -ieq 'Codex.exe' -or $_.Name -ieq 'codex.exe') -and",
        "    $_.ExecutablePath -match '\\\\WindowsApps\\\\OpenAI\\.Codex_'",
        '})',
        "if ($targets.Count -gt 0) { 'true' } else { 'false' }"
    ].join('\n')

    for (const shell of ['pwsh', 'powershell.exe']) {
        try {
            const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-Command', command], {
                encoding: 'utf-8',
                timeout: 5000,
                windowsHide: true
            })
            if (result.status === 0) {
                return result.stdout.trim().toLowerCase().includes('true')
            }
        } catch {
            // Try next shell.
        }
    }

    return false
}

function getCodexDesktopStatus(): CodexDesktopStatus {
    const running = isCodexDesktopRunning()
    return {
        running,
        clientAvailable: running || isCodexDesktopInstallAvailable()
    }
}

function getScriptTimeoutMs(): number {
    const configured = Number(process.env.HAPI_CODEX_SCRIPT_TIMEOUT_MS)
    if (Number.isFinite(configured) && configured > 0) {
        return configured
    }
    return DEFAULT_SCRIPT_TIMEOUT_MS
}

function createLaunchArgs(scriptPath: string, workspace: string, scriptArgs: string[]): string[] {
    return [
        '-NoLogo',
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        scriptPath,
        '-Workspace',
        workspace,
        ...scriptArgs
    ]
}

function appendScriptLog(workspace: string, kind: ScriptLogKind, message: string): void {
    try {
        const logDir = join(workspace, 'logs')
        mkdirSync(logDir, { recursive: true })
        const line = `[${new Date().toISOString()}] [${kind}] ${message}\n`
        appendFileSync(join(logDir, 'CodexDesktopScript.log'), line, 'utf-8')
    } catch {
        // Best-effort logging only; API response still carries the error.
    }
}

async function runPowerShellScript(scriptPath: string, workspace: string, scriptArgs: string[]): Promise<{ pid: number; command: string; output: string }> {
    const configuredPwsh = process.env.HAPI_PWSH_PATH?.trim()
    const candidates = Array.from(new Set([
        configuredPwsh || 'pwsh',
        'powershell.exe'
    ]))
    const args = createLaunchArgs(scriptPath, workspace, scriptArgs)
    let lastError: unknown = null

    for (const command of candidates) {
        try {
            return await new Promise((resolvePromise, rejectPromise) => {
                const output: string[] = []
                let settled = false
                let didSpawn = false
                let timeout: ReturnType<typeof setTimeout> | null = null
                const child = spawn(command, args, {
                    cwd: workspace,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true
                })

                const cleanup = () => {
                    if (timeout) {
                        clearTimeout(timeout)
                    }
                    child.off('spawn', onSpawn)
                    child.off('error', onError)
                    child.off('exit', onExit)
                }

                const settleResolve = (value: { pid: number; command: string; output: string }) => {
                    if (settled) return
                    settled = true
                    cleanup()
                    resolvePromise(value)
                }

                const settleReject = (error: Error) => {
                    if (settled) return
                    settled = true
                    cleanup()
                    rejectPromise(error)
                }

                const onSpawn = () => {
                    didSpawn = true
                }

                const onError = (error: Error) => {
                    if (!didSpawn) {
                        ;(error as Error & { shellLaunchFailed?: boolean }).shellLaunchFailed = true
                    }
                    settleReject(error)
                }

                const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
                    const combinedOutput = output.join('').trim()
                    if (code === 0) {
                        settleResolve({ pid: child.pid ?? 0, command, output: combinedOutput })
                        return
                    }
                    const detail = combinedOutput ? `\n${combinedOutput}` : ''
                    settleReject(new Error(`${command} exited with code ${code ?? 'null'}${signal ? ` signal ${signal}` : ''}.${detail}`))
                }

                timeout = setTimeout(() => {
                    child.kill()
                    settleReject(new Error(SCRIPT_TIMEOUT_ERROR))
                }, getScriptTimeoutMs())

                child.stdout?.on('data', (chunk) => output.push(String(chunk)))
                child.stderr?.on('data', (chunk) => output.push(String(chunk)))
                child.once('spawn', onSpawn)
                child.once('error', onError)
                child.once('exit', onExit)
            })
        } catch (error) {
            lastError = error
            if (!(error instanceof Error && (error as Error & { shellLaunchFailed?: boolean }).shellLaunchFailed)) {
                throw error instanceof Error ? error : new Error(String(error))
            }
        }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function launchRestartScript(): Promise<ScriptLaunchResponse> {
    const scriptPath = getRestartScriptPath()
    const workspace = getWorkspace(scriptPath)

    if (!existsSync(scriptPath)) {
        appendScriptLog(workspace, 'restart', `FAILED: Script not found: ${scriptPath}`)
        return {
            success: false,
            error: `Script not found: ${scriptPath}`,
            script: scriptPath,
            cwd: workspace
        }
    }

    if (!existsSync(workspace)) {
        appendScriptLog(workspace, 'restart', `FAILED: Workspace not found: ${workspace}`)
        return {
            success: false,
            error: `Workspace not found: ${workspace}`,
            script: scriptPath,
            cwd: workspace
        }
    }

    try {
        const launched = await runPowerShellScript(scriptPath, workspace, RESTART_SCRIPT_ARGS)
        const output = launched.output
        appendScriptLog(
            workspace,
            'restart',
            `SUCCESS: ${RESTART_SCRIPT_MESSAGE}; pid=${launched.pid}; command=${launched.command}; script=${scriptPath}${output ? `; output=${output}` : ''}`
        )
        return {
            success: true,
            message: RESTART_SCRIPT_MESSAGE,
            pid: launched.pid,
            command: launched.command,
            script: scriptPath,
            cwd: workspace,
            output
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        appendScriptLog(workspace, 'restart', `FAILED: ${message}; script=${scriptPath}`)
        return {
            success: false,
            error: message,
            script: scriptPath,
            cwd: workspace
        }
    }
}

function parseSyncSessionRequest(body: unknown): SyncSessionRequestParseResult {
    // 中文注释：导入弹窗现在直接提交 Codex thread ID；未传 body 时按“未选择会话”处理，避免再回退到旧的默认最新会话逻辑。
    if (body === null || typeof body !== 'object' || Array.isArray(body) || !('sessionIds' in body)) {
        return { sessionIds: [] }
    }

    const rawSessionIds = (body as { sessionIds?: unknown }).sessionIds
    if (!Array.isArray(rawSessionIds)) {
        return { sessionIds: [], error: 'Invalid sessionIds' }
    }

    const sessionIds: string[] = []
    for (const value of rawSessionIds) {
        if (typeof value !== 'string') {
            return { sessionIds: [], error: 'Invalid sessionIds' }
        }
        const trimmed = value.trim()
        if (trimmed) {
            sessionIds.push(trimmed)
        }
    }

    // 中文注释：前端允许多选，这里按 Codex thread 去重，避免重复导入同一条本地 transcript。
    return { sessionIds: Array.from(new Set(sessionIds)) }
}

function combineSyncOutputs(results: ScriptLaunchResponse[]): string | undefined {
    const output = results
        .map((result, index) => {
            // 中文注释：direct import 不再依赖隐藏脚本；这里把每个会话的导入摘要拼成一段文本，便于前端或日志统一查看。
            const detail = result.success ? (result.output ?? '') : (result.output ?? result.error)
            return detail ? `[${index + 1}] ${detail}` : ''
        })
        .filter(Boolean)
        .join('\n\n')
        .trim()
    return output || undefined
}

function getDirectImportRouteContext(): { workspace: string } {
    return {
        workspace: getDirectImportWorkspace()
    }
}

function createImportErrorResponse(
    codexSessionIds: string[],
    error: string,
    syncedCount = 0
): ScriptLaunchResponse {
    const { workspace } = getDirectImportRouteContext()
    appendScriptLog(workspace, 'sync', `FAILED: ${error}; sessionIds=${codexSessionIds.join(',') || '(none)'}`)
    return {
        success: false,
        error,
        cwd: workspace,
        sessionIds: codexSessionIds,
        syncedCount
    }
}

function createImportSuccessResponse(
    codexSessionIds: string[],
    results: ScriptLaunchResponse[]
): ScriptLaunchResponse {
    const { workspace } = getDirectImportRouteContext()
    appendScriptLog(
        workspace,
        'sync',
        `SUCCESS: imported ${results.length} Codex session(s); sessionIds=${codexSessionIds.join(',')}`
    )
    return {
        success: true,
        message: `Imported ${results.length} Codex session(s) into SHAPI`,
        pid: 0,
        command: DIRECT_IMPORT_COMMAND,
        cwd: workspace,
        output: combineSyncOutputs(results),
        sessionIds: codexSessionIds,
        syncedCount: results.length
    }
}

function importSingleCodexSession(options: {
    codexSessionId: string
    localSessionsById: Map<string, CodexLocalSessionSummary>
    store: Store
    namespace: string
    getSyncEngine?: () => SyncEngine | null
}): ScriptLaunchResponse {
    const summary = options.localSessionsById.get(options.codexSessionId)
    if (!summary) {
        return {
            ...createImportErrorResponse([options.codexSessionId], `Transcript not found for Codex session: ${options.codexSessionId}`),
            output: `未找到对应的本地 transcript：${options.codexSessionId}`
        }
    }

    const transcript = parseCodexTranscriptImportData(summary)
    if (!transcript) {
        return {
            ...createImportErrorResponse([options.codexSessionId], `Failed to parse Codex transcript: ${summary.file}`),
            output: `解析 transcript 失败：${summary.file}`
        }
    }

    if (transcript.messages.length === 0) {
        return {
            ...createImportErrorResponse([options.codexSessionId], `No importable conversation content found in transcript: ${summary.file}`),
            output: `transcript 中没有可导入的会话内容：${summary.file}`
        }
    }

    const importedComparableMessages = transcript.messages
        .map((message) => normalizeComparableContent(message))
        .filter((value): value is string => value !== null)

    try {
        const candidates = collectImportCandidates(options.store, options.namespace, options.getSyncEngine)
        const target = selectImportTargetSession(
            options.store,
            candidates,
            options.codexSessionId,
            importedComparableMessages
        )
        const engine = options.getSyncEngine?.() ?? null
        const existingStored = target.sessionId ? options.store.sessions.getSessionByNamespace(target.sessionId, options.namespace) : null
        const metadata = buildImportedSessionMetadata(
            transcript,
            asRecord(existingStored?.metadata),
            resolveImportMachineId(transcript.cwd, options.namespace, engine)
        )

        let sessionId = existingStored?.id ?? null
        let created = false
        if (!sessionId) {
            // 中文注释：找不到可安全续写的历史会话时，直接新建一个 SHAPI 会话，避免把已分叉的数据硬写进旧会话。
            const createdSession = engine?.getOrCreateSession(
                randomUUID(),
                metadata,
                {},
                options.namespace
            ) ?? options.store.sessions.getOrCreateSession(randomUUID(), metadata, {}, options.namespace)
            sessionId = createdSession.id
            created = true
        } else if (existingStored) {
            const updatedMetadata = options.store.sessions.updateSessionMetadata(
                existingStored.id,
                metadata,
                existingStored.metadataVersion,
                options.namespace
            )
            if (updatedMetadata.result !== 'success') {
                throw new Error(`Failed to update metadata for SHAPI session: ${existingStored.id}`)
            }
            engine?.handleRealtimeEvent({ type: 'session-updated', sessionId: existingStored.id })
        }

        if (!sessionId) {
            throw new Error(`Failed to determine target SHAPI session for Codex thread: ${options.codexSessionId}`)
        }

        const comparablePrefixCount = sessionId ? target.comparablePrefixCount : 0
        const messagesToAppend = transcript.messages.slice(comparablePrefixCount)
        const appendedMessages = messagesToAppend.map((message) => options.store.messages.addMessage(sessionId!, message))

        // 中文注释：更新 SHAPI 会话的 updatedAt，并在已有会话追加时广播新增消息，让当前打开的聊天页立刻显示客户端新增内容。
        const latestMessageCreatedAt = appendedMessages[appendedMessages.length - 1]?.createdAt ?? Date.now()
        if (engine) {
            engine.recordSessionActivity(sessionId, latestMessageCreatedAt)
        } else {
            options.store.sessions.touchSessionUpdatedAt(sessionId, latestMessageCreatedAt, options.namespace)
        }
        if (!created) {
            emitImportedMessageEvents(engine, sessionId, appendedMessages)
        }

        const output = [
            `Codex thread: ${options.codexSessionId}`,
            `SHAPI session: ${sessionId}`,
            `Action: ${created ? 'created' : 'updated'}`,
            `Appended messages: ${appendedMessages.length}`
        ].join('\n')

        appendScriptLog(
            getDirectImportRouteContext().workspace,
            'sync',
            `SUCCESS: codexSessionId=${options.codexSessionId}; hapiSessionId=${sessionId}; created=${created}; appended=${appendedMessages.length}`
        )

        return {
            success: true,
            message: created ? 'Codex session imported into a new SHAPI session' : 'Codex session appended to existing SHAPI session',
            pid: 0,
            command: DIRECT_IMPORT_COMMAND,
            cwd: getDirectImportRouteContext().workspace,
            output,
            sessionIds: [options.codexSessionId],
            syncedCount: 1
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
            ...createImportErrorResponse([options.codexSessionId], message),
            output: `Codex thread: ${options.codexSessionId}\n${message}`
        }
    }
}

export async function importSelectedCodexSessions(options: {
    codexSessionIds: string[]
    store: Store
    namespace: string
    getSyncEngine?: () => SyncEngine | null
}): Promise<ScriptLaunchResponse> {
    const codexSessionIds = options.codexSessionIds
    if (codexSessionIds.length === 0) {
        return createImportErrorResponse(codexSessionIds, NO_SYNC_SESSION_SELECTED_ERROR)
    }

    const localSessionsById = new Map<string, CodexLocalSessionSummary>()
    for (const codexSessionId of new Set(codexSessionIds)) {
        const session = findLocalCodexSession(codexSessionId)
        if (session) localSessionsById.set(codexSessionId, session)
    }
    const results: ScriptLaunchResponse[] = []
    for (const codexSessionId of codexSessionIds) {
        const result = importSingleCodexSession({
            codexSessionId,
            localSessionsById,
            store: options.store,
            namespace: options.namespace,
            getSyncEngine: options.getSyncEngine
        })
        results.push(result)

        if (!result.success) {
            return {
                ...result,
                sessionIds: codexSessionIds,
                syncedCount: Math.max(0, results.length - 1),
                output: combineSyncOutputs(results) ?? result.output
            }
        }
    }

    return createImportSuccessResponse(codexSessionIds, results)
}

export function createCodexDesktopRoutes(options: {
    store: Store
    getSyncEngine: () => SyncEngine | null
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const managedSessionReopens = new Map<string, ReturnType<SyncEngine['reopenSession']>>()

    const reopenManagedSession = (
        engine: SyncEngine,
        namespace: string,
        sessionId: string
    ): ReturnType<SyncEngine['reopenSession']> => {
        const key = `${namespace}:${sessionId}`
        const existing = managedSessionReopens.get(key)
        if (existing) return existing

        const pending = engine.reopenSession(sessionId, namespace)
        managedSessionReopens.set(key, pending)
        const clear = () => {
            if (managedSessionReopens.get(key) === pending) managedSessionReopens.delete(key)
        }
        pending.then(clear, clear)
        return pending
    }

    app.get('/codex/status', (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
        }
        const codexStatus = getCodexDesktopStatus()
        return c.json({
            success: true,
            codexDesktopRunning: codexStatus.running,
            codexClientAvailable: codexStatus.clientAvailable
        } satisfies CodexDesktopStatusResponse)
    })

    app.get('/codex/sessions', async (c) => {
        const limit = parseCodexSessionLimit(c.req.query('limit'))
        if (c.req.query('limit') !== undefined && limit === null) {
            return c.json({ success: false, error: 'limit must be an integer between 1 and 100' }, 400)
        }
        const excludeHapiInitiated = parseExcludeHapiInitiated(c.req.query('excludeHapiInitiated'))
        if (excludeHapiInitiated === null) {
            return c.json({ success: false, error: 'excludeHapiInitiated must be true or false' }, 400)
        }
        const forceRefresh = parseForceRefresh(c.req.query('forceRefresh'))
        if (forceRefresh === null) {
            return c.json({ success: false, error: 'forceRefresh must be true or false' }, 400)
        }
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            if (c.get('namespace') !== 'default') {
                return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
            }
            return c.json({
                success: true,
                sessions: listLocalCodexSessions(limit ?? DEFAULT_CODEX_SESSION_SCAN_LIMIT, { excludeHapiInitiated })
            } satisfies CodexLocalSessionsResponse)
        }
        const engine = options.getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'SHAPI hub is not connected' }, 503)
        }
        if (!getOnlineCodexRunner(engine, c.get('namespace'), machineId)) {
            return c.json({
                success: false,
                error: 'Selected runner is not online',
                code: 'runner_offline'
            }, 409)
        }
        try {
            const listOptions = {
                ...(excludeHapiInitiated ? { excludeHapiInitiated: true } : {}),
                ...(forceRefresh ? { forceRefresh: true } : {})
            }
            const result = Object.keys(listOptions).length > 0
                ? await engine.listCodexLocalSessions(
                    machineId,
                    limit ?? DEFAULT_RECENT_CODEX_SESSION_LIMIT,
                    listOptions
                )
                : await engine.listCodexLocalSessions(machineId, limit ?? DEFAULT_RECENT_CODEX_SESSION_LIMIT)
            if (result.success !== true) {
                return c.json({ success: false, error: result.error || 'Failed to list Codex sessions on the selected runner' }, 502)
            }
            // The runner normally filters before applying its limit. Filter a
            // second time at the hub boundary so a rolling upgrade cannot leak
            // a SHAPI-created thread from an older runner implementation. Some
            // older SHAPI Codex launches used Codex's desktop originator, so
            // originator alone is not enough to keep a regular SHAPI session
            // out of this native-session list.
            const sessionsWithManagedTargets = result.sessions.map((session) => {
                const managedSession = findHapiManagedCodexSession(
                    engine,
                    c.get('namespace'),
                    machineId,
                    session.id
                )
                return { ...session, managedSessionId: managedSession?.id ?? null }
            })
            const sessions = excludeHapiInitiated
                ? sessionsWithManagedTargets.filter((session) => (
                    !isHapiInitiatedCodexSession(session)
                    && !session.managedSessionId
                ))
                : sessionsWithManagedTargets
            return c.json({ success: true, sessions } satisfies CodexLocalSessionsResponse)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to list Codex sessions on the selected runner'
            }, 502)
        }
    })

    app.get('/codex/sessions/:id/managed-session', (c) => {
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }
        const engine = options.getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'SHAPI hub is not connected' }, 503)
        }
        const managedSession = findHapiManagedCodexSession(
            engine,
            c.get('namespace'),
            machineId,
            c.req.param('id')
        )
        return c.json({ success: true, sessionId: managedSession?.id ?? null })
    })

    app.get('/codex/sessions/:id/context', async (c) => {
        c.header('Cache-Control', 'private, no-store')
        const limit = parseCodexContextPageLimit(c.req.query('limit'))
        if (limit === null) {
            return c.json({ success: false, error: 'limit must be an integer between 1 and 100' }, 400)
        }
        const before = parseCodexContextBefore(c.req.query('before'))
        if (before === null) {
            return c.json({ success: false, error: 'before must be a non-negative integer' }, 400)
        }
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            if (c.get('namespace') !== 'default') {
                return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
            }
            const summary = findLocalCodexSession(c.req.param('id'))
            if (!summary) {
                return c.json({ success: false, error: 'Codex session not found' }, 404)
            }
            const contextPage = getCodexTranscriptContextPage(summary, limit, before)
            return c.json({
                success: true,
                session: {
                    id: summary.id,
                    title: summary.title,
                    cwd: summary.cwd,
                    modifiedAt: summary.modifiedAt,
                    model: summary.model,
                    modelReasoningEffort: summary.modelReasoningEffort,
                    cliVersion: summary.cliVersion,
                    liveOperation: summary.liveOperation,
                    controlledByCodexSsh: false
                },
                messages: contextPage.messages,
                page: contextPage.page
            } satisfies CodexLocalSessionContextResponse)
        }
        const engine = options.getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'SHAPI hub is not connected' }, 503)
        }
        if (!getOnlineCodexRunner(engine, c.get('namespace'), machineId)) {
            return c.json({
                success: false,
                error: 'Selected runner is not online',
                code: 'runner_offline'
            }, 409)
        }
        try {
            const result = await engine.readCodexLocalSession(machineId, c.req.param('id'), {
                limit,
                ...(before === undefined ? {} : { before })
            })
            if (result.success !== true) {
                return c.json({ success: false, error: result.error || 'Codex session not found' }, 404)
            }
            const { session, importedMessages } = result.data
            return c.json({
                success: true,
                session: {
                    id: session.id,
                    title: session.title,
                    cwd: session.cwd,
                    modifiedAt: session.modifiedAt,
                    model: session.model,
                    modelReasoningEffort: session.modelReasoningEffort,
                    cliVersion: session.cliVersion,
                    liveOperation: session.liveOperation,
                    controlledByCodexSsh: session.controlledByCodexSsh ?? false
                },
                messages: createCodexTranscriptContextMessages(session.id, importedMessages, result.data.startIndex, session.modifiedAt),
                subagents: result.data.subagents,
                page: result.data.page
            } satisfies CodexLocalSessionContextResponse)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read Codex session on the selected runner'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/files', async (c) => {
        const { SessionFileBrowserRequestSchema } = await import('@hapi/protocol/apiTypes')
        const parsed = SessionFileBrowserRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ success: false, error: 'Invalid file browser request' }, 400)
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) return c.json({ success: false, error: 'machineId is required' }, 400)
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId })
        if (target.type === 'error') return c.json({ success: false, error: target.message }, target.status)
        try {
            const session = await engine!.readCodexLocalSession(target.machine.id, c.req.param('id'), { limit: 1 })
            if (!session.success) return c.json({ success: false, error: 'Codex session not found' }, 404)
            const cwd = session.data.session.cwd?.trim()
            if (!cwd) return c.json({ success: false, error: 'Codex session path is unavailable' }, 400)
            return c.json(await engine!.browseSessionFiles(target.machine.id, cwd, parsed.data))
        } catch {
            return c.json({ success: false, error: 'File browser unavailable' }, 502)
        }
    })

    app.get('/codex/sessions/:id/file', async (c) => {
        const filePath = c.req.query('path')?.trim()
        if (!filePath) {
            return c.json({ success: false, error: 'path is required' }, 400)
        }

        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        try {
            // Resolve cwd from the runner-owned native transcript instead of
            // accepting it from the browser. The runner then applies its
            // normal relative-path containment check before reading the file.
            const nativeSession = await engine!.readCodexLocalSession(target.machine.id, c.req.param('id'), { limit: 1 })
            if (nativeSession.success !== true) {
                return c.json({ success: false, error: nativeSession.error || 'Codex session not found' }, 404)
            }
            const cwd = typeof nativeSession.data.session.cwd === 'string'
                ? nativeSession.data.session.cwd.trim()
                : ''
            if (!cwd) {
                return c.json({ success: false, error: 'Codex session path is unavailable' })
            }

            const result = await engine!.readMachineFile(target.machine.id, cwd, filePath)
            return c.json(result)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read Codex session file'
            }, 502)
        }
    })

    app.get('/codex/sessions/:id/status', async (c) => {
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        try {
            const result = await engine!.getCodexLocalSessionStatus(target.machine.id, c.req.param('id'))
            if (result.success !== true) {
                return c.json(result, 404)
            }
            return c.json(result satisfies CodexLocalSessionStatusRpcResponse)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read native Codex session status'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/control', async (c) => {
        const body: unknown = await c.req.json().catch(() => null)
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return c.json({ success: false, code: 'invalid_request', error: 'Invalid control request' }, 400)
        }
        const { machineId: rawMachineId, ...rawAction } = body as Record<string, unknown>
        const machineId = typeof rawMachineId === 'string' ? parseCodexRunnerMachineId(rawMachineId) : null
        const action = NativeCodexSessionControlActionSchema.safeParse(rawAction)
        if (!machineId || !action.success) {
            return c.json({ success: false, code: 'invalid_request', error: 'A runner and valid control action are required' }, 400)
        }
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }
        if (findHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))) {
            return c.json({ success: false, code: 'not_native_session', error: 'Open the SHAPI-managed session to control it' }, 409)
        }
        try {
            const result = await engine!.controlCodexLocalSession(target.machine.id, c.req.param('id'), action.data)
            if (result.success) return c.json(result)
            const status = result.code === 'session_not_found' ? 404
                : result.code === 'invalid_request' ? 400
                    : result.code === 'unsupported' || result.code === 'configuration_unsupported' ? 501
                        : result.code === 'control_failed' || result.code === 'control_unconfirmed' ? 502 : 409
            return c.json(result, status)
        } catch {
            // A lost ACK cannot tell us whether a stop was accepted. Never retry automatically.
            return c.json({ success: false, code: 'control_unconfirmed', error: 'Could not confirm the control request. Refresh the session status before trying again.' }, 502)
        }
    })

    app.patch('/codex/sessions/:id', async (c) => {
        const body: unknown = await c.req.json().catch(() => null)
        const request = RenameNativeCodexSessionRequestSchema.safeParse(body)
        const record = asRecord(body)
        const machineId = typeof record?.machineId === 'string' ? parseCodexRunnerMachineId(record.machineId) : null
        if (!machineId || !request.success) {
            return c.json({ success: false, code: 'invalid_request', error: 'A runner and a name of 1–255 characters are required' }, 400)
        }
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }
        if (findHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))) {
            return c.json({ success: false, code: 'not_native_session', error: 'Rename this session from its SHAPI session page' }, 409)
        }
        try {
            const result = await engine!.renameCodexLocalSession(target.machine.id, c.req.param('id'), request.data.name)
            if (result.success) return c.json(result)
            const status = result.code === 'session_not_found' ? 404
                : result.code === 'invalid_request' ? 400
                    : result.code === 'not_native_session' ? 409
                        : result.code === 'rename_unsupported' ? 501 : 502
            return c.json(result, status)
        } catch {
            return c.json({ success: false, code: 'rename_failed', error: 'Could not confirm the new name. Refresh the session and try again.' }, 502)
        }
    })

    app.post('/codex/sessions/:id/archive', async (c) => {
        const request = parseArchiveCodexLocalSessionRequest(await c.req.json().catch(() => null))
        if (!request) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId: request.machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        // A stale native page must never archive a SHAPI-owned thread through
        // the native path. Its card uses /sessions/:id/archive instead.
        const managedSession = findHapiManagedCodexSession(
            engine!,
            c.get('namespace'),
            target.machine.id,
            c.req.param('id')
        )
        if (managedSession) {
            return c.json({
                success: false,
                code: 'not_native_session',
                error: 'This Codex session is managed by SHAPI. Archive it from the SHAPI session list.'
            } satisfies ArchiveCodexLocalSessionRpcResponse, 409)
        }

        try {
            const result = await engine!.archiveCodexLocalSession(target.machine.id, c.req.param('id'))
            if (result.success === true) {
                return c.json(result satisfies ArchiveCodexLocalSessionRpcResponse)
            }
            const status = result.code === 'session_not_found'
                ? 404
                : result.code === 'archive_unsupported'
                    ? 501
                    : result.code === 'archive_failed'
                        ? 502
                        : 409
            return c.json(result satisfies ArchiveCodexLocalSessionRpcResponse, status)
        } catch (error) {
            return c.json({
                success: false,
                code: 'archive_failed',
                error: error instanceof Error ? error.message : 'Failed to archive native Codex session'
            } satisfies ArchiveCodexLocalSessionRpcResponse, 502)
        }
    })

    app.get('/codex/sessions/:id/composer-capabilities', async (c) => {
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        try {
            const result = await engine!.getCodexLocalSessionComposerCapabilities(target.machine.id, c.req.param('id'))
            if (result.success !== true) {
                return c.json(result, 404)
            }
            return c.json({
                ...result,
                skills: mergeEnabledManagedSkills(result.skills, options.store, c.get('namespace'))
            } satisfies CodexLocalSessionComposerCapabilitiesRpcResponse)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read native Codex composer capabilities'
            }, 502)
        }
    })

    app.get('/codex/sessions/:id/skills/:name', async (c) => {
        const parsedName = SkillNameSchema.safeParse(c.req.param('name'))
        if (!parsedName.success) return c.json({ success: false, error: 'Invalid skill name' }, 400)

        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) return c.json({ success: false, error: 'machineId is required' }, 400)
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') return c.json({ success: false, error: target.message }, target.status)

        const managedContent = readEnabledManagedSkillMarkdown(options.store, c.get('namespace'), parsedName.data)
        if (managedContent !== null) return c.json({ success: true, content: managedContent })

        try {
            const nativeSession = await engine!.readCodexLocalSession(target.machine.id, c.req.param('id'), { limit: 1 })
            if (nativeSession.success !== true) {
                return c.json({ success: false, error: nativeSession.error || 'Codex session not found' }, 404)
            }
            const cwd = nativeSession.data.session.cwd?.trim()
            if (!cwd) return c.json({ success: false, error: 'Codex session path is unavailable' }, 400)
            const result = await engine!.readMachineSkill(target.machine.id, cwd, parsedName.data, 'codex')
            return c.json(result, result.success ? 200 : 404)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read native Codex skill'
            }, 502)
        }
    })

    app.get('/codex/sessions/:id/snapshot', async (c) => {
        // Conditional snapshots must never be served from an intermediary or
        // service worker: an old 200 body would look like a valid match.
        c.header('Cache-Control', 'no-store')
        const limit = parseCodexContextPageLimit(c.req.query('limit'))
        if (limit === null) {
            return c.json({ success: false, error: 'limit must be an integer between 1 and 100' }, 400)
        }
        const before = parseCodexContextBefore(c.req.query('before'))
        if (before === null) {
            return c.json({ success: false, error: 'before must be a non-negative integer' }, 400)
        }
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId'))
        if (!machineId) {
            return c.json({ success: false, error: 'machineId is required' }, 400)
        }
        const knownVersion = parseKnownCodexSnapshotVersion(
            c.req.query('knownRunnerEpoch'),
            c.req.query('knownRevision')
        )
        if (knownVersion === null) {
            return c.json({ success: false, error: 'knownRunnerEpoch requires a positive integer knownRevision' }, 400)
        }

        const engine = options.getSyncEngine()
        if (!engine) {
            return c.json({ success: false, error: 'SHAPI hub is not connected' }, 503)
        }
        if (!getOnlineCodexRunner(engine, c.get('namespace'), machineId)) {
            return c.json({
                success: false,
                error: 'Selected runner is not online',
                code: 'runner_offline'
            }, 409)
        }

        try {
            const snapshotOptions: CodexLocalSessionSnapshotReadOptions = {
                limit,
                ...(before === undefined ? {} : { before }),
                ...(knownVersion === undefined ? {} : { knownVersion })
            }
            const result = await engine.readCodexLocalSessionSnapshot(machineId, c.req.param('id'), snapshotOptions)
            if (result.success !== true) {
                return c.json({ success: false, error: result.error || 'Codex session not found' }, 404)
            }
            if (result.unchanged === true) {
                const response: CodexLocalSessionSnapshotUnchangedResponse = {
                    success: true,
                    unchanged: true,
                    version: result.version,
                    revision: result.revision,
                    ...(result.session ? {
                        session: createRunnerCodexSessionDisplaySummary(result.session)
                    } : {}),
                    status: result.status,
                    timing: result.timing
                }
                c.header('Server-Timing', `native-cache;desc=${result.timing.cache};dur=${result.timing.durationMs}`)
                return c.json(response)
            }
            const response: CodexLocalSessionSnapshotResponse = {
                ...createRunnerCodexSessionContextResponse(
                    result.snapshot.data,
                    result.snapshot.revision,
                    result.snapshot.version
                ),
                unchanged: false,
                status: result.snapshot.status,
                ...(result.snapshot.plan === undefined ? {} : { plan: result.snapshot.plan }),
                timing: result.snapshot.timing
            }
            c.header('Server-Timing', `native-cache;desc=${result.snapshot.timing.cache};dur=${result.snapshot.timing.durationMs}`)
            return c.json(response)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to read native Codex session snapshot'
            }, 502)
        }
    })

    app.get('/codex/sessions/:id/uploads/:attachmentId/blob', async (c) => {
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId') ?? '')
        const attachmentId = c.req.param('attachmentId')
        if (!machineId || !/^[a-f0-9]{32}$/.test(attachmentId)) {
            return c.json({ success: false, error: 'machineId and attachment id are required' }, 400)
        }
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId })
        if (target.type === 'error') return c.json({ success: false, error: target.message }, target.status)
        try {
            const result = await engine!.readNativeCodexAttachmentBytes(target.machine.id, c.req.param('id'), attachmentId)
            if (!result.success || !result.bytes) return c.json({ success: false, error: 'Attachment unavailable' }, 404)
            return c.body(Uint8Array.from(result.bytes), 200, {
                'Content-Type': result.mimeType || 'application/octet-stream',
                'Content-Length': String(result.bytes.length),
                'Content-Disposition': /^image\/(png|jpeg|gif|webp)$/.test(result.mimeType ?? '') ? 'inline' : 'attachment',
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff'
            })
        } catch {
            return c.json({ success: false, error: 'Could not read native attachment' }, 502)
        }
    })

    app.post('/codex/sessions/:id/uploads', async (c) => {
        const form = await c.req.formData().catch(() => null)
        const machineId = typeof form?.get('machineId') === 'string'
            ? parseCodexRunnerMachineId(form.get('machineId') as string)
            : null
        const file = form?.get('file')
        if (!machineId || !isFormFileLike(file)) {
            return c.json({ success: false, error: 'machineId and file are required' }, 400)
        }
        if (typeof file.size === 'number' && file.size > MAX_NATIVE_CODEX_ATTACHMENT_BYTES) {
            return c.json({ success: false, error: 'Native attachments must be at most 10 MiB' }, 413)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }
        if (findHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))) {
            return c.json({
                success: false,
                code: 'not_native_session',
                error: 'Open the SHAPI-managed session to attach files.'
            }, 409)
        }

        try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            if (bytes.byteLength > MAX_NATIVE_CODEX_ATTACHMENT_BYTES) {
                return c.json({ success: false, error: 'Native attachments must be at most 10 MiB' }, 413)
            }
            const filenameField = form?.get('filename')
            const mimeTypeField = form?.get('mimeType')
            const filename = typeof filenameField === 'string' && filenameField.trim()
                ? filenameField.trim()
                : file.name || 'attachment'
            const mimeType = typeof mimeTypeField === 'string' && mimeTypeField.trim()
                ? mimeTypeField.trim()
                : file.type || 'application/octet-stream'
            const result = await engine!.stageNativeCodexAttachment(target.machine.id, {
                attachmentId: randomUUID().replaceAll('-', ''),
                codexSessionId: c.req.param('id'),
                filename,
                mimeType,
                size: bytes.byteLength,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                bytes
            })
            if (result.success) return c.json(result, 201)
            return c.json(result, 422)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Could not stage native attachment'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/uploads/:attachmentId/delete', async (c) => {
        const body = asRecord(await c.req.json().catch(() => null))
        const machineId = typeof body?.machineId === 'string' ? parseCodexRunnerMachineId(body.machineId) : null
        const attachmentId = c.req.param('attachmentId').trim()
        if (!machineId || !/^[a-f0-9]{32}$/.test(attachmentId)) {
            return c.json({ success: false, error: 'machineId and attachment id are required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }
        if (findHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))) {
            return c.json({
                success: false,
                code: 'not_native_session',
                error: 'Open the SHAPI-managed session to manage its attachments.'
            }, 409)
        }
        try {
            const result = await engine!.deleteNativeCodexAttachment(target.machine.id, {
                attachmentId,
                codexSessionId: c.req.param('id')
            })
            return c.json(result, result.success ? 200 : 422)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Could not delete native attachment'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/recover-control', async (c) => {
        const request = parseRecoverCodexControlRequest(await c.req.json().catch(() => null))
        if (!request) return c.json({ success: false, error: 'machineId, recoveryRequestId, and expectedVersion are required' }, 400)
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId: request.machineId })
        if (target.type === 'error') return c.json({ success: false, error: target.message }, target.status)
        const existingManaged = findActiveHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))
        if (existingManaged) {
            return c.json({ success: true, status: 'ready', recoveryRequestId: request.recoveryRequestId, sessionId: existingManaged.id })
        }
        try {
            const result = await engine!.recoverCodexLocalSessionControl(target.machine.id, {
                sessionId: c.req.param('id'), recoveryRequestId: request.recoveryRequestId, expectedVersion: request.expectedVersion
            })
            if (!result.success) {
                const status = result.code === 'stale_snapshot' ? 412 : result.code === 'invalid_request' ? 400 : result.code === 'launch_failed' ? 502 : 409
                return c.json(result, status)
            }
            const managed = resolveRecoveredManagedSession(
                engine!,
                c.get('namespace'),
                target.machine.id,
                c.req.param('id'),
                result.sessionId
            )
            if (result.status === 'ready' && managed) return c.json({ ...result, sessionId: managed.id })
            return c.json(result, 202)
        } catch (error) {
            return c.json({ success: false, error: error instanceof Error ? error.message : 'Failed to recover native control' }, 502)
        }
    })

    app.get('/codex/sessions/:id/recover-control', async (c) => {
        const machineId = parseCodexRunnerMachineId(c.req.query('machineId') ?? '')
        if (!machineId) return c.json({ success: false, error: 'machineId is required' }, 400)
        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({ engine, namespace: c.get('namespace'), machineId })
        if (target.type === 'error') return c.json({ success: false, error: target.message }, target.status)
        try {
            const result = await engine!.getCodexLocalSessionRecovery(target.machine.id, c.req.param('id'))
            if (!result.success) return c.json(result, 404)
            const managed = resolveRecoveredManagedSession(
                engine!,
                c.get('namespace'),
                target.machine.id,
                c.req.param('id'),
                result.sessionId
            )
            if (result.status === 'ready' && managed) return c.json({ ...result, sessionId: managed.id })
            return c.json(result, result.status === 'ready' ? 202 : 200)
        } catch (error) {
            return c.json({ success: false, error: error instanceof Error ? error.message : 'Failed to read native control recovery' }, 502)
        }
    })

    app.post('/codex/sessions/:id/messages', async (c) => {
        const request = parseSendCodexLocalSessionMessageRequest(await c.req.json().catch(() => null))
        if (!request) {
            return c.json({ success: false, code: 'invalid_message', error: 'Invalid native Codex message' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId: request.machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        try {
            const memory = request.memoryTicket && request.clientMessageId && options.store.growth ? {
                owner: { namespace: c.get('namespace'), workspaceId: c.get('workspaceId'), userId: c.get('userId') },
                sessionId: c.req.param('id'), machineId: target.machine.id, ticket: request.memoryTicket
            } : undefined
            const managedSkillId = findManagedSkillInvocation(request.message, options.store, c.get('namespace'))
            if (managedSkillId) {
                if (!isManagedSkillEnabled(options.store, c.get('namespace'), managedSkillId)) {
                    return c.json({ success: false, error: `SHAPI skill ${managedSkillId} is disabled` }, 409)
                }
                await ensureManagedSkillCached(engine!, target.machine, managedSkillId, options.store, c.get('namespace'))
            } else {
                await warmIntegrationSkill(engine!, target.machine, request.message, options.store, c.get('namespace'))
            }
            // A SHAPI session from an older runner can have a Codex Desktop
            // originator and therefore appear in the native transcript list.
            // Its app-server is already connected to SHAPI; sending through
            // `codex queue` would acknowledge into an unrelated global Codex
            // queue instead of reaching that session. Route the stale native
            // page to its actual SHAPI session transport.
            const managedSession = findHapiManagedCodexSession(
                engine!,
                c.get('namespace'),
                target.machine.id,
                c.req.param('id')
            )
            if (managedSession) {
                if (request.attachmentIds?.length) {
                    return c.json({
                        success: false,
                        code: 'not_native_session',
                        error: 'Open the SHAPI-managed session to send attachments.'
                    } satisfies SendCodexLocalSessionMessageRpcResponse, 409)
                }
                let managedSessionId = managedSession.id
                // Handoff may race an explicit follow-up. Preserve it as a
                // queued managed message, but never reopen a process for it.
                if (!managedSession.active && request.expectedTurnId === undefined) {
                    const reopened = await reopenManagedSession(engine!, c.get('namespace'), managedSession.id)
                    if (reopened.type !== 'success') {
                        return c.json({
                            success: false,
                            code: 'launch_failed',
                            error: reopened.message
                        } satisfies SendCodexLocalSessionMessageRpcResponse, 502)
                    }
                    managedSessionId = reopened.sessionId
                }
                // A native page may still be open after handoff. Use the same
                // id as a managed question card so both tabs share one receipt.
                const reply = parseCodexAsyncReply(request.message)
                const localId = reply && request.clientMessageId === asyncQuestionReplyId('native-answer', reply.callId)
                    ? asyncQuestionReplyId('codex-answer', reply.callId) : request.clientMessageId
                await engine!.sendMessage(managedSessionId, {
                    ...(memory ? { memory } : {}),
                    text: request.message,
                    ...(localId ? { localId } : {}),
                    sentFrom: 'webapp'
                })
                return c.json({
                    success: true,
                    status: request.expectedTurnId === undefined ? 'processing' : 'queued',
                    managedSessionId
                } satisfies SendCodexLocalSessionMessageRpcResponse, 202)
            }

            // A locally handed-off SHAPI thread remains identifiable by its
            // transcript originator. Authorize this exact external-owned row
            // instead of making the Runner mistake it for an active SHAPI owner.
            const allowHapiInitiated = hasReleasedHapiManagedCodexSession(
                engine!,
                c.get('namespace'),
                target.machine.id,
                c.req.param('id')
            )

            // Install the pending receipt before dispatch: a fast turn/start ACK can precede HTTP 202.
            if (memory && request.clientMessageId) options.store.growth.native(memory, request.clientMessageId, request.message)
            const result = request.expectedTurnId !== undefined
                ? await engine!.sendCodexLocalSessionMessage(
                    target.machine.id, c.req.param('id'), request.message, request.displayMessage,
                    request.clientMessageId, undefined, undefined, undefined, undefined,
                    allowHapiInitiated, request.expectedTurnId
                )
                : allowHapiInitiated
                ? await engine!.sendCodexLocalSessionMessage(
                    target.machine.id,
                    c.req.param('id'),
                    request.message,
                    request.displayMessage,
                    request.clientMessageId,
                    request.forceRecovery,
                    undefined,
                    undefined,
                    request.attachmentIds,
                    true
                )
                : request.displayMessage === undefined && request.clientMessageId === undefined && request.forceRecovery === undefined && request.attachmentIds === undefined
                ? await engine!.sendCodexLocalSessionMessage(
                    target.machine.id,
                    c.req.param('id'),
                    request.message
                )
                : await engine!.sendCodexLocalSessionMessage(
                    target.machine.id,
                    c.req.param('id'),
                    request.message,
                    request.displayMessage,
                    request.clientMessageId,
                    request.forceRecovery,
                    undefined,
                    undefined,
                    request.attachmentIds
                )
            if (result.success === true) {
                return c.json(result satisfies SendCodexLocalSessionMessageRpcResponse, 202)
            }
            const status = result.code === 'invalid_message' || result.code === 'invalid_client_message_id'
                ? 400
                : result.code === 'session_not_found'
                    ? 404
                    : result.code === 'launch_failed'
                        ? 502
                        : result.code === 'queue_full'
                            ? 429
                            : 409
            return c.json(result satisfies SendCodexLocalSessionMessageRpcResponse, status)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to send message to native Codex session'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/messages/discard', async (c) => {
        const request = parseDiscardCodexLocalSessionMessageRequest(await c.req.json().catch(() => null))
        if (!request) {
            return c.json({ success: false, error: 'machineId and clientMessageId are required' }, 400)
        }

        const engine = options.getSyncEngine()
        const target = resolveDirectCodexLocalSessionTarget({
            engine,
            namespace: c.get('namespace'),
            machineId: request.machineId
        })
        if (target.type === 'error') {
            return c.json({ success: false, error: target.message }, target.status)
        }

        if (findHapiManagedCodexSession(engine!, c.get('namespace'), target.machine.id, c.req.param('id'))) {
            return c.json({
                success: false,
                code: 'not_native_session',
                error: 'Open the SHAPI-managed session to manage its queued messages.'
            } satisfies DiscardCodexLocalSessionMessageRpcResponse, 409)
        }

        try {
            const result = await engine!.discardCodexLocalSessionMessage(
                target.machine.id,
                c.req.param('id'),
                request.clientMessageId
            )
            if (result.success === true) {
                const channel = nativeChannel(c.get('namespace'), target.machine.id, c.req.param('id'))
                options.store.growth.costs.injections.discard(channel, [request.clientMessageId])
                return c.json(result satisfies DiscardCodexLocalSessionMessageRpcResponse, 202)
            }
            const status = result.code === 'invalid_client_message_id'
                ? 400
                : result.code === 'session_not_found'
                    ? 404
                    : result.code === 'launch_failed'
                        ? 502
                        : 409
            return c.json(result satisfies DiscardCodexLocalSessionMessageRpcResponse, status)
        } catch (error) {
            return c.json({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to discard native Codex message'
            }, 502)
        }
    })

    app.post('/codex/sessions/:id/fork', async (c) => {
        const engine = options.getSyncEngine()
        if (!engine) {
            return c.json({ type: 'error', code: 'hub_unavailable', message: 'SHAPI hub is not connected' } satisfies ForkCodexLocalSessionResponse, 503)
        }

        const request = parseForkCodexLocalSessionRequest(await c.req.json().catch(() => null))
        if (!request) {
            return c.json({ type: 'error', code: 'invalid_fork_request', message: 'Invalid fork request' } satisfies ForkCodexLocalSessionResponse, 400)
        }

        const namespace = c.get('namespace')
        const machine = getOnlineCodexRunner(engine, namespace, request.machineId)
        if (!machine) {
            return c.json({
                type: 'error',
                code: 'runner_offline',
                message: 'Selected runner is not online'
            } satisfies ForkCodexLocalSessionResponse, 409)
        }
        if (findHapiManagedCodexSession(engine, namespace, machine.id, c.req.param('id'))) {
            return c.json({
                type: 'error',
                code: 'not_native_session',
                message: 'Open the SHAPI-managed session before forking this thread.'
            } satisfies ForkCodexLocalSessionResponse, 409)
        }

        let localSession
        try {
            localSession = await engine.readCodexLocalSession(machine.id, c.req.param('id'))
        } catch (error) {
            return c.json({
                type: 'error',
                code: 'session_read_failed',
                message: error instanceof Error ? error.message : 'Failed to read Codex session on the selected runner'
            } satisfies ForkCodexLocalSessionResponse, 502)
        }
        if (localSession.success !== true) {
            return c.json({ type: 'error', code: 'session_not_found', message: localSession.error || 'Codex session not found' } satisfies ForkCodexLocalSessionResponse, 404)
        }

        const summary = localSession.data.session
        const cwd = summary.cwd?.trim()
        if (!cwd) {
            return c.json({ type: 'error', code: 'workspace_missing', message: 'The Codex session does not have a workspace path' } satisfies ForkCodexLocalSessionResponse, 409)
        }
        if (!machineCanUseLocalCodexSession(machine)) {
            return c.json({
                type: 'error',
                code: 'codex_home_unavailable',
                message: 'Selected runner does not advertise a Codex transcript home'
            } satisfies ForkCodexLocalSessionResponse, 409)
        }

        const spawn = await engine.spawnSession(
            machine.id,
            cwd,
            'codex',
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            summary.id
        )
        if (spawn.type !== 'success') {
            return c.json({ type: 'error', code: 'fork_spawn_failed', message: spawn.message } satisfies ForkCodexLocalSessionResponse, 502)
        }

        const forkedSession = engine.getSessionByNamespace(spawn.sessionId, namespace)
        if (forkedSession?.metadata) {
            const metadata = {
                ...forkedSession.metadata,
                name: `${summary.title} (fork)`,
                codexFork: {
                    sourceCodexSessionId: summary.id,
                    createdAt: Date.now(),
                    mode: 'native_fork' as const
                }
            }
            const updated = options.store.sessions.updateSessionMetadata(
                spawn.sessionId,
                metadata,
                forkedSession.metadataVersion,
                namespace
            )
            if (updated.result === 'success') {
                engine.handleRealtimeEvent({ type: 'session-updated', sessionId: spawn.sessionId })
            }
        }

        if (localSession.data.importedMessages.length) {
            for (const message of localSession.data.importedMessages) {
                options.store.messages.addMessage(spawn.sessionId, message)
            }
            engine.recordSessionActivity(spawn.sessionId, Date.now())
        }

        return c.json({
            type: 'success',
            sessionId: spawn.sessionId,
            session: engine.getSessionByNamespace(spawn.sessionId, namespace)
        } satisfies ForkCodexLocalSessionResponse)
    })

    app.post('/codex/sync-session', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
        }
        const codexStatus = getCodexDesktopStatus()
        const body = await c.req.json().catch(() => null)
        const parsed = parseSyncSessionRequest(body)
        if (parsed.error) {
            const { workspace } = getDirectImportRouteContext()
            appendScriptLog(workspace, 'sync', `FAILED: ${parsed.error}`)
            return c.json({
                success: false,
                error: parsed.error,
                cwd: workspace,
                codexDesktopRunning: codexStatus.running,
                codexClientAvailable: codexStatus.clientAvailable
            })
        }

        // 中文注释：这里直接读取本地 transcript 写入 SHAPI store，不再启动隐藏 codex resume 进程，避免漏导入客户端新增内容。
        const result = await importSelectedCodexSessions({
            codexSessionIds: parsed.sessionIds,
            store: options.store,
            namespace: c.get('namespace'),
            getSyncEngine: options.getSyncEngine
        })
        return c.json({
            ...result,
            codexDesktopRunning: codexStatus.running,
            codexClientAvailable: codexStatus.clientAvailable
        })
    })

    app.post('/codex/duplicate-sessions', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
        }
        const body = await c.req.json().catch(() => null)
        const parsed = parseSyncSessionRequest(body)
        if (parsed.error) {
            return c.json({
                success: false,
                error: parsed.error
            } satisfies CodexDuplicateSessionsResponse)
        }

        if (parsed.sessionIds.length === 0) {
            return c.json({
                success: false,
                error: NO_SYNC_SESSION_SELECTED_ERROR
            } satisfies CodexDuplicateSessionsResponse)
        }

        // 中文注释：这里只检查本次导入弹窗里勾选过的 codexSessionId；未选中的会话即使也有重复，也不参与本轮提示。
        const duplicates = listDuplicateCodexSessionGroups(
            options.store,
            c.get('namespace'),
            parsed.sessionIds,
            options.getSyncEngine
        ).map((group) => ({
            codexSessionId: group.codexSessionId,
            hapiSessionIds: group.sessions.map((session) => session.sessionId)
        }))

        return c.json({
            success: true,
            duplicates
        } satisfies CodexDuplicateSessionsResponse)
    })

    app.post('/codex/merge-duplicate-sessions', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
        }
        const body = await c.req.json().catch(() => null)
        const parsed = parseSyncSessionRequest(body)
        if (parsed.error) {
            return c.json({
                success: false,
                error: parsed.error
            } satisfies CodexMergeDuplicateSessionsResponse)
        }

        if (parsed.sessionIds.length === 0) {
            return c.json({
                success: false,
                error: NO_SYNC_SESSION_SELECTED_ERROR
            } satisfies CodexMergeDuplicateSessionsResponse)
        }

        const { workspace } = getDirectImportRouteContext()
        try {
            // 中文注释：真正执行合并时仍然只按这次选中的 codexSessionId 收口，防止顺手把别的会话历史也改掉。
            const result = await mergeDuplicateCodexSessionGroups({
                store: options.store,
                namespace: c.get('namespace'),
                codexSessionIds: parsed.sessionIds,
                getSyncEngine: options.getSyncEngine
            })
            appendScriptLog(
                workspace,
                'sync',
                `SUCCESS: merged duplicate SHAPI sessions for selected codexSessionIds=${parsed.sessionIds.join(',')}`
            )
            return c.json(result satisfies CodexMergeDuplicateSessionsResponse)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            appendScriptLog(
                workspace,
                'sync',
                `FAILED: duplicate-session merge error=${message}; selectedCodexSessionIds=${parsed.sessionIds.join(',')}`
            )
            return c.json({
                success: false,
                error: message
            } satisfies CodexMergeDuplicateSessionsResponse)
        }
    })

    app.post('/codex/restart-desktop', async (c) => {
        if (c.get('namespace') !== 'default') {
            return c.json({ success: false, error: CODEX_TRANSCRIPT_IMPORT_NAMESPACE_ERROR }, 403)
        }
        const codexStatus = getCodexDesktopStatus()
        if (!codexStatus.clientAvailable) {
            const scriptPath = getRestartScriptPath()
            const workspace = getWorkspace(scriptPath)
            const error = CODEX_DESKTOP_NOT_FOUND_ERROR
            appendScriptLog(workspace, 'restart', `FAILED: ${error}; script=${scriptPath}`)
            return c.json({
                success: false,
                error,
                script: scriptPath,
                cwd: workspace,
                codexDesktopRunning: codexStatus.running,
                codexClientAvailable: codexStatus.clientAvailable
            })
        }

        const result = await launchRestartScript()
        return c.json({
            ...result,
            codexDesktopRunning: codexStatus.running,
            codexClientAvailable: codexStatus.clientAvailable
        })
    })

    return app
}
