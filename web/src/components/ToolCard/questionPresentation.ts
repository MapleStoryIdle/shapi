import type { AnswerQuestion } from './QuestionAnswerForm'
import type { ChatToolCall } from '@/chat/types'
import { parseAskUserQuestionInput } from './askUserQuestion'
import { isCursorAskQuestionToolName, parseCursorAskQuestionInput } from './cursorAskQuestion'
import { isRequestUserInputToolName, parseRequestUserInputAnswers, parseRequestUserInputInput } from './requestUserInput'

export function getToolAnswerQuestions(tool: Pick<ChatToolCall, 'name' | 'input'>): AnswerQuestion[] {
    if (isRequestUserInputToolName(tool.name)) {
        return parseRequestUserInputInput(tool.input).questions.map((question) => ({
            ...question,
            multiSelect: false,
            options: question.options.map((option) => ({ ...option, value: option.label }))
        }))
    }
    const stableIds = isCursorAskQuestionToolName(tool.name)
    const { questions } = stableIds ? parseCursorAskQuestionInput(tool.input) : parseAskUserQuestionInput(tool.input)
    return questions.map((question, index) => ({
        ...question,
        id: (stableIds && question.id) || String(index),
        options: question.options.map((option) => ({
            ...option,
            value: (stableIds && option.id) || option.label
        }))
    }))
}

export function getRequestUserInputDisplayAnswers(result: unknown, questions: readonly { id: string }[]): Record<string, string[]> {
    let rawAnswers = result
    if (typeof result === 'string') {
        try { rawAnswers = JSON.parse(result) } catch { return {} }
    }
    const parsed = parseRequestUserInputAnswers(rawAnswers)
    return Object.fromEntries(questions.flatMap(({ id }) => {
        const answer = parsed?.[id]
        const values = [answer?.selected, answer?.userNote].filter((value): value is string => Boolean(value))
        return values.length ? [[id, values] as const] : []
    }))
}

// Presentation heuristic only. A reply never grants tool or execution permissions.
export function requiresQuestionConfirmation(question: AnswerQuestion): boolean {
    const text = [question.id, question.header, question.question, ...question.options.flatMap(({ value, label, description }) => [value, label, description])]
        .join(' ').replace(/_/g, ' ')
    return /\b(?:prod(?:uction)?|live|deploy\w*|releas\w*|rollout|promot\w*|delet\w*|remov\w*|eras\w*|wip\w*|purge\w*|destroy\w*|drop|truncate|force[- ]?push|publish\w*|migrat\w*|rollback|reset\s+--hard|sudo|chmod|irreversib\w*|credentials?|secrets?|permissions?)\b|生产|正式环境|上线|下线|发布|部署|删除|清理|清除|清空|销毁|抹除|强推|强制推送|不可逆|权限|凭据|密钥|防火墙|迁移|回滚|转账|付款|rm\s+-\w*r/i.test(text)
}

export function canAnswerQuestionInMessage(questions: readonly AnswerQuestion[]): boolean {
    if (questions.length !== 1) return false
    const [question] = questions
    const shortLine = (text: string, limit: number) => text.length <= limit && !/[\r\n]/.test(text)
    const genericConfirmation = /^(?:(?:can|could|may|should)\s+(?:i|we)\s+)?(?:continue|go ahead|proceed|confirm|approve|allow|do it)(?:\s+with\b.*)?[?.!]*$|^(?:是否|要不要)?(?:继续|确认|同意|允许)[？?。！!]*$/i
    return !question.multiSelect
        && Boolean(question.question.trim())
        && shortLine(question.question, 120)
        && !genericConfirmation.test(question.question.trim())
        && !requiresQuestionConfirmation(question)
        && question.options.length >= 2
        && question.options.length <= 4
        && new Set(question.options.map(({ value }) => value)).size === question.options.length
        && question.options.every(({ label, description }) => (
            shortLine(label, 40) && (!description || shortLine(description, 80))
        ))
}
