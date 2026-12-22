import { posix, win32 } from 'node:path'
import { isObject } from '@hapi/protocol'
import {
    isAutomationHeartbeatMessageContent,
    isMalformedAutomationHeartbeatMessageContent,
    unwrapRoleWrappedRecordEnvelope
} from '@hapi/protocol/messages'
import type { SyncEvent, WorkConflict, WorkDay } from '@hapi/protocol/schemas'
import type { SSEManager } from '../sse/sseManager'
import type { Store } from '../store'
import { WORK_FILE_LIMIT, type WorkMessage } from '../store/workMetrics'
import type { SyncEngine } from '../sync/syncEngine'

const HOUR = 60 * 60_000
const CONFLICT_MS = 3 * 60_000
const MAX_PATCHES = 512
const MAX_CONFLICTS = 128
type DaySession = WorkDay['sessions'][number]
type Sample = WorkDay['samples'][number]

function absolutePath(cwd: string, path: string, os: string | null): string | null {
    if (!path || path.length > 4096 || path.includes('\0')) return null
    const windowsRoot = /^(?:[a-z]:[\\/]|\\\\)/i
    const isWindows = os === 'win32' || windowsRoot.test(cwd)
    if (isWindows) {
        if (/^[a-z]:(?:[^\\/]|$)/i.test(path) || !windowsRoot.test(cwd) && !windowsRoot.test(path)) return null
        return win32.resolve(cwd, path).replace(/^[a-z]:/, drive => drive.toUpperCase())
    }
    if (posix.isAbsolute(path)) return posix.normalize(path)
    if (posix.isAbsolute(cwd)) return posix.resolve(cwd, path)
    return null
}

function requestText(row: WorkMessage): string | null {
    return typeof row.text === 'string'
        && !isAutomationHeartbeatMessageContent(row.text) && !isMalformedAutomationHeartbeatMessageContent(row.text)
        ? row.text.trim() || null
        : null
}

function isHubRequest(row: WorkMessage): boolean {
    return row.role === 'user' && Boolean(row.localId)
        && (row.source === 'webapp' || row.source === 'telegram-bot')
}

function visibleReply(row: WorkMessage): string | null {
    if (
        (row.kind === 'message' || row.kind === 'message-snapshot')
        && typeof row.stream === 'string' && row.stream
        && typeof row.text === 'string' && !/^Codex usage updated\b/.test(row.text)
    ) return row.text.trim() || null
    return null
}

type Turn = { sample: Sample; request: string | null; reply: string | null; turnId: string | null; inferred: boolean; suppressExcerpt: boolean }

function collectDaySession(
    day: WorkDay,
    session: DaySession,
    rows: WorkMessage[],
    mode: 'local' | 'remote' | 'unknown',
    priorAckMissing: boolean,
    os: string | null
): void {
    const consumed = new Map<number, number>()
    for (const row of rows) {
        if (isHubRequest(row) && row.invokedAt !== null) consumed.set(row.at, (consumed.get(row.at) ?? 0) + 1)
    }

    let running = false
    let blocked: 'context' | 'overlap' | null = priorAckMissing ? 'context' : null
    let turn: Turn | null = null
    const seenTerminals = new Set<string>()
    const patches = new Map<string, string[]>()
    const edited = new Set<string>()

    function finish(outcome?: 'completed' | 'failed' | 'aborted', at?: number) {
        if (turn && (!turn.inferred || outcome)) {
            const { sample, request, reply } = turn
            if (outcome && at !== undefined && at >= day.from) {
                if (outcome === 'completed') session.completed++
                if (outcome === 'failed') session.failed++
            }
            if (sample.at >= day.from) {
                if (turn.inferred) session.requests++
                sample.totalMs = at === undefined ? null : at - sample.at
                if (outcome) sample.outcome = outcome
                day.samples.push(sample)
                // Use the task's authoritative, scoped record for contractual deliveries.
                // Do not let chat excerpts bypass owner review or project binding.
                session.lastRequest = turn.suppressExcerpt ? null : request
                session.lastReply = turn.suppressExcerpt ? null : reply
            }
        }
        turn = null
        running = false
    }

    const processedBatches = new Set<number>()
    for (const row of rows) {
        const inDay = row.at >= day.from
        if (row.role === 'user' && row.invokedAt !== null) {
            if (!isHubRequest(row)) {
                // A native/CLI user message invalidates any pending Hub attribution.
                turn = null
                running = true
                continue
            }
            if (processedBatches.has(row.at)) continue
            processedBatches.add(row.at)
            if (mode === 'local') continue
            const eligible = consumed.get(row.at) === 1 && row.scheduledAt === null && row.at >= row.createdAt
            const text = requestText(row)
            // startedBy is not a historical mode after the lookback cutoff.
            // A plain, acknowledged Hub prompt plus an explicit remote
            // terminal can restore attribution; local slash handlers also ack.
            const inferred = mode === 'unknown'
            if (inDay && eligible && !inferred) session.requests++
            if (running) {
                turn = null
                blocked = 'overlap'
            } else if (!blocked && eligible && (!inferred || (text && !text.startsWith('/')))) {
                turn = {
                    sample: {
                        sessionId: session.sessionId, at: row.at, queueMs: row.at - row.createdAt, firstReplyMs: null, totalMs: null,
                        ...(typeof row.configuredModel === 'string' && row.configuredModel.trim() ? {
                            configuredModel: row.configuredModel.trim(),
                            reasoningEffort: typeof row.reasoningEffort === 'string' ? row.reasoningEffort : null,
                            serviceTier: typeof row.serviceTier === 'string' ? row.serviceTier : null
                        } : {})
                    },
                    request: text,
                    reply: null,
                    turnId: null,
                    inferred,
                    suppressExcerpt: row.acceptanceContract === 1
                }
            }
            running = true
            continue
        }
        if (row.role !== 'agent') continue
        if (row.envelope === 'event') {
            if (row.kind === 'switch' && (row.mode === 'local' || row.mode === 'remote')) {
                turn = null
                running = false
                blocked = null
                patches.clear()
                mode = row.mode
            } else if (row.kind === 'ready') {
                // Readiness can resynchronize the sequence, but is not an outcome.
                finish()
                blocked = null
                if (mode === 'unknown') mode = 'remote'
            }
            continue
        }
        if (row.envelope !== 'codex' || mode === 'local') continue

        if (row.callId && row.kind === 'tool-call' && row.paths) {
            const paths: unknown = JSON.parse(row.paths)
            if (Array.isArray(paths)) {
                if (paths.length > WORK_FILE_LIMIT && inDay) day.truncated = true
                const normalized = paths.slice(0, WORK_FILE_LIMIT).flat()
                    .flatMap((path: unknown) => typeof path === 'string' ? absolutePath(session.path, path, os) ?? [] : [])
                patches.set(row.callId, normalized)
            }
        } else if (row.callId && row.kind === 'tool-call-result') {
            const paths = patches.get(row.callId)
            patches.delete(row.callId)
            if (paths && inDay && row.success === 1) {
                for (const path of paths) {
                    if (edited.size < WORK_FILE_LIMIT) edited.add(path)
                    else if (!edited.has(path)) day.truncated = true
                }
            }
        }

        if (row.kind === 'turn-outcome'
            && (row.outcome === 'completed' || row.outcome === 'failed' || row.outcome === 'aborted')) {
            if (mode === 'unknown') mode = 'remote'
            if (row.turnId && seenTerminals.has(row.turnId)) continue
            if (row.turnId) seenTerminals.add(row.turnId)
            if (turn?.turnId && row.turnId && turn.turnId !== row.turnId) {
                turn = null
                blocked = 'overlap'
                continue
            }
            finish(row.outcome, row.at)
            if (blocked === 'context') blocked = null
            continue
        }

        const reply = visibleReply(row)
        if (reply && !turn && mode === 'unknown') running = true
        if (turn && reply) {
            if (turn.turnId && row.turnId && turn.turnId !== row.turnId) {
                turn = null
                blocked = 'overlap'
                continue
            }
            turn.turnId ??= row.turnId
            turn.sample.firstReplyMs ??= row.at - turn.sample.at
            turn.reply = reply
        }
    }
    finish()
    session.files = [...edited].sort()
}

type Patch = { namespace: string; machineId: string; sessionId: string; paths: Set<string>; at: number }

export class WorkMetrics {
    private unsubscribe: (() => void) | null = null
    private cleanup: ReturnType<typeof setInterval> | null = null
    private readonly patches = new Map<string, Patch>()

    constructor(
        private readonly store: Pick<Store, 'workMetrics'>,
        private readonly engine: Pick<SyncEngine, 'subscribe' | 'getSessionByNamespace'>,
        private readonly sse: Pick<SSEManager, 'sendToast'>
    ) {}

    start(): void {
        if (this.unsubscribe) return
        this.unsubscribe = this.engine.subscribe(event => this.onEvent(event))
        this.cleanup = setInterval(() => this.expire(Date.now()), CONFLICT_MS)
        this.cleanup.unref()
    }

    stop(): void {
        this.unsubscribe?.()
        this.unsubscribe = null
        if (this.cleanup) clearInterval(this.cleanup)
        this.cleanup = null
        this.patches.clear()
    }

    day(namespace: string, from: number, to: number, onPrompt?: (session: string, text: string, seq: number, at: number, messageId?: string) => void,
        onUsage?: (session: string, rows: WorkMessage[]) => void): WorkDay {
        if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to - from < 23 * HOUR || to - from > 25 * HOUR) {
            throw new RangeError('Expected one local day (23–25 hours)')
        }
        const { activity, truncated } = this.store.workMetrics.readDay(namespace, from, to, !!onPrompt)
        const day: WorkDay = { from, to, truncated, sessions: [], samples: [] }
        for (const { session, rows, contextMissing, priorAckMissing } of activity) {
            onUsage?.(session.id, rows)
            if (onPrompt) {
                for (const row of rows) {
                    if (!isHubRequest(row) || row.acceptanceContract === 1 ||
                        !row.invokedAt || row.at < from || row.at >= to || row.scheduledAt !== null) continue
                    const text = requestText(row)
                    if (text) onPrompt(session.id, text, row.seq, row.at, row.messageId)
                }
            }
            const value: DaySession = {
                sessionId: session.id,
                title: session.title?.trim() || session.path.split(/[\\/]/).filter(Boolean).at(-1) || session.id,
                path: session.path,
                machineId: typeof session.machineId === 'string' ? session.machineId : null,
                requests: 0, completed: 0, failed: 0, files: [], lastRequest: null, lastReply: null
            }
            const mode = contextMissing ? 'unknown' : session.startedBy === 'terminal' ? 'local' : 'remote'
            collectDaySession(day, value, rows, mode, priorAckMissing, session.os)
            if (value.requests || value.completed || value.failed || value.files.length) day.sessions.push(value)
        }
        day.samples.sort((a, b) => a.at - b.at)
        return day
    }

    conflicts(namespace: string): WorkConflict[] {
        this.expire(Date.now())
        const paths = new Map<string, { path: string; machineId: string; at: number; sessions: Set<string> }>()
        for (const patch of this.patches.values()) {
            if (patch.namespace !== namespace) continue
            for (const path of patch.paths) {
                const key = JSON.stringify([patch.machineId, path])
                const existing = paths.get(key)
                if (existing) {
                    existing.sessions.add(patch.sessionId)
                    existing.at = Math.max(existing.at, patch.at)
                } else {
                    paths.set(key, { path, machineId: patch.machineId, at: patch.at, sessions: new Set([patch.sessionId]) })
                }
            }
        }
        return [...paths.values()]
            .filter(path => path.sessions.size > 1)
            .sort((a, b) => b.at - a.at)
            .slice(0, MAX_CONFLICTS)
            .map(({ sessions, ...conflict }) => ({ ...conflict, sessionIds: [...sessions].sort() }))
    }

    private expire(now: number): void {
        for (const [key, patch] of this.patches) {
            if (now - patch.at >= CONFLICT_MS) this.patches.delete(key)
        }
    }

    private onEvent(event: SyncEvent): void {
        if (!event.namespace || !('sessionId' in event) || !event.sessionId) return
        if (event.type === 'session-removed') {
            for (const [key, patch] of this.patches) {
                if (patch.namespace === event.namespace && patch.sessionId === event.sessionId) this.patches.delete(key)
            }
            return
        }
        if (event.type !== 'message-received') return
        const message = unwrapRoleWrappedRecordEnvelope(event.message.content)
        if (message?.role !== 'agent' || !isObject(message.content) || message.content.type !== 'codex') return
        const wrapped = message.content.data
        if (!isObject(wrapped)) return
        const data = wrapped.type === 'agent-run-trace' ? wrapped.message : wrapped
        if (!isObject(data) || typeof data.callId !== 'string' || !data.callId || data.callId.length > 256) return
        const key = JSON.stringify([event.namespace, event.sessionId, wrapped.agentId ?? null, data.callId])
        const now = Date.now()
        this.expire(now)
        if (data.type === 'tool-call-result') {
            if (data.is_error === true || (isObject(data.output) && data.output.success === false)) this.patches.delete(key)
            return
        }
        if (data.type !== 'tool-call' || data.name !== 'CodexPatch' || this.patches.has(key)) return
        if (!isObject(data.input) || !isObject(data.input.changes) || Array.isArray(data.input.changes)) return
        if (now - event.message.createdAt >= CONFLICT_MS || event.message.createdAt > now) return

        const session = this.engine.getSessionByNamespace(event.sessionId, event.namespace)
        const metadata = session?.metadata
        const machineId = metadata?.machineId?.trim()
        if (!session || !machineId || metadata?.flavor !== 'codex' || metadata.controlOwner === 'external'
            || metadata.lifecycleState === 'imported' || session.agentState?.controlledByUser) return
        const paths = new Set(Object.entries(data.input.changes).flatMap(([path, change]) => {
            const kind = isObject(change) ? change.kind : null
            const moved = isObject(kind) ? kind.move_path ?? kind.movePath : null
            return [path, moved].flatMap(value => typeof value === 'string' ? absolutePath(metadata.path, value, metadata.os ?? null) ?? [] : [])
        }))
        if (!paths.size) return
        const overlapping = new Set<string>()
        for (const patch of this.patches.values()) {
            if (patch.namespace === event.namespace && patch.machineId === machineId && patch.sessionId !== event.sessionId) {
                for (const path of paths) {
                    if (patch.paths.has(path)) overlapping.add(path)
                }
            }
        }
        this.patches.set(key, { namespace: event.namespace, machineId, sessionId: event.sessionId, paths, at: event.message.createdAt })
        if (this.patches.size > MAX_PATCHES) {
            const oldest = this.patches.keys().next().value
            if (oldest !== undefined) this.patches.delete(oldest)
        }
        if (overlapping.size) {
            const firstPath = overlapping.values().next().value ?? ''
            const file = firstPath.split(/[\\/]/).at(-1)?.replace(/[\x00-\x1F\x7F]/g, ' ').slice(0, 96) ?? ''
            void this.sse.sendToast(event.namespace, {
                type: 'toast',
                data: {
                    title: '文件可能冲突 / Possible conflict',
                    body: overlapping.size === 1
                        ? file
                        : `${overlapping.size} 个文件 / ${overlapping.size} files`,
                    sessionId: session.id,
                    url: `/sessions/${encodeURIComponent(session.id)}`,
                    kind: 'warning'
                }
            }).catch(() => undefined)
        }
    }
}
