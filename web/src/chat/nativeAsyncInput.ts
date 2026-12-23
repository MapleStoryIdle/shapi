import type { ChatBlock, NormalizedMessage } from './types'
import { parseUserMessageQuestionReply } from './questionAnswers'
import { isObject } from '@hapi/protocol'
import { CodexAsyncQuestionsSchema } from '@hapi/protocol/schemas'

export type NativeAsyncInput = {
    callId: string
    questions: Array<{ id: string; question: string; options: string[] }>
    answers?: Record<string, string[]>
    resolved?: boolean
    closedStatus?: 'canceled' | 'failed'
}

const ASYNC_TOOL_NAME = 'request_user_input_async'

export function isAsyncUserInputToolName(name: string): boolean {
    return name === ASYNC_TOOL_NAME || ['.', '/', '__'].some((separator) => name.endsWith(separator + ASYNC_TOOL_NAME))
}

export { asyncQuestionReplyId } from '@hapi/protocol/schemas'

/** The original card shows the answer. Keep the separate reply if its card
 * isn't loaded yet, or the two records do not describe exactly the same answer. */
export function withoutQuestionEchoes(blocks: ChatBlock[], inputs: readonly NativeAsyncInput[]): ChatBlock[] {
    if (!inputs.length) return blocks
    const cards = new Map(inputs.map(input => [input.callId, input]))
    const shown = new Map<string, string>()
    return blocks.filter(block => {
        if (block.kind === 'tool-call' && isAsyncUserInputToolName(block.tool.name)) {
            const card = cards.get(block.tool.id)
            if (card && !card.closedStatus) {
                for (const [id, answers] of Object.entries(card.answers ?? {})) {
                    if (answers.length === 1) shown.set(id, answers[0])
                }
            }
        }
        if (block.kind !== 'user-text' || !shown.size || block.attachments?.length || block.status === 'failed') return true
        const reply = parseUserMessageQuestionReply(block.text)
        return !reply?.items.every(item => item.questionItemId && shown.get(item.questionItemId) === item.answers[0])
    })
}

/** Keep each request in its original message position, including its answers. */
export function getNativeAsyncInputs(messages: readonly NormalizedMessage[]): NativeAsyncInput[] {
    const requests = new Map<string, NativeAsyncInput>()
    const answers = new Map<string, string[]>()
    for (const message of messages) {
        if (message.role === 'user' && message.status !== 'failed' && message.status !== 'sending'
            && message.status !== 'queued' && message.invokedAt !== null) {
            for (const item of parseUserMessageQuestionReply(message.content.text)?.items ?? []) {
                if (item.questionItemId) answers.set(item.questionItemId, item.answers)
            }
        }
        if (message.role !== 'agent') continue
        for (const part of message.content) {
            if (part.type !== 'tool-call' || !isAsyncUserInputToolName(part.name) || !isObject(part.input)) continue
            const parsed = CodexAsyncQuestionsSchema.safeParse(part.input.questions)
            if (!parsed.success) continue
            const questions = parsed.data.map(({ title, options }, index) => ({
                id: JSON.stringify([ASYNC_TOOL_NAME, part.id, index]),
                question: title,
                options: [...new Set(options ?? [])]
            }))
            requests.set(part.id, { callId: part.id, questions })
        }
    }
    if (requests.size === 0) return []

    const closed = new Map<string, 'canceled' | 'failed'>()
    for (const message of messages) {
        if (message.role !== 'agent') continue
        for (const part of message.content) {
            if (part.type !== 'tool-result' || !requests.has(part.tool_use_id)) continue
            let result: unknown = part.content
            if (typeof result === 'string') {
                try { result = JSON.parse(result) } catch { /* Plain output. */ }
            }
            if (isObject(result) && (result.canceled === true || result.cancelled === true)) {
                closed.set(part.tool_use_id, 'canceled')
            } else {
                const output = isObject(result) ? result.output : result
                const unsupported = typeof output === 'string' && /^\s*unsupported call:/i.test(output)
                    && output.includes(ASYNC_TOOL_NAME)
                if (part.is_error || unsupported || (isObject(result) && result.accepted === false)) {
                    closed.set(part.tool_use_id, 'failed')
                }
            }
        }
    }
    return [...requests.values()].map((input) => {
        const closedStatus = closed.get(input.callId)
        return {
            ...input,
            answers: Object.fromEntries(input.questions.flatMap(({ id }) => {
                const answer = answers.get(id)
                return answer?.length ? [[id, answer]] : []
            })),
            closedStatus,
            resolved: Boolean(closedStatus) || input.questions.every(({ id }) => answers.has(id))
        }
    })
}

/** Async receipt/completion is not a person's answer. Keep the newest unanswered form
 * recoverable from transcript history, including after a page remount. */
export function getPendingNativeAsyncInput(messages: readonly NormalizedMessage[]): NativeAsyncInput | null {
    const latest = getNativeAsyncInputs(messages).findLast((input) => !input.resolved)
    if (!latest) return null
    const questions = latest.questions.filter((question) => !latest.answers?.[question.id]?.length)
    return questions.length ? { callId: latest.callId, questions } : null
}
