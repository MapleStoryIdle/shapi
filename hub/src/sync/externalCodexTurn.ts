import { randomUUID } from 'node:crypto'
import { isObject } from '@hapi/protocol'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { AttachmentMetadata } from '@hapi/protocol/schemas'
import { DingTalkTurnOutput } from '../dingtalk/turnOutput'
import type { SyncEngine } from './syncEngine'

export type ExternalTurnEngine = Pick<SyncEngine, 'sendMessage' | 'subscribe'>
export type ExternalTurnResult = { kind: 'completed'; answer: string | null } | { kind: 'timed-out' | 'aborted' | 'failed' | 'cancelled' }

export function runExternalCodexTurn(
    engine: ExternalTurnEngine, namespace: string, sessionId: string, prompt: string, timeoutMs: number,
    signal: AbortSignal, attachments: AttachmentMetadata[] = [], onProgress?: (progress: DingTalkTurnOutput['progress']) => void,
    localId: string = randomUUID()
): Promise<ExternalTurnResult> {
    if (signal.aborted) return Promise.resolve({ kind: 'cancelled' })
    if (timeoutMs <= 0) return Promise.resolve({ kind: 'timed-out' })
    return new Promise(resolve => {
        let consumed = false
        const output = new DingTalkTurnOutput()
        const finish = (result: ExternalTurnResult) => {
            clearTimeout(timer)
            unsubscribe()
            signal.removeEventListener('abort', onStop)
            resolve(result)
        }
        const onStop = () => finish({ kind: 'cancelled' })
        const timer = setTimeout(() => finish({ kind: 'timed-out' }), timeoutMs)
        const unsubscribe = engine.subscribe(event => {
            if (event.namespace !== namespace || !('sessionId' in event) || event.sessionId !== sessionId) return
            if (event.type === 'session-ended' || event.type === 'session-removed') return onStop()
            if (event.type === 'message-cancelled' && event.localId === localId) return onStop()
            if (event.type === 'messages-consumed') {
                // If Runner batches a Web prompt with this message or starts
                // consuming another prompt, do not export the mixed answer.
                if (event.localIds.includes(localId)) {
                    if (event.localIds.length !== 1) return onStop()
                    consumed = true
                } else if (consumed) {
                    onStop()
                }
                return
            }
            if (!consumed || event.type !== 'message-received') return

            const record = unwrapRoleWrappedRecordEnvelope(event.message.content)
            if (record?.role !== 'agent' || !isObject(record.content) || !isObject(record.content.data)) return
            const { type, data } = record.content
            if (type === 'event' && data.type === 'task-status' && data.status === 'failed') return finish({ kind: 'failed' })
            if (type !== 'codex' || !output.matches(data)) return
            if (data.type === 'turn-outcome') {
                if (data.outcome === 'completed') return finish({ kind: 'completed', answer: output.answer })
                return finish({ kind: data.outcome === 'aborted' ? 'aborted' : 'failed' })
            }
            if (output.observe(data)) onProgress?.(output.progress)
        })
        signal.addEventListener('abort', onStop, { once: true })
        // Callers must prefix chat input so the Runner does not parse it as a slash command.
        void engine.sendMessage(sessionId, {
            text: prompt,
            localId,
            ...(attachments.length ? { attachments } : {})
        }).catch(() => finish({ kind: 'failed' }))
    })
}
