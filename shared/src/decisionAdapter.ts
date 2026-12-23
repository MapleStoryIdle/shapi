import {
    DecisionRequestSchema,
    type DecisionRequest,
    type DecisionStepAnswer,
} from './decisionRequest'

export const LEGACY_QUESTION_TOOLS = new Set(['AskUserQuestion', 'ask_user_question', 'request_user_input'])

type RecordLike = Record<string, unknown>

function record(value: unknown): RecordLike | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordLike : null
}

function text(value: unknown, fallback = ''): string {
    return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function safeId(value: string, fallback: string): string {
    const normalized = value.trim().replace(/[^A-Za-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '')
    return /^[A-Za-z0-9]/.test(normalized) ? normalized.slice(0, 128) : fallback
}

function optionId(index: number): string {
    return `option-${index}`
}

function optionsOf(value: unknown): Array<{ label: string; description: string | null }> {
    if (!Array.isArray(value)) return []
    return value.flatMap((item) => {
        const option = record(item)
        const label = text(option?.label)
        return label ? [{ label: label.slice(0, 160), description: text(option?.description) || null }] : []
    }).slice(0, 32)
}

function questionSteps(tool: string, input: unknown): DecisionRequest['steps'] {
    const root = record(input)
    const questions = Array.isArray(root?.questions) ? root.questions : []
    const usedIds = new Set<string>()
    return questions.slice(0, 12).flatMap((raw, index): DecisionRequest['steps'] => {
        const question = record(raw)
        if (!question) return []
        const label = text(question.question, `Question ${index + 1}`).slice(0, 160)
        const options = optionsOf(question.options).map((option, optionIndex) => ({
            id: optionId(optionIndex),
            label: option.label,
            description: option.description,
            recommended: false,
            disabled: false,
        }))
        const isAsk = tool === 'AskUserQuestion' || tool === 'ask_user_question'
        const multi = isAsk && question.multiSelect === true
        const baseId = tool === 'request_user_input'
            ? safeId(text(question.id, `question-${index}`), `question-${index}`)
            : String(index)
        const id = usedIds.has(baseId) ? `${baseId}-${index}`.slice(0, 128) : baseId
        usedIds.add(id)
        if (!options.length) {
            return [{
                id, title: label, description: text(question.header) || null, mode: 'text' as const,
                required: true, options: [], allowOther: false, placeholder: null, confirmLabel: null,
            }]
        }
        return [{
            id, title: label, description: text(question.header) || null,
            mode: multi ? 'multi' as const : 'single' as const,
            required: true, options, minSelected: 0, allowOther: isAsk,
            placeholder: null, confirmLabel: null,
        }]
    })
}

export type LegacyQuestionInput = {
    decisionId: string
    id: string
    sessionId: string
    tool: string
    arguments: unknown
    createdAt?: number | null
}

/** Convert the two legacy question tools into the neutral card protocol. */
export function legacyQuestionToDecision(input: LegacyQuestionInput, now = Date.now()): DecisionRequest | null {
    if (!LEGACY_QUESTION_TOOLS.has(input.tool)) return null
    const steps = questionSteps(input.tool, input.arguments)
    if (!steps.length) return null
    return DecisionRequestSchema.parse({
        id: input.decisionId,
        sessionId: input.sessionId,
        callId: input.id,
        source: 'compatibility',
        title: input.tool === 'request_user_input' ? 'Agent needs your input' : 'Agent asks a question',
        summary: null,
        risk: 'low',
        submitPolicy: 'review',
        steps,
        status: 'pending',
        createdAt: input.createdAt ?? now,
        expiresAt: null,
        resolvedAt: null,
    })
}

function answerValues(answer: DecisionStepAnswer | undefined, options: DecisionRequest['steps'][number]['options']): string[] {
    if (!answer) return []
    const selected = answer.selectedIds.flatMap((id) => {
        const index = Number(id.replace(/^option-/, ''))
        return Number.isInteger(index) && options[index]?.label ? [options[index].label] : []
    })
    const custom = answer.text?.trim()
    return custom ? [...selected, custom] : selected
}

/** Convert a card submission back to the exact answer shapes expected by the old tools. */
export function decisionAnswersToLegacy(
    decision: DecisionRequest,
    input: unknown,
    answers: Record<string, DecisionStepAnswer>,
): Record<string, string[]> | Record<string, { answers: string[] }> {
    const questions = record(input)?.questions
    const rawQuestions = Array.isArray(questions) ? questions : []
    const isRequest = decision.callId !== null && decision.source === 'compatibility'
        && rawQuestions.some((question) => typeof record(question)?.id === 'string')
    if (isRequest) {
        const nested: Record<string, { answers: string[] }> = {}
        decision.steps.forEach((step, index) => {
            const question = record(rawQuestions[index])
            const originalId = text(question?.id, step.id)
            nested[originalId] = { answers: answerValues(answers[step.id], step.options) }
        })
        return nested
    }
    const flat: Record<string, string[]> = {}
    decision.steps.forEach((step, index) => {
        flat[String(index)] = answerValues(answers[step.id], step.options)
    })
    return flat
}

