import { useState, type KeyboardEvent, type MouseEvent } from 'react'
import { withoutAutomaticMemory } from '@hapi/protocol/memoryReference'
import { MessagePrimitive, useAssistantState } from '@assistant-ui/react'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { UserMessageActions, useMessageActions } from '@/components/session-details/MessageActions'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'
import { MessageStatusIndicator } from '@/components/AssistantChat/messages/MessageStatusIndicator'
import { MessageAttachments } from '@/components/AssistantChat/messages/MessageAttachments'
import { UserBubbleContent, getQuestionAnswerMessageClassName, getUserBubbleClassName, shouldShowMessageStatus } from '@/components/AssistantChat/messages/user-bubble'
import { CliOutputBlock } from '@/components/CliOutputBlock'
import { MessageTimestamp } from './MessageTimestamp'
import { getConversationMessageAnchorId } from '@/chat/outline'
import { MessageDetailsFooter, shouldIgnoreMessageDetailsToggle } from '@/components/AssistantChat/messages/MessageDetails'
import { QuestionAnswerBubble } from '@/components/AssistantChat/messages/QuestionAnswerBubble'
import { TurnSpeedFootnote } from '../TurnSpeedFootnote'
import { useTranslation } from '@/lib/use-translation'

export function HappyUserMessage() {
    const ctx = useHappyChatContext()
    const { t } = useTranslation()
    const [detailsVisible, setDetailsVisible] = useState(false)
    const role = useAssistantState(({ message }) => message.role)
    const messageId = useAssistantState(({ message }) => message.id)
    const createdAt = useAssistantState(({ message }) => message.createdAt.getTime())
    const sourceMessageId = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.sourceMessageId)
    const originalText = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.originalText)
    const text = useAssistantState(({ message }) => {
        if (message.role !== 'user') return ''
        return message.content.find((part) => part.type === 'text')?.text ?? ''
    })
    const status = useAssistantState(({ message }) => {
        if (message.role !== 'user') return undefined
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.status
    })
    const localId = useAssistantState(({ message }) => {
        if (message.role !== 'user') return null
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.localId ?? null
    })
    const attachments = useAssistantState(({ message }) => {
        if (message.role !== 'user') return undefined
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.attachments
    })
    const isCliOutput = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        return custom?.kind === 'cli-output'
    })
    const cliText = useAssistantState(({ message }) => {
        const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
        if (custom?.kind !== 'cli-output') return ''
        return message.content.find((part) => part.type === 'text')?.text ?? ''
    })
    const invokedAt = useAssistantState(({ message }) => (message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined)?.invokedAt)
    const followUpUnconfirmed = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.followUpUnconfirmed)
    const questionAnswer = useAssistantState(({ message }) => (
        message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
    )?.questionAnswer)

    const prompt = withoutAutomaticMemory(text)
    const target = {
        id: sourceMessageId ?? messageId,
        anchor: messageId,
        role: 'user' as const,
        createdAt,
        text: originalText === undefined ? prompt : withoutAutomaticMemory(originalText)
    }
    const { menu, pointerProps } = useMessageActions(role === 'user' && !isCliOutput ? target : null)
    const toggleFromKeyboard = (event: KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget || event.repeat) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        setDetailsVisible(visible => !visible)
    }

    const toggleDetailsVisible = (event: MouseEvent<HTMLElement>) => {
        if (shouldIgnoreMessageDetailsToggle(event)) return
        setDetailsVisible((visible) => !visible)
    }

    if (role !== 'user') return null
    const canRetry = status === 'failed' && typeof localId === 'string' && Boolean(ctx.onRetryMessage)
    const onRetry = canRetry ? () => ctx.onRetryMessage!(localId) : undefined
    const showStatus = shouldShowMessageStatus(status)

    if (isCliOutput) {
        return (
            <MessagePrimitive.Root
                id={getConversationMessageAnchorId(messageId)}
                className="scroll-mt-4 px-1 min-w-0 max-w-full overflow-x-hidden"
                onClick={toggleDetailsVisible}
            >
                <div className="ml-auto w-full max-w-[92%]">
                    <CliOutputBlock text={cliText} />
                    <MessageDetailsFooter
                        visible={detailsVisible}
                        align="right"
                        invokedAt={invokedAt}
                    />
                </div>
                <TurnSpeedFootnote messageId={messageId} />
            </MessagePrimitive.Root>
        )
    }

    const actions = (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2">
            <MessageTimestamp className="text-[10px] leading-none text-[var(--app-hint)]" />
            <UserMessageActions target={target} copyText={questionAnswer ? undefined : prompt} />
        </div>
    )

    if (questionAnswer) {
        return (
            <MessagePrimitive.Root
                id={getConversationMessageAnchorId(messageId)}
                className={getQuestionAnswerMessageClassName()}
                {...pointerProps}
            >
                <QuestionAnswerBubble answer={questionAnswer} status={status} actions={actions} />
                {attachments?.length ? <MessageAttachments attachments={attachments} blockId={sourceMessageId} /> : null}
                {showStatus ? (
                    <div className="mt-1 flex justify-end">
                        <MessageStatusIndicator status={status} onRetry={onRetry} />
                    </div>
                ) : null}
                <TurnSpeedFootnote messageId={messageId} />
                {menu}
            </MessagePrimitive.Root>
        )
    }

    const hasText = text.length > 0
    const hasAttachments = attachments && attachments.length > 0

    return (
        <MessagePrimitive.Root
            id={getConversationMessageAnchorId(messageId)}
            className="mt-4 min-w-0 scroll-mt-4"
            {...pointerProps}
        >
            <div className={getUserBubbleClassName(status)} tabIndex={0} onKeyDown={toggleFromKeyboard}
                onClick={toggleDetailsVisible}>
                <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                        {hasText ? <UserBubbleContent text={text} /> : null}
                        {hasAttachments ? <MessageAttachments attachments={attachments} blockId={sourceMessageId} /> : null}
                    </div>
                    {showStatus && (
                        <div className="happy-message-actions-first-line shrink-0">
                            <MessageStatusIndicator status={status} onRetry={onRetry} />
                        </div>
                    )}
                </div>
                {followUpUnconfirmed && (
                    <div className="mt-1 text-right text-xs text-[var(--app-chat-user-fg)] opacity-75">
                        {t('composer.steerReceiptUnconfirmed')}
                    </div>
                )}
                <TurnSpeedFootnote messageId={messageId} />
            </div>
            {detailsVisible && actions}
            {menu}
        </MessagePrimitive.Root>
    )
}
