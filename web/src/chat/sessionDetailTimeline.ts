import type { ChatBlock } from '@/chat/types'
import {
    buildVisibleChatBlocks,
    isPendingToolApproval,
    isToolGroupBlock,
    type ToolGroupBlock,
    type VisibleChatBlock
} from '@/chat/toolGroups'
import { groupAssistantResultDetails } from '@/chat/assistantResultGrouping'
import { toQuestionAnswerBlock } from '@/chat/questionAnswers'
import type { TerminalToolDisplayMode } from '@/hooks/useTerminalToolDisplayMode'

/**
 * Display options shared by the SHAPI and native Codex detail timelines.
 * Fetching and mutation stay source-specific; once records are ChatBlocks,
 * both routes use this same grouping and compact-result policy.
 */
export type SessionDetailTimelineOptions = {
    hasMoreMessages: boolean
    previousGroups?: readonly ToolGroupBlock[]
    terminalToolDisplayMode?: TerminalToolDisplayMode
    runActive?: boolean
    /** Native Codex: keep one process row across reasoning/tool snapshots. */
    aggregateActiveProcess?: boolean
    /** Runner clock for the active turn; protects completed history while its user row is still arriving. */
    activeTurnStartedAt?: number
}

export type SessionDetailTimeline = {
    /** Tool groups before the current-turn result compaction policy is applied. */
    grouped: VisibleChatBlock[]
    /** Blocks ready for the shared detail-thread renderer. */
    visible: VisibleChatBlock[]
}

/**
 * Find the active turn's Process row, excluding historical groups, so older
 * activity cannot suppress the current turn's plain thinking placeholder.
 */
export function hasCurrentTurnProcess(
    blocks: readonly VisibleChatBlock[],
    options: { minCreatedAt?: number | null } = {}
): boolean {
    return blocks.some((block) => (
        isToolGroupBlock(block)
        // A child-agent card is its own live surface. Keep the separate
        // thinking row for it, per the child-agent activity contract.
        && block.tools.some((tool) => tool.tool.name !== 'CodexAgent')
        && (options.minCreatedAt == null || block.createdAt >= options.minCreatedAt)
    ))
}

/**
 * The session store preserves block identity for unchanged history. Retain the
 * last derived timeline so a stream update only rebuilds the active turn after
 * its last user-message boundary. A user message is a safe separator for both
 * tool grouping and assistant-result compaction.
 */
export type SessionDetailTimelineCache = {
    blocks: readonly ChatBlock[]
    hasMoreMessages: boolean
    terminalToolDisplayMode: TerminalToolDisplayMode | undefined
    runActive: boolean | undefined
    aggregateActiveProcess: boolean | undefined
    activeTurnStartedAt: number | undefined
    timeline: SessionDetailTimeline
}

export type IncrementalSessionDetailTimelineResult = {
    timeline: SessionDetailTimeline
    cache: SessionDetailTimelineCache
    reusedPrefix: boolean
}

function getCommonBlockPrefixLength(
    previous: readonly ChatBlock[],
    next: readonly ChatBlock[]
): number {
    const length = Math.min(previous.length, next.length)
    let index = 0
    while (index < length && previous[index] === next[index]) {
        index += 1
    }
    return index
}

function getLastUserBoundaryIndex(blocks: readonly ChatBlock[], endExclusive: number): number {
    for (let index = endExclusive - 1; index >= 0; index -= 1) {
        if (blocks[index]?.kind === 'user-text') {
            return index
        }
    }
    return -1
}

function getVisiblePrefixBeforeUserBoundary(
    blocks: readonly VisibleChatBlock[],
    userBlockId: string
): VisibleChatBlock[] | null {
    const index = blocks.findIndex((block) => block.id === userBlockId)
    return index === -1 ? null : blocks.slice(0, index)
}

function getTailPreviousGroups(
    timeline: SessionDetailTimeline,
    tailBlocks: readonly ChatBlock[]
): ToolGroupBlock[] {
    const tailToolIds = new Set(
        tailBlocks
            .filter((block): block is Extract<ChatBlock, { kind: 'tool-call' }> => block.kind === 'tool-call')
            .map((block) => block.id)
    )

    return timeline.grouped.filter(isToolGroupBlock).filter((group) => (
        group.tools.some((tool) => tailToolIds.has(tool.id))
    ))
}

function createTimelineCache(
    blocks: readonly ChatBlock[],
    options: SessionDetailTimelineOptions,
    timeline: SessionDetailTimeline
): SessionDetailTimelineCache {
    return {
        blocks,
        hasMoreMessages: options.hasMoreMessages,
        terminalToolDisplayMode: options.terminalToolDisplayMode,
        runActive: options.runActive,
        aggregateActiveProcess: options.aggregateActiveProcess,
        activeTurnStartedAt: options.activeTurnStartedAt,
        timeline
    }
}

function canReuseTimelinePrefix(
    options: SessionDetailTimelineOptions,
    cache: SessionDetailTimelineCache
): boolean {
    return cache.hasMoreMessages === options.hasMoreMessages
        && cache.terminalToolDisplayMode === options.terminalToolDisplayMode
        && cache.runActive === options.runActive
        && cache.aggregateActiveProcess === options.aggregateActiveProcess
        && cache.activeTurnStartedAt === options.activeTurnStartedAt
}

// Operations are anchored at the first call, so grouped order alone cannot
// tell a reply from commentary followed by another call. Check the source
// tail first, then only the current turn's already-computed group counts.
function isOperationReply(tail: ChatBlock | undefined, grouped: VisibleChatBlock[]): boolean {
    if (tail?.kind !== 'agent-text' || !tail.text.trim()) return false
    let hasOperations = false
    for (let i = grouped.length - 1; i >= 0; i--) {
        const block = grouped[i]!
        if (block.kind === 'user-text' || block.kind === 'question-answer') break
        if (isToolGroupBlock(block)) {
            if (block.summary.runningCount || block.summary.pendingCount) return false
            if (block.operations) hasOperations = true
        } else if (block.kind === 'tool-call' && (isPendingToolApproval(block)
            || block.tool.state === 'running' || block.tool.state === 'pending')) {
            return false
        }
    }
    return hasOperations
}

function buildTimelineSegment(
    blocks: readonly ChatBlock[],
    options: SessionDetailTimelineOptions,
    activeTurnStartsAtBeginning = false
): SessionDetailTimeline {
    const grouped = foldActiveTurnReasoningIntoNearestToolGroup(
        buildVisibleChatBlocks(compactActiveTurnReasoning([...blocks], options.runActive), {
            hasMoreMessages: options.hasMoreMessages,
            previousGroups: options.previousGroups ? [...options.previousGroups] : undefined,
            terminalToolDisplayMode: options.terminalToolDisplayMode
        }),
        options.runActive
    )

    return {
        grouped,
        visible: groupAssistantResultDetails(grouped, {
            // Use the completed layout while the answer streams, not the
            // Runner's delayed idle signal. New work restores the live layout.
            runActive: options.runActive && !isOperationReply(blocks.at(-1), grouped),
            aggregateActiveProcess: options.aggregateActiveProcess,
            activeTurnStartsAtBeginning
        })
    }
}

/**
 * A running native Codex turn can emit many complete reasoning snapshots.
 * They describe the same moving thought, so keep only the newest snapshot in
 * the active turn. Completed turns retain their history inside result details.
 */
function compactActiveTurnReasoning<T extends VisibleChatBlock>(
    blocks: T[],
    runActive: boolean | undefined
): T[] {
    if (!runActive) return blocks

    const latestBoundaryIndex = blocks.findLastIndex((block) => (
        block.kind === 'user-text' || block.kind === 'question-answer'
        || (block.kind === 'tool-call' && toQuestionAnswerBlock(block) !== null)
        || isPendingToolApproval(block)
    ))
    let latestReasoningIndex = -1
    let reasoningCount = 0
    for (let index = latestBoundaryIndex + 1; index < blocks.length; index += 1) {
        if (blocks[index]?.kind !== 'agent-reasoning') continue
        latestReasoningIndex = index
        reasoningCount += 1
    }
    if (reasoningCount < 2) return blocks

    return blocks.filter((block, index) => (
        index <= latestBoundaryIndex
        || block.kind !== 'agent-reasoning'
        || index === latestReasoningIndex
    ))
}

/**
 * Keep live reasoning available without rendering a separate noisy row beside
 * the tool activity it describes. A reasoning-only turn remains visible.
 */
function foldActiveTurnReasoningIntoNearestToolGroup(
    blocks: VisibleChatBlock[],
    runActive: boolean | undefined
): VisibleChatBlock[] {
    if (!runActive) return blocks

    const latestBoundaryIndex = blocks.findLastIndex((block) => (
        block.kind === 'user-text' || block.kind === 'question-answer' || isPendingToolApproval(block)
    ))
    const reasoningIndex = blocks.findLastIndex((block, index) => (
        index > latestBoundaryIndex && block.kind === 'agent-reasoning'
    ))
    if (reasoningIndex === -1) return blocks

    const groupIndexes: number[] = []
    for (let index = latestBoundaryIndex + 1; index < blocks.length; index += 1) {
        const candidate = blocks[index]!
        if (isToolGroupBlock(candidate) && !candidate.operations) groupIndexes.push(index)
    }
    if (groupIndexes.length === 0) return blocks

    const targetIndex = groupIndexes.reduce((nearest, candidate) => {
        const nearestDistance = Math.abs(nearest - reasoningIndex)
        const candidateDistance = Math.abs(candidate - reasoningIndex)
        return candidateDistance < nearestDistance ? candidate : nearest
    })
    const target = blocks[targetIndex]!
    const reasoning = blocks[reasoningIndex]!
    if (!isToolGroupBlock(target) || reasoning.kind !== 'agent-reasoning') return blocks

    const detailBlocks = [...(target.detailBlocks ?? target.tools), reasoning]
        .filter((block, index, source) => source.findIndex((candidate) => candidate.id === block.id) === index)
        .sort((left, right) => left.createdAt - right.createdAt)

    return blocks
        .filter((_, index) => index !== reasoningIndex)
        .map((block) => block === target ? { ...target, detailBlocks } : block)
}

export function buildSessionDetailTimeline(
    blocks: readonly ChatBlock[],
    options: SessionDetailTimelineOptions
): SessionDetailTimeline {
    if (options.runActive && options.activeTurnStartedAt !== undefined) {
        const hasActiveUserBoundary = blocks.some((block) => (
            block.kind === 'user-text' && block.createdAt >= options.activeTurnStartedAt!
        ))
        if (!hasActiveUserBoundary) {
            const activeIndex = blocks.findIndex((block) => block.createdAt >= options.activeTurnStartedAt!)
            const historyEnd = activeIndex === -1 ? blocks.length : activeIndex
            const history = buildTimelineSegment(blocks.slice(0, historyEnd), {
                ...options,
                runActive: false,
                hasMoreMessages: options.hasMoreMessages
            })
            if (activeIndex === -1) return history

            const active = buildTimelineSegment(blocks.slice(activeIndex), {
                ...options,
                hasMoreMessages: false,
                previousGroups: getTailPreviousGroups(history, blocks.slice(activeIndex))
            }, true)
            return {
                grouped: [...history.grouped, ...active.grouped],
                visible: [...history.visible, ...active.visible]
            }
        }
    }

    return buildTimelineSegment(blocks, options)
}

/**
 * Incremental companion to buildSessionDetailTimeline.
 *
 * It is intentionally conservative: a pagination/mode/run-state change, no
 * stable user boundary, or a changed prefix all take the complete path. That
 * keeps grouping semantics identical while saving the common "new stream text
 * at the bottom" case from re-walking finished history.
 */
export function buildIncrementalSessionDetailTimeline(
    blocks: readonly ChatBlock[],
    options: SessionDetailTimelineOptions,
    previousCache: SessionDetailTimelineCache | null | undefined
): IncrementalSessionDetailTimelineResult {
    if (!previousCache || !canReuseTimelinePrefix(options, previousCache)) {
        const timeline = buildSessionDetailTimeline(blocks, options)
        return {
            timeline,
            cache: createTimelineCache(blocks, options, timeline),
            reusedPrefix: false
        }
    }

    const commonPrefixLength = getCommonBlockPrefixLength(previousCache.blocks, blocks)
    if (commonPrefixLength === blocks.length && commonPrefixLength === previousCache.blocks.length) {
        return {
            timeline: previousCache.timeline,
            cache: createTimelineCache(blocks, options, previousCache.timeline),
            reusedPrefix: true
        }
    }

    const boundaryIndex = getLastUserBoundaryIndex(blocks, commonPrefixLength)
    if (boundaryIndex === -1) {
        const timeline = buildSessionDetailTimeline(blocks, options)
        return {
            timeline,
            cache: createTimelineCache(blocks, options, timeline),
            reusedPrefix: false
        }
    }

    const boundaryId = blocks[boundaryIndex]!.id
    const groupedPrefix = getVisiblePrefixBeforeUserBoundary(previousCache.timeline.grouped, boundaryId)
    const visiblePrefix = getVisiblePrefixBeforeUserBoundary(previousCache.timeline.visible, boundaryId)
    if (!groupedPrefix || !visiblePrefix) {
        const timeline = buildSessionDetailTimeline(blocks, options)
        return {
            timeline,
            cache: createTimelineCache(blocks, options, timeline),
            reusedPrefix: false
        }
    }

    // Keep the boundary while deriving the tail: active-turn grouping needs it
    // to distinguish this turn from paged-in history.
    const tailBlocks = blocks.slice(boundaryIndex)
    const tail = buildSessionDetailTimeline(tailBlocks, {
        // The tail starts at a user boundary, so it is never
        // the oldest visible history group even when the whole thread has more
        // pages available above it.
        hasMoreMessages: false,
        previousGroups: getTailPreviousGroups(previousCache.timeline, tailBlocks),
        terminalToolDisplayMode: options.terminalToolDisplayMode,
        runActive: options.runActive,
        aggregateActiveProcess: options.aggregateActiveProcess,
        activeTurnStartedAt: options.activeTurnStartedAt
    })
    const timeline: SessionDetailTimeline = {
        grouped: [...groupedPrefix, ...tail.grouped],
        visible: [...visiblePrefix, ...tail.visible]
    }

    return {
        timeline,
        cache: createTimelineCache(blocks, options, timeline),
        reusedPrefix: true
    }
}
