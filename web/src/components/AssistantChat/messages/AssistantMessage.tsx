import { useCallback, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { MessagePrimitive, useAssistantState } from '@assistant-ui/react'
import { Globe } from 'lucide-react'
import { DataButton, DataMessage } from '@/components/dataView/Entry'
import { HistoryText } from './HistoryText'
import { LongMessage, MAX_CHAT_MARKDOWN_LENGTH } from './LongMessage'
import { MarkdownText } from '@/components/assistant-ui/markdown-text'
import { Reasoning, ReasoningGroup } from '@/components/assistant-ui/reasoning'
import { HappyToolMessage } from '@/components/AssistantChat/messages/ToolMessage'
import { CliOutputBlock } from '@/components/CliOutputBlock'
import type { ToolGroupBlock } from '@/chat/toolGroups'
import {
    CompactToolGroupLabel,
    hasExpandableToolGroupContent,
    COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS,
    ToolGroupCompactHeaderProvider
} from '@/components/ToolCard/ToolGroupCard'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'
import { getAssistantCopyText } from '@/components/AssistantChat/messages/assistantCopyText'
import { getConversationMessageAnchorId } from '@/chat/outline'
import { CodexReviewCard } from '@/components/AssistantChat/messages/CodexReviewCard'
import { MessageDetailsFooter, shouldIgnoreMessageDetailsToggle } from '@/components/AssistantChat/messages/MessageDetails'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { AssistantReplyActions, useMessageActions } from '@/components/session-details/MessageActions'
import type { JumpTarget } from '@/components/session-details/types'
import { cn } from '@/lib/utils'
import { ImageGalleryTurn } from '@/components/image-preview-gallery'
import { TurnSpeedFootnote } from '../TurnSpeedFootnote'
import { TurnChangesCard } from './TurnChangesCard'
import { DecisionRequestCard } from '@/components/DecisionRequestCard'
import type { DecisionRequest } from '@hapi/protocol'
import {
    getDefaultToolGroupExpansionState,
    getPrimaryToolGroupExpansionStateKey,
    isToolGroupExpansionOpen,
    resolveToolGroupExpansionState
} from '@/components/ToolCard/toolGroupExpansion'

const TOOL_COMPONENTS = {
    Fallback: HappyToolMessage
} as const

function textTarget(part: { type: string; hapiMessageTarget?: JumpTarget }) {
    return part.type === 'text' ? part.hapiMessageTarget : undefined
}

function AssistantTextWithActions() {
    const target = useAssistantState(({ part }) => textTarget(part))
    const { action, menu, pointerProps } = useMessageActions(target ?? null)

    const browserTitle = useAssistantState(({ part }) => (
        part.type === 'text' && 'hapiBrowserComplete' in part && part.hapiBrowserComplete === true ? part.text : null
    ))
    const dataId = useAssistantState(({ part }) => 'hapiDataViewId' in part && typeof part.hapiDataViewId === 'string' ? part.hapiDataViewId : null)
    const structured = useAssistantState(({ part }) => part.type === 'text' && /^\s*[[{]/.test(part.text) ? part.text : null)
    const longText = useAssistantState(({ part }) => part.type === 'text' && part.text.length > MAX_CHAT_MARKDOWN_LENGTH ? part.text : null)
    if (dataId) return <DataMessage id={dataId} />
    const body = browserTitle ? (
        <div data-browser-complete="" className="flex min-w-0 items-start gap-1.5 py-1 text-[13px] leading-5 text-[var(--app-hint)]">
            <Globe aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{browserTitle}</span>
        </div>
    ) : <>
        {structured && <DataButton code={structured} />}
        {longText ? <LongMessage text={longText} /> : <HistoryText><MarkdownText /></HistoryText>}
    </>

    if (!target || !action) return body
    return (
        <div
            {...pointerProps}
            id={target.anchor ? getConversationMessageAnchorId(target.anchor) : undefined}
            className="min-w-0 scroll-mt-4"
        >
            {body}
            {menu}
        </div>
    )
}

const MESSAGE_PART_COMPONENTS = {
    Text: AssistantTextWithActions,
    Reasoning: Reasoning,
    ReasoningGroup: ReasoningGroup,
    tools: TOOL_COMPONENTS
} as const

function isToolGroupArtifact(value: unknown): value is ToolGroupBlock {
    if (!value || typeof value !== 'object') return false
    const maybe = value as Partial<ToolGroupBlock>
    return maybe.kind === 'tool-group'
        && typeof maybe.id === 'string'
        && Array.isArray(maybe.tools)
}

function AssistantToolGroupMetaBar(props: {
    headerRef: RefObject<HTMLButtonElement | null>
    panelRef: RefObject<HTMLDivElement | null>
    block: ToolGroupBlock
    expanded: boolean
    hideLineCounts: boolean
    onToggle: () => void
}) {
    if (!hasExpandableToolGroupContent(props.block)) {
        if (props.block.tools.length > 1) return null
        return (
            <div className={cn(COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS, 'mb-0.5')}>
                <CompactToolGroupLabel block={props.block} open={false} expandable={false} hideLineCounts={props.hideLineCounts} />
            </div>
        )
    }
    return (
        <div className="mb-0.5">
            <CompactToolGroupLabel block={props.block} open={props.expanded} hideLineCounts={props.hideLineCounts}
                onToggle={props.onToggle} panelRef={props.panelRef} headerRef={props.headerRef} />
        </div>
    )
}

export function HappyAssistantMessage() {
    const ctx = useHappyChatContext()
    const [detailsVisible, setDetailsVisible] = useState(false)
    const [actionsOpen, setActionsOpen] = useState(false)
    const streaming = useAssistantState(({ message, thread }) =>
        message.status?.type === 'running' || (message.isLast && thread.isRunning))
    // Joined replies have one footer. Branch and mark the final source record;
    // right-click still targets individual parts.
    const replyTarget = useAssistantState(({ message }) => {
        if (message.role !== 'assistant') return undefined
        const last = message.content.findLast(part => textTarget(part) !== undefined)
        return last ? textTarget(last) : undefined
    })
    const [unmanagedCompactToolGroupOpen, setUnmanagedCompactToolGroupOpen] = useState(false)
    const messageId = useAssistantState(({ message }) => message.id)
    const scrollAnchorId = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.scrollAnchorId) ?? messageId
    const imageGalleryTurn = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.imageGalleryTurn)
    const isCliOutput = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.kind === 'cli-output'
    })
    const codexReview = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.kind === 'codex-review' ? custom.review : undefined
    })
    const cliText = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        if (custom?.kind !== 'cli-output') return ''
        return message.content.find((part) => part.type === 'text')?.text ?? ''
    })
    const toolOnly = useAssistantState(({ message }) => {
        if (message.role !== 'assistant') return false
        const parts = message.content
        return parts.length > 0 && parts.every((part) => part.type === 'tool-call')
    })
    const firstToolGroup = useAssistantState(({ message }) => {
        if (message.role !== 'assistant') return null
        for (const part of message.content) {
            if (part.type !== 'tool-call') continue
            const artifact = (part as { artifact?: unknown }).artifact
            if (isToolGroupArtifact(artifact)) {
                return artifact
            }
        }
        return null
    })
    const copyText = useAssistantState(({ message }) => {
        if (message.role !== 'assistant') return ''
        return getAssistantCopyText(message.content)
    })
    const decision = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.kind === 'decision' ? custom.decision as DecisionRequest | undefined : undefined
    })

    if (decision) {
        return (
            <MessagePrimitive.Root
                id={getConversationMessageAnchorId(`decision:${decision.id}`)}
                className="scroll-mt-4 px-1 py-1 min-w-0 max-w-full overflow-x-hidden"
            >
                <DecisionRequestCard api={ctx.api} sessionId={ctx.sessionId} decision={decision} />
            </MessagePrimitive.Root>
        )
    }

    const invokedAt = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.invokedAt)
    const durationMs = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.durationMs)
    const usage = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.usage)
    const messageModel = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.model)
    const turnCount = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.turnCount)

    const rootClass = toolOnly
        ? cn(
            'py-1 min-w-0 max-w-full overflow-x-hidden',
            ctx.terminalToolDisplayMode === 'compact' ? 'px-3' : null
        )
        : 'happy-assistant-message px-2 py-2 min-w-0 max-w-full overflow-x-hidden'
    const showCompactToolGroupHeader = ctx.terminalToolDisplayMode === 'compact' && firstToolGroup !== null && !firstToolGroup.operations && !toolOnly
    const compactToolGroupId = firstToolGroup?.id ?? null
    const firstToolGroupManaged = ctx.setToolGroupExpansionState !== undefined
    const firstToolGroupDefaultExpansionState = getDefaultToolGroupExpansionState(false)
    const firstToolGroupExpansionState = firstToolGroup
        ? resolveToolGroupExpansionState(
            firstToolGroup,
            ctx.toolGroupExpansionStates,
            firstToolGroupDefaultExpansionState
        )
        : 'auto-closed'
    const compactToolGroupOpen = firstToolGroupManaged
        ? isToolGroupExpansionOpen(firstToolGroupExpansionState)
        : unmanagedCompactToolGroupOpen
    const setCompactToolGroupOpen = useCallback((nextOpen: boolean | ((current: boolean) => boolean)) => {
        const resolvedOpen = typeof nextOpen === 'function'
            ? nextOpen(compactToolGroupOpen)
            : nextOpen
        if (firstToolGroup && firstToolGroupManaged) {
            ctx.setToolGroupExpansionState?.(
                getPrimaryToolGroupExpansionStateKey(firstToolGroup),
                resolvedOpen ? 'user-open' : 'user-closed'
            )
            return
        }
        setUnmanagedCompactToolGroupOpen(resolvedOpen)
    }, [compactToolGroupOpen, ctx, firstToolGroup, firstToolGroupManaged])
    const headerRef = useRef<HTMLButtonElement>(null)
    const panelRef = useRef<HTMLDivElement>(null)
    const compactToolGroupContext = useMemo(() => {
        if (!showCompactToolGroupHeader || compactToolGroupId === null) {
            return null
        }
        return {
            groupId: compactToolGroupId,
            headerRef,
            panelRef,
            open: compactToolGroupOpen,
            setOpen: setCompactToolGroupOpen,
        }
    }, [compactToolGroupId, compactToolGroupOpen, setCompactToolGroupOpen, showCompactToolGroupHeader])

    const toggleCompactToolGroup = () => {
        if (!firstToolGroup) {
            return
        }
        setCompactToolGroupOpen((open) => !open)
    }

    const hasReply = Boolean(copyText) && !isCliOutput && !toolOnly
    const canToggleActions = hasReply && !streaming
    const changes = canToggleActions && replyTarget ? ctx.turnChanges?.get(replyTarget.id) : undefined
    const toggleActions = () => {
        setActionsOpen(open => !open)
        setDetailsVisible(false)
    }

    const handleMessageClick = (event: MouseEvent<HTMLElement>) => {
        if (shouldIgnoreMessageDetailsToggle(event)) return
        if (!hasReply) {
            setDetailsVisible(visible => !visible)
        } else if (canToggleActions) {
            toggleActions()
        }
    }

    return (
        <MessagePrimitive.Root
            id={getConversationMessageAnchorId(scrollAnchorId)}
            className={cn(isCliOutput ? 'px-1 min-w-0 max-w-full overflow-x-hidden' : rootClass, 'scroll-mt-4')}
            onClick={handleMessageClick}
            tabIndex={canToggleActions ? 0 : undefined}
            onKeyDown={event => {
                if (!canToggleActions || event.target !== event.currentTarget || event.repeat) return
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                toggleActions()
            }}
        >
            {isCliOutput ? <CliOutputBlock text={cliText} /> : codexReview ? (
                <CodexReviewCard review={codexReview} />
            ) : (
                <>
                    {showCompactToolGroupHeader && firstToolGroup ? (
                        <AssistantToolGroupMetaBar
                            block={firstToolGroup}
                            expanded={compactToolGroupOpen}
                            headerRef={headerRef}
                            panelRef={panelRef}
                            hideLineCounts={Boolean(changes)}
                            onToggle={toggleCompactToolGroup}
                        />
                    ) : null}
                    <ToolGroupCompactHeaderProvider value={compactToolGroupContext}>
                        <ImageGalleryTurn.Provider value={imageGalleryTurn}>
                            <MessagePrimitive.Content components={MESSAGE_PART_COMPONENTS} />
                        </ImageGalleryTurn.Provider>
                    </ToolGroupCompactHeaderProvider>
                </>
            )}
            {changes && <TurnChangesCard key={replyTarget?.id} changes={changes} workspacePath={ctx.metadata?.path} />}
            {canToggleActions ? (
                <AssistantReplyActions
                    visible={actionsOpen}
                    text={copyText}
                    target={replyTarget}
                    detailsVisible={detailsVisible}
                    onToggleDetails={() => setDetailsVisible(visible => !visible)}
                />
            ) : null}
            <MessageDetailsFooter
                visible={detailsVisible && (!hasReply || (canToggleActions && actionsOpen))}
                invokedAt={invokedAt}
                durationMs={durationMs}
                usage={usage}
                showUsage={!isCliOutput && !toolOnly}
                model={messageModel ?? null}
                turnCount={turnCount}
            />
            <TurnSpeedFootnote messageId={messageId} />
        </MessagePrimitive.Root>
    )
}
