import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ThreadPrimitive } from '@assistant-ui/react'
import type { ApiClient } from '@/api/client'
import type { DecryptedMessage, SessionMetadataSummary } from '@/types/api'
import type { ChatBlock } from '@/chat/types'
import { getConversationMessageAnchorId } from '@/chat/outline'
import { canLoadPageWithoutTrimming } from '@/lib/message-window-store'
import { takeQuickSwitchReadingPosition, type QuickSwitchReadingPosition } from '@/lib/recent-session-switch'
import { HappyChatProvider, type HappyChatFileLinkTarget } from '@/components/AssistantChat/context'
import { HappyAssistantMessage } from '@/components/AssistantChat/messages/AssistantMessage'
import { HappyUserMessage } from '@/components/AssistantChat/messages/UserMessage'
import { HappySystemMessage } from '@/components/AssistantChat/messages/SystemMessage'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/Spinner'
import { useTerminalToolDisplayMode } from '@/hooks/useTerminalToolDisplayMode'
import {
    closeAutoExpandedToolGroups,
    shouldCloseAutoExpandedToolGroups,
    type ToolGroupExpansionState,
    type ToolGroupExpansionStates
} from '@/components/ToolCard/toolGroupExpansion'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { MOBILE_LAYOUT_CONTRACT } from '@/lib/mobileLayoutContract'
import { QuestionNavigator, type QuestionNavigation } from './QuestionNavigator'
export { ConversationOutlinePanel } from './QuestionNavigator'
import { ArrowDownIcon } from '@/components/icons'
import { SessionDetailStatusNotice } from '@/components/SessionDetailStatusNotice'
import { ImageGalleryProvider } from '@/components/image-preview-gallery'
import { useSessionImage } from './useSessionImage'
import { TurnSpeedProvider } from './TurnSpeedFootnote'
import { getTurnSpeeds } from './turn-speed'
import { buildTurnChanges } from '@/components/session-details/turnChanges'

type ScrollAnchor = {
    id: string
    topOffset?: number
    bottomOffset?: number
    element?: HTMLElement
}

type PendingScrollRestore = {
    anchor: ScrollAnchor | null
    scrollTop: number
    scrollHeight: number
    restored: boolean
    direction: 'older' | 'newer'
}

type PendingLoadBaseline = {
    messagesVersion: number
    sourceMessagesVersion: number
    hasMoreMessages: boolean
    hasNewerMessages: boolean
}

const MESSAGE_ANCHOR_SELECTOR = '.happy-thread-messages > [id]'
const MANUAL_SCROLL_EPSILON_PX = 1
const INITIAL_SCROLL_SETTLE_MS = 1800
const INITIAL_SCROLL_SETTLE_DELAYS_MS = [0, 16, 50, 120, 250, 500, 900, 1400, 1800] as const
const TOP_LOAD_SCROLL_EDGE_PX = 2
const TOP_LOAD_WHEEL_DELTA_EPSILON_PX = 0.5
const PULL_TO_LOAD_OLDER_THRESHOLD_PX = 72
const PULL_TO_LOAD_OLDER_MAX_OFFSET_PX = 48
const PULL_TO_LOAD_OLDER_LOADING_OFFSET_PX = 34
const MANUAL_SCROLL_INTENT_WINDOW_MS = 250
const PAGINATION_RENDER_SETTLE_MS = 200
const PAGINATION_SCROLL_STABILIZE_MS = 320
const PAGINATION_RESTORED_NOTICE_MS = 1800

export type PullToLoadOlderPhase = 'idle' | 'pulling' | 'ready' | 'loading'

type PullToLoadOlderIndicatorState = {
    phase: PullToLoadOlderPhase
    progress: number
    offset: number
}

type PullToLoadOlderGestureState = {
    touchId: number | null
    startY: number
    active: boolean
}

type ScrollIntent = {
    distanceFromBottom: number
    isAtBottom: boolean
    isScrollingUp: boolean
}

type LocateOutlineTargetOptions = {
    targetMessageId: string
    findTarget: (anchorId: string) => HTMLElement | null
    hasMoreMessages: () => boolean
    loadOlderPreservingScroll: () => Promise<boolean>
}

export function getScrollIntent(params: {
    scrollTop: number
    scrollHeight: number
    clientHeight: number
    previousScrollTop: number
}): ScrollIntent {
    const distanceFromBottom = params.scrollHeight - params.scrollTop - params.clientHeight
    return {
        distanceFromBottom,
        isAtBottom: distanceFromBottom <= MANUAL_SCROLL_EPSILON_PX,
        isScrollingUp: params.scrollTop < params.previousScrollTop - MANUAL_SCROLL_EPSILON_PX
    }
}

export function shouldCancelInitialScrollSettling(intent: ScrollIntent): boolean {
    return intent.isScrollingUp && intent.distanceFromBottom > MANUAL_SCROLL_EPSILON_PX
}

export function shouldCancelLatestMessageFollow(params: {
    followingLatest: boolean
    isAtBottom: boolean
    isScrollingUp: boolean
    userInitiated: boolean
}): boolean {
    return params.followingLatest
        && params.userInitiated
        && params.isScrollingUp
        && !params.isAtBottom
}

export function shouldEnableTopSentinelAutoLoad(matchMedia: ((query: string) => MediaQueryList) | undefined): boolean {
    if (!matchMedia) {
        return true
    }
    return matchMedia('(any-hover: hover) and (any-pointer: fine)').matches
}

/**
 * Keep the initial messages below the transparent title controls, while
 * leaving the viewport edge-to-edge. Once the user scrolls, messages may pass
 * under the transparent shell exactly as the visual design intends.
 *
 * The bottom remains measured from the independent composer overlay. That
 * padding is the single endpoint reservation which keeps the newest message
 * and in-progress agent block above the input capsule.
 */
export function getThreadContentPadding(props: {
    topInset?: number
    bottomInset?: number
    bottomSafeAreaInset?: boolean
}): Pick<CSSProperties, 'paddingTop' | 'paddingBottom'> {
    return {
        paddingTop: props.topInset !== undefined
            ? `calc(var(${MOBILE_LAYOUT_CONTRACT.thread.topSafeAreaVariable}) + ${props.topInset}px)`
            : undefined,
        paddingBottom: props.bottomInset
            ? props.bottomSafeAreaInset
                ? `calc(${props.bottomInset + 12}px + var(--app-safe-area-bottom))`
                : `${props.bottomInset + 12}px`
            : undefined
    }
}

export function shouldFollowBottomInsetChange(params: {
    autoScrollEnabled: boolean
    atBottom: boolean
    restoringScroll: boolean
}): boolean {
    return params.autoScrollEnabled && params.atBottom && !params.restoringScroll
}

/** Keep the pagination anchor until deferred history has reached the DOM. */
export function shouldWaitForDeferredHistoryRender(params: {
    hasPendingRestore: boolean
    baselineSourceMessagesVersion: number | null
    sourceMessagesVersion: number
    renderedMessagesVersion: number
}): boolean {
    return params.hasPendingRestore
        && params.baselineSourceMessagesVersion !== null
        && params.sourceMessagesVersion > params.baselineSourceMessagesVersion
        && params.renderedMessagesVersion < params.sourceMessagesVersion
}

export function shouldLoadOlderFromTopWheel(params: {
    scrollTop: number
    deltaY: number
    deltaX?: number
    edgePx?: number
}): boolean {
    if (params.scrollTop > (params.edgePx ?? TOP_LOAD_SCROLL_EDGE_PX)) {
        return false
    }
    if (params.deltaY >= -TOP_LOAD_WHEEL_DELTA_EPSILON_PX) {
        return false
    }
    return Math.abs(params.deltaY) >= Math.abs(params.deltaX ?? 0)
}

export function getPullToLoadOlderIndicator(params: {
    enabled: boolean
    loading: boolean
    distancePx: number
    thresholdPx?: number
    maxOffsetPx?: number
}): PullToLoadOlderIndicatorState {
    if (params.loading) {
        return {
            phase: 'loading',
            progress: 1,
            offset: PULL_TO_LOAD_OLDER_LOADING_OFFSET_PX
        }
    }

    const distancePx = Math.max(0, params.distancePx)
    if (!params.enabled || distancePx === 0) {
        return {
            phase: 'idle',
            progress: 0,
            offset: 0
        }
    }

    const thresholdPx = params.thresholdPx ?? PULL_TO_LOAD_OLDER_THRESHOLD_PX
    const maxOffsetPx = params.maxOffsetPx ?? PULL_TO_LOAD_OLDER_MAX_OFFSET_PX
    const progress = Math.min(distancePx / thresholdPx, 1)

    return {
        phase: progress >= 1 ? 'ready' : 'pulling',
        progress,
        offset: Math.min(maxOffsetPx, distancePx * 0.58)
    }
}

export function shouldShowHistoryLoadingNotice(params: {
    isLoadingOlder: boolean
    isLoadingNewer: boolean
    loadLocked: boolean
    showRestoredNotice: boolean
    pullToLoadLoading: boolean
}): boolean {
    return params.isLoadingNewer || (!params.pullToLoadLoading && (
        params.isLoadingOlder || (params.loadLocked && !params.showRestoredNotice)
    ))
}

// The mobile prompt drawer scales the thread during its animation.
// Keep anchors in scrollTop units, even if the drawer closes mid-request.
function scrollUnitsPerPixel(viewport: HTMLElement, bounds: DOMRect): number {
    return viewport.clientHeight && bounds.height ? viewport.clientHeight / bounds.height : 1
}

export function captureScrollAnchor(
    viewport: HTMLElement,
    edge: 'top' | 'bottom' = 'top'
): ScrollAnchor | null {
    const viewportRect = viewport.getBoundingClientRect()
    const messages = Array.from(viewport.querySelectorAll<HTMLElement>(MESSAGE_ANCHOR_SELECTOR))
    const visibleMessages = messages.filter((message) => {
        const rect = message.getBoundingClientRect()
        return rect.bottom > viewportRect.top && rect.top < viewportRect.bottom
    })
    // A user row stays stable when assistant-ui merges replies across a
    // page boundary. Prefer the prompt nearest the reading line. In a long
    // uninterrupted reply, keep the opposite edge of the joined block instead.
    const prompts = visibleMessages.filter(node => node.id.startsWith('hapi-message-user-text:'))
    const line = viewportRect.top + viewportRect.height * 0.2
    const prompt = prompts.sort((a, b) => Math.abs(a.getBoundingClientRect().top - line) - Math.abs(b.getBoundingClientRect().top - line))[0]
    const message = prompt ?? (edge === 'bottom' ? visibleMessages.at(-1) : visibleMessages[0])
    if (!message) {
        return null
    }
    const rect = message.getBoundingClientRect()
    const units = scrollUnitsPerPixel(viewport, viewportRect)
    return {
        id: message.id,
        ...(!prompt && edge === 'bottom'
            ? { bottomOffset: (rect.bottom - viewportRect.bottom) * units }
            : { topOffset: (rect.top - viewportRect.top) * units }),
        element: message,
    }
}

export function restoreScrollAnchor(viewport: HTMLElement, anchor: ScrollAnchor): boolean {
    const target = anchor.element?.isConnected && anchor.element.id === anchor.id && viewport.contains(anchor.element)
        ? anchor.element
        : Array.from(viewport.querySelectorAll<HTMLElement>('[id]'))
            .find((element) => element.id === anchor.id) ?? null
    if (!target || !viewport.contains(target)) {
        return false
    }
    const viewportRect = viewport.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const units = scrollUnitsPerPixel(viewport, viewportRect)
    viewport.scrollTop += anchor.bottomOffset !== undefined
        ? (targetRect.bottom - viewportRect.bottom) * units - anchor.bottomOffset
        : (targetRect.top - viewportRect.top) * units - (anchor.topOffset ?? 0)
    return true
}

export async function locateOutlineTargetMessage(options: LocateOutlineTargetOptions): Promise<HTMLElement | null> {
    const anchorId = getConversationMessageAnchorId(options.targetMessageId)
    let target = options.findTarget(anchorId)
    while (!target && options.hasMoreMessages()) {
        const loaded = await options.loadOlderPreservingScroll()
        if (!loaded) {
            break
        }
        target = options.findTarget(anchorId)
    }
    return target
}

function getTouchById(touches: TouchList, touchId: number | null): Touch | null {
    if (touchId === null) {
        return touches[0] ?? null
    }
    for (let index = 0; index < touches.length; index += 1) {
        const touch = touches.item(index)
        if (touch?.identifier === touchId) {
            return touch
        }
    }
    return null
}

export function ScrollToBottomButton(props: {
    count: number
    visible: boolean
    hidden?: boolean
    bottomInset?: number
    bottomSafeAreaInset?: boolean
    bottomAccessoryVisible?: boolean
    onClick: () => void
}) {
    const { t } = useTranslation()
    if (props.hidden) {
        return null
    }

    if (!props.visible && props.count === 0) {
        return null
    }

    const hasNewMessages = props.count > 0
    const newMessageLabel = t('misc.newMessage', { n: props.count, s: props.count === 1 ? '' : 's' })
    const label = hasNewMessages ? newMessageLabel : t('misc.backToBottom')
    const bottomOffsetPx = (props.bottomInset ?? 0) + (props.bottomAccessoryVisible ? 8 : 0)
    const bottomOffset = props.bottomSafeAreaInset
        ? `calc(${bottomOffsetPx}px + var(--app-safe-area-bottom))`
        : `${bottomOffsetPx}px`
    const rightOffset = 'max(1rem, calc((100% - var(--content-max-w, 960px)) / 2 + 0.75rem))'
    const contentClass = hasNewMessages
        ? 'inline-flex h-8 items-center gap-1 rounded-full border border-[var(--app-button)] bg-[var(--app-button)] px-3 text-xs font-medium text-[var(--app-button-text)] shadow-[0_8px_22px_rgba(15,23,42,0.14)] animate-bounce-in'
        : 'flex h-8 w-8 items-center justify-center rounded-full border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] shadow-[0_8px_22px_rgba(15,23,42,0.14)] animate-bounce-in'

    return (
        <button
            type="button"
            onClick={props.onClick}
            style={{ bottom: bottomOffset, right: rightOffset }}
            className="absolute z-10 bg-transparent p-0 opacity-90 transition-[bottom,opacity] duration-150 ease-out hover:opacity-100"
            aria-label={label}
            title={label}
        >
            <span className={contentClass}>
                {hasNewMessages ? (
                    <>
                        {newMessageLabel}
                        <ArrowDownIcon className="h-3 w-3" />
                    </>
                ) : (
                    <ArrowDownIcon className="h-4 w-4" />
                )}
            </span>
        </button>
    )
}

export function shouldHideScrollToBottomButton(params: {
    bottomAccessoryExpanded?: boolean
    bottomAccessoryVisible?: boolean
    pendingCount: number
}): boolean {
    return params.bottomAccessoryExpanded === true
}

function MessageSkeleton() {
    const { t } = useTranslation()
    const rows = [
        { align: 'end', width: 'w-3/5', height: 'h-10' },
        { align: 'start', width: 'w-5/6', height: 'h-14' },
        { align: 'end', width: 'w-1/2', height: 'h-9' },
        { align: 'start', width: 'w-3/4', height: 'h-12' },
        { align: 'end', width: 'w-2/3', height: 'h-14' },
        { align: 'start', width: 'w-3/5', height: 'h-9' },
        { align: 'end', width: 'w-4/5', height: 'h-11' },
        { align: 'start', width: 'w-2/3', height: 'h-12' }
    ]

    return (
        <div
            className="flex min-h-full flex-col justify-between gap-4 py-1"
            role="status"
            aria-live="polite"
            aria-label={t('misc.loadingMessages')}
            aria-busy="true"
            data-testid="happy-thread-message-skeleton"
            data-session-loading-animation="refresh-loop"
        >
            {rows.map((row, index) => (
                <div key={`skeleton-${index}`} className={row.align === 'end' ? 'flex justify-end' : 'flex justify-start'} aria-hidden="true">
                    <div
                        className={`${row.height} ${row.width} session-message-skeleton-refresh rounded-2xl`}
                        style={{ animationDelay: `${index * 140}ms` }}
                    />
                </div>
            ))}
        </div>
    )
}

function PullToLoadOlderIndicator(props: PullToLoadOlderIndicatorState) {
    const { t } = useTranslation()

    if (props.phase === 'idle') {
        return null
    }

    const isLoading = props.phase === 'loading'
    const isReady = props.phase === 'ready'
    const label = isLoading
        ? t('misc.loading')
        : isReady
            ? t('misc.releaseToLoadOlder')
            : t('misc.pullToLoadOlder')

    return (
        <div
            className="pointer-events-none absolute inset-x-0 top-[calc(var(--app-safe-area-top)+4.25rem)] z-10 flex justify-center transition-[opacity,transform] duration-150 ease-out"
            style={{
                opacity: isLoading ? 1 : Math.max(0.35, props.progress),
                transform: `translateY(${props.offset}px)`
            }}
        >
            <div
                role="status"
                aria-live="polite"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--app-border)] bg-[var(--app-bg)] px-3 text-xs font-medium text-[var(--app-hint)] shadow-[0_8px_22px_rgba(15,23,42,0.10)]"
            >
                {isLoading ? (
                    <Spinner size="sm" label={null} className="text-current" />
                ) : (
                    <ArrowDownIcon
                        className={cn(
                            'h-3.5 w-3.5 transition-transform duration-150',
                            isReady ? 'rotate-180' : ''
                        )}
                    />
                )}
                <span>{label}</span>
            </div>
        </div>
    )
}

const THREAD_MESSAGE_COMPONENTS = {
    UserMessage: HappyUserMessage,
    AssistantMessage: HappyAssistantMessage,
    SystemMessage: HappySystemMessage
} as const

export function ThreadRows() {
    return <ThreadPrimitive.Messages components={THREAD_MESSAGE_COMPONENTS} />
}

export function HappyThread(props: {
    api: ApiClient
    sessionId: string
    quickSwitchReading?: QuickSwitchReadingPosition
    metadata: SessionMetadataSummary | null
    fileLinkTarget?: HappyChatFileLinkTarget
    disabled: boolean
    onRefresh: () => void
    onRetryMessage?: (localId: string) => void
    onFlushPending: () => void
    onAtBottomChange: (atBottom: boolean) => void
    isLoadingMessages: boolean
    messagesWarning: string | null
    hasMoreMessages: boolean
    hasNewerMessages: boolean
    isLoadingMoreMessages: boolean
    isLoadingNewerMessages: boolean
    onLoadMore: () => Promise<unknown>
    onLoadNewer: () => Promise<unknown>
    pendingCount: number
    rawMessagesCount: number
    normalizedMessagesCount: number
    messagesVersion: number
    sourceMessagesVersion?: number
    turnSpeedMessages?: readonly DecryptedMessage[]
    turnSpeedStartedLocally?: boolean
    onHandoff?: () => void
    toolGroupRunActive: boolean
    toolGroupCompletionKey: string | null
    forceScrollToken: number
    outlineOpen: boolean
    promptBlocks: readonly ChatBlock[]
    turnBlocks?: readonly ChatBlock[]
    topInset?: number
    bottomInset?: number
    bottomSafeAreaInset?: boolean
    scrollButtonBottomInset?: number
    bottomAccessoryVisible?: boolean
    bottomAccessoryExpanded?: boolean
    scrollButtonPositionReady?: boolean
    onOutlineOpenChange: (open: boolean) => void
    trailingMessage?: ReactNode
}) {
    const { t } = useTranslation()
    const { terminalToolDisplayMode } = useTerminalToolDisplayMode()
    const turnBlocks = props.turnBlocks ?? props.promptBlocks
    const sessionImage = useSessionImage(props.promptBlocks, !props.fileLinkTarget
        && !props.isLoadingMessages && !props.hasNewerMessages && !props.isLoadingNewerMessages
        && (props.sourceMessagesVersion === undefined || props.messagesVersion === props.sourceMessagesVersion))
    const turnChanges = useMemo(() => buildTurnChanges(turnBlocks, {
        root: props.metadata?.path,
        runActive: props.toolGroupRunActive,
        hasOlder: props.hasMoreMessages,
        hasNewer: props.hasNewerMessages
    }), [turnBlocks, props.metadata?.path, props.toolGroupRunActive, props.hasMoreMessages, props.hasNewerMessages])
    const turnSpeeds = useMemo(() => props.turnSpeedMessages
        ? getTurnSpeeds(props.sessionId, props.turnSpeedMessages, props.turnSpeedStartedLocally)
        : [], [props.sessionId, props.turnSpeedMessages, props.turnSpeedStartedLocally])
    const viewportRef = useRef<HTMLDivElement | null>(null)
    const contentRef = useRef<HTMLDivElement | null>(null)
    const navigationRef = useRef<QuestionNavigation>(null)
    const reviewingRef = useRef(false)
    const topSentinelRef = useRef<HTMLDivElement | null>(null)
    const loadLockRef = useRef(false)
    const pendingScrollRef = useRef<PendingScrollRestore | null>(null)
    const prevLoadingMoreRef = useRef(false)
    const loadStartedRef = useRef(false)
    const isLoadingMoreRef = useRef(props.isLoadingMoreMessages)
    const isLoadingNewerRef = useRef(props.isLoadingNewerMessages)
    const hasMoreMessagesRef = useRef(props.hasMoreMessages)
    const hasNewerMessagesRef = useRef(props.hasNewerMessages)
    const isLoadingMessagesRef = useRef(props.isLoadingMessages)
    const messagesVersionRef = useRef(props.messagesVersion)
    const sourceMessagesVersionRef = useRef(props.sourceMessagesVersion ?? props.messagesVersion)
    const onLoadMoreRef = useRef(props.onLoadMore)
    const onLoadNewerRef = useRef(props.onLoadNewer)
    const handleLoadMoreRef = useRef<() => void>(() => {})
    const handleLoadNewerRef = useRef<() => void>(() => {})
    const pendingLoadPromiseRef = useRef<Promise<boolean> | null>(null)
    const pendingLoadResolveRef = useRef<((value: boolean) => void) | null>(null)
    const pendingLoadBaselineRef = useRef<PendingLoadBaseline | null>(null)
    const pendingLoadDirectionRef = useRef<'older' | 'newer'>('older')
    const pendingLoadSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollRestoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const restoredNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const atBottomRef = useRef(true)
    const onAtBottomChangeRef = useRef(props.onAtBottomChange)
    const onFlushPendingRef = useRef(props.onFlushPending)
    const forceScrollTokenRef = useRef(props.forceScrollToken)
    const lastScrollTopRef = useRef(0)
    const manualScrollIntentExpiresAtRef = useRef(0)
    const sessionIdRef = useRef(props.sessionId)
    const initialScrollSessionRef = useRef<string | null>(null)
    const initialScrollDeadlineRef = useRef(0)
    const initialScrollTimersRef = useRef<number[]>([])
    const [isAwayFromBottom, setIsAwayFromBottom] = useState(false)
    const [pullToLoadDistance, setPullToLoadDistanceState] = useState(0)
    const [pullToLoadLoading, setPullToLoadLoading] = useState(false)
    const [showHistoryRestoredNotice, setShowHistoryRestoredNotice] = useState(false)
    const [toolGroupExpansionStates, setToolGroupExpansionStates] = useState<ToolGroupExpansionStates>({})
    const pullToLoadDistanceRef = useRef(0)
    const pullToLoadLoadingRef = useRef(false)
    const pullGestureRef = useRef<PullToLoadOlderGestureState>({
        touchId: null,
        startY: 0,
        active: false
    })
    const previousToolGroupRunSnapshotRef = useRef({
        runActive: props.toolGroupRunActive,
        completionKey: props.toolGroupCompletionKey
    })

    const setToolGroupExpansionState = useCallback((key: string, state: ToolGroupExpansionState) => {
        setToolGroupExpansionStates((current) => current[key] === state
            ? current
            : { ...current, [key]: state })
    }, [])

    useLayoutEffect(() => {
        const previous = previousToolGroupRunSnapshotRef.current
        const current = {
            runActive: props.toolGroupRunActive,
            completionKey: props.toolGroupCompletionKey
        }
        previousToolGroupRunSnapshotRef.current = current
        if (!shouldCloseAutoExpandedToolGroups(previous, current)) {
            return
        }
        setToolGroupExpansionStates(closeAutoExpandedToolGroups)
    }, [props.toolGroupCompletionKey, props.toolGroupRunActive])

    // Follow state is enabled by a send and stays enabled until the user
    // intentionally scrolls away from the latest message.
    const autoScrollEnabledRef = useRef(true)
    const setPullToLoadDistance = useCallback((distance: number) => {
        const nextDistance = Math.max(0, distance)
        if (Math.abs(nextDistance - pullToLoadDistanceRef.current) < 0.5) {
            return
        }
        pullToLoadDistanceRef.current = nextDistance
        setPullToLoadDistanceState(nextDistance)
    }, [])
    const resetPullGesture = useCallback(() => {
        pullGestureRef.current = {
            touchId: null,
            startY: 0,
            active: false
        }
    }, [])
    useEffect(() => {
        onAtBottomChangeRef.current = props.onAtBottomChange
    }, [props.onAtBottomChange])
    useEffect(() => {
        onFlushPendingRef.current = props.onFlushPending
    }, [props.onFlushPending])
    useEffect(() => {
        hasMoreMessagesRef.current = props.hasMoreMessages
    }, [props.hasMoreMessages])
    useEffect(() => {
        hasNewerMessagesRef.current = props.hasNewerMessages
    }, [props.hasNewerMessages])
    useEffect(() => {
        isLoadingMessagesRef.current = props.isLoadingMessages
    }, [props.isLoadingMessages])
    useEffect(() => {
        messagesVersionRef.current = props.messagesVersion
    }, [props.messagesVersion])
    useEffect(() => {
        sourceMessagesVersionRef.current = props.sourceMessagesVersion ?? props.messagesVersion
    }, [props.messagesVersion, props.sourceMessagesVersion])
    useEffect(() => {
        onLoadMoreRef.current = props.onLoadMore
    }, [props.onLoadMore])
    useEffect(() => {
        onLoadNewerRef.current = props.onLoadNewer
    }, [props.onLoadNewer])

    useEffect(() => {
        sessionIdRef.current = props.sessionId
    }, [props.sessionId])

    const isInitialScrollSettling = useCallback(() => {
        return initialScrollSessionRef.current === sessionIdRef.current && Date.now() < initialScrollDeadlineRef.current
    }, [])

    const clearInitialScrollTimers = useCallback(() => {
        for (const timer of initialScrollTimersRef.current) {
            window.clearTimeout(timer)
        }
        initialScrollTimersRef.current = []
    }, [])

    const settlePendingLoad = useCallback((result: boolean) => {
        const resolve = pendingLoadResolveRef.current
        const baseline = pendingLoadBaselineRef.current
        pendingLoadResolveRef.current = null
        pendingLoadPromiseRef.current = null
        pendingLoadBaselineRef.current = null
        if (!resolve) {
            return
        }
        if (!result || !baseline) {
            resolve(result)
            return
        }
        resolve(
            messagesVersionRef.current !== baseline.messagesVersion
            || hasMoreMessagesRef.current !== baseline.hasMoreMessages
            || hasNewerMessagesRef.current !== baseline.hasNewerMessages
        )
    }, [])

    const clearPendingLoadSettleTimer = useCallback(() => {
        if (pendingLoadSettleTimerRef.current === null) {
            return
        }
        clearTimeout(pendingLoadSettleTimerRef.current)
        pendingLoadSettleTimerRef.current = null
    }, [])

    const clearScrollRestoreTimer = useCallback(() => {
        if (scrollRestoreTimerRef.current === null) return
        clearTimeout(scrollRestoreTimerRef.current)
        scrollRestoreTimerRef.current = null
    }, [])

    const clearRestoredNoticeTimer = useCallback(() => {
        if (restoredNoticeTimerRef.current === null) return
        clearTimeout(restoredNoticeTimerRef.current)
        restoredNoticeTimerRef.current = null
    }, [])

    const finishPendingScrollRestore = useCallback((result: boolean) => {
        const restored = pendingScrollRef.current?.restored === true
        pendingScrollRef.current = null
        loadLockRef.current = false
        clearScrollRestoreTimer()
        settlePendingLoad(result)
        if (!result || !restored || reviewingRef.current || pendingLoadDirectionRef.current === 'newer') return
        clearRestoredNoticeTimer()
        setShowHistoryRestoredNotice(true)
        restoredNoticeTimerRef.current = setTimeout(() => {
            restoredNoticeTimerRef.current = null
            setShowHistoryRestoredNotice(false)
        }, PAGINATION_RESTORED_NOTICE_MS)
    }, [clearRestoredNoticeTimer, clearScrollRestoreTimer, settlePendingLoad])

    const restorePendingScrollPosition = useCallback((viewport: HTMLElement): boolean => {
        const pending = pendingScrollRef.current
        if (!pending) return false
        const restoredByAnchor = pending.anchor ? restoreScrollAnchor(viewport, pending.anchor) : false
        if (!restoredByAnchor) {
            viewport.scrollTop = pending.direction === 'older'
                ? pending.scrollTop + viewport.scrollHeight - pending.scrollHeight
                : pending.scrollTop
        }
        lastScrollTopRef.current = viewport.scrollTop
        pending.restored = true
        return true
    }, [])

    const schedulePendingScrollFinish = useCallback(() => {
        // Keep restoring on resize, but don't extend the deadline on each
        // streaming token: waiting for a quiet period can lock paging forever.
        if (scrollRestoreTimerRef.current !== null) return
        scrollRestoreTimerRef.current = setTimeout(() => {
            scrollRestoreTimerRef.current = null
            const viewport = viewportRef.current
            if (viewport) restorePendingScrollPosition(viewport)
            finishPendingScrollRestore(true)
        }, PAGINATION_SCROLL_STABILIZE_MS)
    }, [finishPendingScrollRestore, restorePendingScrollPosition])

    const beginReview = useCallback(() => {
        initialScrollDeadlineRef.current = 0
        clearInitialScrollTimers()
        manualScrollIntentExpiresAtRef.current = 0
        reviewingRef.current = true
        autoScrollEnabledRef.current = false
        if (atBottomRef.current) {
            atBottomRef.current = false
            onAtBottomChangeRef.current(false)
            setIsAwayFromBottom(true)
        }
        clearRestoredNoticeTimer()
        setShowHistoryRestoredNotice(false)
    }, [clearInitialScrollTimers, clearRestoredNoticeTimer])

    // A failed explicit return must leave a retry path to the live page.
    useEffect(() => {
        if (!props.isLoadingMessages && props.messagesWarning && props.hasNewerMessages && atBottomRef.current) {
            beginReview()
        }
    }, [beginReview, props.hasNewerMessages, props.isLoadingMessages, props.messagesWarning])

    const markManualScrollIntent = useCallback(() => {
        reviewingRef.current = false
        // A new gesture wins over the tail of the pagination layout restore.
        if (pendingScrollRef.current?.restored) finishPendingScrollRestore(true)
        navigationRef.current?.browse()
        manualScrollIntentExpiresAtRef.current = Date.now() + MANUAL_SCROLL_INTENT_WINDOW_MS
    }, [finishPendingScrollRestore])

    const consumeManualScrollIntent = useCallback((): boolean => {
        const userInitiated = Date.now() <= manualScrollIntentExpiresAtRef.current
        manualScrollIntentExpiresAtRef.current = 0
        return userInitiated
    }, [])

    // Keep following after an accepted send. Only an actual wheel/touch scroll
    // away from the end may turn that mode off; browser layout and streaming
    // content also emit scroll events and must not cancel it.
    useEffect(() => {
        const viewport = viewportRef.current
        if (!viewport) return

        lastScrollTopRef.current = viewport.scrollTop

        const setAutoScrollMode = (enabled: boolean) => {
            if (autoScrollEnabledRef.current === enabled) {
                return
            }
            autoScrollEnabledRef.current = enabled
        }

        const setAtBottomMode = (atBottom: boolean) => {
            setIsAwayFromBottom(!atBottom)
            if (atBottom === atBottomRef.current) {
                return
            }
            atBottomRef.current = atBottom
            onAtBottomChangeRef.current(atBottom)
            if (atBottom) {
                onFlushPendingRef.current()
            }
        }

        const handleScroll = () => {
            const userInitiated = consumeManualScrollIntent()
            const intent = getScrollIntent({
                scrollTop: viewport.scrollTop,
                scrollHeight: viewport.scrollHeight,
                clientHeight: viewport.clientHeight,
                previousScrollTop: lastScrollTopRef.current
            })
            lastScrollTopRef.current = viewport.scrollTop

            if (isInitialScrollSettling()) {
                if (userInitiated && shouldCancelInitialScrollSettling(intent)) {
                    initialScrollDeadlineRef.current = 0
                    clearInitialScrollTimers()
                    setAutoScrollMode(false)
                    setAtBottomMode(false)
                }
                return
            }

            const pending = pendingScrollRef.current
            // A trackpad can scroll before the passive wheel listener runs
            // (especially as the prompt drawer closes). Rebase on actual
            // movement within the old page, never on a resized page's clamp.
            if (pending && !pending.restored && pending.scrollTop !== viewport.scrollTop
                && pending.scrollHeight === viewport.scrollHeight
                && pendingLoadBaselineRef.current?.messagesVersion === messagesVersionRef.current) {
                pending.anchor = captureScrollAnchor(viewport, pending.direction === 'older' ? 'bottom' : 'top')
                pending.scrollTop = viewport.scrollTop
            }
            if (reviewingRef.current || pending?.restored) return
            if (!userInitiated && hasNewerMessagesRef.current && autoScrollEnabledRef.current && atBottomRef.current) return
            if (intent.isAtBottom) {
                if (hasNewerMessagesRef.current) {
                    setAutoScrollMode(false)
                    setAtBottomMode(false)
                    if (userInitiated && !intent.isScrollingUp) {
                        handleLoadNewerRef.current()
                    }
                    return
                }
                setAutoScrollMode(true)
                setAtBottomMode(true)
                return
            }

            if (shouldCancelLatestMessageFollow({
                followingLatest: autoScrollEnabledRef.current,
                isAtBottom: intent.isAtBottom,
                isScrollingUp: intent.isScrollingUp,
                userInitiated
            })) {
                setAutoScrollMode(false)
                setAtBottomMode(false)
                return
            }

            // The user previously left the end, so maintain the normal
            // unread indicator state. Otherwise preserve send-follow mode.
            if (autoScrollEnabledRef.current) {
                return
            }

            setAutoScrollMode(false)
            setAtBottomMode(false)
        }

        viewport.addEventListener('scroll', handleScroll, { passive: true })
        return () => viewport.removeEventListener('scroll', handleScroll)
    }, [clearInitialScrollTimers, consumeManualScrollIntent, isInitialScrollSettling])

    const scrollToBottomInstant = useCallback(() => {
        const viewport = viewportRef.current
        if (viewport) {
            // Do not use ScrollToOptions' non-standard `instant` behavior
            // here. WebKit can defer/ignore it during a keyboard or layout
            // transition, leaving a freshly-sent message behind the bottom
            // overlay. Assigning scrollTop always lands on the padded end of
            // the thread in the same layout pass.
            viewport.scrollTop = viewport.scrollHeight
            lastScrollTopRef.current = viewport.scrollTop
        }
    }, [])

    const leaveReview = useCallback(() => {
        reviewingRef.current = false
        navigationRef.current?.cancel()
        clearPendingLoadSettleTimer()
        finishPendingScrollRestore(false)
    }, [clearPendingLoadSettleTimer, finishPendingScrollRestore])

    // Scroll to bottom handler for the indicator button
    const scrollToBottom = useCallback(() => {
        leaveReview()
        const viewport = viewportRef.current
        // The end of a trimmed history window is not the live end. Scrolling
        // there first can switch atBottom off before the latest page arrives.
        if (viewport && !hasNewerMessagesRef.current) {
            viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' })
            lastScrollTopRef.current = viewport.scrollTop
        }
        autoScrollEnabledRef.current = true
        if (!atBottomRef.current) {
            atBottomRef.current = true
            onAtBottomChangeRef.current(true)
        }
        setIsAwayFromBottom(false)
        onFlushPendingRef.current()
    }, [leaveReview])

    // A send is an explicit request to return to the newest message. Unlike
    // the indicator button, do this before paint and without a smooth-scroll
    // animation: the message list may grow in the same commit, while its end
    // padding reserves the measured composer + safe-area clearance.
    const forceScrollToBottom = useCallback(() => {
        leaveReview()
        scrollToBottomInstant()
        autoScrollEnabledRef.current = true
        if (!atBottomRef.current) {
            atBottomRef.current = true
            onAtBottomChangeRef.current(true)
        }
        setIsAwayFromBottom(false)
        onFlushPendingRef.current()
    }, [leaveReview, scrollToBottomInstant])

    const captureQuickSwitch = props.quickSwitchReading?.capture
    useLayoutEffect(() => {
        if (!captureQuickSwitch) return
        captureQuickSwitch.current = () => {
            const viewport = viewportRef.current
            if (atBottomRef.current || !viewport) return null
            const position = captureScrollAnchor(viewport)
            return position && { id: position.id, topOffset: position.topOffset, bottomOffset: position.bottomOffset }
        }
        return () => { captureQuickSwitch.current = null }
    }, [captureQuickSwitch])

    // Reset state when session changes
    useLayoutEffect(() => {
        autoScrollEnabledRef.current = true
        lastScrollTopRef.current = viewportRef.current?.scrollTop ?? 0
        atBottomRef.current = true
        setIsAwayFromBottom(false)
        setPullToLoadDistance(0)
        setPullToLoadLoading(false)
        pullToLoadLoadingRef.current = false
        resetPullGesture()
        manualScrollIntentExpiresAtRef.current = 0
        onAtBottomChangeRef.current(true)
        forceScrollTokenRef.current = props.forceScrollToken
        pendingScrollRef.current = null
        loadLockRef.current = false
        loadStartedRef.current = false
        initialScrollSessionRef.current = null
        initialScrollDeadlineRef.current = 0
        clearInitialScrollTimers()
        clearPendingLoadSettleTimer()
        clearRestoredNoticeTimer()
        setShowHistoryRestoredNotice(false)
        finishPendingScrollRestore(false)
    }, [props.sessionId, clearInitialScrollTimers, clearPendingLoadSettleTimer, clearRestoredNoticeTimer,
        finishPendingScrollRestore, resetPullGesture, setPullToLoadDistance])

    useLayoutEffect(() => {
        if (
            initialScrollSessionRef.current === props.sessionId
            || props.isLoadingMessages
            || props.rawMessagesCount === 0
            || pendingScrollRef.current
        ) {
            return
        }

        initialScrollSessionRef.current = props.sessionId

        function startAtLatest() {
            reviewingRef.current = false
            autoScrollEnabledRef.current = true
            atBottomRef.current = true
            setIsAwayFromBottom(false)
            onAtBottomChangeRef.current(true)
            scrollToBottomInstant()
            initialScrollDeadlineRef.current = Date.now() + INITIAL_SCROLL_SETTLE_MS
            clearInitialScrollTimers()
            initialScrollTimersRef.current = INITIAL_SCROLL_SETTLE_DELAYS_MS.map((delay) => window.setTimeout(() => {
                if (initialScrollSessionRef.current === props.sessionId && autoScrollEnabledRef.current && !pendingScrollRef.current) {
                    scrollToBottomInstant()
                }
            }, delay))
        }

        const position = props.quickSwitchReading && takeQuickSwitchReadingPosition(props.quickSwitchReading.key)
        if (!position) {
            startAtLatest()
            return
        }

        beginReview()
        const restore = () => {
            const viewport = viewportRef.current
            if (!viewport || !restoreScrollAnchor(viewport, position)) return false
            lastScrollTopRef.current = viewport.scrollTop
            return true
        }
        if (restore()) return
        // Assistant-ui can commit the first rows after the outer layout
        // effect. Give those rows a short chance, but never load older pages
        // automatically just to find a missing anchor.
        initialScrollTimersRef.current = [0, 16, 50, 120, 250].map(delay => window.setTimeout(() => {
            if (!reviewingRef.current || pendingScrollRef.current) return
            if (restore()) clearInitialScrollTimers()
            else if (delay === 250) startAtLatest()
        }, delay))
    }, [
        props.sessionId,
        props.isLoadingMessages,
        props.rawMessagesCount,
        props.messagesVersion,
        props.quickSwitchReading,
        beginReview,
        scrollToBottomInstant,
        clearInitialScrollTimers
    ])

    useEffect(() => {
        return () => {
            clearInitialScrollTimers()
            clearPendingLoadSettleTimer()
            clearRestoredNoticeTimer()
            finishPendingScrollRestore(false)
        }
    }, [clearInitialScrollTimers, clearPendingLoadSettleTimer, clearRestoredNoticeTimer, finishPendingScrollRestore])

    useLayoutEffect(() => {
        if (forceScrollTokenRef.current === props.forceScrollToken) {
            return
        }
        forceScrollTokenRef.current = props.forceScrollToken
        forceScrollToBottom()
    }, [props.forceScrollToken, forceScrollToBottom])

    // The bottom overlay lives outside the thread and is measured by
    // SessionChat. Its updated height arrives after the composer has changed
    // size, while the thread's ResizeObserver only observes the content box
    // (not its padding). Re-align after the new endpoint padding commits so a
    // just-sent message never remains behind the input capsule.
    useLayoutEffect(() => {
        if (!shouldFollowBottomInsetChange({
            autoScrollEnabled: autoScrollEnabledRef.current,
            atBottom: atBottomRef.current,
            restoringScroll: pendingScrollRef.current !== null
        })) {
            return
        }
        scrollToBottomInstant()
    }, [props.bottomInset, props.bottomSafeAreaInset, scrollToBottomInstant])

    // A run can introduce its first "working" block before a persisted
    // message version changes. If the operator just sent a message and is
    // still following the end of the thread, pin that transient block above
    // the composer as well. Manual scroll-away remains respected.
    useLayoutEffect(() => {
        if (!shouldFollowBottomInsetChange({
            autoScrollEnabled: autoScrollEnabledRef.current,
            atBottom: atBottomRef.current,
            restoringScroll: pendingScrollRef.current !== null
        })) {
            return
        }
        scrollToBottomInstant()
    }, [props.toolGroupRunActive, scrollToBottomInstant])

    const loadPagePreservingScroll = useCallback((direction: 'older' | 'newer'): Promise<boolean> => {
        if (pendingLoadPromiseRef.current) {
            return pendingLoadPromiseRef.current
        }
        if (
            isInitialScrollSettling()
            || isLoadingMessagesRef.current
            || (direction === 'older' ? !hasMoreMessagesRef.current : !hasNewerMessagesRef.current)
            || (direction === 'older' ? isLoadingMoreRef.current : isLoadingNewerRef.current)
            || loadLockRef.current
        ) {
            return Promise.resolve(false)
        }
        const viewport = viewportRef.current
        if (!viewport) {
            return Promise.resolve(false)
        }
        pendingScrollRef.current = {
            // Older pages can be inserted into the same joined assistant block.
            // Anchoring its bottom preserves the visible source content even
            // when the root element itself does not move.
            anchor: captureScrollAnchor(viewport, direction === 'older' ? 'bottom' : 'top'),
            scrollTop: viewport.scrollTop,
            scrollHeight: viewport.scrollHeight,
            restored: false,
            direction,
        }
        pendingLoadDirectionRef.current = direction
        clearRestoredNoticeTimer()
        setShowHistoryRestoredNotice(false)
        autoScrollEnabledRef.current = false
        loadLockRef.current = true
        loadStartedRef.current = false
        pendingLoadBaselineRef.current = {
            messagesVersion: messagesVersionRef.current,
            sourceMessagesVersion: sourceMessagesVersionRef.current,
            hasMoreMessages: hasMoreMessagesRef.current,
            hasNewerMessages: hasNewerMessagesRef.current,
        }
        const loadPromise = new Promise<boolean>((resolve) => {
            pendingLoadResolveRef.current = resolve
        })
        pendingLoadPromiseRef.current = loadPromise
        try {
            const load = direction === 'older' ? onLoadMoreRef.current : onLoadNewerRef.current
            void load().catch((error) => {
                if (pendingLoadPromiseRef.current !== loadPromise) return
                finishPendingScrollRestore(false)
                console.error(`Failed to load ${direction} messages:`, error)
            }).finally(() => {
                if (pendingLoadPromiseRef.current !== loadPromise) return
                if (!loadStartedRef.current && !isLoadingMoreRef.current && !isLoadingNewerRef.current) {
                    clearPendingLoadSettleTimer()
                    pendingLoadSettleTimerRef.current = setTimeout(() => {
                        pendingLoadSettleTimerRef.current = null
                        const baseline = pendingLoadBaselineRef.current
                        const waitForDeferredRender = shouldWaitForDeferredHistoryRender({
                            hasPendingRestore: pendingScrollRef.current !== null,
                            baselineSourceMessagesVersion: baseline?.sourceMessagesVersion ?? null,
                            sourceMessagesVersion: sourceMessagesVersionRef.current,
                            renderedMessagesVersion: messagesVersionRef.current,
                        })
                        if (waitForDeferredRender) {
                            return
                        }
                        if (pendingScrollRef.current) {
                            const renderedChanged = messagesVersionRef.current !== baseline?.messagesVersion
                            if (renderedChanged) {
                                const currentViewport = viewportRef.current
                                if (currentViewport) restorePendingScrollPosition(currentViewport)
                                schedulePendingScrollFinish()
                                return
                            }
                            finishPendingScrollRestore(true)
                            return
                        }
                        settlePendingLoad(true)
                    }, PAGINATION_RENDER_SETTLE_MS)
                }
            })
        } catch (error) {
            finishPendingScrollRestore(false)
            console.error('Failed to load older messages:', error)
        }
        return loadPromise
    }, [clearPendingLoadSettleTimer, clearRestoredNoticeTimer, finishPendingScrollRestore,
        isInitialScrollSettling, restorePendingScrollPosition, schedulePendingScrollFinish, settlePendingLoad])

    const loadOlderPreservingScroll = useCallback(
        () => loadPagePreservingScroll('older'),
        [loadPagePreservingScroll]
    )
    const loadNewerPreservingScroll = useCallback(
        () => loadPagePreservingScroll('newer'),
        [loadPagePreservingScroll]
    )

    const canStartPullToLoadOlder = useCallback(() => {
        return (
            !isInitialScrollSettling()
            && !isLoadingMessagesRef.current
            && hasMoreMessagesRef.current
            && !isLoadingMoreRef.current
            && !loadLockRef.current
            && !pendingLoadPromiseRef.current
            && !pullToLoadLoadingRef.current
        )
    }, [isInitialScrollSettling])

    useEffect(() => {
        if (props.hasMoreMessages && !props.isLoadingMessages) {
            return
        }
        resetPullGesture()
        setPullToLoadDistance(0)
    }, [props.hasMoreMessages, props.isLoadingMessages, resetPullGesture, setPullToLoadDistance])

    useEffect(() => {
        const viewport = viewportRef.current
        if (!viewport) {
            return
        }

        const handleTouchStart = (event: TouchEvent) => {
            if (event.touches.length !== 1) {
                resetPullGesture()
                setPullToLoadDistance(0)
                return
            }
            const touch = event.touches[0]
            pullGestureRef.current = {
                touchId: touch.identifier,
                startY: touch.clientY,
                active: viewport.scrollTop <= 0 && canStartPullToLoadOlder()
            }
            setPullToLoadDistance(0)
        }

        const handleTouchMove = (event: TouchEvent) => {
            const gesture = pullGestureRef.current
            const touch = getTouchById(event.touches, gesture.touchId)
            if (!touch) {
                return
            }

            markManualScrollIntent()
            if (hasNewerMessagesRef.current && touch.clientY < gesture.startY
                && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= MANUAL_SCROLL_EPSILON_PX) {
                handleLoadNewerRef.current()
            }

            if (!gesture.active) {
                if (viewport.scrollTop > 0 || !canStartPullToLoadOlder()) {
                    gesture.startY = touch.clientY
                    return
                }
                if (touch.clientY <= gesture.startY) {
                    gesture.startY = touch.clientY
                    return
                }
                gesture.active = true
                gesture.startY = touch.clientY
                return
            }

            const distance = touch.clientY - gesture.startY
            if (distance <= 0) {
                setPullToLoadDistance(0)
                return
            }

            if (event.cancelable) {
                event.preventDefault()
            }
            setPullToLoadDistance(distance)
        }

        const finishPull = (shouldLoad: boolean) => {
            const indicator = getPullToLoadOlderIndicator({
                enabled: canStartPullToLoadOlder(),
                loading: false,
                distancePx: pullToLoadDistanceRef.current
            })
            resetPullGesture()
            setPullToLoadDistance(0)

            if (!shouldLoad || indicator.phase !== 'ready') {
                return
            }

            pullToLoadLoadingRef.current = true
            setPullToLoadLoading(true)
            void loadOlderPreservingScroll().finally(() => {
                pullToLoadLoadingRef.current = false
                setPullToLoadLoading(false)
                setPullToLoadDistance(0)
            })
        }

        const handleTouchEnd = () => {
            finishPull(true)
        }

        const handleTouchCancel = () => {
            finishPull(false)
        }

        const handlePointerMove = (event: PointerEvent) => {
            // Wheel covers trackpads; this covers a desktop scrollbar drag.
            if (event.pointerType !== 'touch' && event.buttons !== 0) {
                markManualScrollIntent()
            }
        }

        viewport.addEventListener('touchstart', handleTouchStart, { passive: true })
        viewport.addEventListener('touchmove', handleTouchMove, { passive: false })
        viewport.addEventListener('touchend', handleTouchEnd)
        viewport.addEventListener('touchcancel', handleTouchCancel)
        viewport.addEventListener('pointermove', handlePointerMove, { passive: true })

        return () => {
            viewport.removeEventListener('touchstart', handleTouchStart)
            viewport.removeEventListener('touchmove', handleTouchMove)
            viewport.removeEventListener('touchend', handleTouchEnd)
            viewport.removeEventListener('touchcancel', handleTouchCancel)
            viewport.removeEventListener('pointermove', handlePointerMove)
        }
    }, [
        canStartPullToLoadOlder,
        loadOlderPreservingScroll,
        markManualScrollIntent,
        resetPullGesture,
        setPullToLoadDistance
    ])

    useEffect(() => {
        handleLoadMoreRef.current = () => {
            void loadOlderPreservingScroll()
        }
    }, [loadOlderPreservingScroll])

    useEffect(() => {
        handleLoadNewerRef.current = () => {
            void loadNewerPreservingScroll()
        }
    }, [loadNewerPreservingScroll])

    useEffect(() => {
        const viewport = viewportRef.current
        if (!viewport) {
            return
        }

        const handleWheel = (event: WheelEvent) => {
            if (
                Math.abs(event.deltaY) > TOP_LOAD_WHEEL_DELTA_EPSILON_PX
                && Math.abs(event.deltaY) >= Math.abs(event.deltaX)
            ) {
                markManualScrollIntent()
                if (event.deltaY > 0 && hasNewerMessagesRef.current
                    && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= MANUAL_SCROLL_EPSILON_PX) {
                    handleLoadNewerRef.current()
                }
            }
            if (!shouldLoadOlderFromTopWheel({
                scrollTop: viewport.scrollTop,
                deltaY: event.deltaY,
                deltaX: event.deltaX
            })) {
                return
            }

            initialScrollDeadlineRef.current = 0
            clearInitialScrollTimers()
            autoScrollEnabledRef.current = false
            void loadOlderPreservingScroll()
        }

        viewport.addEventListener('wheel', handleWheel, { passive: true })
        return () => viewport.removeEventListener('wheel', handleWheel)
    }, [clearInitialScrollTimers, loadOlderPreservingScroll, markManualScrollIntent])

    useEffect(() => {
        const sentinel = topSentinelRef.current
        const viewport = viewportRef.current
        if (!sentinel || !viewport || !props.hasMoreMessages || props.isLoadingMessages) {
            return
        }
        if (typeof IntersectionObserver === 'undefined') {
            return
        }
        if (!shouldEnableTopSentinelAutoLoad(typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : undefined)) {
            return
        }

        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        if (isInitialScrollSettling() || reviewingRef.current) {
                            continue
                        }
                        handleLoadMoreRef.current()
                    }
                }
            },
            {
                root: viewport,
                rootMargin: '200px 0px 0px 0px'
            }
        )

        observer.observe(sentinel)
        return () => observer.disconnect()
    }, [props.hasMoreMessages, props.isLoadingMessages, isInitialScrollSettling])

    useEffect(() => {
        const content = contentRef.current
        const viewport = viewportRef.current
        if (!content || !viewport || typeof ResizeObserver === 'undefined') {
            return
        }

        const observer = new ResizeObserver(() => {
            if (pendingScrollRef.current?.restored) {
                restorePendingScrollPosition(viewport)
                schedulePendingScrollFinish()
                return
            }
            // Message DOM can grow after messagesVersion commits (assistant-ui
            // updates its external runtime in an effect, then markdown/tool
            // content may resize). Keep following while the user is at bottom.
            if (shouldFollowBottomInsetChange({
                autoScrollEnabled: autoScrollEnabledRef.current,
                atBottom: atBottomRef.current,
                restoringScroll: pendingScrollRef.current !== null
            })) {
                scrollToBottomInstant()
            }
        })
        observer.observe(content)
        return () => observer.disconnect()
    }, [restorePendingScrollPosition, schedulePendingScrollFinish, scrollToBottomInstant])

    useLayoutEffect(() => {
        const pending = pendingScrollRef.current
        const viewport = viewportRef.current
        if (!viewport) {
            return
        }
        if (pending) {
            if (props.isLoadingMoreMessages || props.isLoadingNewerMessages) return
            const baseline = pendingLoadBaselineRef.current
            if (shouldWaitForDeferredHistoryRender({
                hasPendingRestore: true,
                baselineSourceMessagesVersion: baseline?.sourceMessagesVersion ?? null,
                sourceMessagesVersion: props.sourceMessagesVersion ?? props.messagesVersion,
                renderedMessagesVersion: props.messagesVersion
            })) return
            if (baseline && props.messagesVersion === baseline.messagesVersion) return
            restorePendingScrollPosition(viewport)
            schedulePendingScrollFinish()
            return
        }
        if (shouldFollowBottomInsetChange({
            autoScrollEnabled: autoScrollEnabledRef.current,
            atBottom: atBottomRef.current,
            restoringScroll: false
        })) {
            scrollToBottomInstant()
        }
    }, [props.messagesVersion, props.isLoadingMoreMessages, props.isLoadingNewerMessages, restorePendingScrollPosition, schedulePendingScrollFinish, scrollToBottomInstant])

    useEffect(() => {
        isLoadingMoreRef.current = props.isLoadingMoreMessages
        isLoadingNewerRef.current = props.isLoadingNewerMessages
        const isLoadingPage = props.isLoadingMoreMessages || props.isLoadingNewerMessages
        const wasLoadingPage = prevLoadingMoreRef.current
        if (isLoadingPage) {
            clearPendingLoadSettleTimer()
            loadStartedRef.current = true
        }
        if (wasLoadingPage && !isLoadingPage) {
            const baseline = pendingLoadBaselineRef.current
            const waitForDeferredRender = shouldWaitForDeferredHistoryRender({
                hasPendingRestore: pendingScrollRef.current !== null,
                baselineSourceMessagesVersion: baseline?.sourceMessagesVersion ?? null,
                sourceMessagesVersion: props.sourceMessagesVersion ?? props.messagesVersion,
                renderedMessagesVersion: props.messagesVersion,
            })
            if (pendingScrollRef.current && !waitForDeferredRender) {
                const renderedChanged = props.messagesVersion !== baseline?.messagesVersion
                const viewport = viewportRef.current
                if (renderedChanged && viewport) {
                    restorePendingScrollPosition(viewport)
                    schedulePendingScrollFinish()
                } else {
                    finishPendingScrollRestore(true)
                }
            }
            if (!waitForDeferredRender && !pendingScrollRef.current) {
                settlePendingLoad(true)
            }
        }
        prevLoadingMoreRef.current = isLoadingPage
    }, [clearPendingLoadSettleTimer, finishPendingScrollRestore, props.isLoadingMoreMessages, props.isLoadingNewerMessages, props.messagesVersion,
        props.sourceMessagesVersion, restorePendingScrollPosition, schedulePendingScrollFinish, settlePendingLoad])

    // Keep the paging control until the deferred message window catches
    // up, otherwise the old page briefly shrinks under the reader.
    const waitingForNewerRows = pendingScrollRef.current?.direction === 'newer'
        && props.messagesVersion < (props.sourceMessagesVersion ?? props.messagesVersion)
    const showSkeleton = props.isLoadingMessages && props.rawMessagesCount === 0 && props.pendingCount === 0
    const pullToLoadIndicator = getPullToLoadOlderIndicator({
        enabled: props.hasMoreMessages && !props.isLoadingMessages,
        loading: pullToLoadLoading,
        distancePx: pullToLoadDistance
    })
    const showHistoryLoadingNotice = shouldShowHistoryLoadingNotice({
        isLoadingOlder: props.isLoadingMoreMessages,
        isLoadingNewer: props.isLoadingNewerMessages,
        loadLocked: loadLockRef.current,
        showRestoredNotice: showHistoryRestoredNotice,
        pullToLoadLoading
    })
    const historyNoticeTop = `calc(var(${MOBILE_LAYOUT_CONTRACT.thread.topSafeAreaVariable}) + ${(props.topInset ?? 0) + 8}px)`

    return (
        <HappyChatProvider value={{
            onHandoff: props.onHandoff,
            api: props.api,
            sessionId: props.sessionId,
            metadata: props.metadata,
            terminalToolDisplayMode,
            disabled: props.disabled,
            onRefresh: props.onRefresh,
            onRetryMessage: props.onRetryMessage,
            hasMoreMessages: props.hasMoreMessages,
            isLoadingMoreMessages: props.isLoadingMoreMessages,
            loadOlderMessagesPreservingScroll: loadOlderPreservingScroll,
            toolGroupExpansionStates,
            setToolGroupExpansionState,
            toolGroupRunActive: props.toolGroupRunActive,
            turnChanges,
            sessionImage: props.fileLinkTarget ? undefined : sessionImage,
            fileLinkTarget: props.fileLinkTarget
        }}>
            <ThreadPrimitive.Root
                className="relative flex min-h-0 flex-1 flex-col"
                data-testid={MOBILE_LAYOUT_CONTRACT.thread.testId}
                data-mobile-layout-contract={MOBILE_LAYOUT_CONTRACT.thread.state}
            >
                <ThreadPrimitive.Viewport
                    asChild
                    autoScroll={false}
                    scrollToBottomOnInitialize={false}
                    scrollToBottomOnRunStart={false}
                    scrollToBottomOnThreadSwitch={false}
                >
                    <div
                        ref={viewportRef}
                        className="app-scroll-y min-h-0 flex-1 overflow-x-hidden"
                        data-testid="happy-thread-viewport"
                    >
                        <div
                            ref={contentRef}
                            className="session-thread-content mx-auto min-h-full w-full max-w-content min-w-0 bg-[var(--app-chat-canvas)] p-3"
                            style={getThreadContentPadding(props)}
                            data-testid="happy-thread-content"
                        >
                            <div ref={topSentinelRef} className="h-px w-full" aria-hidden="true" />
                            {showSkeleton ? (
                                <MessageSkeleton />
                            ) : (
                                <>
                                    {props.messagesWarning ? (
                                        <SessionDetailStatusNotice
                                            tone="warning"
                                            title={props.messagesWarning}
                                            className="mb-3 ml-0 max-w-full"
                                            testId="happy-thread-messages-warning"
                                        />
                                    ) : null}

                                    {import.meta.env.DEV && props.normalizedMessagesCount === 0 && props.rawMessagesCount > 0 ? (
                                        <div className="mb-2 rounded-md bg-amber-500/10 p-2 text-xs">
                                            Message normalization returned 0 items for {props.rawMessagesCount} messages (see `web/src/chat/normalize.ts`).
                                        </div>
                                    ) : null}
                                </>
                            )}
                            <div className="happy-thread-messages flex flex-col gap-3 sm:gap-4">
                                <ImageGalleryProvider>
                                    {props.turnSpeedMessages ? (
                                        <TurnSpeedProvider turns={turnSpeeds}>
                                            <ThreadRows />
                                        </TurnSpeedProvider>
                                    ) : <ThreadRows />}
                                </ImageGalleryProvider>
                                {props.trailingMessage}
                            </div>
                            {props.hasNewerMessages || waitingForNewerRows ? (
                                <div className="flex justify-center py-3" data-testid="load-newer-messages">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={props.isLoadingNewerMessages || waitingForNewerRows}
                                        onClick={() => { void loadNewerPreservingScroll() }}
                                    >
                                        {props.isLoadingNewerMessages ? <Spinner size="sm" label={null} /> : null}
                                        {t(props.isLoadingNewerMessages
                                            ? 'session.history.loadingNewer'
                                            : 'session.history.loadNewer')}
                                    </Button>
                                </div>
                            ) : null}
                        </div>
                    </div>
                </ThreadPrimitive.Viewport>
                {!reviewingRef.current && (showHistoryLoadingNotice || showHistoryRestoredNotice) ? (
                    <div
                        className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 rounded-full border border-[var(--app-border)] bg-[var(--app-bg)]/95 px-3 py-1.5 text-xs text-[var(--app-hint)] shadow-sm"
                        style={{ top: historyNoticeTop }}
                        role="status"
                        data-testid="history-load-position-notice"
                    >
                        <span className="flex items-center gap-1.5 whitespace-nowrap">
                            {showHistoryLoadingNotice ? <Spinner size="sm" label={null} /> : null}
                            {t(showHistoryLoadingNotice
                                ? pendingLoadDirectionRef.current === 'newer'
                                    ? 'session.history.loadingNewer'
                                    : 'session.history.loadingOlder'
                                : 'session.history.positionRestored')}
                        </span>
                    </div>
                ) : null}
                <PullToLoadOlderIndicator {...pullToLoadIndicator} />
                {(props.scrollButtonPositionReady ?? true) ? (
                    <ScrollToBottomButton
                        count={props.pendingCount}
                        visible={isAwayFromBottom || props.hasNewerMessages}
                        hidden={shouldHideScrollToBottomButton({
                            bottomAccessoryExpanded: props.bottomAccessoryExpanded,
                            bottomAccessoryVisible: props.bottomAccessoryVisible,
                            pendingCount: props.pendingCount
                        })}
                        bottomInset={props.scrollButtonBottomInset ?? props.bottomInset}
                        bottomSafeAreaInset={props.bottomSafeAreaInset}
                        bottomAccessoryVisible={props.scrollButtonBottomInset === undefined ? props.bottomAccessoryVisible : false}
                        onClick={scrollToBottom}
                    />
                ) : null}
                <QuestionNavigator key={props.sessionId} control={navigationRef} viewport={viewportRef}
                    blocks={props.promptBlocks} hasOlder={props.hasMoreMessages} hasNewer={props.hasNewerMessages}
                    canAutoFill={canLoadPageWithoutTrimming(props.rawMessagesCount)}
                    loading={props.isLoadingMessages || props.isLoadingMoreMessages || props.isLoadingNewerMessages}
                    pending={() => pendingLoadPromiseRef.current} load={loadPagePreservingScroll}
                    beginReview={beginReview} hidden={props.bottomAccessoryExpanded}
                    open={props.outlineOpen} setOpen={props.onOutlineOpenChange} />
            </ThreadPrimitive.Root>
        </HappyChatProvider>
    )
}
