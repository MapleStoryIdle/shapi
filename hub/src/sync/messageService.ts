import {
    HAPI_SESSION_EXPORT_SCHEMA_VERSION,
    SESSION_EXPORT_MESSAGE_LIMIT,
    type HapiSessionExportResult
} from '@hapi/protocol/sessionExport'
import type { AttachmentMetadata, DecryptedMessage, Session } from '@hapi/protocol/types'
import {
    isClaudeChatVisibleMessage,
    isRedundantGoalStatusEventContent,
    unwrapRoleWrappedRecordEnvelope
} from '@hapi/protocol/messages'
import { isObject } from '@hapi/protocol'
import { MANAGED_CODEX_FOLLOW_UP_ID_PREFIX, type ManagedCodexFollowUpRequest, type ManagedCodexFollowUpResult } from '@hapi/protocol/schemas'
import type { Server } from 'socket.io'
import { randomUUID } from 'node:crypto'
import type { Store, CancelQueuedMessageResult } from '../store'
import { EventPublisher } from './eventPublisher'

type StoredMessageForDelivery = ReturnType<Store['messages']['getMessages']>[number]

function isWebVisibleStoredMessage(message: StoredMessageForDelivery): boolean {
    if (isRedundantGoalStatusEventContent(message.content)) {
        return false
    }
    return true
}

function toDecryptedMessage(message: StoredMessageForDelivery): DecryptedMessage {
    return {
        id: message.id,
        seq: message.seq,
        localId: message.localId,
        content: message.content,
        createdAt: message.createdAt,
        invokedAt: message.invokedAt,
        scheduledAt: message.scheduledAt
    }
}

function toVisibleDecryptedMessages(messages: StoredMessageForDelivery[]): DecryptedMessage[] {
    return messages.filter(isWebVisibleStoredMessage).map(toDecryptedMessage)
}

function isQueuedUserMessage(message: StoredMessageForDelivery): boolean {
    const record = unwrapRoleWrappedRecordEnvelope(message.content)
    return record?.role === 'user' && message.invokedAt === null
}

function isExportVisibleStoredMessage(message: StoredMessageForDelivery): boolean {
    if (!isWebVisibleStoredMessage(message) || isQueuedUserMessage(message)) {
        return false
    }

    const record = unwrapRoleWrappedRecordEnvelope(message.content)
    if (record?.role !== 'agent') {
        return true
    }

    if (!isObject(record.content) || record.content.type !== 'output') {
        return true
    }

    const data = isObject(record.content.data) ? record.content.data : null
    if (!data) {
        return true
    }

    if (Boolean(data.isMeta) || Boolean(data.isCompactSummary)) {
        return false
    }

    return isClaudeChatVisibleMessage({ type: data.type, subtype: data.subtype })
}

export class MessageService {
    /** One scheduled-matured SSE per localId per hub process (cleared on cancel/consume paths here). */
    private readonly scheduledMatureNotifiedLocalIds = new Set<string>()

    constructor(
        private readonly store: Store,
        private readonly io: Server,
        private readonly publisher: EventPublisher,
        private readonly onSessionActivity?: (sessionId: string, updatedAt: number) => void
    ) {
    }

    private forgetScheduledMatureNotified(localIds: Iterable<string>): void {
        for (const localId of localIds) {
            this.scheduledMatureNotifiedLocalIds.delete(localId)
        }
    }

    // A previously queued prompt may still carry the old review instructions.
    // Strip only the exact Hub-added suffix on delivery; never rewrite history.
    private runnerContent(message: StoredMessageForDelivery): unknown {
        const row = message.content
        if (!isObject(row) || row.role !== 'user' || !isObject(row.meta)
            || !isObject(row.content) || typeof row.content.text !== 'string') return row
        const { bossSuffix, ...meta } = row.meta
        if (typeof bossSuffix !== 'string' || !bossSuffix.startsWith('\n\n<shapi-delivery>')
            || !row.content.text.endsWith(bossSuffix)) return row
        return { ...row, meta, content: { ...row.content, text: row.content.text.slice(0, -bossSuffix.length) } }
    }

    getMessages(sessionId: string, limit: number = 200): DecryptedMessage[] {
        const stored = this.store.messages.getMessages(sessionId, limit)
        return toVisibleDecryptedMessages(stored)
    }

    getSessionExport(
        sessionId: string,
        session: Session,
        limit: number = SESSION_EXPORT_MESSAGE_LIMIT
    ): HapiSessionExportResult {
        // COUNT only scans the session index. If the raw count is over the cap,
        // check export visibility without retaining message bodies before accepting.
        if (this.store.messages.countMessages(sessionId) > limit) {
            let visibleCount = 0
            for (const message of this.store.messages.iterateSessionMessages(sessionId)) {
                if (isExportVisibleStoredMessage(message) && ++visibleCount > limit) {
                    return { type: 'too-large', limit }
                }
            }
        }

        const messages: DecryptedMessage[] = []
        for (const message of this.store.messages.iterateSessionMessages(sessionId)) {
            if (isExportVisibleStoredMessage(message)) messages.push(toDecryptedMessage(message))
        }
        messages.sort((a, b) => {
            const aAt = a.invokedAt ?? a.createdAt
            const bAt = b.invokedAt ?? b.createdAt
            return aAt !== bAt ? aAt - bAt : (a.seq ?? 0) - (b.seq ?? 0)
        })

        return {
            type: 'success',
            payload: {
                schemaVersion: HAPI_SESSION_EXPORT_SCHEMA_VERSION,
                exportedAt: Date.now(),
                session,
                messages
            }
        }
    }

    getMessagesPage(
        sessionId: string,
        options: {
            limit: number
            before?: { at: number; seq: number } | null
            after?: { at: number; seq: number } | null
        }
    ): {
        messages: DecryptedMessage[]
        page: {
            limit: number
            nextBeforeSeq: number | null
            nextBeforeAt: number | null
            hasMore: boolean
            nextAfterSeq?: number | null
            nextAfterAt?: number | null
            hasMoreAfter?: boolean
        }
    } {
        let before = options.before ?? undefined
        let after = options.after ?? undefined
        if (before && after) {
            throw new Error('before and after cursors are mutually exclusive')
        }
        const pagingForward = after !== undefined
        let pageRows = pagingForward
            ? this.store.messages.getMessagesAfterPosition(sessionId, options.limit, after!)
            : this.store.messages.getMessagesByPosition(sessionId, options.limit, before)

        // Latest-page request (no cursor): also include uninvoked local user messages
        // out-of-band, so refresh / secondary clients can still see queued rows even
        // when their position key (createdAt) places them outside the latest page.
        // The cursor stays anchored to pageRows so out-of-band rows don't affect
        // pagination of older pages.
        let queuedRows = before === undefined && after === undefined
            ? this.store.messages.getUninvokedLocalMessages(sessionId)
            : []

        let byId = new Map<string, typeof pageRows[number]>()
        for (const row of pageRows) byId.set(row.id, row)
        for (const row of queuedRows) byId.set(row.id, row)

        let stored = [...byId.values()].sort((a, b) => {
            const at = (a.invokedAt ?? a.createdAt) - (b.invokedAt ?? b.createdAt)
            return at !== 0 ? at : a.seq - b.seq
        })

        let messages = toVisibleDecryptedMessages(stored)

        // The cursor is the oldest row in the actual position-ordered page (pageRows[0]).
        // Out-of-band queued rows are not part of the cursor — they are pinned to
        // every latest-page response.
        let oldest = pageRows[0] ?? null
        let oldestSeq: number | null = oldest?.seq ?? null
        let oldestPositionAt: number | null = oldest
            ? oldest.invokedAt ?? oldest.createdAt
            : null

        let hasMore = oldestSeq !== null && oldestPositionAt !== null
            && this.store.messages.getMessagesByPosition(
                sessionId,
                1,
                { at: oldestPositionAt, seq: oldestSeq }
            ).length > 0

        // For an after cursor, the last row is the cursor for the next
        // strictly-newer page. The normal latest/before response deliberately
        // keeps its existing page contract unchanged.
        let newest = pageRows[pageRows.length - 1] ?? null
        let newestSeq: number | null = newest?.seq ?? null
        let newestPositionAt: number | null = newest
            ? newest.invokedAt ?? newest.createdAt
            : null
        let hasMoreAfter = pagingForward && newestSeq !== null && newestPositionAt !== null
            && this.store.messages.getMessagesAfterPosition(
                sessionId,
                1,
                { at: newestPositionAt, seq: newestSeq }
            ).length > 0

        while (
            messages.length === 0
            && (pagingForward ? hasMoreAfter : hasMore)
            && (pagingForward
                ? newestSeq !== null && newestPositionAt !== null
                : oldestSeq !== null && oldestPositionAt !== null)
        ) {
            if (pagingForward) {
                after = { at: newestPositionAt!, seq: newestSeq! }
                pageRows = this.store.messages.getMessagesAfterPosition(sessionId, options.limit, after)
            } else {
                before = { at: oldestPositionAt!, seq: oldestSeq! }
                pageRows = this.store.messages.getMessagesByPosition(sessionId, options.limit, before)
            }
            queuedRows = []

            byId = new Map<string, typeof pageRows[number]>()
            for (const row of pageRows) byId.set(row.id, row)
            for (const row of queuedRows) byId.set(row.id, row)

            stored = [...byId.values()].sort((a, b) => {
                const at = (a.invokedAt ?? a.createdAt) - (b.invokedAt ?? b.createdAt)
                return at !== 0 ? at : a.seq - b.seq
            })
            messages = toVisibleDecryptedMessages(stored)

            oldest = pageRows[0] ?? null
            oldestSeq = oldest?.seq ?? null
            oldestPositionAt = oldest
                ? oldest.invokedAt ?? oldest.createdAt
                : null
            hasMore = oldestSeq !== null && oldestPositionAt !== null
                && this.store.messages.getMessagesByPosition(
                    sessionId,
                    1,
                    { at: oldestPositionAt, seq: oldestSeq }
                ).length > 0

            newest = pageRows[pageRows.length - 1] ?? null
            newestSeq = newest?.seq ?? null
            newestPositionAt = newest
                ? newest.invokedAt ?? newest.createdAt
                : null
            hasMoreAfter = pagingForward && newestSeq !== null && newestPositionAt !== null
                && this.store.messages.getMessagesAfterPosition(
                    sessionId,
                    1,
                    { at: newestPositionAt, seq: newestSeq }
                ).length > 0
        }

        return {
            messages,
            page: {
                limit: options.limit,
                nextBeforeSeq: oldestSeq,
                nextBeforeAt: oldestPositionAt,
                hasMore,
                ...(pagingForward ? {
                    nextAfterSeq: newestSeq,
                    nextAfterAt: newestPositionAt,
                    hasMoreAfter,
                } : {})
            }
        }
    }

    /** CLI reconnect backfill — excludes future-scheduled rows so the runner does
     *  not consume them ahead of their scheduled_at.  See messages.ts:getDeliverableMessagesAfter. */
    getDeliverableMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number; now: number }): DecryptedMessage[] {
        const stored = this.store.messages.getDeliverableMessagesAfter(
            sessionId,
            options.afterSeq,
            options.now,
            options.limit
        )
        return stored.map((message) => ({
            id: message.id,
            seq: message.seq,
            localId: message.localId,
            content: this.runnerContent(message),
            createdAt: message.createdAt,
            invokedAt: message.invokedAt,
            scheduledAt: message.scheduledAt
        }))
    }

    async cancelQueuedMessage(
        sessionId: string,
        messageId: string
    ): Promise<CancelQueuedMessageResult> {
        // Phase 1: look up the row WITHOUT deleting it.
        // This lets us ask the CLI first and only DELETE if the CLI confirms removal.
        const lookup = this.store.messages.lookupQueuedMessage(sessionId, messageId)

        if (lookup.status === 'absent') {
            // Row not found — already cancelled or wrong id.
            return { status: 'cancelled', localId: null }
        }

        if (lookup.status === 'invoked') {
            // DB row already has invoked_at — CLI consumed it before we arrived.
            // Return the full invoked row so the web client can restore authoritative
            // state (with correct invokedAt) instead of a stale queued snapshot.
            return lookup
        }

        // Phase 2: row is still queued.  Ask the CLI whether it already shifted the item
        // (race window between collectBatch() shift and messages-consumed ack).
        const { localId, resolvedId, scheduledAt } = lookup

        if (!localId) {
            // No localId — row exists but has no cancel path; treat as cancelled.
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            this.publisher.emit({ type: 'message-cancelled', sessionId, messageId })
            return { status: 'cancelled', localId: null }
        }

        // Phase 2b: future-scheduled messages were never emitted to the CLI, so they
        // are not in the CLI's in-memory queue.  Asking the CLI whether it can remove
        // the item would always return 'not-found', which the normal ack path
        // misinterprets as "CLI already consumed it" and stamps invoked_at.
        // Short-circuit: delete the row directly without a CLI ack round-trip.
        //
        // Single event loop turn: the scheduledAt > now check and the
        // deleteQueuedMessageById call execute atomically with no await between
        // them, so the offline-CLI path's re-check pattern is unnecessary here.
        // The offline path needs the re-check because it awaits the
        // markInvoked between the lookup and the delete.
        const now = Date.now()
        if (scheduledAt !== null && scheduledAt > now) {
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            this.forgetScheduledMatureNotified([localId])
            this.publisher.emit({
                type: 'message-cancelled',
                sessionId,
                messageId,
                localId,
            })
            return { status: 'cancelled', localId }
        }

        // Phase 2a: if no CLI socket is currently in the session room, the CLI is
        // offline and there is nobody to ack with.  Delete the row immediately so a
        // later CLI reconnect cannot pick it up via seq-backfill and re-enqueue the
        // cancelled message.
        //
        // TOCTOU note: deleteQueuedMessageById already has an invoked_at IS NULL guard,
        // so if a CLI socket joins between the cliCount read and the DELETE and wins the
        // race by calling markMessagesInvoked first, the DELETE becomes a no-op.
        // We re-read the row after the delete to detect that case and handle it exactly
        // like Race-B (ack returned removed:false).
        const roomName = `session:${sessionId}`
        const cliCount = this.io.of('/cli').adapter.rooms.get(roomName)?.size ?? 0
        if (cliCount === 0) {
            this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
            // Re-check: if CLI joined and invoked the message between our cliCount read
            // and the DELETE, the delete was a no-op and the row now has invoked_at set.
            const recheck = this.store.messages.lookupQueuedMessage(sessionId, resolvedId)
            if (recheck.status === 'invoked') {
                // CLI beat us — treat identically to Race-B (ack returned not-found).
                this.forgetScheduledMatureNotified([localId])
                this.publisher.emit({
                    type: 'messages-consumed',
                    sessionId,
                    localIds: [localId],
                    invokedAt: recheck.message.invokedAt!,
                })
                return recheck
            }
            // Row is gone (absent) — clean cancel.
            this.forgetScheduledMatureNotified([localId])
            this.publisher.emit({
                type: 'message-cancelled',
                sessionId,
                messageId,
                localId,
            })
            return { status: 'cancelled', localId }
        }

        const ackResult = await this.requestCliCancelAck(sessionId, localId, messageId, 500)

        if (ackResult === 'timeout') {
            // No acknowledgement is not proof of consumption. Preserve the
            // queue row so the user can retry cancelling after reconnection.
            throw new Error('Message cancellation is not confirmed; try again')
        }

        if (ackResult === 'not-found') {
            // CLI could not remove the item — it was already shift()-ed or CLI is
            // offline.  Stamp invoked_at immediately so the message lands in the thread
            // as 'sent' instead of disappearing.  The agent's later assistant message
            // (if it produced one) joins the same thread normally.
            const invokedAt = Date.now()
            try {
                this.store.messages.markMessagesInvoked(sessionId, [localId], invokedAt)
            } catch (err) {
                console.error('cancelQueuedMessage: markMessagesInvoked failed', err)
                // DB write failed — let the HTTP 500 surface to the caller.
                throw err
            }
            this.forgetScheduledMatureNotified([localId])
            // Notify all SSE subscribers (other open tabs) that this queued row is now
            // invoked so they remove it from the floating bar.  Without this emit, only
            // the tab that sent the DELETE request learns about the status change via the
            // HTTP response; every other subscriber keeps the row in the queued bar until
            // a refresh or a later event.  Mirrors the identical publish in the normal
            // CLI-driven path (sessionHandlers.ts messages-consumed handler).
            this.publisher.emit({
                type: 'messages-consumed',
                sessionId,
                localIds: [localId],
                invokedAt,
            })
            // Re-fetch the single row via lookupQueuedMessage to avoid the 200-row
            // pagination cap of getMessages.  After markMessagesInvoked the row will
            // have invoked_at set, so lookupQueuedMessage returns status='invoked'.
            const recheck = this.store.messages.lookupQueuedMessage(sessionId, localId)
            if (recheck.status === 'invoked') {
                return recheck
            }
            // Row absent from DB after markMessagesInvoked — edge case, treat as cancelled
            return { status: 'cancelled', localId }
        }

        // Phase 3: CLI confirmed removal.  Now DELETE the DB row and broadcast SSE.
        this.store.messages.deleteQueuedMessageById(sessionId, resolvedId)
        this.forgetScheduledMatureNotified([localId])
        this.publisher.emit({
            type: 'message-cancelled',
            sessionId,
            messageId
        })

        return { status: 'cancelled', localId }
    }

    /**
     * Ask the CLI (via socket.io ack) whether it removed the in-memory queue item.
     * Returns 'removed', 'not-found', or 'timeout'.
     *
     * Re-uses the existing 'update' event channel with a cancel-queued-message body,
     * matching the ack pattern already used by rpcGateway
     * (socket.timeout(ms).emitWithAck / BroadcastOperator.timeout(ms).emit + ack cb).
     */
    private requestCliCancelAck(
        sessionId: string,
        localId: string,
        messageId: string,
        timeoutMs: number
    ): Promise<'removed' | 'not-found' | 'timeout'> {
        return new Promise((resolve) => {
            const room = this.io.of('/cli').to(`session:${sessionId}`)
            // socket.io v4 BroadcastOperator: .timeout(ms).emit(event, data, ackCb)
            // ack signature: (err: Error | null, responses: T[])
            room.timeout(timeoutMs).emit(
                'update',
                {
                    id: randomUUID(),
                    seq: 0,
                    createdAt: Date.now(),
                    body: {
                        t: 'cancel-queued-message' as const,
                        sid: sessionId,
                        messageId,
                        localId
                    }
                },
                (err: Error | null, responses: Array<{ removed: boolean }>) => {
                    // Check responses before err: in a reconnect overlap or any room with
                    // multiple CLI sockets, Socket.IO may set err (one socket timed out)
                    // while still delivering successful responses from the sockets that did
                    // ack. Any confirmed removal wins over the partial timeout.
                    const removed = responses?.some((r) => r.removed === true) ?? false
                    if (removed) {
                        resolve('removed')
                        return
                    }
                    if (err || !responses?.length) {
                        resolve('timeout')
                        return
                    }
                    resolve('not-found')
                }
            )
        })
    }

    async sendManagedCodexFollowUp(
        sessionId: string,
        request: ManagedCodexFollowUpRequest,
        steer: () => Promise<ManagedCodexFollowUpResult>,
        delivery: 'allow-queue' | 'immediate-only' = 'allow-queue'
    ): Promise<{ status: ManagedCodexFollowUpResult; enqueued: boolean }> {
        const receipt = this.store.messages.reserveManagedCodexFollowUp(sessionId, request)
        if (!receipt.first) return { status: receipt.status, enqueued: false }
        // Transport failures are not negative acknowledgements. The reserved
        // row stays out of the CLI replay path even across a Hub restart.
        const status = await steer().catch(() => 'unconfirmed' as const)
        if (status === 'queued' && delivery === 'immediate-only') {
            this.store.messages.discardRejectedFollowUp(sessionId, receipt.id)
            throw new Error('Current turn cannot accept immediate delivery')
        }
        const msg = this.store.messages.settleManagedCodexFollowUp(sessionId, receipt.id, status)
        this.publishUserMessage(msg, status === 'queued')
        return { status, enqueued: status === 'queued' }
    }

    async sendMessage(
        sessionId: string,
        payload: {
            memory?: import('../store/growth').InjectionPlan
            validateTarget?: (session: Session | undefined) => boolean
            text: string
            localId?: string | null
            attachments?: AttachmentMetadata[]
            sentFrom?: 'telegram-bot' | 'webapp'
            scheduledAt?: number | null
        }
    ): Promise<void> {
        // Defence-in-depth invariant for non-REST callers (Telegram bot, MCP,
        // internal callers).  Attachment paths live under the CLI session's
        // upload directory which may be purged when the Runner exits; a mature
        // scheduled emit after the CLI exits would dereference deleted
        // files via the @path attachment formatter.  REST already rejects this
        // combination at the Zod layer, but enforcing it here keeps the rule in
        // one structural place — same pattern as `addMessage`'s scheduledAt +
        // !localId throw.
        if (payload.scheduledAt != null && (payload.attachments?.length ?? 0) > 0) {
            throw new Error('sendMessage: scheduled messages with attachments are not supported')
        }

        const sentFrom = payload.sentFrom ?? 'webapp'

        const content = {
            role: 'user',
            content: {
                type: 'text',
                text: payload.text,
                attachments: payload.attachments
            },
            meta: {
                sentFrom,
            }
        }

        // Every Hub-dispatched user message is a distinct turn. Older/internal
        // callers may omit localId, but the Runner uses it both for consume acks
        // and to prevent adjacent queued turns from being merged into one prompt.
        const localId = payload.localId ?? randomUUID()
        if (localId.startsWith('boss-task:') || localId.startsWith('boss-reject:')) {
            throw new Error('Boss mode is disabled')
        }
        if (localId.startsWith(MANAGED_CODEX_FOLLOW_UP_ID_PREFIX)) {
            throw new Error('Managed Codex follow-ups must use the follow-up endpoint')
        }
        if ((localId.startsWith('work-relay:') || localId.startsWith('work-handoff:'))
            && typeof payload.validateTarget !== 'function') {
            throw new Error('Reserved handoff id')
        }

        const insert = (text: string) => {
            content.content.text = text
            return this.store.messages.addMessage(sessionId, content, localId, payload.scheduledAt ?? null)
        }
        const msg = payload.memory
            ? this.store.growth.enqueue(payload.memory, sessionId, localId, payload.text, insert)
            : insert(payload.text)
        if (msg.invokedAt !== null && !localId.startsWith('codex-answer:')) return
        // One answer per Codex call even when two tabs submit at once. The
        // store returns the original row on a session-local id collision.
        if (localId.startsWith('codex-answer:')) {
            const saved = isObject(msg.content) ? msg.content.content : null
            if (!isObject(saved) || saved.text !== payload.text) {
                throw new Error('This question has already been answered')
            }
            if (msg.invokedAt !== null) return
        }
        this.publishUserMessage(msg, true)
    }

    private publishUserMessage(msg: StoredMessageForDelivery, deliverToCli: boolean): void {
        const sessionId = msg.sessionId
        this.onSessionActivity?.(sessionId, msg.createdAt)

        // Only emit to CLI if the message is not scheduled for the future.
        // Mature or non-scheduled messages go through immediately; future scheduled
        // messages wait for the 5-second tick in releaseMatureScheduledMessages.
        // Re-measure Date.now() after addMessage to avoid a TOCTOU window where
        // the pre-insert `now` capture could misclassify a borderline scheduledAt
        // as future when it has already become past by the time we check.
        const isFutureScheduled = msg.scheduledAt !== null && msg.scheduledAt > Date.now()
        if (deliverToCli && !isFutureScheduled) {
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: sessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: this.runnerContent(msg)
                    }
                }
            }
            this.io.of('/cli').to(`session:${sessionId}`).emit('update', update)
        }

        // Always emit message-received to Web SSE so the floating bar renders.
        this.publisher.emit({
            type: 'message-received',
            sessionId,
            message: {
                id: msg.id,
                seq: msg.seq,
                localId: msg.localId,
                content: msg.content,
                createdAt: msg.createdAt,
                invokedAt: msg.invokedAt,
                scheduledAt: msg.scheduledAt
            }
        })
    }

    /** Called by the hub 5-second tick (syncEngine.expireInactive).
     *
     * Finds all scheduled messages whose scheduled_at <= now and emits them to
     * the CLI via socket.io.  Does NOT call markMessagesInvoked — the CLI ack
     * (messages-consumed) handles that.  This means a message is re-emitted on
     * each tick until the CLI acks it, which is the correct behaviour for hub
     * restart scenarios (pitfall #2 guard).
     *
     * Race window with cancel: this tick widens the cancel race to 5 s for
     * scheduled messages (vs near-zero for immediate-queued ones).  If the CLI
     * has already shift()-ed the row when cancel arrives, cancelQueuedMessage
     * gets 'not-found' from the CLI ack and stamps invoked_at (PR #568 contract
     * preserved).  Web client surfaces this as 'sent' in the thread.
     * See messageService.test.ts "cancel × mature race" for the documented
     * expected behaviour. */
    releaseMatureScheduledMessages(now: number): void {
        const mature = this.store.messages.getMatureScheduledMessages(now)
        const maturedSessionIds = new Set<string>()
        for (const msg of mature) {
            const localId = msg.localId
            if (typeof localId === 'string' && !this.scheduledMatureNotifiedLocalIds.has(localId)) {
                this.scheduledMatureNotifiedLocalIds.add(localId)
                maturedSessionIds.add(msg.sessionId)
            }
            const update = {
                id: msg.id,
                seq: msg.seq,
                createdAt: msg.createdAt,
                body: {
                    t: 'new-message' as const,
                    sid: msg.sessionId,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: this.runnerContent(msg)
                    }
                }
            }
            this.io.of('/cli').to(`session:${msg.sessionId}`).emit('update', update)
            // NOTE: do NOT call markMessagesInvoked here (pitfall #2).
            // CLI ack (messages-consumed) will handle invoked_at stamping.
        }
        for (const sessionId of maturedSessionIds) {
            this.publisher.emit({ type: 'scheduled-matured', sessionId })
        }
    }
}
