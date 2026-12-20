import { AGENT_MESSAGE_PAYLOAD_TYPE, isObject } from '@hapi/protocol'
import { classifyOperation } from '@hapi/protocol/operation'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { Session } from '@hapi/protocol/types'

type Operation = NonNullable<Session['liveOperation']>
type Activity = {
    calls: Map<string, { kind: Operation; started: number }>
    settle?: ReturnType<typeof setTimeout>
}

export { classifyOperation }

// No transcript rescans or persistence. A short gap between successful calls
// keeps rapid clicks visible across SSE batches. Errors and turn ends win.
export class SessionOperations {
    private readonly active = new Map<string, Activity>()

    constructor(
        private readonly sessions: ReadonlyMap<string, Session>,
        private readonly notify: (session: Session, kind: Operation | null) => void
    ) {}

    observe(id: string, content: unknown, namespace?: string) {
        const session = this.sessions.get(id)
        if (!session?.active ||
            (namespace !== undefined && session.namespace !== namespace)) return
        const record = unwrapRoleWrappedRecordEnvelope(content)
        if (record?.role !== 'agent' || !isObject(record.content)) return
        const data = record.content.data
        if (!isObject(data)) return
        if (record.content.type === AGENT_MESSAGE_PAYLOAD_TYPE) this.observeCall(session, data)
        if (record.content.type !== 'output') return
        if (data.type === 'result') return this.clear(id)
        if (!isObject(data.message) || !Array.isArray(data.message.content)) return
        for (const block of data.message.content.slice(0, 64)) {
            if (!isObject(block)) continue
            if (data.type === 'assistant' && block.type === 'tool_use') {
                this.observeCall(session, { type: 'tool-call', name: block.name, input: block.input, callId: block.id })
            } else if (data.type === 'user' && block.type === 'tool_result') {
                this.observeCall(session, { type: 'tool-call-result', callId: block.tool_use_id, is_error: block.is_error })
            }
        }
    }

    private observeCall(session: Session, data: Record<string, unknown>) {
        const id = session.id
        const current = this.active.get(id)
        if (current && data.scope !== 'child' && (data.type === 'turn-outcome' ||
            (data.type === 'message' && typeof data.message === 'string' && data.message.startsWith('::browser-complete{')))) {
            if (data.type === 'turn-outcome') this.clear(id)
            else if (!current.settle || session.liveOperation !== 'remote') {
                for (const [key, call] of current.calls) if (call.kind !== 'remote') current.calls.delete(key)
                if (current.calls.size) this.set(session, 'remote')
                else this.clear(id)
            }
            return
        }
        const callId = data.callId
        if (typeof callId !== 'string' || !callId || callId.length > 512) return
        if (data.type === 'tool-call' && typeof data.name === 'string') {
            const kind = classifyOperation(data.name, data.input)
            if (!kind) {
                if (current?.settle) this.clear(id)
                return
            }
            const activity: Activity = current ?? { calls: new Map() }
            if (activity.calls.has(callId) || activity.calls.size >= 16) return
            clearTimeout(activity.settle)
            activity.settle = undefined
            activity.calls.set(callId, { kind, started: Date.now() })
            this.active.set(id, activity)
            this.set(session, kind)
        } else if (data.type === 'tool-call-result' && current?.calls.delete(callId)) {
            const remaining = Array.from(current.calls.values()).at(-1)
            if (remaining) this.set(session, remaining.kind)
            else if (data.is_error || (isObject(data.output) && typeof data.output.exit_code === 'number' && data.output.exit_code !== 0)) this.clear(id)
            else {
                current.settle = setTimeout(() => this.clear(id), 1200)
                current.settle.unref()
            }
        }
    }

    private set(session: Session, kind: Operation | null) {
        if (session.liveOperation === kind) return
        session.liveOperation = kind
        this.notify(session, kind)
    }

    clear(id: string) {
        const activity = this.active.get(id)
        if (!activity) return
        clearTimeout(activity.settle)
        this.active.delete(id)
        const session = this.sessions.get(id)
        if (session) this.set(session, null)
    }

    // Use the existing session liveness sweep for lost tool receipts.
    expire(now: number) {
        for (const [id, activity] of this.active) {
            if (activity.settle) continue
            for (const [key, call] of activity.calls) {
                if (now - call.started > 120_000) activity.calls.delete(key)
            }
            const remaining = Array.from(activity.calls.values()).at(-1)
            const session = this.sessions.get(id)
            if (remaining && session) this.set(session, remaining.kind)
            else this.clear(id)
        }
    }

    stop() {
        for (const activity of this.active.values()) clearTimeout(activity.settle)
        this.active.clear()
    }
}
