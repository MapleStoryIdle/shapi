import type { ChatBlock, ToolCallBlock } from '@/chat/types'
import { isOperationGroup, type OperationToolGroup, isPendingToolApproval, isStandaloneQuestionToolName, isToolGroupBlock, summarizeToolGroup, type ToolGroupBlock, type VisibleChatBlock } from '@/chat/toolGroups'

function isAssistantVisibleBlock(block: VisibleChatBlock): boolean {
    if (isPendingToolApproval(block)) return false
    if (block.kind === 'tool-call' && isStandaloneQuestionToolName(block.tool.name)) return false
    if (block.kind === 'user-text') return false
    if (block.kind === 'question-answer') return false
    if (block.kind === 'agent-event') return false
    // Generated images are completed assistant output, not process detail.
    // Keep them (and preceding milestone cards such as Skill) out of a
    // collapsible result-details group.
    if (block.kind === 'generated-image') return false
    if (block.kind === 'cli-output' && block.source === 'user') return false
    return true
}

function firstInvokedAt(blocks: VisibleChatBlock[]): number | null {
    for (const block of blocks) {
        if ('invokedAt' in block && block.invokedAt != null) {
            return block.invokedAt
        }
    }
    return null
}

function flattenSourceBlock(
    block: VisibleChatBlock,
    tools: ToolCallBlock[],
    detailBlocks: ChatBlock[]
): void {
    if (block.kind === 'question-answer') return

    if (isToolGroupBlock(block)) {
        tools.push(...block.tools)
        if (block.detailBlocks && block.detailBlocks.length > 0) {
            detailBlocks.push(...block.detailBlocks)
        } else {
            detailBlocks.push(...block.tools)
        }
        return
    }

    if (block.kind === 'tool-call') {
        tools.push(block)
    }

    detailBlocks.push(block)
}

function collectExpansionStateKeys(blocks: readonly VisibleChatBlock[]): string[] {
    const keys: string[] = []
    for (const block of blocks) {
        if (!isToolGroupBlock(block)) continue
        for (const key of block.expansionStateKeys ?? [block.id]) {
            if (!keys.includes(key)) {
                keys.push(key)
            }
        }
    }
    return keys
}

function createResultDetailsGroup(
    sourceBlocks: VisibleChatBlock[],
    tools: ToolCallBlock[],
    detailBlocks: ChatBlock[],
    options: {
        id?: string
        turnActive?: boolean
    } = {}
): ToolGroupBlock {
    const firstBlock = sourceBlocks[0]
    const firstToolId = tools[0]?.id ?? firstBlock.id
    const lastToolId = tools[tools.length - 1]?.id ?? firstToolId

    return {
        kind: 'tool-group',
        id: options.id ?? `tool-group:result-details:${firstBlock.id}`,
        createdAt: firstBlock.createdAt,
        invokedAt: firstInvokedAt(sourceBlocks),
        firstToolId,
        lastToolId,
        tools,
        defaultOpen: false,
        historyState: 'complete',
        needsOlderHistory: false,
        summary: summarizeToolGroup(tools),
        expansionStateKeys: collectExpansionStateKeys(sourceBlocks),
        detailBlocks,
        showAgentIcon: tools.length > 0,
        forceCompact: true,
        ...(options.turnActive ? { turnActive: true } : {})
    }
}

function transformActiveProcessGroup(group: VisibleChatBlock[], canInheritRunState: boolean): VisibleChatBlock[] {
    const tools: ToolCallBlock[] = []
    const detailBlocks: ChatBlock[] = []

    for (const block of group) {
        flattenSourceBlock(block, tools, detailBlocks)
    }

    // A compact activity group needs at least one real tool artifact. Keep a
    // reasoning-only turn in its native renderer, and never hide a permission
    // request that still needs a tap from the user.
    if (
        tools.length === 0
        || tools.some((tool) => tool.tool.permission?.status === 'pending')
    ) {
        return group
    }

    return [createResultDetailsGroup(group, tools, detailBlocks, {
        id: `tool-group:active-process:${tools[0]!.id}`,
        turnActive: canInheritRunState || tools.some(tool => tool.tool.state === 'running' || tool.tool.state === 'pending')
    })]
}

function transformAssistantGroup(group: VisibleChatBlock[]): VisibleChatBlock[] {
    const activity = group.find(isOperationGroup)
    const finalBlock = group[group.length - 1]
    const hasAnswer = finalBlock.kind === 'agent-text' && finalBlock.text.trim().length > 0
    if (!activity && (group.length < 2 || !hasAnswer)) return group

    const tools: ToolCallBlock[] = []
    const detailBlocks: ChatBlock[] = []
    const details = hasAnswer ? group.slice(0, -1) : group
    const detailSourceBlocks = activity ? details.filter(block => block !== activity) : details
    if (
        !activity && detailSourceBlocks.length === 1
        && detailSourceBlocks[0]?.kind === 'tool-call'
        && detailSourceBlocks[0].tool.name === 'Skill'
    ) {
        return group
    }

    for (const block of detailSourceBlocks) {
        flattenSourceBlock(block, tools, detailBlocks)
    }

    const reasoningOnly = detailSourceBlocks.every((block) => block.kind === 'agent-reasoning')
    if (!activity && tools.length === 0 && !reasoningOnly) {
        return group
    }

    const process = createResultDetailsGroup(group, tools, detailBlocks)
    if (activity) {
        process.operationGroup = activity
        // A new completion starts folded, independently of any open live steps.
        process.expansionStateKeys = [process.id]
    }
    return hasAnswer ? [process, finalBlock] : [process]
}

/**
 * A live turn can contain several process groups. Only its newest process
 * opens itself; older activity remains quiet until the operator asks for it.
 */
function markLatestActiveProcessDefaultOpen(blocks: VisibleChatBlock[]): VisibleChatBlock[] {
    const latestActiveIndex = blocks.findLastIndex((block) => (
        isToolGroupBlock(block) && !block.operations
        && (block.turnActive === true || block.tools.some((tool) => (
            tool.tool.state === 'running' || tool.tool.state === 'pending'
        )))
    ))
    if (latestActiveIndex === -1) return blocks

    return blocks.map((block, index) => {
        if (!isToolGroupBlock(block) || block.operations) return block
        const active = block.turnActive === true || block.tools.some((tool) => (
            tool.tool.state === 'running' || tool.tool.state === 'pending'
        ))
        if (!active) return block
        return { ...block, defaultOpen: index === latestActiveIndex }
    })
}

/**
 * A Runner can finish its latest tool before the assistant turn itself ends.
 * Keep that newest process row live until the session reports idle or shows
 * a separate approval for its next action. An approval pauses inferred
 * activity, not tools that are actually still running.
 */
function markLatestCurrentTurnProcessActive(blocks: VisibleChatBlock[]): VisibleChatBlock[] {
    const latestBoundaryIndex = blocks.findLastIndex((block) => (
        block.kind === 'user-text' || block.kind === 'question-answer' || isPendingToolApproval(block)
    ))
    const latestProcessIndex = blocks.findLastIndex((block, index) => (
        index > latestBoundaryIndex && isToolGroupBlock(block) && !block.operations
    ))
    if (latestProcessIndex === -1) return blocks
    return blocks.map((block, index) => (
        index === latestProcessIndex && isToolGroupBlock(block) && !block.operations
            ? { ...block, turnActive: true }
            : block
    ))
}

export function groupAssistantResultDetails(
    blocks: VisibleChatBlock[],
    options: {
        runActive?: boolean
        aggregateActiveProcess?: boolean
        activeTurnStartsAtBeginning?: boolean
    } = {}
): VisibleChatBlock[] {
    const transformed: VisibleChatBlock[] = []
    let group: VisibleChatBlock[] = []
    let groupStartIndex = -1
    const latestUserIndex = blocks.findLastIndex((block) => (
        block.kind === 'user-text' || block.kind === 'question-answer'
    ))
    if (options.runActive && latestUserIndex === -1 && !options.activeTurnStartsAtBeginning) {
        // A long turn may have paged its prompt out. Do not compact unknown
        // history, but keep its live activity card reachable at the end.
        const activity = blocks.find(isOperationGroup)
        if (!activity || activity === blocks.at(-1) || isPendingToolApproval(blocks.at(-1)!)) return blocks
        return [...blocks.filter(block => block !== activity), activity]
    }
    let liveOperations: OperationToolGroup | undefined
    const latestApprovalIndex = options.runActive ? blocks.findLastIndex(isPendingToolApproval) : -1

    const flushGroup = () => {
        if (group.length === 0) return
        const isCurrentTurnGroup = groupStartIndex > latestUserIndex
        transformed.push(...(
            options.runActive && isCurrentTurnGroup
                ? options.aggregateActiveProcess
                    ? transformActiveProcessGroup(group, groupStartIndex > latestApprovalIndex)
                    : group
                : transformAssistantGroup(group)
        ))
        group = []
        groupStartIndex = -1
    }

    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index]!
        if (options.runActive && index > latestUserIndex && isOperationGroup(block)) {
            liveOperations = block
            continue
        }
        if (!isAssistantVisibleBlock(block)) {
            flushGroup()
            transformed.push(block)
            continue
        }
        if (group.length === 0) {
            groupStartIndex = index
        }
        group.push(block)
    }

    flushGroup()
    // Keep the card at the tail of the live turn, never over an approval prompt.
    if (liveOperations) {
        let end = transformed.length
        while (end && isPendingToolApproval(transformed[end - 1]!)) end--
        transformed.splice(end, 0, liveOperations)
    }
    return options.runActive
        ? markLatestActiveProcessDefaultOpen(markLatestCurrentTurnProcessActive(transformed))
        : transformed
}
