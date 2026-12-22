import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isSessionWaiting } from '@hapi/protocol'
import {
    CircleAlert,
    CircleCheck,
    Folder as FolderIconNode,
    FolderOpen as FolderOpenIconNode,
    GitBranch as GitBranchIconNode,
    LoaderCircle,
    Plus as PlusIconNode,
    RefreshCw as RefreshIconNode,
    TreePine as TreePineIconNode
} from 'lucide'
import {
    Activity,
    Bot as BotIcon,
    ChevronDown,
    ChevronRight,
    CircleAlert as CircleAlertIcon,
    CircleCheck as CircleCheckIcon,
    CirclePause,
    Clock3,
    History,
    LoaderCircle as LoaderCircleIcon,
    Pin,
    ArrowDownUp,
    Radar,
    type LucideIcon
} from 'lucide-react'
import { ApiError, type ApiClient } from '@/api/client'
import type { Monitor, MonitorTargetSession } from '@hapi/protocol/monitoring'
import type { SessionGroup } from '@hapi/protocol/sessionGroups'
import type { SessionLabelSource } from '@hapi/protocol/sessionLabels'
import { resolveSessionGroup, useSessionGroups } from '@/hooks/useSessionGroups'
import { resolveSessionLabel, useSessionLabels } from '@/hooks/useSessionLabels'
import { SessionLabelDialog } from '@/components/SessionLabelDialog'
import { getSessionLabelStyle } from '@/lib/session-labels'
import { useSessionPins, type SessionPinTarget } from '@/hooks/useSessionPins'
import { useKanbanOrder, kanbanOrderQueryKey } from '@/hooks/useKanbanOrder'
import { normalizeKanbanOrder, sortKanbanLanes } from '@hapi/protocol/kanbanOrder'
import { KanbanOrderDrawer } from '@/components/KanbanOrderDrawer'
import type { CodexLocalSessionSummary, SessionSummary } from '@/types/api'
import { formatRelativeTime } from '@/lib/relativeTime'
import { getDetachedBranchLabel } from '@/lib/files-i18n'
import { useSessionListGitBranch } from '@/hooks/queries/useGitBranch'
import { useSharedNow } from '@/hooks/useSharedNow'
import { KanbanGitControl } from '@/components/KanbanGitControl'
import { useTranslation } from '@/lib/use-translation'
import { AgentFlavorIcon } from '@/components/AgentFlavorIcon'
import { SessionThinkingIndicator, formatThinkingDuration } from '@/components/SessionThinkingIndicator'
import { MotionIcon, toMotionIcon } from '@/components/MotionIcon'
import { useNativeCodexRealtime } from '@/lib/native-codex-realtime-context'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { SwipeArchiveRow } from '@/components/SwipeArchiveRow'
import { NativeCodexArchiveDialog } from '@/components/NativeCodexArchiveDialog'
import { getManagedSessionRowStatus, getSessionRowStatus, SessionRowStatus } from '@/components/SessionRowStatus'
import { useLocalDayKey } from '@/hooks/useLocalDayKey'
import { useMonitors } from '@/hooks/queries/useMonitors'
import { formatShareTimelineTime, groupShareTimeline, localDateKey } from '@/lib/shareTimeline'
import { queryKeys } from '@/lib/query-keys'
import { scheduleBackgroundWork } from '@/lib/interaction-priority'
import { getSessionDisplayTitle } from '@/lib/session-title'
import {
    getNativeCodexSessionListUpdate,
    subscribeNativeCodexArchive,
    subscribeNativeCodexSessionUpdated,
    type NativeCodexSessionListUpdate
} from '@/lib/native-codex-realtime-events'
import {
    markSessionSeen,
    useSessionLastSeenState
} from '@/lib/sessionLastSeen'
import {
    DEFAULT_KANBAN_RECENT_MINUTES,
    useKanbanRecentPreferences
} from '@/hooks/useKanbanRecentPreferences'
import { DEFAULT_SESSION_DISPLAY_DAYS, useSessionDisplayRange } from '@/hooks/useSessionDisplayRange'
import { useSessionListFontScale } from '@/hooks/useFontScale'
import { useSessionPreviewLimit } from '@/hooks/useSessionPreviewLimit'

const DAY_MS = 24 * 60 * 60 * 1000
export const RECENT_CODEX_WINDOW_MS = DEFAULT_SESSION_DISPLAY_DAYS * DAY_MS
export const RECENT_COMPLETED_WINDOW_MS = DEFAULT_KANBAN_RECENT_MINUTES * 60 * 1000
const NATIVE_CODEX_LIST_FALLBACK_REFRESH_INTERVAL_MS = 5_000
const MANAGED_LIST_RECONCILE_MS = 15_000
const LIST_PRIORITY_INTERVAL_MS = 15_000
const NATIVE_LIST_RECONCILE_MS = 45_000
const NATIVE_CODEX_LIST_UPDATE_BATCH_MS = 100
const HAPI_CODEX_ORIGINATOR = 'hapi-codex-client'

function isHapiInitiatedCodexSessionUpdate(update: NativeCodexSessionListUpdate): boolean {
    return update.originator?.trim().toLowerCase() === HAPI_CODEX_ORIGINATOR
}

/** Apply a runner-sent row update without waiting for a full list RPC. */
export function applyNativeCodexSessionListUpdate(
    sessions: CodexLocalSessionSummary[],
    update: NativeCodexSessionListUpdate,
    limit: number,
    options: { excludeHapiInitiated?: boolean } = {}
): CodexLocalSessionSummary[] {
    const withoutUpdated = sessions.filter((session) => session.id !== update.id)
    if (options.excludeHapiInitiated && isHapiInitiatedCodexSessionUpdate(update)) {
        return withoutUpdated
    }

    const previous = sessions.find((session) => session.id === update.id)
    const next: CodexLocalSessionSummary = {
        ...previous,
        ...update,
        liveOperation: update.liveOperation,
        // Transcript paths are intentionally omitted from realtime events. The
        // list does not need one to open the native thread by id.
        file: previous?.file ?? ''
    }
    return [...withoutUpdated, next]
        .sort((left, right) => right.modifiedAt - left.modifiedAt || left.id.localeCompare(right.id))
        .slice(0, limit)
}

function toEpochMilliseconds(value: number): number {
    return value < 1_000_000_000_000 ? value * 1000 : value
}

export function isRecentCodexSession(
    modifiedAt: number,
    now = Date.now(),
    windowMs = RECENT_CODEX_WINDOW_MS
): boolean {
    const timestamp = toEpochMilliseconds(modifiedAt)
    return Number.isFinite(timestamp) && timestamp >= now - windowMs
}

function formatTimestamp(value: number): string {
    if (!Number.isFinite(value)) return ''
    return new Date(toEpochMilliseconds(value)).toLocaleString()
}

export function formatKanbanSessionTime(
    value: number,
    now: number,
    locale: string,
    t: (key: string, params?: Record<string, string | number>) => string
): string {
    const timestamp = toEpochMilliseconds(value)
    if (localDateKey(new Date(timestamp)) === localDateKey(new Date(now))) {
        return formatRelativeTime(timestamp, t, now) ?? formatShareTimelineTime(timestamp, locale)
    }
    return formatShareTimelineTime(timestamp, locale)
}

export type RecentCodexDirectoryGroup = {
    directory: string | null
    sessions: CodexLocalSessionSummary[]
    latestModifiedAt: number
}

export type CodexSessionSource = 'hapi' | 'native'

/** A display-only row shared by managed SHAPI and runner-local Codex records. */
export type MergedCodexSession = {
    key: string
    id: string
    title: string
    cwd: string | null
    modifiedAt: number
    /** Snapshot for display order only; activity labels still use modifiedAt. */
    orderAt?: number
    orderRunning?: boolean
    source: CodexSessionSource
    active: boolean
    hapiSession?: SessionSummary
    nativeSession?: CodexLocalSessionSummary
}

export type MonitorSessionBadgeKind = 'investigating' | 'repairing' | 'attention'

function monitorTargetMatchesSession(
    target: MonitorTargetSession & { machineId?: string },
    session: MergedCodexSession,
    machineId: string | null
): boolean {
    if (target.type === 'managed') {
        return session.hapiSession?.id === target.sessionId
    }
    if (target.machineId && machineId && target.machineId !== machineId) return false
    return session.nativeSession?.id === target.sessionId
        || session.hapiSession?.metadata?.agentSessionId === target.sessionId
}

export function getMonitorSessionBadgeKind(
    session: MergedCodexSession,
    monitors: readonly Monitor[],
    machineId: string | null
): MonitorSessionBadgeKind | null {
    let resolved: MonitorSessionBadgeKind | null = null
    const sessionIds = new Set([
        session.id,
        session.hapiSession?.id,
        session.nativeSession?.id,
        session.hapiSession?.metadata?.agentSessionId
    ].filter((id): id is string => Boolean(id)))

    for (const monitor of monitors) {
        const incident = monitor.incident
        if (!incident) continue
        if (session.source === 'native' && machineId && monitor.config.machineId !== machineId) continue
        const kind: MonitorSessionBadgeKind | null = incident.state === 'repair_starting' || incident.state === 'repairing'
            ? 'repairing'
            : incident.state === 'starting' || incident.state === 'investigating'
                ? 'investigating'
                : incident.state === 'review' || incident.state === 'needs_attention'
                    ? 'attention'
                    : null
        if (!kind) continue

        const matchesKnownSession = [incident.sessionId, incident.repairSessionId]
            .some((id) => id !== null && sessionIds.has(id))
        const matchesDelivery = incident.deliverySession
            ? monitorTargetMatchesSession(incident.deliverySession, session, machineId)
            : false
        const matchesCurrentTarget = monitor.config.deliveryMode === 'current-session' && monitor.config.targetSession
            ? monitorTargetMatchesSession({ ...monitor.config.targetSession, machineId: monitor.config.machineId }, session, machineId)
            : false
        if (!matchesKnownSession && !matchesDelivery && !matchesCurrentTarget) continue
        if (kind === 'repairing') return kind
        if (kind === 'investigating') resolved = kind
        else if (resolved === null) resolved = kind
    }
    return resolved
}

export type MergedCodexDirectoryGroup = {
    directory: string | null
    sessions: MergedCodexSession[]
    hasRunning: boolean
    latestOrderAt: number
}

export type MergedCodexKanbanStatus = 'pending' | 'processing' | 'completed'

type BuiltInKanbanGroupId = 'pinned' | 'recent' | MergedCodexKanbanStatus
export type MergedCodexKanbanGroupId = BuiltInKanbanGroupId | `custom:${string}`

export type MergedCodexKanbanGroup = {
    id: MergedCodexKanbanGroupId
    sessions: MergedCodexSession[]
    customGroup?: SessionGroup
}

const EMPTY_PINNED_SESSION_KEYS: ReadonlySet<string> = new Set()
const EMPTY_SESSION_GROUPS: ReadonlyMap<string, SessionGroup> = new Map()
const KANBAN_HEADING_CLASS_NAME = 'text-xs font-semibold tracking-[0.04em] text-[var(--app-hint)]'
const KANBAN_DATE_EMOJIS = ['🌿', '🌤️', '🌻', '🍀', '🌙', '🌊', '🍁', '✨', '🌸', '🪴', '🪁', '🍊'] as const

function SessionListLoadingSkeleton(props: { viewMode?: 'list' | 'kanban'; label: string }) {
    const isKanban = props.viewMode === 'kanban'

    if (isKanban) {
        return (
            <div
                role="status"
                aria-label={props.label}
                className="mt-2 flex min-h-0 flex-col gap-4 pb-3"
                data-testid="session-list-loading"
                data-session-list-loading-view="kanban"
            >
                <span className="sr-only">{props.label}</span>
                {[0, 1].map((section) => (
                    <section key={section} className="min-w-0" aria-hidden="true">
                        <div className="flex h-11 items-center gap-2 px-1">
                            <span className="session-list-skeleton h-3.5 w-3.5 rounded-full" />
                            <span className={`session-list-skeleton h-3 rounded-full ${section === 0 ? 'w-20' : 'w-14'}`} />
                        </div>
                        <div className="flex flex-col gap-2.5">
                            {[0, 1].map((row) => (
                                <div
                                    key={row}
                                    className="flex min-h-[112px] items-start gap-3 rounded-[20px] border border-[var(--app-border)] bg-[var(--app-bg)] px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
                                >
                                    <span className="session-list-skeleton mt-0.5 h-9 w-9 shrink-0 rounded-full" style={{ animationDelay: `${(section * 2 + row) * 90}ms` }} />
                                    <span className="min-w-0 flex-1 space-y-3">
                                        <span className="session-list-skeleton block h-4 w-[72%] rounded-full" style={{ animationDelay: `${(section * 2 + row) * 90 + 35}ms` }} />
                                        <span className="session-list-skeleton block h-3 w-[58%] rounded-full" style={{ animationDelay: `${(section * 2 + row) * 90 + 70}ms` }} />
                                        <span className="session-list-skeleton block h-3 w-[42%] rounded-full" style={{ animationDelay: `${(section * 2 + row) * 90 + 105}ms` }} />
                                    </span>
                                </div>
                            ))}
                        </div>
                    </section>
                ))}
            </div>
        )
    }

    return (
        <div
            role="status"
            aria-label={props.label}
            className="mt-2 flex min-h-0 flex-col gap-2 pb-3"
            data-testid="session-list-loading"
            data-session-list-loading-view="list"
        >
            <span className="sr-only">{props.label}</span>
            {[0, 1, 2].map((section) => (
                <section key={section} className="min-w-0 py-1" aria-hidden="true">
                    <div className="flex min-h-11 items-center gap-3 px-2">
                        <span className="session-list-skeleton h-[25px] w-[25px] shrink-0 rounded-[7px]" style={{ animationDelay: `${section * 100}ms` }} />
                        <span className={`session-list-skeleton h-4 rounded-full ${section === 1 ? 'w-24' : 'w-32'}`} style={{ animationDelay: `${section * 100 + 35}ms` }} />
                    </div>
                    <div className="ml-5 border-l border-[var(--app-divider)] py-1 pl-3.5">
                        {[0, 1].map((row) => (
                            <div key={row} className="flex min-h-[3.5rem] items-center gap-3 rounded-2xl px-2.5 py-2">
                                <span className="session-list-skeleton h-8 w-8 shrink-0 rounded-full" style={{ animationDelay: `${section * 100 + row * 70}ms` }} />
                                <span className="min-w-0 flex-1 space-y-2">
                                    <span className={`session-list-skeleton block h-3.5 rounded-full ${row === 0 ? 'w-[68%]' : 'w-[52%]'}`} style={{ animationDelay: `${section * 100 + row * 70 + 30}ms` }} />
                                    <span className="session-list-skeleton block h-2.5 w-[38%] rounded-full" style={{ animationDelay: `${section * 100 + row * 70 + 60}ms` }} />
                                </span>
                                <span className="session-list-skeleton h-2.5 w-10 shrink-0 rounded-full" style={{ animationDelay: `${section * 100 + row * 70 + 90}ms` }} />
                            </div>
                        ))}
                    </div>
                </section>
            ))}
        </div>
    )
}

/** Varied by calendar date, stable across refreshes and locale changes. */
export function getKanbanDateEmoji(dateKey: string): string {
    let hash = 0
    for (const char of dateKey) hash = Math.imul(hash, 31) + char.charCodeAt(0)
    return KANBAN_DATE_EMOJIS[(hash >>> 0) % KANBAN_DATE_EMOJIS.length]
}

/**
 * Completed cards use directory color as a quiet project identity. Keep these
 * distinguish it from semantic badges and progress rings.
 */
export const COMPLETED_SESSION_DIRECTORY_COLORS = [
    '#4E7CF5',
    '#7367E8',
    '#9862C7',
    '#C35E92',
    '#337FA8',
    '#258C91',
    '#647AA3',
    '#8A6F9E',
    '#496FAF',
    '#A06478'
] as const

function normalizeDirectoryColorKey(directory: string | null): string | null {
    return directory?.trim().replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || null
}

function getCompletedSessionDirectoryColorIndex(normalizedDirectory: string): number {
    let hash = 2_166_136_261
    for (let index = 0; index < normalizedDirectory.length; index += 1) {
        hash ^= normalizedDirectory.charCodeAt(index)
        hash = Math.imul(hash, 16_777_619)
    }
    return (hash >>> 0) % COMPLETED_SESSION_DIRECTORY_COLORS.length
}

export function getCompletedSessionDirectoryColor(directory: string | null): string | null {
    const normalized = normalizeDirectoryColorKey(directory)
    if (!normalized) return null
    return COMPLETED_SESSION_DIRECTORY_COLORS[getCompletedSessionDirectoryColorIndex(normalized)]
}

/** Group identity follows the full name, never its lane, emoji or neighbors. */
export function getSessionGroupColor(name: string): string {
    return COMPLETED_SESSION_DIRECTORY_COLORS[getCompletedSessionDirectoryColorIndex(name.trim())]
}

/** Project names keep their color regardless of parent path or visible neighbors. */
export function assignCompletedSessionDirectoryColors(
    directories: readonly (string | null)[]
): ReadonlyMap<string, string> {
    const normalizedDirectories = [...new Set(
        directories
            .map(normalizeDirectoryColorKey)
            .filter((directory): directory is string => directory !== null)
    )].sort()
    const assignments = new Map<string, string>()

    for (const directory of normalizedDirectories) {
        assignments.set(directory, COMPLETED_SESSION_DIRECTORY_COLORS[getCompletedSessionDirectoryColorIndex(directory)])
    }
    return assignments
}

function getAssignedCompletedSessionDirectoryColor(
    assignments: ReadonlyMap<string, string>,
    directory: string | null
): string | null {
    const key = normalizeDirectoryColorKey(directory)
    return key ? assignments.get(key) ?? null : null
}

const KANBAN_GROUP_PRESENTATION: Record<BuiltInKanbanGroupId, {
    labelKey: string
    Icon: LucideIcon
    iconClassName: string
    borderClassName: string
}> = {
    pinned: {
        labelKey: 'sessions.kanban.pinned',
        Icon: Pin,
        iconClassName: 'text-[var(--app-hint)]',
        borderClassName: 'border-l-[var(--app-divider)]'
    },
    pending: {
        labelKey: 'sessions.kanban.pending',
        Icon: CirclePause,
        iconClassName: 'text-[var(--app-badge-warning-text)]',
        borderClassName: 'border-l-[var(--app-badge-warning-border)]'
    },
    processing: {
        labelKey: 'workbench.tasks.state.running',
        Icon: LoaderCircleIcon,
        iconClassName: 'text-[var(--app-link)]',
        borderClassName: 'border-l-[var(--app-accent)]'
    },
    recent: {
        labelKey: 'sessions.kanban.recent',
        Icon: Clock3,
        iconClassName: 'text-[var(--app-hint)]',
        borderClassName: 'border-l-[var(--app-divider)]'
    },
    completed: {
        labelKey: 'sessions.kanban.completed',
        Icon: CircleCheckIcon,
        iconClassName: 'text-[var(--app-hint)]',
        borderClassName: 'border-l-[var(--app-divider)]'
    }
}

function isManagedSessionProcessing(session: SessionSummary): boolean {
    return session.active && (session.thinking || session.backgroundTaskCount > 0)
}

function nativeSessionNeedsAttention(session: CodexLocalSessionSummary): boolean {
    return session.runState === 'processing' || session.waitingForUserInput === true
}

export function getMergedCodexKanbanStatus(session: MergedCodexSession): MergedCodexKanbanStatus {
    const kind = getMergedSessionRowStatus(session).kind
    return kind === 'pending' || kind === 'processing' ? kind : 'completed'
}

function getMergedSessionRowStatus(session: MergedCodexSession) {
    return session.hapiSession && !session.nativeSession
        ? getManagedSessionRowStatus(session.hapiSession)
        : getSessionRowStatus({
            pending: session.nativeSession?.waitingForUserInput === true,
            processing: session.nativeSession?.runState === 'processing',
            operation: session.nativeSession?.liveOperation
        })
}

function toNativeMergedSession(session: CodexLocalSessionSummary): MergedCodexSession {
    return {
        key: `native:${session.id}`,
        id: session.id,
        title: session.title,
        cwd: session.cwd?.trim() || null,
        modifiedAt: session.modifiedAt,
        source: 'native',
        // Local confirmation still counts as processing for native delivery,
        // but the UI shows that it needs input rather than a running state.
        active: session.runState === 'processing' && session.waitingForUserInput !== true,
        nativeSession: session
    }
}

export function groupMergedCodexCompletedTimeline(
    sessions: MergedCodexSession[],
    now: Date,
    locale: string,
    labels: {
        today: string
        yesterday: string
        daysAgo: (days: number) => string
    }
) {
    return groupShareTimeline(
        sessions.map((session) => ({ ...session, createdAt: toEpochMilliseconds(session.modifiedAt) })),
        now,
        locale,
        labels
    ).map((group) => ({
        ...group,
        shares: [...group.shares].sort(compareKanbanSessions)
    }))
}

function getSessionOrderAt(session: MergedCodexSession): number {
    return session.orderAt ?? toEpochMilliseconds(session.modifiedAt)
}

function compareKanbanSessions(
    left: MergedCodexSession,
    right: MergedCodexSession
): number {
    const activity = getSessionOrderAt(right) - getSessionOrderAt(left)
    if (activity !== 0) return activity
    return left.key.localeCompare(right.key)
}

function compareThinkingKanbanSessions(
    left: MergedCodexSession,
    right: MergedCodexSession
): number {
    const leftDirectory = getKanbanDirectoryLabel(left.cwd)
    const rightDirectory = getKanbanDirectoryLabel(right.cwd)
    if (leftDirectory && !rightDirectory) return -1
    if (!leftDirectory && rightDirectory) return 1

    const directory = (leftDirectory ?? '').localeCompare(rightDirectory ?? '')
    if (directory !== 0) return directory
    const fullPath = (left.cwd ?? '').localeCompare(right.cwd ?? '')
    if (fullPath !== 0) return fullPath
    return left.key.localeCompare(right.key)
}

function getMergedCodexSessionSeenKey(session: MergedCodexSession): string {
    return session.source === 'hapi' ? session.id : session.key
}

/** A completed row can enter Recent only inside the configured completion window. */
export function isMergedCodexSessionUnviewed(
    session: MergedCodexSession,
    lastSeenAtBySession: Readonly<Record<string, number>>,
    now = Date.now(),
    recentWindowMs = RECENT_COMPLETED_WINDOW_MS,
    respectLastSeen = true
): boolean {
    if (getMergedCodexKanbanStatus(session) !== 'completed') {
        return false
    }

    const completedAt = toEpochMilliseconds(session.modifiedAt)
    // A Hub timestamp can be a few milliseconds ahead of the browser clock.
    // Treat that as a just-finished session rather than hiding its unread state.
    const age = Math.max(0, now - completedAt)
    if (!Number.isFinite(completedAt) || age >= recentWindowMs) {
        return false
    }

    return !respectLastSeen
        || completedAt > toEpochMilliseconds(lastSeenAtBySession[getMergedCodexSessionSeenKey(session)] ?? 0)
}

export function groupMergedCodexSessionsForKanban(
    sessions: MergedCodexSession[],
    pinnedSessionKeys: ReadonlySet<string> = EMPTY_PINNED_SESSION_KEYS,
    lastSeenAtBySession: Readonly<Record<string, number>> = {},
    now = Date.now(),
    sessionGroups: ReadonlyMap<string, SessionGroup> = EMPTY_SESSION_GROUPS,
    options: { recentWindowMs?: number; autoRemoveOnOpen?: boolean } = {}
): MergedCodexKanbanGroup[] {
    const customGroups = [...new Map([...sessionGroups.values()].map(group => [group.id, group])).values()]
        .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    const groups: MergedCodexKanbanGroup[] = [
        { id: 'processing', sessions: [] },
        { id: 'pending', sessions: [] },
        { id: 'pinned', sessions: [] },
        ...customGroups.map((group): MergedCodexKanbanGroup => ({ id: `custom:${group.id}`, customGroup: group, sessions: [] })),
        { id: 'recent', sessions: [] },
        { id: 'completed', sessions: [] }
    ]
    const groupsById = new Map(groups.map((group) => [group.id, group]))

    for (const session of sessions) {
        const status = getMergedCodexKanbanStatus(session)
        const customGroup = sessionGroups.get(session.key)
        // A fresh completion temporarily outranks pin/group placement. When
        // auto-remove is enabled, its seen watermark restores the normal lane.
        const unviewed = isMergedCodexSessionUnviewed(
            session,
            lastSeenAtBySession,
            now,
            options.recentWindowMs,
            options.autoRemoveOnOpen !== false
        )
        const groupId: MergedCodexKanbanGroupId = status === 'completed' && unviewed
                ? 'recent'
                : status === 'completed' && pinnedSessionKeys.has(session.key)
                ? 'pinned'
                : status === 'completed' && customGroup
                    ? `custom:${customGroup.id}`
                    : status
        groupsById.get(groupId)!.sessions.push(session)
    }

    for (const group of groups) {
        group.sessions.sort(group.id === 'processing' ? compareThinkingKanbanSessions : compareKanbanSessions)
    }

    return groups
}

function getDirectoryDisplayName(directory: string): string {
    const parts = directory.split(/[\\/]+/).filter(Boolean)
    return parts.at(-1) ?? directory
}

function getHapiSessionTitle(session: SessionSummary): string {
    return getSessionDisplayTitle(session)
}

function isCodexFlavor(session: SessionSummary): boolean {
    return session.metadata?.flavor?.trim().toLowerCase() === 'codex'
}

/** Group local transcripts like the main session list, newest project first. */
export function groupRecentCodexSessionsByDirectory(
    sessions: CodexLocalSessionSummary[]
): RecentCodexDirectoryGroup[] {
    const groups = new Map<string | null, CodexLocalSessionSummary[]>()
    for (const session of sessions) {
        const directory = session.cwd?.trim() || null
        const group = groups.get(directory) ?? []
        group.push(session)
        groups.set(directory, group)
    }

    return Array.from(groups.entries())
        .map(([directory, groupedSessions]) => ({
            directory,
            sessions: [...groupedSessions].sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id)),
            latestModifiedAt: Math.max(...groupedSessions.map((session) => session.modifiedAt))
        }))
        .sort((a, b) => b.latestModifiedAt - a.latestModifiedAt
            || (a.directory ?? '').localeCompare(b.directory ?? ''))
}

function groupMergedCodexSessionsByDirectory(
    sessions: MergedCodexSession[]
): MergedCodexDirectoryGroup[] {
    const groups = new Map<string | null, MergedCodexSession[]>()
    for (const session of sessions) {
        const directory = session.cwd?.trim() || null
        const group = groups.get(directory) ?? []
        group.push(session)
        groups.set(directory, group)
    }

    return Array.from(groups.entries())
        .map(([directory, groupedSessions]) => ({
            directory,
            sessions: [...groupedSessions].sort((a, b) => {
                if (a.orderRunning !== b.orderRunning) return a.orderRunning ? -1 : 1
                const activity = getSessionOrderAt(b) - getSessionOrderAt(a)
                if (activity !== 0) return activity
                if (a.source !== b.source) return a.source === 'hapi' ? -1 : 1
                return a.id.localeCompare(b.id)
            }),
            hasRunning: groupedSessions.some(session => session.orderRunning),
            latestOrderAt: Math.max(...groupedSessions.map(getSessionOrderAt))
        }))
        .sort((a, b) => Number(b.hasRunning) - Number(a.hasRunning)
            || b.latestOrderAt - a.latestOrderAt
            || (a.directory ?? '').localeCompare(b.directory ?? ''))
}

/**
 * Build the single Codex list shown on the sessions index. SHAPI rows win over
 * their matching transcript while SHAPI owns them. After control is released,
 * the persisted thread is displayed as a normal native Codex session instead.
 */
export function mergeRecentCodexSessions(
    hapiSessions: SessionSummary[],
    nativeSessions: CodexLocalSessionSummary[],
    options: { now?: number; windowMs?: number } = {}
): MergedCodexSession[] {
    const now = options.now ?? Date.now()
    const windowMs = options.windowMs ?? RECENT_CODEX_WINDOW_MS
    const codexHapiSessions = hapiSessions.filter(isCodexFlavor)
    // The Runner can still have a cached list row after Codex moves the file.
    // Suppress that row until discovery catches up; a later native edit wins.
    const resetArchivedAtById = new Map<string, number>()
    for (const session of codexHapiSessions) {
        const archived = session.metadata?.lastArchivedCodexThread
        if (archived) resetArchivedAtById.set(archived.id, archived.archivedAt)
    }
    const archivedManagedThreadIds = new Set(
        codexHapiSessions
            .filter((session) => session.metadata?.lifecycleState === 'archived'
                && session.metadata.controlOwner !== 'external')
            .flatMap((session) => [session.id, session.metadata?.agentSessionId?.trim()])
            .filter((id): id is string => Boolean(id))
    )
    // After a reboot the SHAPI child may be offline while the desktop continues
    // the very same thread. Merge its activity, never its ownership or controls.
    const transcripts = new Map(nativeSessions.map(session => [session.id, session]))
    const managed = codexHapiSessions
        .filter((session) => session.metadata?.lifecycleState !== 'archived')
        .filter((session) => session.metadata?.controlOwner !== 'external')
        .flatMap((session): MergedCodexSession[] => {
            const transcript = transcripts.get(session.metadata?.agentSessionId?.trim() ?? '')
            const continued = transcript && !session.active && !session.pendingRequestsCount
                && (!transcript.managedSessionId || transcript.managedSessionId === session.id)
                && toEpochMilliseconds(transcript.modifiedAt) > toEpochMilliseconds(session.updatedAt)
                ? transcript : undefined
            const modifiedAt = continued?.modifiedAt ?? session.updatedAt
            if (!session.pendingRequestsCount && !isManagedSessionProcessing(session)
                && !(continued && nativeSessionNeedsAttention(continued))
                && !isRecentCodexSession(modifiedAt, now, windowMs)) return []
            return [{
                key: `hapi:${session.id}`,
                id: session.id,
                title: getHapiSessionTitle(session),
                cwd: session.metadata?.path?.trim() || null,
                modifiedAt,
                source: 'hapi',
                active: continued
                    ? continued.runState === 'processing' && !continued.waitingForUserInput
                    : !isSessionWaiting(session) && isManagedSessionProcessing(session),
                hapiSession: session,
                nativeSession: continued
            }]
        })

    const managedThreadIds = new Set(
        [
            ...archivedManagedThreadIds,
            ...managed
                .map((session) => session.hapiSession?.metadata?.agentSessionId?.trim())
                .filter((id): id is string => Boolean(id))
        ]
    )
    const local = nativeSessions
        .filter((session) => nativeSessionNeedsAttention(session) || isRecentCodexSession(session.modifiedAt, now, windowMs))
        .filter((session) => !session.managedSessionId)
        .filter((session) => !managedThreadIds.has(session.id))
        .filter((session) => {
            const archivedAt = resetArchivedAtById.get(session.id)
            return archivedAt === undefined || toEpochMilliseconds(session.modifiedAt) > archivedAt
        })
        .map(toNativeMergedSession)

    return [...managed, ...local].sort((a, b) => {
        const activity = toEpochMilliseconds(b.modifiedAt) - toEpochMilliseconds(a.modifiedAt)
        if (activity !== 0) return activity
        if (a.source !== b.source) return a.source === 'hapi' ? -1 : 1
        return a.id.localeCompare(b.id)
    })
}

function CodexSourceIcon(props: { source: CodexSessionSource; active?: boolean; sshControlled?: boolean }) {
    const { t } = useTranslation()
    const isHapi = props.source === 'hapi'
    const sourceLabel = isHapi ? t('recentCodex.source.hapi') : t('recentCodex.source.native')
    const isSshControlled = !isHapi && props.sshControlled === true
    const accessibleLabel = isSshControlled ? t('recentCodex.sshControl.title') : sourceLabel
    return (
        <span
            className="cupertino-session-source relative inline-flex h-5 w-5 shrink-0 items-center justify-center"
            title={isSshControlled ? t('recentCodex.sshControl.title') : sourceLabel}
            role="img"
            aria-label={accessibleLabel}
            data-session-source={props.source}
            data-session-agent="codex"
            data-session-active={props.active || undefined}
            data-session-ssh-controlled={isSshControlled || undefined}
        >
            {isHapi ? (
                <img className="cupertino-session-source-glyph h-5 w-5 object-contain" src="/pwa-64x64.png" alt="" draggable={false} />
            ) : (
                <AgentFlavorIcon
                    flavor="codex"
                    className={`cupertino-session-source-glyph h-5 w-5 ${isSshControlled ? 'text-[#F5A524]' : 'text-[var(--app-fg)]'}`}
                />
            )}
        </span>
    )
}

function getKanbanDirectoryLabel(directory: string | null): string | null {
    if (!directory) return null
    const parts = directory.split(/[\\/]+/).filter(Boolean)
    return parts.slice(-2).join('/') || directory
}

function isHapiSideSession(session: MergedCodexSession): boolean {
    return session.source === 'hapi'
        && Boolean(session.hapiSession?.metadata?.sideSession?.parentSessionId?.trim())
}

function KanbanSubagentBadge(props: { label: string; title: string }) {
    return (
        <span
            className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-[#7254D6]/20 bg-[#7254D6]/10 px-1.5 text-[10px] font-semibold leading-none text-[#7254D6]"
            title={props.title}
            data-kanban-subagent-badge
        >
            <BotIcon
                className="h-3 w-3 shrink-0"
                aria-hidden="true"
                data-kanban-subagent-icon
            />
            <span>{props.label}</span>
        </span>
    )
}

function KanbanMonitorBadge(props: { kind: MonitorSessionBadgeKind; t: (key: string) => string }) {
    const className = props.kind === 'repairing'
        ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
        : props.kind === 'attention'
            ? 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300'
            : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
    return (
        <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${className}`}
            title={props.t(`sessions.monitor.${props.kind}Title`)}
            data-kanban-monitor-badge={props.kind}
        >
            <Radar className="h-3 w-3" aria-hidden="true" />
            {props.t(`sessions.monitor.${props.kind}`)}
        </span>
    )
}

function KanbanRunDuration(props: { startedAt: number; visible: boolean; children: ReactNode }) {
    const now = useSharedNow(props.visible)
    const startedAt = toEpochMilliseconds(props.startedAt)
    const elapsed = formatThinkingDuration(Math.max(0, now - startedAt))
    return (
        <span className="ml-auto shrink-0" title={elapsed}>
            {props.children}
            <time className="sr-only" dateTime={`PT${Math.floor(Math.max(0, now - startedAt) / 1_000)}S`} data-kanban-run-duration>
                {elapsed}
            </time>
        </span>
    )
}

function KanbanSessionCard(props: {
    listVisible: boolean
    api: ApiClient
    machineId: string | null
    session: MergedCodexSession
    selected?: boolean
    pinned: boolean
    onOpen: () => void
    /** Resolves a stale native row and opens the SHAPI session that owns it. */
    onOpenManagedSession?: (nativeSessionId: string) => Promise<boolean>
    onTogglePin?: () => void
    onArchived: (session: MergedCodexSession) => void
    dateLocale: string
    now: number
    recentWindowMs: number
    directoryColor: string | null
    sessionGroup?: SessionGroup
    sessionLabel?: string
    unviewed?: boolean
    labelTarget?: { source: SessionLabelSource; nativeAlias?: SessionLabelSource }
    monitorBadge?: MonitorSessionBadgeKind | null
    t: (key: string, params?: Record<string, string | number>) => string
}) {
    const { api, machineId, session, selected = false, pinned, onOpen, onOpenManagedSession, onTogglePin, onArchived, dateLocale, now, directoryColor, t } = props
    const queryClient = useQueryClient()
    const [archiveOpen, setArchiveOpen] = useState(false)
    const [labelOpen, setLabelOpen] = useState(false)
    const [isArchiving, setIsArchiving] = useState(false)
    const status = getMergedCodexKanbanStatus(session)
    const primaryStatus = getMergedSessionRowStatus(session)
    const statusId = useId()
    const presentation = KANBAN_GROUP_PRESENTATION[status]
    const completedDirectoryColor = status === 'completed' ? directoryColor : null
    const groupColor = props.sessionGroup ? getSessionGroupColor(props.sessionGroup.name) : null
    const borderColor = groupColor ?? completedDirectoryColor
    const modifiedAt = toEpochMilliseconds(session.modifiedAt)
    const completedAge = now - modifiedAt
    const recentlyCompleted = status === 'completed'
        && completedAge >= 0
        && completedAge < props.recentWindowMs
    const directoryLabel = getKanbanDirectoryLabel(session.cwd) ?? t('recentCodex.noDirectory')
    const gitMachineId = session.hapiSession?.metadata?.machineId ?? machineId
    const gitCwd = session.hapiSession?.metadata?.path ?? session.cwd
    const { ref, git, near } = useSessionListGitBranch<HTMLLIElement>(api, gitMachineId, gitCwd, props.listVisible)
    const { branch, isWorktree, isDirty } = git
    const branchLabel = branch ? getDetachedBranchLabel(branch, t) : null
    const branchIcon = isWorktree ? TreePineIconNode : GitBranchIconNode
    const completedTime = primaryStatus.kind === 'time'
        ? formatKanbanSessionTime(modifiedAt, now, dateLocale, t)
        : null
    const runStartedAt = session.hapiSession?.thinkingStartedAt ?? session.nativeSession?.runStartedAt
    const showRunDuration = status === 'processing' && typeof runStartedAt === 'number' && Number.isFinite(runStartedAt)
    const statusLabel = <SessionRowStatus id={statusId} status={primaryStatus} updatedAt={session.modifiedAt} t={t} />
    const isSubagent = isHapiSideSession(session)
    const archiveDescription = session.source === 'native'
        ? t('recentCodex.archive.nativeDescription', { name: session.title })
        : t('recentCodex.archive.hapiDescription', { name: session.title })

    const archiveSession = useCallback(async () => {
        setIsArchiving(true)
        try {
            if (session.source === 'native') {
                if (!machineId) throw new Error(t('recentCodex.runnerRequired'))
                await api.archiveCodexSession(session.id, { machineId })
            } else {
                await api.archiveSession(session.id)
                await queryClient.invalidateQueries({ queryKey: queryKeys.sessions })
            }
            onArchived(session)
        } catch (error) {
            if (
                session.source === 'native'
                && error instanceof ApiError
                && error.code === 'not_native_session'
                && await onOpenManagedSession?.(session.id) === true
            ) {
                return
            }
            throw error
        } finally {
            setIsArchiving(false)
        }
    }, [api, machineId, onArchived, onOpenManagedSession, queryClient, session, t])

    return (
        <li ref={ref} className="min-w-0">
            <SwipeArchiveRow label={t('session.action.archive')} onArchive={() => setArchiveOpen(true)} disabled={isArchiving}>
            <div className="relative min-w-0">
                <div
                    className={`cupertino-session-card session-kanban-card flex min-h-[5.5rem] w-full min-w-0 flex-col rounded-[var(--app-radius-panel)] border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2.5 text-left transition-[background-color,transform] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] ${status === 'processing' ? 'session-kanban-card-thinking' : `border-l-[3px] ${presentation.borderClassName}`} ${recentlyCompleted ? 'session-kanban-card-recent-completed' : ''} ${props.unviewed ? 'session-kanban-card-unviewed' : ''} ${selected ? 'bg-[var(--app-subtle-bg)]' : ''}`}
                    style={status !== 'processing' && borderColor ? { '--session-card-project-color': borderColor } as CSSProperties : undefined}
                    data-session-selected={selected || undefined}
                    data-kanban-card-status={status}
                    data-kanban-directory-color={!groupColor ? completedDirectoryColor ?? undefined : undefined}
                    data-kanban-group-color={groupColor ?? undefined}
                    data-kanban-subagent={isSubagent ? 'true' : undefined}
                    data-kanban-recent-completed={recentlyCompleted || undefined}
                    data-kanban-unviewed={props.unviewed || undefined}
                >
                    <button type="button" onClick={onOpen} aria-label={`${t('recentCodex.open', { title: session.title })}${props.unviewed ? ` · ${t('sessions.kanban.unviewed')}` : ''}`} aria-current={selected ? 'page' : undefined} aria-describedby={statusId} className="absolute inset-0 rounded-[var(--app-radius-panel)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]" />
                    <span className="pointer-events-none relative flex w-full min-w-0 items-center gap-2 pr-8" data-kanban-card-top-row>
                        <CodexSourceIcon
                            source={session.source}
                            active={status === 'processing'}
                            sshControlled={session.source === 'native' && session.nativeSession?.controlledByCodexSsh === true}
                        />
                        {props.unviewed ? <span className="session-row-unread" aria-hidden="true" /> : null}
                        {isSubagent ? (
                            <KanbanSubagentBadge
                                label={t('recentCodex.sideSession.badge')}
                                title={t('recentCodex.sideSession.badgeTitle')}
                            />
                        ) : null}
                        <span className="cupertino-session-card-title min-w-0 flex-1 truncate text-[17px] font-semibold leading-6 text-[var(--app-fg)]" title={session.title}>
                            {session.title}
                        </span>
                    </span>

                    <span className="pointer-events-none relative mt-1.5 flex min-w-0 items-center gap-2" data-kanban-directory-row>
                        <MotionIcon
                            icon={toMotionIcon(FolderIconNode)}
                            className="h-3.5 w-3.5 shrink-0 text-[var(--app-hint)]"
                            data-motion-icon="folder"
                            strokeWidth={1.8}
                            aria-hidden="true"
                        />
                        <span className="inline-flex min-w-0 flex-1 items-center" data-git-label>
                            <span
                                className="min-w-0 truncate text-[13px] font-normal leading-5 text-[var(--app-hint)]"
                                title={session.cwd ?? undefined}
                                data-kanban-directory
                            >
                                {directoryLabel}
                            </span>
                            {isDirty && !branchLabel ? (
                                <GitDirtyIndicator label={t('recentCodex.gitDirty')} />
                            ) : null}
                        </span>
                        {props.monitorBadge ? (
                            <KanbanMonitorBadge kind={props.monitorBadge} t={t} />
                        ) : props.sessionLabel && props.labelTarget ? (
                            <button
                                type="button"
                                onClick={event => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setLabelOpen(true)
                                }}
                                className="pointer-events-auto relative z-[1] ml-auto inline-flex max-w-[5.5rem] shrink-0 truncate rounded-full border px-2 py-1 text-[11px] font-medium leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                style={getSessionLabelStyle(props.sessionLabel)}
                                title={props.sessionLabel}
                                data-kanban-session-label
                            >
                                <span className="truncate">{props.sessionLabel}</span>
                            </button>
                        ) : null}
                    </span>

                        <span
                            className="pointer-events-none relative mt-1.5 flex w-full min-w-0 items-center gap-2 text-xs leading-4 text-[var(--app-hint)]"
                            data-kanban-branch-row
                            data-git-kind={git.isGitRepository ? (isWorktree ? 'worktree' : 'branch') : git.repositoryState}
                            title={branchLabel ? (isWorktree ? `${t('session.item.worktree')} · ${branchLabel}` : branchLabel) : undefined}
                        >
                            <KanbanGitControl api={api} machineId={gitMachineId} cwd={gitCwd} git={git}>
                            <MotionIcon
                                icon={toMotionIcon(branchIcon)}
                                className={`h-3.5 w-3.5 shrink-0 ${isWorktree ? 'text-[var(--app-link)]' : ''}`}
                                data-motion-icon={isWorktree ? 'worktree' : 'branch'}
                                strokeWidth={1.8}
                                aria-hidden="true"
                            />
                            <span className="inline-flex min-w-0 items-center" data-git-label>
                                <span className="truncate">{branchLabel ?? 'Git'}</span>
                                {isDirty ? <GitDirtyIndicator label={t('recentCodex.gitDirty')} /> : null}
                            </span>
                            </KanbanGitControl>
                            {completedTime ? (
                                <time
                                    id={statusId}
                                    dateTime={new Date(modifiedAt).toISOString()}
                                    className="cupertino-kanban-card-time session-row-primary ml-auto"
                                    title={formatTimestamp(session.modifiedAt)}
                                    data-kanban-card-time
                                >
                                    {completedTime}
                                </time>
                            ) : showRunDuration ? (
                                <KanbanRunDuration startedAt={runStartedAt} visible={near}>{statusLabel}</KanbanRunDuration>
                            ) : <span className="ml-auto">{statusLabel}</span>}
                        </span>
                </div>

                {onTogglePin ? (
                    <button
                        type="button"
                        onClick={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            onTogglePin()
                        }}
                        className={`absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] ${pinned ? 'text-[var(--app-link)] hover:bg-[var(--app-secondary-bg)]' : 'text-[var(--app-hint)] hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)]'}`}
                        aria-label={pinned ? t('sessions.kanban.unpin') : t('sessions.kanban.pin')}
                        title={pinned ? t('sessions.kanban.unpin') : t('sessions.kanban.pin')}
                        aria-pressed={pinned}
                    >
                        <Pin className="h-4 w-4" fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
                    </button>
                ) : null}
            </div>
            </SwipeArchiveRow>
                {props.labelTarget ? <SessionLabelDialog
                    api={api}
                    source={props.labelTarget.source}
                    nativeAlias={props.labelTarget.nativeAlias}
                    currentLabel={props.sessionLabel}
                    open={labelOpen}
                    onOpenChange={setLabelOpen}
                /> : null}
                <ConfirmDialog
                    isOpen={archiveOpen}
                    onClose={() => setArchiveOpen(false)}
                    title={t('recentCodex.archive.title')}
                    description={archiveDescription}
                    confirmLabel={t('recentCodex.archive.confirm')}
                    confirmingLabel={t('recentCodex.archive.confirming')}
                    onConfirm={archiveSession}
                    isPending={isArchiving}
                    destructive
                />
        </li>
    )
}

const NO_DIRECTORY_KEY = '__no-directory__'

function GitDirtyIndicator(props: { label: string }) {
    return (
        <span
            role="img"
            aria-label={props.label}
            title={props.label}
            data-git-dirty
            className="shrink-0 text-sm font-bold leading-none text-[var(--app-fg)]"
        >
            *
        </span>
    )
}

function getDirectoryKey(directory: string | null): string {
    return directory ?? NO_DIRECTORY_KEY
}

const GitBranchesDrawer = lazy(() => import('./GitBranchesDrawer').then(module => ({ default: module.GitBranchesDrawer })))

function DirectoryGroupHeader(props: {
    listVisible: boolean
    directory: string | null
    label: string
    machineId: string | null
    api: ApiClient
    collapsed: boolean
    hasPending: boolean
    onToggle: () => void
    onNewSessionInDirectory?: (directory: string) => void
    t: (key: string, params?: Record<string, string | number>) => string
}) {
    const {
        directory,
        label,
        machineId,
        api,
        collapsed,
        onToggle,
        onNewSessionInDirectory,
        t
    } = props
    const [worktreesOpen, setWorktreesOpen] = useState(false)
    const folderIcon = toMotionIcon(collapsed ? FolderIconNode : FolderOpenIconNode)
    const { ref, git: { branch, isWorktree, isDirty } } = useSessionListGitBranch<HTMLDivElement>(api, machineId, directory, props.listVisible)
    const branchLabel = branch ? getDetachedBranchLabel(branch, t) : null
    const branchIcon = isWorktree ? TreePineIconNode : GitBranchIconNode
    const actionLabel = collapsed
        ? t('recentCodex.directory.expand', { directory: label })
        : t('recentCodex.directory.collapse', { directory: label })
    return (
        <div ref={ref} className="cupertino-directory-header flex min-h-12 w-full min-w-0 items-center gap-1 px-2.5 py-0.5">
            <button
                type="button"
                onClick={onToggle}
                className={`cupertino-directory-toggle flex min-h-11 min-w-0 ${branchLabel ? 'flex-initial' : 'flex-1'} cursor-pointer select-none items-center gap-2 rounded-xl text-left transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] touch-manipulation`}
                title={directory ?? undefined}
                aria-label={actionLabel}
                aria-description={props.hasPending ? t('sessions.kanban.pending') : undefined}
                aria-expanded={!collapsed}
                data-directory-toggle={getDirectoryKey(directory)}
            >
                <span className="cupertino-directory-folder-tile flex h-8 w-8 shrink-0 items-center justify-center">
                    <MotionIcon
                        icon={folderIcon}
                        className="cupertino-directory-folder-glyph h-[27.5px] w-[27.5px] shrink-0 text-[var(--app-fg)]"
                        data-motion-icon={collapsed ? 'folder' : 'folder-open'}
                        aria-hidden="true"
                    />
                </span>
                <span className="cupertino-directory-summary min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                        <span className="inline-flex min-w-0 items-center" data-git-label>
                            <span
                                data-testid="recent-codex-directory-name"
                                className="cupertino-directory-name block min-w-0 truncate text-[17px] font-semibold leading-6 text-[var(--app-fg)]"
                            >
                                {label}
                            </span>
                            {isDirty && !branchLabel ? (
                                <GitDirtyIndicator label={t('recentCodex.gitDirty')} />
                            ) : null}
                        </span>
                    </span>
                </span>
                {props.hasPending ? (
                    <CirclePause className="size-4 shrink-0 text-[var(--app-badge-warning-text)]" aria-hidden="true" />
                ) : null}
                <ChevronDown
                    className={`cupertino-directory-disclosure h-4 w-4 shrink-0 text-[var(--app-hint)] transition-transform duration-200 ${collapsed ? '-rotate-90' : ''}`}
                    aria-hidden="true"
                />
            </button>
            {branchLabel ? (
                <div className="cupertino-directory-branch-slot">
                    <button
                        type="button"
                        onClick={() => setWorktreesOpen(true)}
                        aria-label={t('worktrees.open', { branch: branchLabel })}
                        data-testid="recent-codex-directory-branch"
                        data-git-kind={isWorktree ? 'worktree' : 'branch'}
                        className="cupertino-directory-branch flex h-10 min-w-11 max-w-full items-center gap-1 rounded-lg px-1 text-xs hover:bg-[var(--app-subtle-bg)] focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                        title={isWorktree ? `${t('session.item.worktree')} · ${branchLabel}` : branchLabel}
                    >
                        <MotionIcon
                            icon={toMotionIcon(branchIcon)}
                            className={`h-3 w-3 shrink-0 ${isWorktree ? 'text-[var(--app-link)]' : ''}`}
                            data-motion-icon={isWorktree ? 'worktree' : 'branch'}
                            strokeWidth={1.8}
                            aria-hidden="true"
                        />
                        <span className="inline-flex min-w-0 items-center" data-git-label>
                            <span className="cupertino-directory-branch-name min-w-0 truncate" dir="rtl">
                                <bdi dir="ltr">{branchLabel}</bdi>
                            </span>
                            {isDirty ? <GitDirtyIndicator label={t('recentCodex.gitDirty')} /> : null}
                        </span>
                    </button>
                </div>
            ) : null}
            {worktreesOpen ? (
                <Suspense fallback={null}>
                    <GitBranchesDrawer api={api} machineId={machineId} cwd={directory}
                        open initialTab="worktrees" onOpenChange={setWorktreesOpen} />
                </Suspense>
            ) : null}
            {directory && onNewSessionInDirectory ? (
                <button
                    type="button"
                    onClick={() => onNewSessionInDirectory(directory)}
                    className="cupertino-directory-add flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-link)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] touch-manipulation disabled:cursor-not-allowed disabled:opacity-45"
                    title={t('sessions.group.new')}
                    aria-label={t('sessions.group.new')}
                >
                    <MotionIcon
                        icon={toMotionIcon(PlusIconNode)}
                        className="h-5 w-5"
                        data-motion-icon="plus"
                    />
                </button>
            ) : null}
        </div>
    )
}

function MergedCodexSessionRow(props: {
    session: MergedCodexSession
    onArchive?: () => void
    onOpen: () => void
    selected?: boolean
    unviewed?: boolean
    t: (key: string, params?: Record<string, string | number>) => string
}) {
    const { session, onOpen, selected = false, unviewed = false, t } = props
    const status = getMergedSessionRowStatus(session)
    // A newer native continuation supersedes the previous managed run's exit state.
    const failed = status.kind === 'time' && !session.nativeSession
        && !session.hapiSession?.active && session.hapiSession?.endedWithError === true
    const statusId = useId()
    const row = (
        <button
            type="button"
            onClick={onOpen}
            className="cupertino-session-row session-list-item flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]"
            aria-label={t('recentCodex.open', { title: session.title })}
            aria-current={selected ? 'page' : undefined}
            aria-describedby={statusId}
            data-session-primary={failed ? 'failed' : status.kind}
            data-session-unread={unviewed || undefined}
        >
            <span className="flex min-w-0 flex-1 items-center gap-2">
                <CodexSourceIcon
                    source={session.source}
                    active={session.active}
                    sshControlled={session.source === 'native' && session.nativeSession?.controlledByCodexSsh === true}
                />
                <span className="cupertino-session-title min-w-0 truncate text-sm" title={session.title}>
                    {session.title}
                </span>
                {unviewed ? <span className="session-row-unread" aria-hidden="true" /> : null}
            </span>
            <span id={statusId} className="inline-flex flex-none items-center gap-1">
                {failed ? (
                    <span className="text-[var(--app-badge-error-text)]" title={t('workbench.tasks.state.failed')}>
                        <CircleAlertIcon className="size-4" aria-hidden="true" />
                        <span className="sr-only">{t('workbench.tasks.state.failed')}</span>
                    </span>
                ) : null}
                <SessionRowStatus status={status} updatedAt={session.modifiedAt} t={t} />
                {unviewed ? <span className="sr-only">{t('sessions.kanban.unviewed')}</span> : null}
            </span>
        </button>
    )
    return (
        <li className="cupertino-session-row-item min-w-0">
            {props.onArchive ? (
                <SwipeArchiveRow label={t('session.action.archive')} onArchive={props.onArchive} revealOnHold>
                    <div className="cupertino-session-row-swipe-surface">{row}</div>
                </SwipeArchiveRow>
            ) : row}
        </li>
    )
}

/** One disclosure per open folder. Closing the folder resets it to the preview. */
function DirectorySessionRows(props: {
    sessions: MergedCodexSession[]
    previewLimit: number
    onArchiveNative?: (session: MergedCodexSession) => void
    selectedSessionId?: string | null
    unviewedSessionKeys?: ReadonlySet<string>
    onOpen: (session: MergedCodexSession) => void
}) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    // Keep active work, blocking questions and the current selection in view
    // without changing the relative order of the rows.
    const preview = new Set(props.sessions.filter(session =>
        (session.orderRunning ?? session.active) || getMergedSessionRowStatus(session).kind === 'pending'
        || (session.source === 'hapi' && session.id === props.selectedSessionId)
    ))
    for (const session of props.sessions) {
        if (preview.size >= props.previewLimit) break
        preview.add(session)
    }
    const hidden = props.sessions.length - preview.size
    const rows = expanded || !hidden ? props.sessions : props.sessions.filter(session => preview.has(session))
    return (
        <ul className="cupertino-session-group-list flex flex-col">
            {rows.map(session => (
                <MergedCodexSessionRow
                    key={session.key}
                    session={session}
                    selected={session.source === 'hapi' && session.id === props.selectedSessionId}
                    unviewed={props.unviewedSessionKeys?.has(session.key)}
                    t={t}
                    onOpen={() => props.onOpen(session)}
                    onArchive={session.source === 'native' && props.onArchiveNative ? () => props.onArchiveNative?.(session) : undefined}
                />
            ))}
            {hidden > 0 ? (
                <li>
                    <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(value => !value)}
                        className="cupertino-session-more flex min-h-11 w-full items-center justify-center gap-1 rounded-lg px-2.5 text-xs text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] touch-manipulation"
                    >
                        {expanded ? t('sessions.group.showLess') : t('recentCodex.showMore', { n: hidden })}
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                    </button>
                </li>
            ) : null}
        </ul>
    )
}

/** Keep already-visible rows in place without freezing their live session data. */
function useSessionOrderSnapshot(
    sessions: MergedCodexSession[],
    api: ApiClient,
    machineId: string | null,
    refreshRevision: number,
    autoPrioritize: boolean
): MergedCodexSession[] {
    const [priorityRevision, setPriorityRevision] = useState(0)
    const committed = useRef<{
        api: ApiClient
        machineId: string | null
        refreshRevision: number
        priorityRevision: number
        pending: boolean
        rows: Map<string, { orderAt: number; orderRunning: boolean }>
    } | null>(null)
    const ordered = useMemo(() => {
        const last = committed.current
        const rows = last?.api === api && last.machineId === machineId && last.refreshRevision === refreshRevision
            ? last.rows : null
        return sessions.map(session => {
            const previous = rows?.get(session.key)
            return {
                ...session,
                orderAt: previous?.orderAt ?? toEpochMilliseconds(session.modifiedAt),
                orderRunning: previous && last?.priorityRevision === priorityRevision ? previous.orderRunning : session.active
            }
        })
    }, [api, machineId, refreshRevision, priorityRevision, sessions])

    useLayoutEffect(() => {
        committed.current = {
            api, machineId, refreshRevision, priorityRevision,
            pending: ordered.some(session => session.orderRunning !== session.active),
            rows: new Map(ordered.map(({ key, orderAt, orderRunning }) => [key, { orderAt, orderRunning }]))
        }
    }, [api, machineId, ordered, refreshRevision, priorityRevision])

    // Batch only running/idle transitions. Activity timestamps must not shuffle
    // two concurrent sessions, and a busy event stream must not reset the clock.
    useEffect(() => {
        if (!autoPrioritize) return
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible' && committed.current?.pending) {
                setPriorityRevision(value => value + 1)
            }
        }, LIST_PRIORITY_INTERVAL_MS)
        return () => window.clearInterval(timer)
    }, [autoPrioritize, api, machineId, refreshRevision])
    return ordered
}

/**
 * Native Codex transcripts use the same list language as SHAPI sessions. In
 * merged mode (`hapiSessions` supplied), this is the complete three-day Codex
 * index; without it, the component keeps its standalone native-history mode.
 */
export function RecentCodexSessions(props: {
    api: ApiClient
    machineId: string | null
    onOpen: (session: CodexLocalSessionSummary) => void
    onOpenHapi?: (session: SessionSummary) => void
    /** Navigate to a managed session after a stale native action is rejected. */
    onOpenManagedSession?: (sessionId: string) => void
    hapiSessions?: SessionSummary[]
    hapiIsLoading?: boolean
    hapiIsFetching?: boolean
    /** The mobile sidebar stays mounted while a conversation covers it. */
    visible?: boolean
    /** Desktop keeps the sidebar visible even while reading a conversation. */
    isSessionsIndex?: boolean
    refreshRef?: Ref<() => void>
    selectedSessionId?: string | null
    /** Render as a non-scrolling section inside the main SHAPI session list. */
    embedded?: boolean
    /** Optional heading override used by source panels such as running. */
    title?: string
    /** Optional description override; pass null to keep the heading compact. */
    /** Hide the module heading when it is already clear from the page context. */
    hideHeader?: boolean
    /** Limit the list to native turns currently reported as processing. */
    onlyProcessing?: boolean
    /** Number of recent transcripts to request. Defaults to the product list size. */
    limit?: number
    /** Filter the displayed records to the recent window. */
    recentOnly?: boolean
    /** Current runner can publish native transcript changes over app SSE. */
    realtimeAvailable?: boolean
    /** Optional empty-state copy for filtered views such as running. */
    emptyMessage?: string
    /** Open the unsent composer in this directory. */
    onNewSessionInDirectory?: (directory: string) => void
    /** Switch the merged sessions index between its directory list and board. */
    viewMode?: 'list' | 'kanban'
    /** Optional controlled pins for embedded consumers. Hub pins take precedence. */
    pinnedSessionKeys?: ReadonlySet<string>
    /** Toggle controlled pins for embedded consumers. */
    onTogglePin?: (sessionKey: string) => void
}) {
    const { locale, t } = useTranslation()
    const localDay = useLocalDayKey()
    const dateLocale = locale === 'zh-CN' ? 'zh-CN' : 'en-US'
    const [pageVisible, setPageVisible] = useState(() => document.visibilityState === 'visible')
    const [relativeTimeNow, setRelativeTimeNow] = useState(() => Date.now())
    const nativeRealtime = useNativeCodexRealtime()
    const hasRealtimeUpdates = props.realtimeAvailable === true && nativeRealtime?.connected === true
    const queryClient = useQueryClient()
    const visible = props.visible !== false
    const listVisible = visible && pageVisible
    const browsing = visible && (props.isSessionsIndex ?? !props.selectedSessionId)
    const embedded = props.embedded ?? false
    const title = props.title ?? t('recentCodex.title')
    const onlyProcessing = props.onlyProcessing ?? false
    const isMerged = props.hapiSessions !== undefined
    const isCupertinoPresentation = isMerged && embedded
    const isKanban = props.viewMode === 'kanban'
    const monitorQuery = useMonitors(isCupertinoPresentation && isKanban ? props.api : null)
    const shouldFilterRecent = props.recentOnly ?? isMerged
    const { sessionDisplayDays } = useSessionDisplayRange()
    const { scale: listFontScale } = useSessionListFontScale()
    const { sessionPreviewLimit } = useSessionPreviewLimit()
    const windowMs = sessionDisplayDays * DAY_MS
    const limit = props.limit ?? (isMerged ? 100 : 5)
    const SectionIcon = onlyProcessing ? Activity : History
    const [sessions, setSessions] = useState<CodexLocalSessionSummary[]>([])
    const [sessionsOwner, setSessionsOwner] = useState<{ api: ApiClient; machineId: string } | null>(null)
    const currentSourceRef = useRef({ api: props.api, machineId: props.machineId })
    currentSourceRef.current = { api: props.api, machineId: props.machineId }
    const hasSshControlledSession = sessions.some((session) => session.controlledByCodexSsh === true)
    const [isLoading, setIsLoading] = useState(true)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null)
    // Keep directory disclosure choices local to this list.  A refresh should
    // update rows without unexpectedly reopening a directory the user closed.
    const [collapsedDirectories, setCollapsedDirectories] = useState<Set<string>>(() => new Set())
    const [collapsedSessionGroups, setCollapsedSessionGroups] = useState<Set<string>>(() => new Set())
    const toggleKanbanSection = (key: string) => setCollapsedSessionGroups(current => {
        const next = new Set(current)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
    })
    const sessionGroupsQuery = useSessionGroups(props.api)
    const sessionLabelsQuery = useSessionLabels(props.api)
    const autoExpandedSelectionRef = useRef<string | null>(null)
    const realtimeRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const realtimeListUpdateBatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const manualRefreshFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const mountedRef = useRef(true)
    // Each native request owns its overlay. A superseded response must not
    // roll back a newer fetch or an SSE row received while awaiting the RPC.
    const nativeRequest = useRef<Map<string, NativeCodexSessionListUpdate> | null>(null)
    const pendingRealtimeListUpdatesRef = useRef(new Map<string, NativeCodexSessionListUpdate>())
    const realtimeListUpdateBatchGenerationRef = useRef(0)
    const wasVisible = useRef(visible)
    const wasBrowsing = useRef(browsing)
    const wasConnected = useRef(hasRealtimeUpdates)
    const [manualRefreshFeedback, setManualRefreshFeedback] = useState<'idle' | 'loading' | 'success' | 'error'>('idle')
    const [orderRefreshRevision, setOrderRefreshRevision] = useState(0)
    const [reorderOnReturn, setReorderOnReturn] = useState(false)
    const [archivedSessionKeys, setArchivedSessionKeys] = useState<Set<string>>(() => new Set())
    const [archiveTarget, setArchiveTarget] = useState<{ machineId: string; sessionId: string; title: string } | null>(null)
    useEffect(() => {
        setArchivedSessionKeys(new Set())
        setArchiveTarget(null)
        return subscribeNativeCodexArchive((machineId, id) => {
            if (machineId !== props.machineId) return
            setArchivedSessionKeys(current => new Set(current).add(`native:${id}`))
            setSessions(current => current.filter(s => s.id !== id))
        })
    }, [props.api, props.machineId])
    const [optimisticSelection, setOptimisticSelection] = useState<{ id: string; previousId: string | null } | null>(null)
    const scrollContainerRef = useRef<HTMLElement | null>(null)
    const pendingScrollTopRef = useRef<number | null>(null)
    const scrollRestoreFramesRef = useRef<number[]>([])
    const sessionLastSeenState = useSessionLastSeenState()
    const kanbanRecentPreferences = useKanbanRecentPreferences()
    const kanbanRecentWindowMs = kanbanRecentPreferences.recentMinutes * 60 * 1000
    const selectedSessionId = optimisticSelection?.id ?? props.selectedSessionId

    useEffect(() => {
        if (!optimisticSelection) return
        if (
            (props.selectedSessionId ?? null) === optimisticSelection.id
            || (props.selectedSessionId ?? null) !== optimisticSelection.previousId
        ) {
            setOptimisticSelection(null)
        }
    }, [optimisticSelection, props.selectedSessionId])

    useLayoutEffect(() => {
        const scrollTop = pendingScrollTopRef.current
        const container = scrollContainerRef.current
        if (scrollTop === null || !container) return

        for (const frame of scrollRestoreFramesRef.current) window.cancelAnimationFrame(frame)
        scrollRestoreFramesRef.current = []
        container.scrollTop = scrollTop
        const firstFrame = window.requestAnimationFrame(() => {
            container.scrollTop = scrollTop
            const secondFrame = window.requestAnimationFrame(() => {
                container.scrollTop = scrollTop
                pendingScrollTopRef.current = null
                scrollRestoreFramesRef.current = []
            })
            scrollRestoreFramesRef.current.push(secondFrame)
        })
        scrollRestoreFramesRef.current.push(firstFrame)
    })

    useEffect(() => () => {
        for (const frame of scrollRestoreFramesRef.current) window.cancelAnimationFrame(frame)
    }, [])

    useEffect(() => {
        const sync = () => setPageVisible(document.visibilityState === 'visible')
        document.addEventListener('visibilitychange', sync)
        return () => document.removeEventListener('visibilitychange', sync)
    }, [])
    useEffect(() => {
        if (!listVisible) return
        setRelativeTimeNow(Date.now())
        const interval = window.setInterval(() => setRelativeTimeNow(Date.now()), 30_000)
        return () => window.clearInterval(interval)
    }, [listVisible])
    const visibleSessions = useMemo(
        () => onlyProcessing ? sessions.filter((session) => session.runState === 'processing') : sessions,
        [onlyProcessing, sessions]
    )
    const directoryGroups = useMemo(() => {
        if (isMerged) return []
        return groupRecentCodexSessionsByDirectory(shouldFilterRecent
            ? visibleSessions.filter((session) => nativeSessionNeedsAttention(session)
                || isRecentCodexSession(session.modifiedAt, relativeTimeNow, windowMs))
            : visibleSessions).map(group => ({ ...group, sessions: group.sessions.map(toNativeMergedSession) }))
    }, [isMerged, shouldFilterRecent, visibleSessions, relativeTimeNow, windowMs])
    const liveMergedSessions = useMemo(
        () => isMerged
            ? mergeRecentCodexSessions(props.hapiSessions ?? [], visibleSessions, { now: relativeTimeNow, windowMs })
                .filter((session) => !archivedSessionKeys.has(session.key))
            : [],
        [archivedSessionKeys, isMerged, props.hapiSessions, relativeTimeNow, visibleSessions, windowMs]
    )
    const mergedSessions = useSessionOrderSnapshot(liveMergedSessions, props.api, props.machineId, orderRefreshRevision,
        listVisible && isMerged && !isKanban && !reorderOnReturn)
    const monitorBadgesBySessionKey = useMemo(() => new Map(
        mergedSessions.flatMap((session) => {
            const badge = getMonitorSessionBadgeKind(session, monitorQuery.monitors, props.machineId)
            return badge ? [[session.key, badge] as const] : []
        })
    ), [mergedSessions, monitorQuery.monitors, props.machineId])
    const pinTargets = useMemo((): SessionPinTarget[] => mergedSessions.flatMap(session => {
        const metadata = session.hapiSession?.metadata
        const machineId = session.source === 'hapi' ? metadata?.machineId : props.machineId
        const nativeId = metadata?.agentSessionId?.trim()
        if (session.source === 'hapi') {
            return [{
                key: session.key,
                source: nativeId && machineId
                    ? { type: 'native-codex' as const, machineId, codexSessionId: nativeId }
                    : { type: 'managed' as const, sessionId: session.id },
                legacyKeys: [session.key]
            }]
        }
        return machineId && sessionsOwner?.api === props.api && sessionsOwner.machineId === machineId ? [{
            key: session.key,
            source: { type: 'native-codex' as const, machineId, codexSessionId: session.id },
            // Legacy native keys contain no machine identity. Keep those local
            // records untouched rather than guessing which machine owns them.
            legacyKeys: []
        }] : []
    }), [mergedSessions, props.api, props.machineId, sessionsOwner])
    const sessionPins = useSessionPins(props.api, pinTargets)
    const kanbanOrder = useKanbanOrder(props.api, isMerged && props.viewMode === 'kanban')
    const [orderDrawerOpen, setOrderDrawerOpen] = useState(false)
    const pinnedSessionKeys = sessionPins.enabled ? sessionPins.pinnedSessionKeys : props.pinnedSessionKeys
    const onTogglePin = sessionPins.enabled ? sessionPins.togglePinnedSessionKey : props.onTogglePin
    const completedDirectoryColors = useMemo(
        () => assignCompletedSessionDirectoryColors(
            mergedSessions
                .filter((session) => getMergedCodexKanbanStatus(session) === 'completed')
                .map((session) => session.cwd)
        ),
        [mergedSessions]
    )
    const sessionGroupsByKey = useMemo(() => {
        const assignments = new Map<string, SessionGroup>()
        for (const session of mergedSessions) {
            const nativeId = session.hapiSession?.metadata?.agentSessionId
            const nativeMachineId = session.hapiSession?.metadata?.machineId ?? props.machineId
            const nativeAlias = nativeId && nativeMachineId
                ? { type: 'native-codex' as const, machineId: nativeMachineId, codexSessionId: nativeId }
                : undefined
            const source = session.source === 'hapi'
                ? { type: 'managed' as const, sessionId: session.id }
                : props.machineId
                    ? { type: 'native-codex' as const, machineId: props.machineId, codexSessionId: session.id }
                    : null
            if (!source) continue
            const group = resolveSessionGroup(sessionGroupsQuery.data, source, nativeAlias)
            if (group) assignments.set(session.key, group)
        }
        return assignments
    }, [mergedSessions, props.machineId, sessionGroupsQuery.data])
    const sessionLabelTargetsByKey = useMemo(() => {
        const targets = new Map<string, { source: SessionLabelSource; nativeAlias?: SessionLabelSource }>()
        for (const session of mergedSessions) {
            const nativeId = session.hapiSession?.metadata?.agentSessionId
            const nativeMachineId = session.hapiSession?.metadata?.machineId ?? props.machineId
            const nativeAlias = nativeId && nativeMachineId
                ? { type: 'native-codex' as const, machineId: nativeMachineId, codexSessionId: nativeId }
                : undefined
            if (session.source === 'hapi') {
                targets.set(session.key, { source: { type: 'managed', sessionId: session.id }, nativeAlias })
            } else if (props.machineId) {
                targets.set(session.key, { source: { type: 'native-codex', machineId: props.machineId, codexSessionId: session.id } })
            }
        }
        return targets
    }, [mergedSessions, props.machineId])
    const sessionLabelsByKey = useMemo(() => {
        const labels = new Map<string, string>()
        for (const [key, target] of sessionLabelTargetsByKey) {
            const label = resolveSessionLabel(sessionLabelsQuery.data, target.source, target.nativeAlias)
            if (label) labels.set(key, label)
        }
        return labels
    }, [sessionLabelTargetsByKey, sessionLabelsQuery.data])
    const mergedDirectoryGroups = useMemo(
        () => groupMergedCodexSessionsByDirectory(mergedSessions),
        [mergedSessions]
    )
    const kanbanGroups = useMemo(
        () => groupMergedCodexSessionsForKanban(
            mergedSessions,
            pinnedSessionKeys,
            sessionLastSeenState.lastSeenAtBySession,
            relativeTimeNow,
            sessionGroupsByKey,
            {
                recentWindowMs: kanbanRecentWindowMs,
                autoRemoveOnOpen: kanbanRecentPreferences.autoRemoveOnOpen
            }
        ),
        [kanbanRecentPreferences.autoRemoveOnOpen, kanbanRecentWindowMs, mergedSessions, pinnedSessionKeys, relativeTimeNow, sessionLastSeenState.lastSeenAtBySession, sessionGroupsByKey]
    )
    const unviewedSessionKeys = useMemo(() => new Set(
        mergedSessions
            .filter(session => isMergedCodexSessionUnviewed(
                session,
                sessionLastSeenState.lastSeenAtBySession,
                relativeTimeNow,
                kanbanRecentWindowMs,
                kanbanRecentPreferences.autoRemoveOnOpen
            ))
            .map(session => session.key)
    ), [kanbanRecentPreferences.autoRemoveOnOpen, kanbanRecentWindowMs, mergedSessions, relativeTimeNow, sessionLastSeenState.lastSeenAtBySession])
    const completedTimelineGroups = useMemo(() => {
        const completed = kanbanGroups.find((group) => group.id === 'completed')?.sessions ?? []
        return groupMergedCodexCompletedTimeline(completed, new Date(), dateLocale, {
            today: t('shares.timeline.today'),
            yesterday: t('shares.timeline.yesterday'),
            daysAgo: (days) => t('shares.timeline.daysAgo', { days })
        })
    }, [dateLocale, kanbanGroups, localDay, t])
    const orderedKanbanGroups = sortKanbanLanes(kanbanGroups, normalizeKanbanOrder(
        kanbanOrder.data?.order ?? [], sessionGroupsQuery.data?.groups.map(group => group.id) ?? [...sessionGroupsByKey.values()].map(group => group.id)
    ))
    const sortableLanes = orderedKanbanGroups.filter(group => group.id !== 'processing' && group.id !== 'completed' && (!group.customGroup || group.sessions.length > 0)).map(group => {
        const presentation = KANBAN_GROUP_PRESENTATION[group.customGroup ? 'completed' : group.id as BuiltInKanbanGroupId]
        const Icon = presentation.Icon
        return { id: group.id, label: group.customGroup?.name ?? t(presentation.labelKey), icon: group.customGroup ? <span>{group.customGroup.emoji}</span> : <Icon className="h-4 w-4" /> }
    })

    const directoryGroupsForDisclosure = isMerged ? mergedDirectoryGroups : directoryGroups

    const toggleDirectory = useCallback((directory: string | null) => {
        const key = getDirectoryKey(directory)
        setCollapsedDirectories((current) => {
            const next = new Set(current)
            if (next.has(key)) {
                next.delete(key)
            } else {
                next.add(key)
            }
            return next
        })
    }, [])

    // Do not leave disclosure state for directories that are no longer present,
    // and make sure opening a selected SHAPI session never leaves it hidden.
    useEffect(() => {
        const knownKeys = new Set(directoryGroupsForDisclosure.map((group) => getDirectoryKey(group.directory)))
        setCollapsedDirectories((current) => {
            let changed = false
            const next = new Set<string>()
            for (const key of current) {
                if (knownKeys.has(key)) next.add(key)
                else changed = true
            }
            return changed ? next : current
        })

        if (!selectedSessionId || !isMerged) {
            autoExpandedSelectionRef.current = null
            return
        }
        const selectedGroup = mergedDirectoryGroups.find((group) => group.sessions.some((session) => (
            session.source === 'hapi' && session.id === selectedSessionId
        )))
        if (!selectedGroup) return

        const selectionKey = `${selectedSessionId}:${getDirectoryKey(selectedGroup.directory)}`
        if (autoExpandedSelectionRef.current === selectionKey) return
        autoExpandedSelectionRef.current = selectionKey
        const directoryKey = getDirectoryKey(selectedGroup.directory)
        setCollapsedDirectories((current) => {
            if (!current.has(directoryKey)) return current
            const next = new Set(current)
            next.delete(directoryKey)
            return next
        })
    }, [directoryGroupsForDisclosure, isMerged, mergedDirectoryGroups, selectedSessionId])

    const refresh = useCallback(async (forceRefresh = false): Promise<boolean> => {
        const updates = new Map<string, NativeCodexSessionListUpdate>()
        nativeRequest.current = updates
        setIsLoading(true)
        setLoadError(null)
        const machineId = props.machineId
        if (!machineId) {
            nativeRequest.current = null
            setSessions([])
            setIsLoading(false)
            return false
        }
        try {
            const response = isMerged
                ? await props.api.getCodexSessions({
                    machineId,
                    limit,
                    ...(forceRefresh ? { forceRefresh: true } : {})
                })
                : await props.api.getCodexSessions({
                    machineId,
                    limit,
                    excludeHapiInitiated: true,
                    ...(forceRefresh ? { forceRefresh: true } : {})
                })
            if (nativeRequest.current !== updates) return false
            if (currentSourceRef.current.api !== props.api || currentSourceRef.current.machineId !== machineId) return false
            setSessionsOwner({ api: props.api, machineId })
            setSessions(Array.from(updates.values()).reduce(
                (next, update) => applyNativeCodexSessionListUpdate(next, update, limit, {
                    excludeHapiInitiated: !isMerged
                }),
                response.sessions
            ))
            setLastUpdatedAt(Date.now())
            return true
        } catch (error) {
            if (nativeRequest.current === updates) setLoadError(error instanceof Error ? error.message : String(error))
            return false
        } finally {
            if (nativeRequest.current === updates) {
                nativeRequest.current = null
                setIsLoading(false)
            }
        }
    }, [isMerged, limit, props.api, props.machineId])

    const isDefaultNamespaceUnavailable = loadError !== null && (
        loadError.includes('Codex transcript import is not available outside the default namespace')
        || loadError.includes('default namespace')
        || loadError.includes('默认命名空间')
    )

    const refreshManaged = useCallback(async () => {
        if (!isMerged) return
        // On mobile this child effect can run before the parent query observer
        // is enabled again. Mark the cache stale even if it is still passive.
        await queryClient.invalidateQueries(
            { queryKey: queryKeys.sessions, exact: true },
            { cancelRefetch: false }
        )
    }, [isMerged, queryClient])

    useEffect(() => {
        const returning = browsing && !wasBrowsing.current
        const leaving = !browsing && wasBrowsing.current
        const revealed = visible && !wasVisible.current
        wasVisible.current = visible
        wasBrowsing.current = browsing
        if (!browsing) setReorderOnReturn(false)
        if (!visible || leaving) return
        if (returning) setReorderOnReturn(true)
        if (returning || revealed) void refreshManaged()
        void refresh(returning || revealed)
    }, [browsing, visible, refresh, refreshManaged])

    // The two sources can finish in either order. Rebase only after the
    // managed observer has rendered its response as well as the native one.
    useLayoutEffect(() => {
        if (!reorderOnReturn || !browsing || isLoading || props.hapiIsFetching) return
        setOrderRefreshRevision(revision => revision + 1)
        setReorderOnReturn(false)
    }, [reorderOnReturn, browsing, isLoading, props.hapiIsFetching])

    // App already reconciles managed sessions on SSE connect.
    useEffect(() => {
        if (visible && hasRealtimeUpdates && !wasConnected.current) void refresh(true)
        wasConnected.current = hasRealtimeUpdates
    }, [hasRealtimeUpdates, visible, refresh])

    useEffect(() => {
        const machineId = props.machineId
        if (!machineId || !visible) {
            return
        }

        const batchGeneration = realtimeListUpdateBatchGenerationRef.current
        const flushRealtimeListUpdates = () => {
            realtimeListUpdateBatchTimerRef.current = null
            scheduleBackgroundWork(() => {
                if (
                    !mountedRef.current
                    || realtimeListUpdateBatchGenerationRef.current !== batchGeneration
                ) {
                    return
                }

                const updates = Array.from(pendingRealtimeListUpdatesRef.current.values())
                pendingRealtimeListUpdatesRef.current.clear()
                if (updates.length === 0) return

                setSessions((current) => updates.reduce(
                    (next, update) => applyNativeCodexSessionListUpdate(next, update, limit, {
                        excludeHapiInitiated: !isMerged
                    }),
                    current
                ))
                setLastUpdatedAt(Date.now())
            })
        }

        const scheduleRealtimeListUpdateBatch = () => {
            if (realtimeListUpdateBatchTimerRef.current) return
            realtimeListUpdateBatchTimerRef.current = setTimeout(
                flushRealtimeListUpdates,
                NATIVE_CODEX_LIST_UPDATE_BATCH_MS
            )
        }

        const unsubscribe = subscribeNativeCodexSessionUpdated((event) => {
            if (event.machineId !== machineId) {
                return
            }
            const update = getNativeCodexSessionListUpdate(event)
            if (update) {
                nativeRequest.current?.set(update.id, update)
                pendingRealtimeListUpdatesRef.current.set(update.id, update)
                scheduleRealtimeListUpdateBatch()
                return
            }
            if (realtimeRefreshTimerRef.current) {
                clearTimeout(realtimeRefreshTimerRef.current)
            }
            realtimeRefreshTimerRef.current = setTimeout(() => {
                realtimeRefreshTimerRef.current = null
                void refresh(true)
            }, 100)
        })

        return () => {
            unsubscribe()
            realtimeListUpdateBatchGenerationRef.current += 1
            if (realtimeRefreshTimerRef.current) {
                clearTimeout(realtimeRefreshTimerRef.current)
                realtimeRefreshTimerRef.current = null
            }
            if (realtimeListUpdateBatchTimerRef.current) {
                clearTimeout(realtimeListUpdateBatchTimerRef.current)
                realtimeListUpdateBatchTimerRef.current = null
            }
            pendingRealtimeListUpdatesRef.current.clear()
        }
    }, [isMerged, limit, props.machineId, refresh, visible])

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
            nativeRequest.current = null
            if (manualRefreshFeedbackTimerRef.current) {
                clearTimeout(manualRefreshFeedbackTimerRef.current)
                manualRefreshFeedbackTimerRef.current = null
            }
        }
    }, [])

    const handleManualRefresh = useCallback(async () => {
        if (manualRefreshFeedback === 'loading') return
        if (manualRefreshFeedbackTimerRef.current) {
            clearTimeout(manualRefreshFeedbackTimerRef.current)
            manualRefreshFeedbackTimerRef.current = null
        }
        setManualRefreshFeedback('loading')
        const [refreshed] = await Promise.all([
            refresh(true),
            refreshManaged(),
            isMerged && queryClient.refetchQueries({ queryKey: queryKeys.machines, exact: true }, { cancelRefetch: false })
        ])
        if (!mountedRef.current) return

        if (refreshed) setOrderRefreshRevision(revision => revision + 1)
        setManualRefreshFeedback(refreshed ? 'success' : 'error')
        manualRefreshFeedbackTimerRef.current = window.setTimeout(() => {
            if (mountedRef.current) setManualRefreshFeedback('idle')
        }, 720)
    }, [isMerged, manualRefreshFeedback, queryClient, refresh, refreshManaged])
    useImperativeHandle(props.refreshRef, () => handleManualRefresh, [handleManualRefresh])

    const handleArchived = useCallback((session: MergedCodexSession) => {
        setArchivedSessionKeys((current) => new Set(current).add(session.key))
        if (session.source === 'native') {
            setSessions((current) => current.filter((candidate) => candidate.id !== session.id))
            void refresh(true)
        }
    }, [refresh])
    const openManagedSession = useCallback(async (nativeSessionId: string): Promise<boolean> => {
        if (!props.machineId || !props.onOpenManagedSession) return false
        try {
            const target = await props.api.getCodexManagedSessionTarget(nativeSessionId, props.machineId)
            if (!target.sessionId) return false
            props.onOpenManagedSession(target.sessionId)
            return true
        } catch {
            return false
        }
    }, [props.api, props.machineId, props.onOpenManagedSession])

    const handleOpenMergedSession = useCallback((session: MergedCodexSession) => {
        if (isCupertinoPresentation && window.innerWidth >= 1024) {
            pendingScrollTopRef.current = scrollContainerRef.current?.scrollTop ?? null
        }
        if (session.source === 'hapi' && isCupertinoPresentation) {
            setOptimisticSelection({ id: session.id, previousId: props.selectedSessionId ?? null })
        }
        if (kanbanRecentPreferences.autoRemoveOnOpen) {
            markSessionSeen(getMergedCodexSessionSeenKey(session), session.modifiedAt)
        }
        if (session.source === 'hapi') {
            if (!session.hapiSession) return
            props.onOpenHapi?.(session.hapiSession)
            return
        }
        if (session.nativeSession) {
            props.onOpen(session.nativeSession)
        }
    }, [isCupertinoPresentation, kanbanRecentPreferences.autoRemoveOnOpen, props.onOpen, props.onOpenHapi, props.selectedSessionId])

    // A watcher-capable Runner updates the in-memory index even if the browser
    // loses SSE. Keep fast SSH/status checks without walking all JSONLs every 5s.
    const lastReconcile = useRef(Date.now())
    // An open global stream does not guarantee delivery of every runner's
    // status. Reconcile on a fixed clock: unrelated SSE patches continually
    // renew the query's staleTime and must not postpone recovery forever.
    useEffect(() => {
        if (!visible) return
        const foreground = () => document.visibilityState === 'visible' && navigator.onLine !== false
        const managedTimer = isMerged ? window.setInterval(() => {
            if (foreground()) void refreshManaged()
        }, nativeRealtime?.connected ? MANAGED_LIST_RECONCILE_MS : NATIVE_CODEX_LIST_FALLBACK_REFRESH_INTERVAL_MS) : undefined
        const reconcileNative = () => {
            if (!foreground() || nativeRequest.current) return
            const now = Date.now()
            const force = !props.realtimeAvailable || now - lastReconcile.current >= NATIVE_LIST_RECONCILE_MS
            if (force) lastReconcile.current = now
            void refresh(force)
        }
        const nativeTimer = props.machineId ? window.setInterval(reconcileNative,
            hasRealtimeUpdates && !hasSshControlledSession ? NATIVE_LIST_RECONCILE_MS : NATIVE_CODEX_LIST_FALLBACK_REFRESH_INTERVAL_MS) : undefined

        let resumeTimer: number | undefined
        const resume = () => {
            window.clearTimeout(resumeTimer)
            if (!foreground()) return
            resumeTimer = window.setTimeout(() => {
                if (!foreground()) return
                void refreshManaged()
                reconcileNative()
            }, 150)
        }
        window.addEventListener('focus', resume)
        window.addEventListener('online', resume)
        document.addEventListener('visibilitychange', resume)
        return () => {
            window.clearInterval(managedTimer)
            window.clearInterval(nativeTimer)
            window.clearTimeout(resumeTimer)
            window.removeEventListener('focus', resume)
            window.removeEventListener('online', resume)
            document.removeEventListener('visibilitychange', resume)
        }
    }, [hasRealtimeUpdates, hasSshControlledSession, isMerged, nativeRealtime?.connected, props.machineId, props.realtimeAvailable, refresh, refreshManaged, visible])

    const hasRows = (isMerged ? mergedSessions.length : directoryGroups.length) > 0
    const busy = isLoading || Boolean(props.hapiIsLoading)
    const refreshIcon = manualRefreshFeedback === 'success'
        ? CircleCheck
        : manualRefreshFeedback === 'error'
            ? CircleAlert
            : isLoading || manualRefreshFeedback === 'loading'
                ? LoaderCircle
                : RefreshIconNode

    return (
        <section
            ref={scrollContainerRef}
            style={{ '--session-list-font-scale': listFontScale } as CSSProperties}
            className={embedded
                ? 'cupertino-session-list app-scroll-y flex min-h-0 w-full flex-1 flex-col px-4 pb-3 pt-1 sm:px-6 [font-family:var(--app-control-font-family)]'
                : 'cupertino-session-list flex min-h-0 w-full flex-1 flex-col px-4 pb-4 pt-3 sm:px-6 [font-family:var(--app-control-font-family)]'}
            aria-label={title}
            aria-busy={busy || undefined}
            data-testid="recent-codex-sessions"
            data-session-list-presentation={isCupertinoPresentation ? 'cupertino' : undefined}
            data-session-list-view={isCupertinoPresentation ? (props.viewMode ?? 'list') : undefined}
        >
            {!props.hideHeader ? (
                <div className={`flex items-center justify-between gap-3 ${embedded ? '' : 'pr-10'}`}>
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--app-hint)]">
                            <SectionIcon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <h2 className="min-w-0 truncate text-xs font-semibold uppercase tracking-[0.08em] text-[var(--app-hint)]">{title}</h2>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {lastUpdatedAt ? (
                            <span className="sr-only" aria-live="polite">
                                {t('recentCodex.updated', { time: formatRelativeTime(lastUpdatedAt, t) ?? formatTimestamp(lastUpdatedAt) })}
                            </span>
                        ) : null}
                        <button
                            type="button"
                            onClick={() => void handleManualRefresh()}
                            disabled={isLoading || !props.machineId}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] disabled:cursor-not-allowed disabled:opacity-45"
                            aria-label={t('recentCodex.refresh')}
                            title={t('recentCodex.refresh')}
                        >
                            <MotionIcon
                                icon={toMotionIcon(refreshIcon)}
                                className={`h-3.5 w-3.5 ${isLoading || manualRefreshFeedback === 'loading' ? 'motion-safe:animate-spin' : ''}`}
                                data-motion-icon={manualRefreshFeedback === 'success'
                                    ? 'check'
                                    : manualRefreshFeedback === 'error'
                                        ? 'alert'
                                        : isLoading || manualRefreshFeedback === 'loading'
                                            ? 'loader'
                                            : 'refresh'}
                            />
                        </button>
                    </div>
                </div>
            ) : null}

            {sessionPins.error ? <div className="px-3 py-2 text-sm text-red-600" role="alert">{sessionPins.error.message}</div> : null}
            {loadError ? (
                <div className={isDefaultNamespaceUnavailable
                    ? 'cupertino-session-callout mt-2 flex items-center justify-between gap-3 rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-xs text-[var(--app-hint)]'
                    : 'cupertino-session-callout mt-2 flex items-center justify-between gap-3 rounded-lg border border-red-500/20 bg-red-500/5 px-2.5 py-2 text-xs text-red-600'} role="status" data-session-callout-tone={isDefaultNamespaceUnavailable ? 'warning' : 'error'}>
                    <span className="min-w-0 break-words">
                        {isDefaultNamespaceUnavailable ? t('recentCodex.defaultNamespaceOnly') : loadError}
                    </span>
                    {isDefaultNamespaceUnavailable ? null : (
                        <button
                            type="button"
                            onClick={() => void handleManualRefresh()}
                            className="shrink-0 font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
                        >
                            {t('recentCodex.retry')}
                        </button>
                    )}
                </div>
            ) : null}

            {busy && !hasRows ? (
                <SessionListLoadingSkeleton viewMode={props.viewMode} label={t('loading')} />
            ) : !props.machineId ? (
                <div className="cupertino-session-state mt-3 px-2 py-2 text-xs leading-5 text-[var(--app-hint)]">
                    {t('recentCodex.runnerRequired')}
                </div>
            ) : loadError && !hasRows ? null : !hasRows ? (
                <div className="cupertino-session-state mt-3 px-2 py-2 text-xs leading-5 text-[var(--app-hint)]">
                    {props.emptyMessage ?? t('recentCodex.empty')}
                </div>
            ) : isMerged && props.viewMode === 'kanban' ? (
                <div
                    className={embedded
                        ? 'cupertino-session-board mt-1 flex min-h-0 flex-col gap-4 pb-3'
                        : 'mt-4 flex min-h-0 flex-col gap-4 overflow-y-auto pb-3 pr-1'}
                    data-testid="session-kanban-board"
                >
                    {orderedKanbanGroups
                        .filter((group) => group.id !== 'completed' && group.sessions.length > 0)
                        .map((group) => {
                        const presentation = KANBAN_GROUP_PRESENTATION[group.customGroup ? 'completed' : group.id as BuiltInKanbanGroupId]
                        const GroupIcon = presentation.Icon
                        const collapsible = group.id !== 'processing' && group.id !== 'pending'
                        const collapsed = collapsible && collapsedSessionGroups.has(group.id)
                        return (
                            <section key={group.id} className="min-w-0" data-kanban-group={group.id}>
                                <div className="cupertino-kanban-heading flex items-center gap-2 px-1">
                                    {!group.customGroup && group.id !== 'processing' ? (
                                        <GroupIcon
                                            className={`h-3.5 w-3.5 shrink-0 ${presentation.iconClassName}`}
                                            {...(group.id === 'pinned' ? { fill: 'currentColor' } : {})}
                                            aria-hidden="true"
                                            data-kanban-group-icon={group.id}
                                        />
                                    ) : null}
                                    <h2 className={KANBAN_HEADING_CLASS_NAME}>
                                        {collapsible ? (
                                            <button
                                                type="button"
                                                className="flex min-h-11 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                                aria-expanded={!collapsed}
                                                onClick={() => toggleKanbanSection(group.id)}
                                            >
                                                {group.customGroup ? <span aria-hidden="true">{group.customGroup.emoji}</span> : null}
                                                <span>{group.customGroup?.name ?? t(presentation.labelKey)}</span>
                                                {collapsed ? <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                                            </button>
                                        ) : group.id === 'processing' ? (
                                            <SessionThinkingIndicator label={t(presentation.labelKey)} compact showElapsed={false} />
                                        ) : t(presentation.labelKey)}
                                    </h2>
                                </div>
                                {!collapsed ? <ul className="cupertino-kanban-card-column mt-1 flex flex-col gap-2.5" data-kanban-card-column>
                                    {group.sessions.map((session) => (
                                        <KanbanSessionCard listVisible={listVisible}
                                            key={session.key}
                                            api={props.api}
                                            machineId={props.machineId}
                                            session={session}
                                            selected={session.source === 'hapi' && session.id === selectedSessionId}
                                            pinned={pinnedSessionKeys?.has(session.key) ?? false}
                                            dateLocale={dateLocale}
                                            now={relativeTimeNow}
                                            recentWindowMs={kanbanRecentWindowMs}
                                            directoryColor={getAssignedCompletedSessionDirectoryColor(completedDirectoryColors, session.cwd)}
                                            sessionGroup={sessionGroupsByKey.get(session.key)}
                                            sessionLabel={sessionLabelsByKey.get(session.key)}
                                            unviewed={unviewedSessionKeys.has(session.key)}
                                            labelTarget={sessionLabelTargetsByKey.get(session.key)}
                                            monitorBadge={monitorBadgesBySessionKey.get(session.key)}
                                            t={t}
                                            onTogglePin={onTogglePin ? () => onTogglePin(session.key) : undefined}
                                            onArchived={handleArchived}
                                            onOpen={() => handleOpenMergedSession(session)}
                                            onOpenManagedSession={openManagedSession}
                                        />
                                    ))}
                                </ul> : null}
                            </section>
                        )
                    })}
                    {completedTimelineGroups.length > 0 ? (
                        <section className="min-w-0" data-kanban-group="completed">
                            <div className="cupertino-kanban-date-groups" data-kanban-card-column>
                                <div className="space-y-4">
                                    {completedTimelineGroups.map((group) => (
                                        <section key={group.key} data-kanban-date-group={group.key}>
                                            <h3 className={`cupertino-kanban-date-heading flex min-h-6 items-center gap-2 px-1 ${KANBAN_HEADING_CLASS_NAME}`}>
                                                <button type="button" className="flex min-h-11 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]" aria-expanded={!collapsedSessionGroups.has(`date:${group.key}`)} onClick={() => toggleKanbanSection(`date:${group.key}`)}>
                                                <span aria-hidden="true" className="shrink-0 font-normal" data-kanban-date-emoji>{getKanbanDateEmoji(group.key)}</span>
                                                <span>{group.label}</span>
                                                {collapsedSessionGroups.has(`date:${group.key}`) ? <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
                                                </button>
                                            </h3>
                                            {!collapsedSessionGroups.has(`date:${group.key}`) ? <ul className="cupertino-kanban-card-column mt-1 flex flex-col gap-2.5">
                                                {group.shares.map((session) => (
                                                    <KanbanSessionCard listVisible={listVisible}
                                                        key={session.key}
                                                        api={props.api}
                                                        machineId={props.machineId}
                                                        session={session}
                                                        selected={session.source === 'hapi' && session.id === selectedSessionId}
                                                        pinned={pinnedSessionKeys?.has(session.key) ?? false}
                                                        dateLocale={dateLocale}
                                                        now={relativeTimeNow}
                                                        recentWindowMs={kanbanRecentWindowMs}
                                                        directoryColor={getAssignedCompletedSessionDirectoryColor(completedDirectoryColors, session.cwd)}
                                                        sessionGroup={sessionGroupsByKey.get(session.key)}
                                                        sessionLabel={sessionLabelsByKey.get(session.key)}
                                                        unviewed={unviewedSessionKeys.has(session.key)}
                                                        labelTarget={sessionLabelTargetsByKey.get(session.key)}
                                                        monitorBadge={monitorBadgesBySessionKey.get(session.key)}
                                                        t={t}
                                                        onTogglePin={onTogglePin ? () => onTogglePin(session.key) : undefined}
                                                        onArchived={handleArchived}
                                                        onOpen={() => handleOpenMergedSession(session)}
                                                        onOpenManagedSession={openManagedSession}
                                                    />
                                                ))}
                                            </ul> : null}
                                        </section>
                                    ))}
                                </div>
                            </div>
                        </section>
                    ) : null}
                    <button type="button" className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl text-sm text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] focus-visible:ring-2 focus-visible:ring-[var(--app-link)]" onClick={() => setOrderDrawerOpen(true)}>
                        <ArrowDownUp className="h-4 w-4" aria-hidden="true" />{t('kanbanOrder.title')}
                    </button>
                    {orderDrawerOpen ? <KanbanOrderDrawer key={kanbanOrderQueryKey(props.api).join(':')} lanes={sortableLanes} revision={kanbanOrder.data?.revision ?? 0} ready={Boolean(kanbanOrder.data) && !kanbanOrder.isError} saving={kanbanOrder.saving} onSave={kanbanOrder.save} onRetry={() => { void kanbanOrder.refetch() }} onClose={() => setOrderDrawerOpen(false)} /> : null}
                </div>
            ) : (
                <div className={embedded
                    ? `cupertino-session-groups ${isMerged ? 'mt-1' : 'mt-3'} flex shrink-0 flex-col gap-1`
                    : 'cupertino-session-groups mt-4 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1'}>
                    {directoryGroupsForDisclosure.map((group) => {
                        const directoryLabel = group.directory
                            ? getDirectoryDisplayName(group.directory)
                            : t('recentCodex.noDirectory')
                        const directoryKey = getDirectoryKey(group.directory)
                        const collapsed = collapsedDirectories.has(directoryKey)
                        return (
                            <section key={directoryKey} className="cupertino-session-directory-group min-w-0 shrink-0 py-1" data-directory={directoryKey} data-directory-collapsed={collapsed || undefined}>
                                <DirectoryGroupHeader listVisible={listVisible}
                                    directory={group.directory}
                                    label={directoryLabel}
                                    machineId={props.machineId}
                                    api={props.api}
                                    collapsed={collapsed}
                                    hasPending={collapsed && group.sessions.some(session => getMergedSessionRowStatus(session).kind === 'pending')}
                                    onToggle={() => toggleDirectory(group.directory)}
                                    onNewSessionInDirectory={props.onNewSessionInDirectory}
                                    t={t}
                                />
                                {!collapsed ? (
                                    <div className="collapsible-panel" data-open>
                                        <div className="collapsible-inner">
                                            <DirectorySessionRows
                                                key={props.machineId}
                                                sessions={group.sessions}
                                                previewLimit={sessionPreviewLimit}
                                                onArchiveNative={props.machineId ? session => {
                                                    if (props.machineId) setArchiveTarget({ machineId: props.machineId, sessionId: session.id, title: session.title })
                                                } : undefined}
                                                selectedSessionId={selectedSessionId}
                                                unviewedSessionKeys={isMerged ? unviewedSessionKeys : undefined}
                                                onOpen={isMerged ? handleOpenMergedSession : session => {
                                                    if (session.nativeSession) props.onOpen(session.nativeSession)
                                                }}
                                            />
                                        </div>
                                    </div>
                                ) : null}
                            </section>
                        )
                    })}
                </div>
            )}
            {archiveTarget && archiveTarget.machineId === props.machineId ? (
                <NativeCodexArchiveDialog api={props.api} {...archiveTarget} onClose={() => setArchiveTarget(null)} />
            ) : null}
        </section>
    )
}
