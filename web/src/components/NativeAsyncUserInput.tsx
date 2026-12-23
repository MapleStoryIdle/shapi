import { useEffect, useRef, useState } from 'react'
import { ApiError, type ApiClient } from '@/api/client'
import { asyncQuestionReplyId, type NativeAsyncInput } from '@/chat/nativeAsyncInput'
import { formatUserMessageQuestionReply, parseUserMessageQuestionReply } from '@/chat/questionAnswers'
import { QuestionAnswerForm } from '@/components/ToolCard/QuestionAnswerForm'
import { useTranslation } from '@/lib/use-translation'
import { NativeQuestionHistory } from './NativeQuestionCards'

type AsyncQuestionCardProps = {
    input: NativeAsyncInput
    alreadySaved?: boolean
    deliveryConfirmed?: boolean
    queuedReply?: string
    deliveryFailed?: boolean
    onRefresh: () => void
    /** false means the UI switched owners without sending this reply. */
    onSend?: (message: string) => Promise<boolean>
}

/** Both transcript sources use the same non-modal-by-default question card. */
export function AsyncQuestionCard(props: AsyncQuestionCardProps) {
    const { t } = useTranslation()
    const [submitted, setSubmitted] = useState<Record<string, string[]> | null>(null)
    const previouslySaved = useRef(false)
    const saved = Boolean(props.deliveryConfirmed || (!props.deliveryFailed && (props.alreadySaved || props.queuedReply)))
    useEffect(() => {
        // A dropped queue entry or a confirmed delivery failure is answerable again.
        if (!saved && (previouslySaved.current || props.deliveryFailed)) setSubmitted(null)
        previouslySaved.current = saved
    }, [props.deliveryFailed, saved])

    const confirmedAnswers = props.input.answers
    const queuedAnswers = Object.fromEntries((parseUserMessageQuestionReply(props.queuedReply ?? '')?.items ?? [])
        .flatMap(({ questionItemId, answers }) => questionItemId ? [[questionItemId, answers] as const] : []))
    const pending = props.input.questions.filter((question) => !confirmedAnswers?.[question.id]?.length)
    const status = props.input.closedStatus === 'canceled' ? t('tool.canceled')
        : props.input.closedStatus === 'failed' ? t('recentCodex.input.unavailable')
            : props.input.resolved || pending.length === 0 ? t('recentCodex.input.answered')
                : props.deliveryConfirmed ? t('recentCodex.input.delivered')
                    : saved || submitted ? t('recentCodex.input.saved') : null

    return (
        <div data-testid="native-async-user-input">
            {status ? (
                <NativeQuestionHistory
                    questions={props.input.questions}
                    answers={{ ...queuedAnswers, ...submitted, ...confirmedAnswers }}
                    status={status}
                    confirmed={!props.input.closedStatus && (Boolean(props.input.resolved) || pending.length === 0 || props.deliveryConfirmed)}
                />
            ) : (
                <>
                    {props.deliveryFailed ? <p role="alert" className="chat-sheet-feedback mb-2">{t('recentCodex.input.failed')}</p> : null}
                    <QuestionAnswerForm
                        key={JSON.stringify(pending.map((question) => question.id))}
                        messageCard
                        inlineChoices
                        summaryQuestions={props.input.questions}
                        summaryAnswers={confirmedAnswers}
                        summaryStatus={t('tool.answerWhenReady')}
                        questions={pending.map((question) => ({
                            ...question,
                            multiSelect: false,
                            options: question.options.map((label) => ({ value: label, label, description: null }))
                        }))}
                        disabled={!props.onSend}
                        textPlaceholder={t('tool.requestUserInput.textPlaceholder')}
                        onDone={props.onRefresh}
                        onSubmit={async (selections) => {
                            const body = pending.map((question, index) => ({
                                questionItemId: question.id,
                                question: question.question,
                                answer: selections[index].selected[0] ?? selections[index].text.trim()
                            }))
                            try {
                                if (!await props.onSend?.(formatUserMessageQuestionReply(body))) return false
                            } catch (cause) {
                                throw new Error(t('recentCodex.input.failed'), { cause })
                            }
                            setSubmitted(Object.fromEntries(body.map((item) => [item.questionItemId, [item.answer]])))
                            return true
                        }}
                    />
                </>
            )}
        </div>
    )
}

/** Async replies are ordinary user messages, never permission approvals. */
export function NativeAsyncUserInput(props: Omit<AsyncQuestionCardProps, 'onSend'> & {
    api: ApiClient
    sessionId: string
    machineId: string
    /** Opens the SHAPI owner when this native transcript was handed off. */
    onOpenManagedSession?: (managedSessionId?: string) => Promise<boolean>
}) {
    return (
        <AsyncQuestionCard {...props} onSend={async (message) => {
            const openManagedSession = async (managedSessionId?: string): Promise<boolean> => (
                await props.onOpenManagedSession?.(managedSessionId) === true
            )
            try {
                const result = await props.api.sendCodexSessionMessage(props.sessionId, {
                    machineId: props.machineId,
                    message,
                    clientMessageId: asyncQuestionReplyId('native-answer', props.input.callId)
                })
                if (!result.success) {
                    if (result.code === 'not_native_session' && await openManagedSession()) return false
                    throw new Error(result.error)
                }
                if (result.managedSessionId) {
                    // The answer was already accepted by the owner even if navigation fails.
                    await openManagedSession(result.managedSessionId).catch(() => false)
                }
                return true
            } catch (error) {
                if (error instanceof ApiError && error.code === 'not_native_session' && await openManagedSession()) return false
                throw error
            }
        }} />
    )
}

export function ManagedAsyncUserInput(props: Omit<AsyncQuestionCardProps, 'onSend'> & {
    onSendQuestionReply?: (text: string, localId: string) => Promise<boolean>
}) {
    const { onSendQuestionReply } = props
    return (
        <AsyncQuestionCard {...props} onSend={onSendQuestionReply && (async (message) => {
            if (!await onSendQuestionReply(message, asyncQuestionReplyId('codex-answer', props.input.callId))) {
                throw new Error('Question reply not accepted')
            }
            return true
        })} />
    )
}
