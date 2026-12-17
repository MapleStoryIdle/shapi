import type { ApiClient } from '@/api/client'
import type { ChatToolCall } from '@/chat/types'
import { QuestionAnswerForm, type AnswerQuestion } from './QuestionAnswerForm'
import { isAskUserQuestionToolName } from './askUserQuestion'
import { getToolAnswerQuestions } from './questionPresentation'
import { useTranslation } from '@/lib/use-translation'

export function AskUserQuestionFooter(props: {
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
    if (!permission || permission.status !== 'pending' || !isAskUserQuestionToolName(props.tool.name)) return null
    const questions: AnswerQuestion[] = getToolAnswerQuestions(props.tool)
    // Preserve the existing free-text fallback for malformed AskUserQuestion input.
    if (questions.length === 0) questions.push({ id: '0', question: t('tool.askUserQuestion.fallback'), multiSelect: false, options: [] })
    return (
        <QuestionAnswerForm
            key={`${props.sessionId}:${props.tool.id}:${permission.id}`}
            questions={questions}
            inlineChoices={props.inlineChoices}
            disabled={props.disabled}
            onDone={props.onDone}
            messageCard={props.messageCard}
            autoOpenKey={props.messageCard ? undefined : JSON.stringify(['ask-user-question', props.sessionId, props.tool.id, permission.id])}
            textPlaceholder={t('tool.askUserQuestion.otherPlaceholder')}
            onSubmit={(selections) => props.api.approvePermission(props.sessionId, permission.id, {
                answers: Object.fromEntries(questions.map((question, index) => [question.id, [
                    ...selections[index].selected,
                    ...(selections[index].text.trim() ? [selections[index].text.trim()] : [])
                ]]))
            })}
        />
    )
}
