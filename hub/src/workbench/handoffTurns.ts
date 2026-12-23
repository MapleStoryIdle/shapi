import { isObject, predictionCodexData } from '@hapi/protocol'
import { normalizeCodexUserMessageContent } from '@hapi/protocol/codexUserMessage'
import { extractAssistantPlainText, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { HandoffPage, HandoffTurn, HandoffTurnsInput } from '@hapi/protocol/schemas'
import type { Store } from '../store'

// Match the thread's invocation order, not queue insertion order. A turn may
// span many message pages. Never use a partial page as a user boundary.
async function* scan(store: Store, input: HandoffTurnsInput, signal: AbortSignal): AsyncGenerator<HandoffTurn> {
    let cursor = input.before
    const streams = new Set<string>()
    const successes = new Set<string>()
    const files = new Set<string>()
    let matched = !input.replyId
    let reply = ''
    let partial = false
    while (true) {
        signal.throwIfAborted()
        const rows = store.messages.getMessagesByPosition(input.sourceSessionId, 100, cursor)
        for (const row of rows.reverse()) {
            cursor = { at: row.invokedAt ?? row.createdAt, seq: row.seq }
            const wrapped = unwrapRoleWrappedRecordEnvelope(row.content)
            if (wrapped?.role === 'user') {
                if (row.invokedAt === null) continue
                const request = normalizeCodexUserMessageContent(wrapped.content)
                if (matched && request && !row.localId?.startsWith('work-draft:')) {
                    yield { ...cursor, id: row.id, request: request.slice(0, 12000), reply, files: [...files],
                        partial: partial || request.length > 12000 }
                }
                if (matched && input.replyId) return
                reply = ''
                partial = false
                streams.clear()
                files.clear()
                successes.clear()
                continue
            }
            if (wrapped?.role !== 'agent') continue
            const data = predictionCodexData(wrapped.content)
            if (data?.type === 'tool-call-result' && typeof data.callId === 'string'
                && isObject(data.output) && data.output.success === true) successes.add(data.callId)
            if (data?.type === 'tool-call' && data.name === 'CodexPatch' && typeof data.callId === 'string'
                && successes.has(data.callId) && isObject(data.input) && isObject(data.input.changes)) {
                for (const path of Object.keys(data.input.changes)) {
                    if (files.size >= 64) { partial = true; break }
                    files.add(path.slice(0, 256))
                }
            }
            const text = data?.type === 'message-snapshot' && typeof data.message === 'string'
                ? data.message : extractAssistantPlainText(wrapped.content)
            if (!text?.trim() || /^Codex usage updated\b/.test(text)) continue
            if (row.id === input.replyId) matched = true
            const stream = data?.streamId ?? data?.itemId
            if (typeof stream === 'string') {
                if (streams.has(stream)) continue
                streams.add(stream)
            }
            if (reply.length >= 12000) { partial = true; continue }
            reply = reply ? text + '\n\n' + reply : text
            if (reply.length > 12000) { reply = reply.slice(-12000); partial = true }
        }
        if (rows.length < 100) return
        // Yield between batches so old replies and long histories do not block the Hub.
        await new Promise<void>(resolve => setImmediate(resolve))
    }
}

export async function handoffPage(store: Store, input: HandoffTurnsInput, signal: AbortSignal): Promise<HandoffPage> {
    const turns: HandoffTurn[] = []
    for await (const turn of scan(store, input, signal)) {
        if (turns.length === 20) {
            const { at, seq } = turns[turns.length - 1]
            return { turns, next: { at, seq } }
        }
        turns.push(turn)
        if (input.latestOnly) break
    }
    return { turns, next: null }
}

// Reserve room for every selected task instead of feeding a slice that can
// include unrelated turns. Keep both the question and the end of the answer.
export async function selectedEvidence(store: Store, sourceSessionId: string, range: 'all' | string[] | undefined, signal: AbortSignal) {
    const wanted = Array.isArray(range) ? new Set(range) : undefined
    let turns: HandoffTurn[] = []
    let oldest: HandoffTurn | undefined
    let count = 0
    let stride = 1
    for await (const turn of scan(store, { sourceSessionId }, signal)) {
        if (wanted && !wanted.delete(turn.id)) continue
        // Only whole-chat mode can exceed 100 tasks. Thin the sample uniformly
        // as it grows, retaining the first and last requests within one API call.
        oldest = turn
        if (count++ % stride === 0) turns.push(turn)
        if (turns.length > 150) {
            turns = turns.filter((_, index) => index % 2 === 0)
            stride *= 2
        }
        if (!range || wanted?.size === 0) break
    }
    if (wanted?.size || !oldest) return
    if (turns.at(-1) !== oldest) turns.push(oldest)
    const budget = Math.floor(18_000 / turns.length) - 1
    return turns.reverse().map(turn => {
        let size = budget
        const paths = turn.files.join(', ')
        // JSON escaping can expand excerpts. Shrink until a complete record fits.
        while (size > 0) {
            const request = turn.request.slice(0, Math.max(Math.ceil(size / 2), size - turn.reply.length - paths.length))
            const files = paths.slice(0, Math.floor(size / 5))
            const reply = turn.reply.slice(-Math.max(1, size - request.length - files.length))
            const line = JSON.stringify({ request, reply, files })
            if (line.length <= budget) return line
            size = Math.floor(size * 0.8)
        }
        throw new Error('Invalid handoff excerpt budget')
    }).join('\n')
}
