import type { ApiClient } from '@/api/client'
import { isObject } from '@hapi/protocol'
import type { BotDeliveryReceipt, CodexTurnConfig } from '@hapi/protocol/schemas'
import type { DecryptedMessage, MessageStatus, MessagesResponse } from '@/types/api'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { deferUntilUserInteractionSettles } from '@/lib/interaction-priority'
import { backfillBotDeliveries, isOptimisticMessage, isQueuedForInvocation, isUserMessage, mergeMessages, withBotDelivery } from '@/lib/messages'

export type MessageWindowState = {
    sessionId: string
    messages: DecryptedMessage[]
    pending: DecryptedMessage[]
    pendingCount: number
    hasMore: boolean
    hasNewer: boolean
    oldestSeq: number | null
    newestSeq: number | null
    isLoading: boolean
    // Set only after an authoritative latest-page read succeeds. Streaming
    // rows do not make the message window warm, but a successful empty read does.
    hasLoadedLatest: boolean
    isLoadingMore: boolean
    isLoadingNewer: boolean
    warning: string | null
    atBottom: boolean
    messagesVersion: number
}

// The thread renderer mounts one DOM subtree per message.  Keep the live
// window comfortably below the point where a long tool-heavy run makes mobile
// controls sluggish; older history remains pageable from the hub.
export const VISIBLE_WINDOW_SIZE = 600
export const PENDING_WINDOW_SIZE = 200
export const RETAINED_MESSAGE_WINDOW_COUNT = 4
const PAGE_SIZE = 50
const TRACE_ONLY_FALLBACK_PAGE_SIZE = 200
const PENDING_OVERFLOW_WARNING = 'New messages arrived while you were away. Scroll to bottom to refresh.'

export function canLoadPageWithoutTrimming(messageCount: number): boolean {
    return messageCount + PAGE_SIZE <= VISIBLE_WINDOW_SIZE
}

type InternalState = MessageWindowState & {
    pendingOverflowCount: number
    pendingVisibleCount: number
    pendingOverflowVisibleCount: number
    latestGeneration: number
    olderGeneration: number
    newerGeneration: number
    // Highest sequence known to be contiguous. Unlike `newestSeq`, this does
    // not jump across a missing SSE row. A successful latest-page read resets
    // the baseline because that snapshot is authoritative.
    sequenceFrontier: number | null
    // A live HTTP-page overlap proves continuity. Cached or streamed rows
    // alone can be sparse, so this anchor is not persisted.
    latestPageEndId: string | null
    // V8 composite cursor: defined when hub responded with nextBeforeAt
    oldestPositionAt: number | null
    // Paired with oldestPositionAt — the server returns both as a cursor; keep them
    // together so we don't accidentally combine `nextBeforeAt` from the server with
    // a recomputed minimum `seq` from the local window (those can refer to
    // different rows after a low-seq message is invoked late).
    oldestPositionSeq: number | null
    newestPositionAt: number | null
    newestPositionSeq: number | null
}

type PendingVisibilityCacheEntry = {
    source: DecryptedMessage
    visible: boolean
}

type AsyncGenerationKind = 'latest' | 'older' | 'newer'

export type FetchLatestMessagesOptions = {
    /**
     * Request one more latest-page read after an in-flight read completes.
     *
     * SSE replays a short cursor window, but the stream can still race the
     * authoritative HTTP snapshot (or miss an event beyond that window).
     * Queuing instead of cancelling the active load preserves the first
     * snapshot if the follow-up request fails.
     */
    force?: boolean
}

type PersistedMessageWindowState = {
    messages: DecryptedMessage[]
    pending: DecryptedMessage[]
    pendingOverflowCount: number
    pendingOverflowVisibleCount: number
    hasMore: boolean
    hasNewer: boolean
    oldestPositionAt: number | null
    oldestPositionSeq: number | null
    newestPositionAt: number | null
    newestPositionSeq: number | null
    warning: string | null
    hasLoadedLatest: boolean
    sequenceFrontier: number | null
}

const states = new Map<string, InternalState>()
// A delivery event can beat the first HTTP page or a queued SSE prompt.
// Retain only unmatched events for existing windows, never persist or poll.
const MAX_EARLY_DELIVERIES = 32
const earlyDeliveries = new Map<string, Map<string, BotDeliveryReceipt>>()
const listeners = new Map<string, Set<() => void>>()
const pendingVisibilityCacheBySession = new Map<string, Map<string, PendingVisibilityCacheEntry>>()
const pendingForcedLatestRefreshes = new Map<string, {
    api: ApiClient
    resolvers: Array<() => void>
}>()

// Throttled notification: coalesce rapid state updates into at most one
// notification per NOTIFY_THROTTLE_MS during streaming. This prevents
// Windows UI jank caused by excessive React re-renders during SSE streaming.
const NOTIFY_THROTTLE_MS = 150
// Writing a long tool-heavy window requires a full JSON stringify on the main
// thread. Treat it as idle work: wait for the stream to settle, and never run
// it inside the short window immediately following a direct tap.
const PERSIST_IDLE_DELAY_MS = 750
const STORAGE_KEY_PREFIX = 'hapi:message-window:v1:'
const pendingNotifySessionIds = new Set<string>()
const pendingPersistSessionIds = new Set<string>()
// SSE can deliver a burst of token/tool events in the same visual frame. Keep
// those payloads out of React's synchronous update path, then merge them once
// just before the browser paints. User-initiated mutations still use the
// synchronous ingestion path below.
const pendingIncomingMessagesBySession = new Map<string, DecryptedMessage[]>()
let notifyRafId: ReturnType<typeof requestAnimationFrame> | null = null
let persistTimerId: ReturnType<typeof setTimeout> | null = null
let persistDueAt = 0
let lastNotifyAt = 0
let incomingMessageFlushScheduled = false

function touchState(sessionId: string, state: InternalState): void {
    states.delete(sessionId)
    states.set(sessionId, state)
}

function evictInactiveStates(current?: string): void {
    if (states.size <= RETAINED_MESSAGE_WINDOW_COUNT) return
    for (const [sessionId, state] of states) {
        if (states.size <= RETAINED_MESSAGE_WINDOW_COUNT) return
        if (
            sessionId === current
            || listeners.has(sessionId)
            || pendingPersistSessionIds.has(sessionId)
            || pendingIncomingMessagesBySession.has(sessionId)
            || pendingForcedLatestRefreshes.has(sessionId)
            || state.isLoading
            || state.isLoadingMore
            || state.isLoadingNewer
            || state.messages.some(isOptimisticMessage)
            || state.pending.some(isOptimisticMessage)
        ) {
            continue
        }
        states.delete(sessionId)
        earlyDeliveries.delete(sessionId)
        pendingVisibilityCacheBySession.delete(sessionId)
    }
}

/** Test-only cleanup for this module's process-wide frame/timer coordinator. */
export function resetMessageWindowStoreForTests(): void {
    if (notifyRafId !== null && notifyRafId !== -1 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(notifyRafId)
    }
    notifyRafId = null
    if (persistTimerId !== null) {
        clearTimeout(persistTimerId)
        persistTimerId = null
    }
    persistDueAt = 0
    lastNotifyAt = 0
    incomingMessageFlushScheduled = false
    pendingNotifySessionIds.clear()
    pendingPersistSessionIds.clear()
    pendingIncomingMessagesBySession.clear()
    for (const refresh of pendingForcedLatestRefreshes.values()) {
        resolveForcedLatestRefresh(refresh)
    }
    pendingForcedLatestRefreshes.clear()
    pendingVisibilityCacheBySession.clear()
    states.clear()
    earlyDeliveries.clear()
    listeners.clear()
}

function resolveForcedLatestRefresh(refresh: { resolvers: Array<() => void> }): void {
    for (const resolve of refresh.resolvers) {
        resolve()
    }
}

function clearPendingForcedLatestRefresh(sessionId: string): void {
    const refresh = pendingForcedLatestRefreshes.get(sessionId)
    if (!refresh) {
        return
    }
    pendingForcedLatestRefreshes.delete(sessionId)
    resolveForcedLatestRefresh(refresh)
}

function queueForcedLatestRefresh(api: ApiClient, sessionId: string): Promise<void> {
    let refresh = pendingForcedLatestRefreshes.get(sessionId)
    if (!refresh) {
        refresh = { api, resolvers: [] }
        pendingForcedLatestRefreshes.set(sessionId, refresh)
    } else {
        // Token/base-url changes can replace the API client while a previous
        // request is still settling. The queued reconciliation must use the
        // most recent authenticated client.
        refresh.api = api
    }

    return new Promise((resolve) => {
        refresh.resolvers.push(resolve)
    })
}

function scheduleNotify(sessionId: string): void {
    pendingNotifySessionIds.add(sessionId)
    if (notifyRafId !== null) {
        return
    }
    const elapsed = Date.now() - lastNotifyAt
    if (elapsed >= NOTIFY_THROTTLE_MS) {
        // Enough time has passed — flush on next animation frame
        notifyRafId = requestAnimationFrame(flushNotifications)
    } else {
        // Too soon — delay until the throttle window expires, then use rAF
        const remaining = NOTIFY_THROTTLE_MS - elapsed
        setTimeout(() => {
            notifyRafId = requestAnimationFrame(flushNotifications)
        }, remaining)
        // Use a sentinel so we don't double-schedule
        notifyRafId = -1 as unknown as ReturnType<typeof requestAnimationFrame>
    }
}

function flushNotifications(): void {
    notifyRafId = null
    // A notification can already be queued when the person presses a header
    // control. Yield that final React/store fan-out too, not only future SSE
    // message merges, so a render cannot land between pointer-down and the
    // control's activation.
    if (deferUntilUserInteractionSettles(() => {
        if (notifyRafId !== null) {
            return
        }
        if (typeof requestAnimationFrame === 'function') {
            notifyRafId = requestAnimationFrame(flushNotifications)
            return
        }
        setTimeout(flushNotifications, 16)
    })) {
        return
    }

    lastNotifyAt = Date.now()
    const sessionIds = Array.from(pendingNotifySessionIds)
    pendingNotifySessionIds.clear()
    for (const sessionId of sessionIds) {
        const subs = listeners.get(sessionId)
        if (!subs) continue
        for (const listener of subs) {
            listener()
        }
    }
}

function flushQueuedIncomingMessagesForSession(sessionId: string): void {
    const incoming = pendingIncomingMessagesBySession.get(sessionId)
    if (!incoming || incoming.length === 0) {
        return
    }
    pendingIncomingMessagesBySession.delete(sessionId)
    ingestIncomingMessagesNow(sessionId, incoming, true)
}

function flushQueuedIncomingMessages(): void {
    incomingMessageFlushScheduled = false
    const batches = Array.from(pendingIncomingMessagesBySession.entries())
    pendingIncomingMessagesBySession.clear()
    for (const [sessionId, incoming] of batches) {
        // Keep the merge frame-batched, but let the normal notification throttle
        // coalesce several frames into one React update. The previous immediate
        // notification path rebuilt the entire SessionChat tree on every frame.
        ingestIncomingMessagesNow(sessionId, incoming)
    }
}

function requestIncomingMessageFlush(): void {
    const flush = () => {
        // The merge may already be sitting in a rAF queue when a person
        // presses a header control. Recheck here (not only when scheduling),
        // otherwise that pre-queued merge can still steal the interaction.
        if (deferUntilUserInteractionSettles(requestIncomingMessageFlush)) {
            return
        }
        flushQueuedIncomingMessages()
    }

    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(flush)
        return
    }
    setTimeout(flush, 16)
}

function scheduleIncomingMessageFlush(): void {
    if (incomingMessageFlushScheduled) {
        return
    }
    incomingMessageFlushScheduled = true
    // A stream update is never urgent enough to take the same main-thread
    // slice as a person pressing a control. Keep the normal rAF path outside
    // that window, but defer the merge briefly when a direct interaction is
    // underway. Messages remain queued and are merged losslessly afterward.
    if (deferUntilUserInteractionSettles(requestIncomingMessageFlush)) {
        return
    }
    requestIncomingMessageFlush()
}

function discardQueuedIncomingMessages(sessionId: string): void {
    pendingIncomingMessagesBySession.delete(sessionId)
    // A previously scheduled frame is harmless if it later fires with no
    // batches. Resetting this guard lets a just-cleared session receive a new
    // message without waiting for that stale frame first.
    if (pendingIncomingMessagesBySession.size === 0) {
        incomingMessageFlushScheduled = false
    }
}

function getStorageKey(sessionId: string): string {
    return `${STORAGE_KEY_PREFIX}${sessionId}`
}

function isSessionStorageAvailable(): boolean {
    try {
        return typeof sessionStorage?.getItem === 'function'
    } catch {
        return false
    }
}

function toNullableNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function shouldPersistState(state: InternalState): boolean {
    return state.messages.length > 0
        || state.pending.length > 0
        || state.pendingOverflowCount > 0
        || state.pendingOverflowVisibleCount > 0
        || state.hasMore
        || state.hasNewer
        || state.warning !== null
}

function persistState(sessionId: string, state: InternalState): void {
    if (!isSessionStorageAvailable()) {
        return
    }
    try {
        if (!shouldPersistState(state)) {
            sessionStorage.removeItem(getStorageKey(sessionId))
            return
        }
        const persisted: PersistedMessageWindowState = {
            messages: state.messages,
            pending: state.pending,
            pendingOverflowCount: state.pendingOverflowCount,
            pendingOverflowVisibleCount: state.pendingOverflowVisibleCount,
            hasMore: state.hasMore,
            hasNewer: state.hasNewer,
            oldestPositionAt: state.oldestPositionAt,
            oldestPositionSeq: state.oldestPositionSeq,
            newestPositionAt: state.newestPositionAt,
            newestPositionSeq: state.newestPositionSeq,
            warning: state.warning,
            hasLoadedLatest: state.hasLoadedLatest,
            sequenceFrontier: state.sequenceFrontier,
        }
        sessionStorage.setItem(getStorageKey(sessionId), JSON.stringify(persisted))
    } catch {
    }
}

function clearPersistedState(sessionId: string): void {
    pendingPersistSessionIds.delete(sessionId)
    if (pendingPersistSessionIds.size === 0 && persistTimerId !== null) {
        clearTimeout(persistTimerId)
        persistTimerId = null
        persistDueAt = 0
    }
    if (!isSessionStorageAvailable()) {
        return
    }
    try {
        sessionStorage.removeItem(getStorageKey(sessionId))
    } catch {
    }
}

function flushPersistedStates(): void {
    persistTimerId = null
    const remaining = persistDueAt - Date.now()
    if (remaining > 0) {
        persistTimerId = setTimeout(flushPersistedStates, remaining)
        return
    }

    // A timer can become due just after a pointer-down. Keep stringify and
    // sessionStorage writes behind the same interaction gate as SSE merges.
    if (deferUntilUserInteractionSettles(flushPersistedStates)) {
        return
    }

    persistDueAt = 0
    const sessionIds = Array.from(pendingPersistSessionIds)
    pendingPersistSessionIds.clear()
    for (const sessionId of sessionIds) {
        const state = states.get(sessionId)
        if (!state) {
            clearPersistedState(sessionId)
            continue
        }
        persistState(sessionId, state)
    }
    evictInactiveStates()
}

function schedulePersist(sessionId: string): void {
    if (!isSessionStorageAvailable()) {
        return
    }
    pendingPersistSessionIds.add(sessionId)
    // A continuous stream in one tab must not pin every previous chat.
    if (persistTimerId !== null && pendingPersistSessionIds.size > RETAINED_MESSAGE_WINDOW_COUNT) return
    persistDueAt = Date.now() + PERSIST_IDLE_DELAY_MS
    if (persistTimerId !== null) {
        clearTimeout(persistTimerId)
    }
    persistTimerId = setTimeout(flushPersistedStates, PERSIST_IDLE_DELAY_MS)
}

function getPendingVisibilityCache(sessionId: string): Map<string, PendingVisibilityCacheEntry> {
    const existing = pendingVisibilityCacheBySession.get(sessionId)
    if (existing) {
        return existing
    }
    const created = new Map<string, PendingVisibilityCacheEntry>()
    pendingVisibilityCacheBySession.set(sessionId, created)
    return created
}

function clearPendingVisibilityCache(sessionId: string): void {
    pendingVisibilityCacheBySession.delete(sessionId)
}

function isVisiblePendingMessage(sessionId: string, message: DecryptedMessage): boolean {
    const cache = getPendingVisibilityCache(sessionId)
    const cached = cache.get(message.id)
    if (cached && cached.source === message) {
        return cached.visible
    }
    const visible = normalizeDecryptedMessage(message) !== null
    cache.set(message.id, { source: message, visible })
    return visible
}

function countVisiblePendingMessages(sessionId: string, messages: DecryptedMessage[]): number {
    let count = 0
    for (const message of messages) {
        if (isVisiblePendingMessage(sessionId, message)) {
            count += 1
        }
    }
    return count
}

function syncPendingVisibilityCache(sessionId: string, pending: DecryptedMessage[]): void {
    const cache = pendingVisibilityCacheBySession.get(sessionId)
    if (!cache) {
        return
    }
    const keep = new Set(pending.map((message) => message.id))
    for (const id of cache.keys()) {
        if (!keep.has(id)) {
            cache.delete(id)
        }
    }
}

function createState(sessionId: string): InternalState {
    return {
        sessionId,
        messages: [],
        pending: [],
        pendingCount: 0,
        pendingVisibleCount: 0,
        pendingOverflowVisibleCount: 0,
        hasMore: false,
        hasNewer: false,
        oldestSeq: null,
        oldestPositionAt: null,
        oldestPositionSeq: null,
        newestSeq: null,
        newestPositionAt: null,
        newestPositionSeq: null,
        isLoading: false,
        isLoadingMore: false,
        isLoadingNewer: false,
        warning: null,
        // A new viewport opens at the end. Never restore a stale scroll flag
        // that would divert the first page into pending.
        atBottom: true,
        messagesVersion: 0,
        pendingOverflowCount: 0,
        latestGeneration: 0,
        olderGeneration: 0,
        newerGeneration: 0,
        hasLoadedLatest: false,
        latestPageEndId: null,
        sequenceFrontier: null,
    }
}

function hydrateState(sessionId: string): InternalState | null {
    if (!isSessionStorageAvailable()) {
        return null
    }
    try {
        const raw = sessionStorage.getItem(getStorageKey(sessionId))
        if (!raw) {
            return null
        }
        const parsed = JSON.parse(raw) as Partial<PersistedMessageWindowState> | null
        if (!parsed || !Array.isArray(parsed.messages) || !Array.isArray(parsed.pending)) {
            clearPersistedState(sessionId)
            return null
        }
        const base = createState(sessionId)
        const persistedFrontier = toNullableNumber(parsed.sequenceFrontier)
            ?? deriveSeqBounds(parsed.messages).newestSeq
        return {
            ...buildState(base, {
                messages: parsed.messages,
                pending: parsed.pending,
                pendingOverflowCount: typeof parsed.pendingOverflowCount === 'number' ? parsed.pendingOverflowCount : 0,
                pendingOverflowVisibleCount: typeof parsed.pendingOverflowVisibleCount === 'number' ? parsed.pendingOverflowVisibleCount : 0,
                hasMore: parsed.hasMore === true,
                hasNewer: parsed.hasNewer === true,
                oldestPositionAt: toNullableNumber(parsed.oldestPositionAt),
                oldestPositionSeq: toNullableNumber(parsed.oldestPositionSeq),
                newestPositionAt: toNullableNumber(parsed.newestPositionAt),
                newestPositionSeq: toNullableNumber(parsed.newestPositionSeq),
                warning: typeof parsed.warning === 'string' ? parsed.warning : null,
                sequenceFrontier: persistedFrontier,
            }),
            // Old persisted windows predate this flag and already represent a
            // rendered session, so treat only an explicit false as cold.
            hasLoadedLatest: parsed.hasLoadedLatest !== false,
        }
    } catch {
        clearPersistedState(sessionId)
        return null
    }
}

function getState(sessionId: string): InternalState {
    const existing = states.get(sessionId)
    if (existing) {
        touchState(sessionId, existing)
        return existing
    }
    const created = hydrateState(sessionId) ?? createState(sessionId)
    states.set(sessionId, created)
    evictInactiveStates(sessionId)
    return created
}

function notify(sessionId: string): void {
    scheduleNotify(sessionId)
}

function notifyImmediate(sessionId: string): void {
    // Bypass throttle for user-initiated actions (flush, clear, etc.)
    pendingNotifySessionIds.delete(sessionId)
    const subs = listeners.get(sessionId)
    if (!subs) return
    for (const listener of subs) {
        listener()
    }
}

function setState(sessionId: string, next: InternalState, immediate?: boolean): void {
    touchState(sessionId, next)
    schedulePersist(sessionId)
    if (!pendingPersistSessionIds.has(sessionId)) evictInactiveStates(sessionId)
    if (immediate) {
        notifyImmediate(sessionId)
    } else {
        notify(sessionId)
    }
}

function updateState(sessionId: string, updater: (prev: InternalState) => InternalState, immediate?: boolean): void {
    const prev = getState(sessionId)
    const next = updater(prev)
    if (next !== prev) {
        setState(sessionId, next, immediate)
    }
}

function beginAsyncGeneration(
    sessionId: string,
    kind: AsyncGenerationKind,
    updates: Parameters<typeof buildState>[1]
): number {
    let generation = 0
    updateState(sessionId, (prev) => {
        generation = getGeneration(prev, kind) + 1
        return setGeneration(buildState(prev, updates), kind, generation)
    })
    return generation
}

function getGeneration(state: InternalState, kind: AsyncGenerationKind): number {
    if (kind === 'latest') return state.latestGeneration
    return kind === 'older' ? state.olderGeneration : state.newerGeneration
}

function setGeneration(state: InternalState, kind: AsyncGenerationKind, generation: number): InternalState {
    if (kind === 'latest') return { ...state, latestGeneration: generation }
    return kind === 'older'
        ? { ...state, olderGeneration: generation }
        : { ...state, newerGeneration: generation }
}

function isCurrentGeneration(sessionId: string, kind: AsyncGenerationKind, generation: number): boolean {
    return getGeneration(getState(sessionId), kind) === generation
}

function updateStateForGeneration(
    sessionId: string,
    kind: AsyncGenerationKind,
    generation: number,
    updater: (prev: InternalState) => InternalState,
    immediate?: boolean
): void {
    updateState(sessionId, (prev) => {
        if (getGeneration(prev, kind) !== generation) {
            return prev
        }
        return updater(prev)
    }, immediate)
}

function deriveSeqBounds(messages: DecryptedMessage[]): { oldestSeq: number | null; newestSeq: number | null } {
    let oldest: number | null = null
    let newest: number | null = null
    for (const message of messages) {
        if (typeof message.seq !== 'number') {
            continue
        }
        if (oldest === null || message.seq < oldest) {
            oldest = message.seq
        }
        if (newest === null || message.seq > newest) {
            newest = message.seq
        }
    }
    return { oldestSeq: oldest, newestSeq: newest }
}

function advanceSequenceFrontier(
    initialFrontier: number | null,
    messageGroups: ReadonlyArray<readonly DecryptedMessage[]>
): number | null {
    const sequences = new Set<number>()
    for (const messages of messageGroups) {
        for (const message of messages) {
            if (typeof message.seq === 'number') {
                sequences.add(message.seq)
            }
        }
    }

    let frontier = initialFrontier
    if (frontier === null) {
        for (const sequence of sequences) {
            if (frontier === null || sequence < frontier) {
                frontier = sequence
            }
        }
    }
    if (frontier === null) {
        return null
    }

    while (sequences.has(frontier + 1)) {
        frontier += 1
    }
    return frontier
}

function getMessagePositionAt(message: DecryptedMessage): number {
    return message.invokedAt ?? message.createdAt
}

// The Hub pages by (invocation time, seq), not by send time or seq alone.
// A local bubble may already be acknowledged but still have no server seq.
// Only outstanding work is allowed to live outside the rendered time range.
function beforeWindow(message: DecryptedMessage, at: number | null, seq: number | null): boolean {
    if (at === null || seq === null || isQueuedForInvocation(message) || message.status === 'failed') return false
    const time = getMessagePositionAt(message)
    return time < at || (time === at && message.seq !== null && message.seq < seq)
}

function deriveOldestPosition(messages: DecryptedMessage[]): { at: number; seq: number } | null {
    let oldest: DecryptedMessage | null = null
    for (const message of messages) {
        if (typeof message.seq !== 'number') continue
        if (!oldest) {
            oldest = message
            continue
        }
        const messageAt = getMessagePositionAt(message)
        const oldestAt = getMessagePositionAt(oldest)
        if (messageAt < oldestAt || (messageAt === oldestAt && message.seq < oldest.seq!)) {
            oldest = message
        }
    }
    return oldest && typeof oldest.seq === 'number'
        ? { at: getMessagePositionAt(oldest), seq: oldest.seq }
        : null
}

function deriveNewestPosition(messages: DecryptedMessage[]): { at: number; seq: number } | null {
    let newest: DecryptedMessage | null = null
    for (const message of messages) {
        if (typeof message.seq !== 'number') continue
        if (!newest) {
            newest = message
            continue
        }
        const at = getMessagePositionAt(message)
        const newestAt = getMessagePositionAt(newest)
        if (at > newestAt || (at === newestAt && message.seq > newest.seq!)) {
            newest = message
        }
    }
    return newest && typeof newest.seq === 'number'
        ? { at: getMessagePositionAt(newest), seq: newest.seq }
        : null
}

function isCodexAgentRunMessage(message: DecryptedMessage): boolean {
    const content = message.content
    if (!content || typeof content !== 'object') return false
    const outer = content as { role?: unknown; content?: unknown }
    if (outer.role !== 'agent') return false
    const inner = outer.content
    if (!inner || typeof inner !== 'object') return false
    const payload = inner as { type?: unknown; data?: unknown }
    if (payload.type !== 'codex') return false
    const data = payload.data
    if (!data || typeof data !== 'object') return false
    const eventType = (data as { type?: unknown }).type
    return eventType === 'agent-run-start'
        || eventType === 'agent-run-update'
        || eventType === 'agent-run-trace'
}

async function fillTraceOnlyLatestPage(
    api: ApiClient,
    sessionId: string,
    first: MessagesResponse
): Promise<MessagesResponse> {
    const { hasMore, nextBeforeAt, nextBeforeSeq } = first.page
    if (!hasMore || nextBeforeAt === null || nextBeforeSeq === null
        || first.messages.some((message) => !isCodexAgentRunMessage(message))) {
        return first
    }

    // Most sessions can paint their latest page immediately. Only if subagent
    // traces have crowded out the conversation, look back one contiguous page.
    // A longer trace flood remains pageable rather than blocking the first paint.
    try {
        const older = await api.getMessages(sessionId, {
            beforeAt: nextBeforeAt,
            beforeSeq: nextBeforeSeq,
            limit: TRACE_ONLY_FALLBACK_PAGE_SIZE,
        })
        if (older.page.nextBeforeAt === nextBeforeAt && older.page.nextBeforeSeq === nextBeforeSeq) {
            return first
        }
        return {
            messages: mergeMessages(older.messages, first.messages),
            page: older.page,
        }
    } catch {
        // The successful latest page remains usable; history can still be retried.
        return first
    }
}

function sliceForTrim<T>(items: T[], limit: number, mode: 'append' | 'prepend'): { kept: T[]; dropped: T[] } {
    if (items.length <= limit) {
        return { kept: items, dropped: [] }
    }
    if (limit <= 0) {
        return { kept: [], dropped: items }
    }
    const kept = mode === 'prepend'
        ? items.slice(0, limit)
        : items.slice(items.length - limit)
    const dropped = mode === 'prepend'
        ? items.slice(limit)
        : items.slice(0, items.length - limit)
    return { kept, dropped }
}

function buildState(
    prev: InternalState,
    updates: {
        messages?: DecryptedMessage[]
        pending?: DecryptedMessage[]
        pendingOverflowCount?: number
        pendingVisibleCount?: number
        pendingOverflowVisibleCount?: number
        hasMore?: boolean
        hasNewer?: boolean
        oldestPositionAt?: number | null
        oldestPositionSeq?: number | null
        newestPositionAt?: number | null
        newestPositionSeq?: number | null
        isLoading?: boolean
        isLoadingMore?: boolean
        isLoadingNewer?: boolean
        warning?: string | null
        atBottom?: boolean
        hasLoadedLatest?: boolean
        sequenceFrontier?: number | null
    }
): InternalState {
    const messages = updates.messages ?? prev.messages
    const pending = updates.pending ?? prev.pending
    const pendingOverflowCount = updates.pendingOverflowCount ?? prev.pendingOverflowCount
    const pendingOverflowVisibleCount = updates.pendingOverflowVisibleCount ?? prev.pendingOverflowVisibleCount
    let pendingVisibleCount = updates.pendingVisibleCount ?? prev.pendingVisibleCount
    const pendingChanged = pending !== prev.pending
    if (pendingChanged && updates.pendingVisibleCount === undefined) {
        pendingVisibleCount = countVisiblePendingMessages(prev.sessionId, pending)
    }
    if (pendingChanged) {
        syncPendingVisibilityCache(prev.sessionId, pending)
    }
    const pendingCount = pendingVisibleCount + pendingOverflowVisibleCount
    const { oldestSeq, newestSeq } = deriveSeqBounds(messages)
    const sequenceFrontier = advanceSequenceFrontier(
        updates.sequenceFrontier !== undefined ? updates.sequenceFrontier : prev.sequenceFrontier,
        [messages, pending]
    )
    const messagesVersion = messages === prev.messages ? prev.messagesVersion : prev.messagesVersion + 1

    return {
        ...prev,
        messages,
        pending,
        pendingOverflowCount,
        pendingVisibleCount,
        pendingOverflowVisibleCount,
        pendingCount,
        oldestSeq,
        oldestPositionAt: updates.oldestPositionAt !== undefined ? updates.oldestPositionAt : prev.oldestPositionAt,
        oldestPositionSeq: updates.oldestPositionSeq !== undefined ? updates.oldestPositionSeq : prev.oldestPositionSeq,
        newestSeq,
        hasMore: updates.hasMore !== undefined ? updates.hasMore : prev.hasMore,
        hasNewer: updates.hasNewer !== undefined ? updates.hasNewer : prev.hasNewer,
        isLoading: updates.isLoading !== undefined ? updates.isLoading : prev.isLoading,
        isLoadingMore: updates.isLoadingMore !== undefined ? updates.isLoadingMore : prev.isLoadingMore,
        isLoadingNewer: updates.isLoadingNewer !== undefined ? updates.isLoadingNewer : prev.isLoadingNewer,
        newestPositionAt: updates.newestPositionAt !== undefined ? updates.newestPositionAt : prev.newestPositionAt,
        newestPositionSeq: updates.newestPositionSeq !== undefined ? updates.newestPositionSeq : prev.newestPositionSeq,
        warning: updates.warning !== undefined ? updates.warning : prev.warning,
        atBottom: updates.atBottom !== undefined ? updates.atBottom : prev.atBottom,
        hasLoadedLatest: updates.hasLoadedLatest ?? prev.hasLoadedLatest,
        sequenceFrontier,
        messagesVersion,
    }
}

/** Keep the rendered history as one contiguous, strictly bounded slice.
 *  Anything outside this slice remains recoverable through directional
 *  pagination (or the separate pending queue). */
function trimWindow(
    messages: DecryptedMessage[],
    limit: number,
    mode: 'append' | 'prepend'
): { kept: DecryptedMessage[]; dropped: DecryptedMessage[] } {
    return sliceForTrim(messages, limit, mode)
}

function trimVisibleWithDropped(
    messages: DecryptedMessage[],
    mode: 'append' | 'prepend'
): { kept: DecryptedMessage[]; dropped: DecryptedMessage[] } {
    return trimWindow(messages, VISIBLE_WINDOW_SIZE, mode)
}

function cursorUpdatesAfterAppendTrim(
    kept: DecryptedMessage[],
    dropped: DecryptedMessage[]
): {
    hasMore?: boolean
    oldestPositionAt?: number | null
    oldestPositionSeq?: number | null
    newestPositionAt?: number | null
    newestPositionSeq?: number | null
    hasNewer?: boolean
} {
    const newest = deriveNewestPosition(kept)
    if (dropped.length === 0) {
        return {
            newestPositionAt: newest?.at ?? null,
            newestPositionSeq: newest?.seq ?? null,
            hasNewer: false,
        }
    }
    const oldest = deriveOldestPosition(kept)
    return {
        hasMore: true,
        hasNewer: false,
        newestPositionAt: newest?.at ?? null,
        newestPositionSeq: newest?.seq ?? null,
        ...(oldest ? {
            oldestPositionAt: oldest.at,
            oldestPositionSeq: oldest.seq
        } : {})
    }
}

function trimPending(
    sessionId: string,
    messages: DecryptedMessage[]
): { pending: DecryptedMessage[]; dropped: number; droppedVisible: number } {
    if (messages.length <= PENDING_WINDOW_SIZE) {
        return { pending: messages, dropped: 0, droppedVisible: 0 }
    }
    const { kept, dropped } = trimWindow(messages, PENDING_WINDOW_SIZE, 'append')
    const droppedVisible = countVisiblePendingMessages(sessionId, dropped)
    return { pending: kept, dropped: dropped.length, droppedVisible }
}

function filterPendingAgainstVisible(pending: DecryptedMessage[], visible: DecryptedMessage[]): DecryptedMessage[] {
    if (pending.length === 0 || visible.length === 0) {
        return pending
    }
    const visibleIds = new Set(visible.map((message) => message.id))
    return pending.filter((message) => !visibleIds.has(message.id))
}

/**
 * Drops phantom queued messages during an at-bottom full refresh.
 *
 * A queued message (invokedAt === null) is normally cleared by the live
 * `messages-consumed` SSE (markMessagesConsumed flips invokedAt). That event is
 * one-shot: if the client was offline/closed when the CLI consumed the message,
 * the signal is lost forever. On reload the row is restored from sessionStorage
 * still carrying invokedAt: null, but the server's invoked copy is too old to
 * appear in the latest window, so mergeMessages never corrects it and
 * the local window retains it — a ghost card above the composer that never
 * clears.
 *
 * The latest at-bottom page is authoritative for the newest slice of history: a
 * genuinely-still-queued immediate message sorts by createdAt to the very top
 * and is therefore always present in the fetched window. So an immediate,
 * server-echoed, locally-queued message whose id is absent from the server
 * response is a ghost and is dropped.
 *
 * Guards against false positives (these are kept even when absent from the
 * response):
 *  - optimistic rows (id === localId): the server echo may still be in flight;
 *    mergeMessages owns their reconciliation.
 *  - scheduled rows (scheduledAt != null): the hub omits not-yet-mature
 *    scheduled messages from getMessages, so absence is expected; they have
 *    their own maturation/release path.
 *  - rows absent from `eligibleIds`: only messages already queued when the
 *    fetch was issued are candidates. `serverMessages` is the HTTP snapshot
 *    taken at the request's start; a `message-received` SSE that lands while
 *    the fetch is in flight can add a real server-echoed queued row the
 *    snapshot never saw. Without this gate that fresh row would be filtered as
 *    a ghost and the queued bar would lose genuine work.
 *
 * @internal Exported for unit testing.
 */
export function reconcileQueuedAgainstLatest(
    merged: DecryptedMessage[],
    serverMessages: DecryptedMessage[],
    eligibleIds: Set<string>
): DecryptedMessage[] {
    const serverIds = new Set(serverMessages.map((m) => m.id))
    return merged.filter((msg) => {
        if (!isQueuedForInvocation(msg)) return true
        if (msg.scheduledAt != null) return true
        if (isOptimisticMessage(msg)) return true
        if (!eligibleIds.has(msg.id)) return true
        return serverIds.has(msg.id)
    })
}

/** Ids of immediate, server-echoed queued rows in a snapshot — the only rows
 *  eligible for ghost reconciliation. Captured at fetch-request start so rows
 *  added by a concurrent SSE are exempt. See reconcileQueuedAgainstLatest. */
function queuedReconcileCandidateIds(messages: DecryptedMessage[], pending: DecryptedMessage[]): Set<string> {
    const ids = new Set<string>()
    for (const msg of [...messages, ...pending]) {
        if (isQueuedForInvocation(msg) && msg.scheduledAt == null && !isOptimisticMessage(msg)) {
            ids.add(msg.id)
        }
    }
    return ids
}

function mergeIntoPending(
    prev: InternalState,
    incoming: DecryptedMessage[]
): {
    pending: DecryptedMessage[]
    pendingVisibleCount: number
    pendingOverflowCount: number
    pendingOverflowVisibleCount: number
    warning: string | null
} {
    if (incoming.length === 0) {
        return {
            pending: prev.pending,
            pendingVisibleCount: prev.pendingVisibleCount,
            pendingOverflowCount: prev.pendingOverflowCount,
            pendingOverflowVisibleCount: prev.pendingOverflowVisibleCount,
            warning: prev.warning
        }
    }
    const mergedPending = mergeMessages(prev.pending, incoming)
    const filtered = filterPendingAgainstVisible(mergedPending, prev.messages)
    const { pending, dropped, droppedVisible } = trimPending(prev.sessionId, filtered)
    const pendingVisibleCount = countVisiblePendingMessages(prev.sessionId, pending)
    const pendingOverflowCount = prev.pendingOverflowCount + dropped
    const pendingOverflowVisibleCount = prev.pendingOverflowVisibleCount + droppedVisible
    const warning = droppedVisible > 0 && !prev.warning ? PENDING_OVERFLOW_WARNING : prev.warning
    return { pending, pendingVisibleCount, pendingOverflowCount, pendingOverflowVisibleCount, warning }
}

export function getMessageWindowState(sessionId: string): MessageWindowState {
    return getState(sessionId)
}

/**
 * Highest sequence that is known without a hole across the rendered window,
 * the scroll-up pending buffer, and rows waiting for the next animation frame.
 * Reading the frame queue here keeps gap detection correct without forcing an
 * early merge/re-render.
 */
export function getMessageSequenceFrontier(sessionId: string): number | null {
    const state = getState(sessionId)
    const frameQueued = pendingIncomingMessagesBySession.get(sessionId) ?? []
    return advanceSequenceFrontier(state.sequenceFrontier, [state.messages, state.pending, frameQueued])
}

export function subscribeMessageWindow(sessionId: string, listener: () => void): () => void {
    const subs = listeners.get(sessionId) ?? new Set()
    subs.add(listener)
    listeners.set(sessionId, subs)
    return () => {
        const current = listeners.get(sessionId)
        if (!current) return
        current.delete(listener)
        if (current.size === 0) {
            listeners.delete(sessionId)
            clearPendingVisibilityCache(sessionId)
            evictInactiveStates()
        }
    }
}

export function clearMessageWindow(sessionId: string): void {
    earlyDeliveries.delete(sessionId)
    discardQueuedIncomingMessages(sessionId)
    clearPendingForcedLatestRefresh(sessionId)
    clearPendingVisibilityCache(sessionId)
    clearPersistedState(sessionId)
    const previous = states.get(sessionId)
    if (!previous) {
        return
    }
    setState(sessionId, {
        ...createState(sessionId),
        latestGeneration: previous.latestGeneration + 1,
        olderGeneration: previous.olderGeneration + 1,
        newerGeneration: previous.newerGeneration + 1,
    }, true)
}

export function seedMessageWindowFromSession(fromSessionId: string, toSessionId: string): void {
    if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) {
        return
    }
    const source = getState(fromSessionId)
    earlyDeliveries.delete(toSessionId)
    const base = createState(toSessionId)
    const next = buildState(base, {
        messages: [...source.messages],
        pending: [...source.pending],
        pendingOverflowCount: source.pendingOverflowCount,
        pendingOverflowVisibleCount: source.pendingOverflowVisibleCount,
        hasMore: source.hasMore,
        hasNewer: source.hasNewer,
        oldestPositionAt: source.oldestPositionAt,
        oldestPositionSeq: source.oldestPositionSeq,
        newestPositionAt: source.newestPositionAt,
        newestPositionSeq: source.newestPositionSeq,
        warning: source.warning,
        atBottom: source.atBottom,
        isLoading: false,
        isLoadingMore: false,
        isLoadingNewer: false,
        hasLoadedLatest: source.hasLoadedLatest,
        sequenceFrontier: source.sequenceFrontier,
    })
    setState(toSessionId, {
        ...next,
        latestGeneration: source.latestGeneration,
        olderGeneration: source.olderGeneration,
        newerGeneration: source.newerGeneration,
    })
}

export async function fetchLatestMessages(
    api: ApiClient,
    sessionId: string,
    options: FetchLatestMessagesOptions = {}
): Promise<void> {
    flushQueuedIncomingMessagesForSession(sessionId)
    const initial = getState(sessionId)
    if (initial.isLoading) {
        if (options.force) {
            return queueForcedLatestRefresh(api, sessionId)
        }
        return
    }
    // A latest snapshot replaces the browsing window. Invalidate either page
    // direction first so a late response cannot splice old history back in.
    updateState(sessionId, (prev) => ({
        ...prev,
        olderGeneration: prev.olderGeneration + 1,
        newerGeneration: prev.newerGeneration + 1,
        isLoadingMore: false,
        isLoadingNewer: false,
    }))
    // Snapshot the queued rows that exist now, before awaiting the HTTP fetch.
    // Only these are eligible for ghost reconciliation — a queued row inserted by
    // a concurrent message-received SSE must not be filtered against the older
    // response snapshot that predates it.
    const reconcileCandidateIds = queuedReconcileCandidateIds(initial.messages, initial.pending)
    const generation = beginAsyncGeneration(sessionId, 'latest', { isLoading: true, warning: null })

    try {
        const firstResponse = await api.getMessages(sessionId, { limit: PAGE_SIZE })
        if (!isCurrentGeneration(sessionId, 'latest', generation)) {
            return
        }
        const response = initial.atBottom && !initial.hasLoadedLatest
            ? await fillTraceOnlyLatestPage(api, sessionId, firstResponse)
            : firstResponse
        if (!isCurrentGeneration(sessionId, 'latest', generation)) {
            return
        }
        const { nextBeforeAt, nextBeforeSeq, hasMore } = response.page
        const responseFrontier = deriveSeqBounds(response.messages).newestSeq

        updateStateForGeneration(sessionId, 'latest', generation, (prev) => {
            const page = applyEarlyDeliveries(sessionId, response.messages)
            if (prev.atBottom) {
                // Keep already paged history on an overlapping refresh. Otherwise
                // start at the Hub's page boundary, not an unrelated cached row.
                const keepHistory = !prev.hasNewer && hasMore && prev.latestPageEndId !== null
                    && response.messages.some(message => message.id === prev.latestPageEndId)
                const visibleBase = prev.hasNewer
                    ? prev.messages.filter(message => isQueuedForInvocation(message) || message.status === 'failed')
                    : prev.messages
                const rows = prev.hasNewer ? backfillBotDeliveries(page, prev.messages) : page
                const merged = mergeMessages(visibleBase, [...prev.pending, ...rows])
                // Reconcile against the authoritative latest page before trimming:
                // a ghost queued locally but already invoked server-side may have
                // missed messages-consumed while offline.
                const reconciled = reconcileQueuedAgainstLatest(merged, response.messages, reconcileCandidateIds)
                const contiguous = !keepHistory
                    ? reconciled.filter(message => !beforeWindow(message, nextBeforeAt, nextBeforeSeq))
                    : reconciled
                const { kept: trimmed, dropped } = trimVisibleWithDropped(contiguous, 'append')
                const state = buildState(prev, {
                    messages: trimmed,
                    pending: [],
                    pendingOverflowCount: 0,
                    pendingVisibleCount: 0,
                    pendingOverflowVisibleCount: 0,
                    hasMore: keepHistory ? prev.hasMore : hasMore,
                    oldestPositionAt: keepHistory ? prev.oldestPositionAt : nextBeforeAt,
                    oldestPositionSeq: keepHistory ? prev.oldestPositionSeq : nextBeforeSeq,
                    ...cursorUpdatesAfterAppendTrim(trimmed, dropped),
                    isLoading: false,
                    warning: null,
                    hasLoadedLatest: true,
                    sequenceFrontier: responseFrontier ?? prev.sequenceFrontier,
                })
                const latestPageEndId = response.messages.findLast(message => !isQueuedForInvocation(message))?.id ?? null
                return { ...state, latestPageEndId }
            }
            // A reconnect can skip many pages. Do not let a later pending flush
            // join two islands of history. Keep paging forward from this window.
            const gap = hasMore && nextBeforeAt !== null && nextBeforeSeq !== null
                && prev.newestPositionAt !== null && prev.newestPositionSeq !== null
                && (prev.newestPositionAt < nextBeforeAt
                    || (prev.newestPositionAt === nextBeforeAt && prev.newestPositionSeq < nextBeforeSeq))
            const pendingResult = mergeIntoPending(prev, page)
            return buildState(prev, {
                messages: backfillBotDeliveries(prev.messages, page),
                hasNewer: prev.hasNewer || gap,
                pending: pendingResult.pending,
                pendingVisibleCount: pendingResult.pendingVisibleCount,
                pendingOverflowCount: pendingResult.pendingOverflowCount,
                pendingOverflowVisibleCount: pendingResult.pendingOverflowVisibleCount,
                isLoading: false,
                warning: pendingResult.warning,
                hasLoadedLatest: true,
                sequenceFrontier: responseFrontier ?? prev.sequenceFrontier,
            })
        })
    } catch (error) {
        if (!isCurrentGeneration(sessionId, 'latest', generation)) {
            return
        }
        const message = error instanceof Error ? error.message : 'Failed to load messages'
        updateStateForGeneration(sessionId, 'latest', generation, (prev) => buildState(prev, { isLoading: false, warning: message }))
    } finally {
        const refresh = pendingForcedLatestRefreshes.get(sessionId)
        if (!refresh) {
            return
        }
        pendingForcedLatestRefreshes.delete(sessionId)
        void fetchLatestMessages(refresh.api, sessionId).finally(() => {
            resolveForcedLatestRefresh(refresh)
        })
    }
}

export async function fetchOlderMessages(api: ApiClient, sessionId: string): Promise<void> {
    flushQueuedIncomingMessagesForSession(sessionId)
    const initial = getState(sessionId)
    if (initial.isLoading || initial.isLoadingMore || initial.isLoadingNewer || !initial.hasMore) {
        return
    }
    if (initial.oldestPositionAt === null || initial.oldestPositionSeq === null) {
        return
    }
    updateState(sessionId, (prev) => ({
        ...prev,
        newerGeneration: prev.newerGeneration + 1,
        isLoadingNewer: false,
    }))
    const generation = beginAsyncGeneration(sessionId, 'older', { isLoadingMore: true })

    try {
        const response = await api.getMessages(sessionId, {
            beforeAt: initial.oldestPositionAt,
            beforeSeq: initial.oldestPositionSeq,
            limit: PAGE_SIZE
        })

        const nextBeforeAt = response.page.nextBeforeAt
        const nextBeforeSeq = response.page.nextBeforeSeq

        updateStateForGeneration(sessionId, 'older', generation, (prev) => {
            const merged = mergeMessages(applyEarlyDeliveries(sessionId, response.messages), prev.messages)
            const { kept: trimmed, dropped } = trimWindow(merged, VISIBLE_WINDOW_SIZE, 'prepend')
            const newest = deriveNewestPosition(trimmed)
            const pendingResult = mergeIntoPending(prev, dropped.filter(isQueuedForInvocation))
            return buildState(prev, {
                messages: trimmed,
                pending: pendingResult.pending,
                pendingVisibleCount: pendingResult.pendingVisibleCount,
                pendingOverflowCount: pendingResult.pendingOverflowCount,
                pendingOverflowVisibleCount: pendingResult.pendingOverflowVisibleCount,
                warning: pendingResult.warning,
                hasMore: response.page.hasMore,
                hasNewer: prev.hasNewer || dropped.length > 0,
                oldestPositionAt: nextBeforeAt,
                oldestPositionSeq: nextBeforeSeq,
                newestPositionAt: newest?.at ?? prev.newestPositionAt,
                newestPositionSeq: newest?.seq ?? prev.newestPositionSeq,
                isLoadingMore: false,
                atBottom: dropped.length > 0 ? false : prev.atBottom,
            })
        })
    } catch (error) {
        if (!isCurrentGeneration(sessionId, 'older', generation)) {
            return
        }
        const message = error instanceof Error ? error.message : 'Failed to load messages'
        updateStateForGeneration(sessionId, 'older', generation, (prev) => buildState(prev, { isLoadingMore: false, warning: message }))
    }
}

export async function fetchNewerMessages(api: ApiClient, sessionId: string): Promise<void> {
    flushQueuedIncomingMessagesForSession(sessionId)
    const initial = getState(sessionId)
    if (initial.isLoading || initial.isLoadingMore || initial.isLoadingNewer || !initial.hasNewer) return
    if (initial.newestPositionAt === null || initial.newestPositionSeq === null) return

    updateState(sessionId, (prev) => ({
        ...prev,
        olderGeneration: prev.olderGeneration + 1,
        isLoadingMore: false,
    }))
    const generation = beginAsyncGeneration(sessionId, 'newer', { isLoadingNewer: true })
    try {
        const response = await api.getMessages(sessionId, {
            afterAt: initial.newestPositionAt,
            afterSeq: initial.newestPositionSeq,
            limit: PAGE_SIZE,
        })
        updateStateForGeneration(sessionId, 'newer', generation, (prev) => {
            const pageIds = new Set(response.messages.flatMap(message => message.localId
                ? [message.id, message.localId] : [message.id]))
            const echoes = prev.pending.filter(message => pageIds.has(message.id))
            const merged = mergeMessages(prev.messages, [...echoes, ...applyEarlyDeliveries(sessionId, response.messages)])
            const { kept, dropped } = trimWindow(merged, VISIBLE_WINDOW_SIZE, 'append')
            const oldest = dropped.length ? deriveOldestPosition(kept) : null
            const newest = deriveNewestPosition(kept)
            return buildState(prev, {
                messages: kept,
                pending: prev.pending.filter(message => !pageIds.has(message.id)),
                hasMore: prev.hasMore || dropped.length > 0,
                hasNewer: response.page.hasMoreAfter === true,
                oldestPositionAt: oldest?.at ?? prev.oldestPositionAt,
                oldestPositionSeq: oldest?.seq ?? prev.oldestPositionSeq,
                newestPositionAt: response.page.nextAfterAt ?? newest?.at ?? prev.newestPositionAt,
                newestPositionSeq: response.page.nextAfterSeq ?? newest?.seq ?? prev.newestPositionSeq,
                isLoadingNewer: false,
            })
        })
    } catch (error) {
        if (!isCurrentGeneration(sessionId, 'newer', generation)) return
        const message = error instanceof Error ? error.message : 'Failed to load newer messages'
        updateStateForGeneration(sessionId, 'newer', generation, (prev) => buildState(prev, {
            isLoadingNewer: false,
            warning: message,
        }))
    }
}

function ingestIncomingMessagesNow(
    sessionId: string,
    batch: DecryptedMessage[],
    immediate = false
): void {
    if (batch.length === 0) {
        return
    }
    updateState(sessionId, (prev) => {
        // Replayed SSE rows can predate the displayed page. They belong to a
        // future "load older" response, not above the current conversation.
        const eligible = prev.hasMore
            ? batch.filter(message => !beforeWindow(message, prev.oldestPositionAt, prev.oldestPositionSeq))
            : batch
        const incoming = applyEarlyDeliveries(sessionId, eligible)
        if (incoming.length === 0) return prev
        const visibleIds = new Set(prev.messages.map((message) => message.id))
        const visibleLocalIds = new Set(
            prev.messages.flatMap((message) => message.localId ? [message.localId] : [])
        )
        const visibleUpdates: DecryptedMessage[] = []
        const additions: DecryptedMessage[] = []
        for (const message of incoming) {
            if (
                visibleIds.has(message.id)
                || (message.localId != null && visibleLocalIds.has(message.localId))
            ) {
                visibleUpdates.push(message)
            } else {
                additions.push(message)
            }
        }
        const frontier = !prev.atBottom && prev.hasLoadedLatest && prev.sequenceFrontier !== null
            ? advanceSequenceFrontier(prev.sequenceFrontier, [prev.pending, additions]) : null
        const gap = frontier !== null && prev.newestPositionSeq !== null
            && additions.some(message => message.seq !== null && message.seq > frontier)
        if (prev.hasNewer || gap || (!prev.atBottom && prev.messages.length + additions.length > VISIBLE_WINDOW_SIZE)) {
            const messages = visibleUpdates.length > 0
                ? mergeMessages(prev.messages, visibleUpdates)
                : prev.messages
            const stateWithUpdates = messages === prev.messages ? prev : buildState(prev, { messages })
            const pendingResult = mergeIntoPending(stateWithUpdates, additions)
            return buildState(stateWithUpdates, {
                hasNewer: prev.hasNewer || gap,
                pending: pendingResult.pending,
                pendingVisibleCount: pendingResult.pendingVisibleCount,
                pendingOverflowCount: pendingResult.pendingOverflowCount,
                pendingOverflowVisibleCount: pendingResult.pendingOverflowVisibleCount,
                warning: pendingResult.warning,
            })
        }
        if (prev.atBottom) {
            const merged = mergeMessages(prev.messages, incoming)
            const { kept, dropped } = trimVisibleWithDropped(merged, 'append')
            const pending = filterPendingAgainstVisible(prev.pending, kept)
            return buildState(prev, {
                messages: kept,
                pending,
                ...cursorUpdatesAfterAppendTrim(kept, dropped)
            })
        }
        // 不在底部时：agent 消息立即显示，user 消息才放入 pending
        // 原因：用户必须看到 AI 回复才能继续交互，pending 机制会导致回复滞后
        const agentMessages = incoming.filter(msg => !isUserMessage(msg))
        const userMessages = incoming.filter(msg => isUserMessage(msg))

        let state = prev
        if (agentMessages.length > 0) {
            const merged = mergeMessages(state.messages, agentMessages)
            const { kept, dropped } = trimVisibleWithDropped(merged, 'append')
            const pending = filterPendingAgainstVisible(state.pending, kept)
            state = buildState(state, {
                messages: kept,
                pending,
                ...cursorUpdatesAfterAppendTrim(kept, dropped)
            })
        }
        if (userMessages.length > 0) {
            const pendingResult = mergeIntoPending(state, userMessages)
            state = buildState(state, {
                messages: backfillBotDeliveries(state.messages, userMessages),
                pending: pendingResult.pending,
                pendingVisibleCount: pendingResult.pendingVisibleCount,
                pendingOverflowCount: pendingResult.pendingOverflowCount,
                pendingOverflowVisibleCount: pendingResult.pendingOverflowVisibleCount,
                warning: pendingResult.warning,
            })
        }
        return state
    }, immediate)
}

/**
 * Queue server-sent messages until the next animation frame. This is the
 * streaming entry point: a burst of Codex updates becomes one merge per frame,
 * while the store notification throttle coalesces React updates across frames.
 */
export function enqueueIncomingMessages(sessionId: string, incoming: DecryptedMessage[]): void {
    if (incoming.length === 0) {
        return
    }
    const pending = pendingIncomingMessagesBySession.get(sessionId)
    if (pending) {
        pending.push(...incoming)
    } else {
        pendingIncomingMessagesBySession.set(sessionId, [...incoming])
    }
    scheduleIncomingMessageFlush()
}

/**
 * Synchronously merge messages for direct callers and tests. SSE handlers
 * should use enqueueIncomingMessages instead so streaming does not repeatedly
 * rebuild the full visible message window in a single frame.
 */
export function ingestIncomingMessages(sessionId: string, incoming: DecryptedMessage[]): void {
    if (incoming.length === 0) {
        return
    }
    flushQueuedIncomingMessagesForSession(sessionId)
    ingestIncomingMessagesNow(sessionId, incoming)
}

export function flushPendingMessages(sessionId: string): boolean {
    flushQueuedIncomingMessagesForSession(sessionId)
    const current = getState(sessionId)
    // An older page may have evicted the live end without receiving any
    // new SSE messages. Returning to latest still needs an authoritative page.
    if (current.hasNewer) return true
    if (current.pending.length === 0 && current.pendingOverflowVisibleCount === 0) {
        return false
    }
    const needsRefresh = current.pendingOverflowVisibleCount > 0
    updateState(sessionId, (prev) => {
        const merged = mergeMessages(prev.messages, prev.pending)
        const { kept, dropped } = trimVisibleWithDropped(merged, 'append')
        return buildState(prev, {
            messages: kept,
            pending: [],
            pendingOverflowCount: 0,
            pendingVisibleCount: 0,
            pendingOverflowVisibleCount: 0,
            warning: needsRefresh ? (prev.warning ?? PENDING_OVERFLOW_WARNING) : prev.warning,
            ...cursorUpdatesAfterAppendTrim(kept, dropped)
        })
    }, true)
    return needsRefresh
}

export function setAtBottom(sessionId: string, atBottom: boolean): void {
    flushQueuedIncomingMessagesForSession(sessionId)
    updateState(sessionId, (prev) => {
        if (prev.atBottom === atBottom) {
            return prev
        }
        return buildState(prev, { atBottom })
    }, true)
}

export function appendOptimisticMessage(sessionId: string, message: DecryptedMessage): void {
    flushQueuedIncomingMessagesForSession(sessionId)
    updateState(sessionId, (prev) => {
        if (prev.hasNewer) {
            const pendingResult = mergeIntoPending(prev, [message])
            return buildState(prev, {
                pending: pendingResult.pending,
                pendingVisibleCount: pendingResult.pendingVisibleCount,
                pendingOverflowCount: pendingResult.pendingOverflowCount,
                pendingOverflowVisibleCount: pendingResult.pendingOverflowVisibleCount,
                atBottom: true,
                warning: pendingResult.warning,
            })
        }
        const merged = mergeMessages(prev.messages, [message])
        const { kept, dropped } = trimVisibleWithDropped(merged, 'append')
        const pending = filterPendingAgainstVisible(prev.pending, kept)
        return buildState(prev, {
            messages: kept,
            pending,
            atBottom: true,
            ...cursorUpdatesAfterAppendTrim(kept, dropped)
        })
    }, true)
}

function applyEarlyDeliveries(sessionId: string, rows: DecryptedMessage[]): DecryptedMessage[] {
    const waiting = earlyDeliveries.get(sessionId)
    if (!waiting) return rows
    let result = rows
    for (const [index, row] of rows.entries()) {
        const receipt = waiting.get(row.id)
        if (!receipt) continue
        waiting.delete(row.id)
        const next = withBotDelivery(row, receipt)
        if (next === row) continue
        if (result === rows) result = rows.slice()
        result[index] = next
    }
    if (!waiting.size) earlyDeliveries.delete(sessionId)
    return result
}

// Other sessions read persisted receipts on their next page load; global SSE
// must not create windows or schedule storage writes for unmatched receipts.
export function markBotReplyDelivered(sessionId: string, messageId: string, receipt: BotDeliveryReceipt): void {
    if (!states.has(sessionId) && !pendingIncomingMessagesBySession.has(sessionId)) return
    flushQueuedIncomingMessagesForSession(sessionId)
    let found = false
    const patch = (list: DecryptedMessage[]) => {
        const index = list.findIndex(message => message.id === messageId)
        const message = list[index]
        if (!message) return list
        found = true
        const updated = withBotDelivery(message, receipt)
        if (updated === message) return list
        const next = list.slice()
        next[index] = updated
        return next
    }
    updateState(sessionId, prev => {
        const messages = patch(prev.messages)
        const pending = patch(prev.pending)
        if (!found) {
            const waiting = earlyDeliveries.get(sessionId) ?? new Map<string, BotDeliveryReceipt>()
            if (waiting.has(messageId)) return prev
            if (waiting.size >= MAX_EARLY_DELIVERIES) waiting.delete(waiting.keys().next().value!)
            waiting.set(messageId, receipt)
            earlyDeliveries.set(sessionId, waiting)
        }
        if (messages === prev.messages && pending === prev.pending) return prev
        return buildState(prev, { messages, pending })
    })
}

export function updateMessageStatus(sessionId: string, localId: string, status: MessageStatus): void {
    if (!localId) {
        return
    }
    flushQueuedIncomingMessagesForSession(sessionId)
    updateState(sessionId, (prev) => {
        let changed = false
        const updateList = (list: DecryptedMessage[]) => {
            return list.map((message) => {
                if (message.localId !== localId) {
                    return message
                }
                if (message.status === status) {
                    return message
                }
                changed = true
                return { ...message, status }
            })
        }
        const messages = updateList(prev.messages)
        const pending = updateList(prev.pending)
        if (!changed) {
            return prev
        }
        return buildState(prev, { messages, pending })
    })
}

/** Remove an optimistic (not-yet-confirmed) message by its localId or server id.
 *  Used by the cancel affordance: optimistically drop the row immediately so the
 *  floating bar clears before the DELETE /messages/:id round-trip completes. If
 *  the request fails, the caller is responsible for re-inserting the row (e.g.
 *  via ingestIncomingMessages).  Matches against both `localId` and `id` so that
 *  rows loaded from the server (which may have a stable uuid `id` + a localId) are
 *  also handled.
 */
export function removeOptimisticMessage(sessionId: string, localId: string): void {
    if (!localId) return
    flushQueuedIncomingMessagesForSession(sessionId)
    updateState(sessionId, (prev) => {
        let changed = false
        const filterList = (list: DecryptedMessage[]) => {
            const next = list.filter((message) => {
                const matchesLocalId = message.localId === localId
                const matchesId = message.id === localId
                if (matchesLocalId || matchesId) {
                    changed = true
                    return false
                }
                return true
            })
            return next
        }
        const messages = filterList(prev.messages)
        const pending = filterList(prev.pending)
        if (!changed) return prev
        return buildState(prev, { messages, pending })
    }, true)
}

/** Transition the queued messages whose localIds match to 'sent' and record invokedAt.
 *  Driven by the CLI ack (messages-consumed). Unmatched messages remain queued.
 *  Also handles server-loaded messages (status=undefined) that have a matching localId.
 *  `invokedAt` is provided by the hub and used as the stable display-position
 *  timestamp for composite cursor pagination. */
export function markMessagesConsumed(sessionId: string, localIds: string[], invokedAt: number, codexTurnConfig?: CodexTurnConfig): void {
    if (localIds.length === 0) return
    flushQueuedIncomingMessagesForSession(sessionId)
    const idSet = new Set(localIds)
    updateState(sessionId, (prev) => {
        let changed = false
        const updateList = (list: DecryptedMessage[]) => {
            return list.map((message) => {
                if (!message.localId || !idSet.has(message.localId)) {
                    return message
                }
                if (message.status === 'failed') {
                    return message
                }
                // Apply the ack even if the message is already 'sent' (optimistic) — otherwise
                // a message that flipped to 'sent' before the consume event arrives would
                // never receive `invokedAt` and keep sorting by send time.
                // First-write-wins on `invokedAt`: mirror the hub's UPDATE guard so a
                // duplicate `messages-consumed` (e.g. CLI re-emit) doesn't restamp a
                // message and shuffle its byPosition slot on live clients while the
                // DB still holds the original timestamp.
                const needsStatus = message.status !== 'sent'
                // Strict null to stay consistent with isQueuedForInvocation and the rest
                // of this file.
                const needsInvokedAt = message.invokedAt === null
                const record = isObject(message.content) && message.content.role === 'user' ? message.content : null
                const meta = isObject(record?.meta) ? record.meta : null
                const stamped = codexTurnConfig && localIds.length === 1 && record
                    && (needsInvokedAt || message.invokedAt === invokedAt) && !meta?.codexTurnConfig
                    ? { ...record, meta: { ...meta, codexTurnConfig } } : null
                if (!needsStatus && !needsInvokedAt && !stamped) {
                    return message
                }
                changed = true
                const update: Partial<DecryptedMessage> = {}
                if (needsStatus) {
                    update.status = 'sent' as MessageStatus
                }
                if (needsInvokedAt) {
                    update.invokedAt = invokedAt
                }
                if (stamped) update.content = stamped
                return { ...message, ...update }
            })
        }
        // Migrate just-acked pending entries into the visible thread. Without
        // this step, an at-bottom=false user that is stuck in pending never
        // sees their own message at the invocation slot — it stays in the
        // pending bucket until they scroll, even though the floating bar
        // already cleared.  Identifying the migrated rows by (localId,
        // invokedAt = invokedAt) ensures we only move rows whose
        // ack just arrived, not unrelated pending entries.
        const updatedPending = updateList(prev.pending)
        const updatedMessages = updateList(prev.messages)
        if (!changed) return prev
        if (prev.hasNewer) {
            // An invocation belongs at the live end. Do not move it across
            // unloaded pages, trim real history, or advance the forward cursor.
            const moved = updatedMessages.filter((message, index) => (
                message.invokedAt === invokedAt && prev.messages[index]?.invokedAt === null
            ))
            return buildState(prev, {
                messages: moved.length ? updatedMessages.filter(message => !moved.includes(message)) : updatedMessages,
                pending: mergeMessages(updatedPending, moved),
            })
        }
        const consumedFromPending: DecryptedMessage[] = []
        const remainingPending = updatedPending.filter((message) => {
            if (
                message.localId &&
                idSet.has(message.localId) &&
                message.invokedAt === invokedAt
            ) {
                consumedFromPending.push(message)
                return false
            }
            return true
        })
        // After update, re-merge to re-sort by the position key (`invokedAt ?? createdAt`):
        // a queued message that just received `invokedAt` should move to its invocation
        // position, not stay at its original send-time slot until the next fetch.
        const mergedMessages = mergeMessages(updatedMessages, consumedFromPending).filter(message => (
            !prev.hasMore || !beforeWindow(message, prev.oldestPositionAt, prev.oldestPositionSeq)
        ))
        const { kept, dropped } = trimVisibleWithDropped(mergedMessages, 'append')
        const pending = mergeMessages([], remainingPending)
        return buildState(prev, {
            messages: kept,
            pending,
            ...cursorUpdatesAfterAppendTrim(kept, dropped)
        })
    })
}
