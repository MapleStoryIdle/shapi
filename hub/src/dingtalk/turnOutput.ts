import { isObject } from '@hapi/protocol'
import { z } from 'zod'

export const DINGTALK_TURN_TEXT_LIMIT = 16_000
const MAX_STEPS = 8
const MAX_ASSISTANT_ITEMS = 32
const assistantMessage = z.object({
    type: z.enum(['message', 'message-snapshot']),
    message: z.string(),
    final: z.boolean().optional(),
    completed: z.boolean().optional(),
    streamId: z.string().optional(),
    stream_id: z.string().optional(),
    itemId: z.string().optional(),
    item_id: z.string().optional()
})

export type DingTalkStep = {
    kind: 'read' | 'search' | 'list' | 'edit' | 'command' | 'tool'
    state: 'running' | 'done' | 'failed'
    file?: string
}

function readTurnId(value: unknown): string | undefined {
    if (!isObject(value)) return
    const id = value.turnId ?? value.turn_id
    return typeof id === 'string' && id ? id : undefined
}

function describeTool(data: Record<string, unknown>): DingTalkStep | null {
    if (typeof data.name !== 'string' || data.name === 'CodexReasoning' || data.name === 'CodexDiff') return null
    const input = isObject(data.input) ? data.input : {}
    let kind: DingTalkStep['kind'] = 'tool'
    let path: unknown
    if (data.name === 'CodexBash') {
        const action: unknown = Array.isArray(input.parsed_cmd) ? input.parsed_cmd[0] : undefined
        const type = isObject(action) ? action.type : undefined
        if (type === 'read' && isObject(action)) {
            kind = 'read'
            path = action.name ?? action.path
        } else if (type === 'search') kind = 'search'
        else if (type === 'list_files' || type === 'listFiles') kind = 'list'
        else kind = 'command'
    } else if (data.name === 'CodexPatch') {
        kind = 'edit'
        if (isObject(input.changes)) path = Object.keys(input.changes)[0]
    }
    const file = typeof path === 'string' ? path.split(/[\\/]/).at(-1) : undefined
    return { kind, state: 'running', ...(file && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(file) ? { file } : {}) }
}

/** The same assistant text, snapshots, and tool events already used by the Web chat. */
export class DingTalkTurnOutput {
    private turnId: string | undefined
    private readonly messages = new Map<string, { text: string; complete: boolean }>()
    private readonly steps = new Map<string, DingTalkStep>()
    private visibleText = ''

    matches(data: Record<string, unknown>): boolean {
        const id = readTurnId(data) ?? readTurnId(data.input) ?? readTurnId(data.output)
        if (!id) return true
        this.turnId ??= id
        return id === this.turnId
    }

    observe(data: Record<string, unknown>): boolean {
        if (data.type === 'message' || data.type === 'message-snapshot') {
            const parsed = assistantMessage.safeParse(data)
            if (!parsed.success) return false
            const { message, type, final, completed, streamId, stream_id, itemId, item_id } = parsed.data
            // Native Codex text items have a stream/item ID. Synthetic Web notices do not.
            const id = streamId ?? stream_id ?? itemId ?? item_id
            if (!id || id.length > 256 || !message.trim()) return false
            const prev = this.messages.get(id)
            const complete = type === 'message' && (final === true || completed === true)
            if (prev?.complete && !complete) return false
            const text = message.trim().slice(0, DINGTALK_TURN_TEXT_LIMIT)
            if (!prev && this.messages.size >= MAX_ASSISTANT_ITEMS) return false
            this.messages.set(id, { text, complete })
            this.visibleText = text
            return true
        }

        const id = data.callId
        if (typeof id !== 'string' || !id || id.length > 256) return false
        if (data.type === 'tool-call' && !this.steps.has(id)) {
            const step = describeTool(data)
            if (!step) return false
            this.steps.set(id, step)
            if (this.steps.size > MAX_STEPS) {
                const oldest = this.steps.keys().next().value
                if (oldest !== undefined) this.steps.delete(oldest)
            }
            return true
        }
        if (data.type === 'tool-call-result') {
            const step = this.steps.get(id)
            if (!step) return false
            const result = isObject(data.output) ? data.output : {}
            const failed = data.is_error === true || result.success === false
                || (typeof result.exit_code === 'number' && result.exit_code !== 0)
                || ['failed', 'declined', 'cancelled', 'canceled'].some(status => status === result.status)
            step.state = failed ? 'failed' : 'done'
            return true
        }
        return false
    }

    get progress() {
        return { text: this.visibleText, steps: [...this.steps.values()] }
    }

    get answer(): string | null {
        const text = [...this.messages.values()].filter(item => item.complete).map(item => item.text)
        return text.join('\n\n').slice(0, DINGTALK_TURN_TEXT_LIMIT) || null
    }
}
