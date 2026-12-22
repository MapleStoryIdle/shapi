import { useState } from 'react'
import type { NativeCodexUserInput as PendingInput } from '@hapi/protocol/codexSessionControl'
import { ApiError, type ApiClient } from '@/api/client'
import { QuestionAnswerForm } from '@/components/ToolCard/QuestionAnswerForm'
import { useTranslation } from '@/lib/use-translation'
import { NativeQuestionHistory } from './NativeQuestionCards'

/** Simple choices stay in the message; the form owns any required portal. */
export function NativeCodexUserInput(props: {
    api: ApiClient
    machineId: string
    sessionId: string
    input: PendingInput
    onRefresh: () => void
    /** Opens the matching SHAPI session if this native page became stale. */
    onOpenManagedSession?: (managedSessionId?: string) => Promise<boolean>
    resolved?: boolean
    transcriptAnswers?: Record<string, string[]>
}) {
    const { t } = useTranslation()
    const [answered, setAnswered] = useState(false)
    const [answers, setAnswers] = useState<Record<string, string[]>>({})
    // A blocking request can temporarily take priority over this one.
    // Only our own submission is sticky; a live pending id can return.
    if (answered || props.resolved) return <NativeQuestionHistory questions={props.input.questions}
        answers={{ ...props.transcriptAnswers, ...answers }} status={t('recentCodex.input.resolved')} confirmed />
    return (
        <div data-testid="native-user-input">
            <QuestionAnswerForm
                messageCard
                inlineChoices
                autoOpenKey={props.input.isBlocking === false ? undefined : JSON.stringify([props.machineId, props.sessionId, props.input.turnId, props.input.itemId])}
                summaryStatus={props.input.isBlocking === false ? t('tool.answerWhenReady') : undefined}
                questions={props.input.questions.map((question) => ({
                    id: question.id,
                    question: question.question,
                    multiSelect: false,
                    options: (question.options ?? []).map((option) => ({
                        value: option.label,
                        label: option.label,
                        description: option.description ?? null
                    }))
                }))}
                disabled={false}
                textPlaceholder={t('tool.requestUserInput.textPlaceholder')}
                onDone={props.onRefresh}
                onSubmit={async (selections) => {
                    const openManagedSession = async (): Promise<boolean> => (
                        await props.onOpenManagedSession?.() === true
                    )
                    try {
                        const result = await props.api.controlCodexSession(props.sessionId, props.machineId, {
                            action: 'answerUserInput',
                            expectedTurnId: props.input.turnId,
                            requestId: props.input.itemId,
                            answers: Object.fromEntries(props.input.questions.map((question, index) => [question.id, {
                                answers: [...selections[index].selected, ...(selections[index].text.trim() ? [selections[index].text.trim()] : [])]
                            }]))
                        })
                        if (!result.success) {
                            if (result.code === 'not_native_session' && await openManagedSession()) return false
                            // An exact request that has already been resolved elsewhere
                            // is not a failed answer to retry. onDone closes/refetches it.
                            if (result.code !== 'turn_changed') throw new Error(t('recentCodex.input.failed'))
                            setAnswered(true)
                            return false
                        }
                        setAnswers(Object.fromEntries(props.input.questions.map((question, index) => [question.id,
                            [...selections[index].selected, ...(selections[index].text.trim() ? [selections[index].text.trim()] : [])]
                        ])))
                        setAnswered(true)
                        return true
                    } catch (error) {
                        if (error instanceof ApiError && error.code === 'not_native_session' && await openManagedSession()) return false
                        throw error
                    }
                }}
            />
        </div>
    )
}
