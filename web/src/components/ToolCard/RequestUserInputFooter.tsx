import type { ApiClient } from '@/api/client'
import type { ChatToolCall } from '@/chat/types'
import { isObject } from '@hapi/protocol'
import { QuestionAnswerForm } from './QuestionAnswerForm'
import { formatRequestUserInputAnswers, isRequestUserInputToolName } from './requestUserInput'
import { getToolAnswerQuestions } from './questionPresentation'
import { useTranslation } from '@/lib/use-translation'

export function RequestUserInputFooter(props: {
    api: Pick<ApiClient, 'approvePermission'>
    inlineChoices?: boolean
    messageCard?: boolean
    sessionId: string
    tool: ChatToolCall
    disabled: boolean
    onDone: () => void
}) {
    const { t } = useTranslation()
    const permission = props.tool.permission
    if (!permission || permission.status !== 'pending' || !isRequestUserInputToolName(props.tool.name)) return null
    const isNonBlocking = isObject(props.tool.input) && props.tool.input.isBlocking === false
    const questions = getToolAnswerQuestions(props.tool)
    // No valid protocol IDs: don't invent an answer that the agent cannot use.
    if (questions.length === 0) return null
    return (
        <QuestionAnswerForm
            key={`${props.sessionId}:${props.tool.id}:${permission.id}`}
            messageCard={props.messageCard || isNonBlocking}
            summaryStatus={isNonBlocking ? t('tool.answerWhenReady') : undefined}
            questions={questions}
            inlineChoices={props.inlineChoices}
            disabled={props.disabled}
            onDone={props.onDone}
            autoOpenKey={props.messageCard || isNonBlocking ? undefined : JSON.stringify(['request-user-input', props.sessionId, props.tool.id, permission.id])}
            textPlaceholder={t('tool.requestUserInput.textPlaceholder')}
            onSubmit={(selections) => props.api.approvePermission(props.sessionId, permission.id, formatRequestUserInputAnswers(
                Object.fromEntries(questions.map((question, index) => [question.id, {
                    selected: selections[index].selected[0] ?? null,
                    userNote: selections[index].text
                }]))
            ))}
        />
    )
}
