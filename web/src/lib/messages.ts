import type { DecryptedMessage } from '@/types/api'
import { randomId } from '@/lib/randomId'

export function makeClientSideId(prefix: string): string {
    return `${prefix}-${randomId()}`
}

export function isUserMessage(msg: DecryptedMessage): boolean {
    const content = msg.content
    if (content && typeof content === 'object' && 'role' in content) {
        return (content as { role: string }).role === 'user'
    }
    return false
}

/** A user message that is still waiting for the CLI ack (messages-consumed).
 *  Strict null on `invokedAt` so a pre-V8 hub response that omits the field
 *  (`undefined`) is treated as already-invoked; only optimistic / V8-loaded
 *  rows that explicitly carry `invokedAt: null` are queued. `failed` rows are
 *  not queued either — they're surfaced as send errors, not pending work. */
export function isQueuedForInvocation(msg: DecryptedMessage): boolean {
    return isUserMessage(msg) && msg.invokedAt === null && msg.status !== 'failed'
}

export function isOptimisticMessage(msg: DecryptedMessage): boolean {
    return Boolean(msg.localId && msg.id === msg.localId)
}

function compareMessages(a: DecryptedMessage, b: DecryptedMessage): number {
    const aTime = a.invokedAt ?? a.createdAt
    const bTime = b.invokedAt ?? b.createdAt

    if (aTime !== bTime) {
        return aTime - bTime
    }

    const aSeq = typeof a.seq === 'number' ? a.seq : null
    const bSeq = typeof b.seq === 'number' ? b.seq : null
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) {
        return aSeq - bSeq
    }

    return a.id.localeCompare(b.id)
}

export function mergeMessages(existing: DecryptedMessage[], incoming: DecryptedMessage[]): DecryptedMessage[] {
    const byId = new Map<string, DecryptedMessage>()
    for (const msg of existing) {
        byId.set(msg.id, msg)
    }
    for (const msg of incoming) {
        const existing = byId.get(msg.id)
        if (existing && existing.invokedAt != null && msg.invokedAt == null) {
            byId.set(msg.id, { ...msg, invokedAt: existing.invokedAt })
        } else {
            byId.set(msg.id, msg)
        }
    }

    // Either page may contain the optimistic copy (older pages are prepended).
    // Match only its actual echo. Two different prompts can be sent in the same
    // millisecond, and a queued prompt can be invoked hours after it was sent.
    for (const message of byId.values()) {
        if (!message.localId || isOptimisticMessage(message)) continue
        const local = byId.get(message.localId)
        if (!local || !isOptimisticMessage(local)) continue
        byId.delete(local.id)
        // An authoritative echo wins over a local network error, including a
        // timeout that fired before this page or SSE event arrived.
        const status = message.status ?? (local.status === 'failed' ? 'sent' : local.status)
        const invokedAt = message.invokedAt == null && local.invokedAt != null ? local.invokedAt : message.invokedAt
        if (status !== message.status || invokedAt !== message.invokedAt) {
            byId.set(message.id, { ...message, status, invokedAt })
        }
    }
    return Array.from(byId.values()).sort(compareMessages)
}
