import { isObject } from '@hapi/protocol'
import { BotDeliveryReceiptSchema, type BotDeliveryReceipt } from '@hapi/protocol/schemas'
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

function botDelivery(message: DecryptedMessage): BotDeliveryReceipt | undefined {
    const { content, localId } = message
    if (!localId || !isObject(content) || content.role !== 'user' || !isObject(content.meta) || !content.meta.botDelivery) return
    const parsed = BotDeliveryReceiptSchema.safeParse(content.meta.botDelivery)
    return parsed.success && localId.startsWith(parsed.data.channel + '-') ? parsed.data : undefined
}

export function withBotDelivery(message: DecryptedMessage, receipt: BotDeliveryReceipt): DecryptedMessage {
    const { content, localId } = message
    if (!localId?.startsWith(receipt.channel + '-') || !isObject(content) || content.role !== 'user' || botDelivery(message)) return message
    const meta = isObject(content.meta) ? content.meta : {}
    return { ...message, content: { ...content, meta: { ...meta, botDelivery: receipt } } }
}

// A history refresh must not move the reader or replace visible text. Only
// copy confirmed receipts for exact matches, never a nearby turn or local echo.
export function backfillBotDeliveries(visible: DecryptedMessage[], page: DecryptedMessage[]): DecryptedMessage[] {
    let receipts: Map<string, { localId: string | null; receipt: BotDeliveryReceipt }> | undefined
    for (const row of page) {
        const receipt = botDelivery(row)
        if (!receipt) continue
        receipts ??= new Map()
        receipts.set(row.id, { localId: row.localId, receipt })
    }
    if (!receipts) return visible
    let result = visible
    for (const [index, row] of visible.entries()) {
        const entry = receipts.get(row.id)
        if (!entry || entry.localId !== row.localId) continue
        const next = withBotDelivery(row, entry.receipt)
        if (next === row) continue
        if (result === visible) result = visible.slice()
        result[index] = next
    }
    return result
}

export function mergeMessages(existing: DecryptedMessage[], incoming: DecryptedMessage[]): DecryptedMessage[] {
    const byId = new Map<string, DecryptedMessage>()
    for (const msg of existing) {
        byId.set(msg.id, msg)
    }
    for (const msg of incoming) {
        const existing = byId.get(msg.id)
        const next = existing?.invokedAt != null && msg.invokedAt == null
            ? { ...msg, invokedAt: existing.invokedAt } : msg
        // An HTTP snapshot or replayed SSE row can predate the delivery event.
        const receipt = existing && existing.localId === msg.localId ? botDelivery(existing) : undefined
        byId.set(msg.id, receipt ? withBotDelivery(next, receipt) : next)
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
