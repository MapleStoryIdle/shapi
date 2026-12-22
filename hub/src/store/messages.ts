import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { BotDeliveryReceiptSchema, type BotDeliveryReceipt, MANAGED_CODEX_FOLLOW_UP_ID_PREFIX, ManagedCodexFollowUpResultSchema, type CodexTurnConfig, type ManagedCodexFollowUpRequest, type ManagedCodexFollowUpResult } from '@hapi/protocol/schemas'
import { isObject } from '@hapi/protocol'

import type { StoredMessage } from './types'
import { safeJsonParse } from './json'

// The originating prompt is stable even when the answer streams in pieces
// or the owner retries after another turn has finished. First receipt wins.
export function recordBotDelivery(
    db: Database, namespace: string, sessionId: string, localId: string, receipt: BotDeliveryReceipt
): string | undefined {
    if (!localId.startsWith(receipt.channel + '-')) return
    const row = db.query<{ id: string }, [string, string, string, string]>(`
        UPDATE messages SET content = json_set(content, '$.meta.botDelivery', json(?))
        WHERE session_id = ? AND local_id = ? AND invoked_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = messages.session_id AND s.namespace = ?)
            AND json_extract(content, '$.role') = 'user'
            AND json_type(content, '$.meta.botDelivery') IS NULL
        RETURNING id
    `).get(JSON.stringify(BotDeliveryReceiptSchema.parse(receipt)), sessionId, localId, namespace)
    return row?.id
}

export function hasSubmittedMessage(db: Database, namespace: string, sessionId: string, localId: string): boolean {
    return db.query(`SELECT 1 FROM sessions s JOIN messages m ON m.session_id = s.id
        WHERE s.namespace = ? AND s.id = ? AND m.local_id = ?`).get(namespace, sessionId, localId) !== null
}

type DbMessageRow = {
    id: string
    session_id: string
    content: string
    created_at: number
    seq: number
    local_id: string | null
    invoked_at: number | null
    scheduled_at: number | null
}

function toStoredMessage(row: DbMessageRow): StoredMessage {
    return {
        id: row.id,
        sessionId: row.session_id,
        content: safeJsonParse(row.content),
        createdAt: row.created_at,
        seq: row.seq,
        localId: row.local_id,
        invokedAt: row.invoked_at ?? null,
        scheduledAt: row.scheduled_at ?? null
    }
}

export type CopyStoredMessageInput = Pick<
    StoredMessage,
    'content' | 'createdAt' | 'localId' | 'invokedAt' | 'scheduledAt'
>

export function addMessage(
    db: Database,
    sessionId: string,
    content: unknown,
    localId?: string,
    scheduledAt?: number | null
): StoredMessage {
    const now = Date.now()

    // Without a localId, invoked_at is stamped immediately below — there is no
    // ack path to flip it later.  A scheduled message in that state would be
    // skipped by the future-emit branch and never picked up by
    // getMatureScheduledMessages (which filters on invoked_at IS NULL), so
    // the schedule would be silently lost.
    if (scheduledAt != null && !localId) {
        throw new Error('addMessage: scheduledAt requires a localId for the ack flow')
    }

    if (localId) {
        const existing = db.prepare(
            'SELECT * FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
        ).get(sessionId, localId) as DbMessageRow | undefined
        if (existing) {
            return toStoredMessage(existing)
        }
    }

    const msgSeqRow = db.prepare(
        'SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM messages WHERE session_id = ?'
    ).get(sessionId) as { nextSeq: number }
    const msgSeq = msgSeqRow.nextSeq

    const id = randomUUID()
    const json = JSON.stringify(content)

    // Messages without a localId have no ack path (markMessagesInvoked matches by localId).
    // Treat them as already-invoked at insert time so they land in the thread normally instead
    // of being stuck in the queued floating bar forever.
    const invokedAt = localId ? null : now

    db.prepare(`
        INSERT INTO messages (
            id, session_id, content, created_at, seq, local_id, invoked_at, scheduled_at
        ) VALUES (
            @id, @session_id, @content, @created_at, @seq, @local_id, @invoked_at, @scheduled_at
        )
    `).run({
        id,
        session_id: sessionId,
        content: json,
        created_at: now,
        seq: msgSeq,
        local_id: localId ?? null,
        invoked_at: invokedAt,
        scheduled_at: scheduledAt ?? null
    })

    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as DbMessageRow | undefined
    if (!row) {
        throw new Error('Failed to create message')
    }
    return toStoredMessage(row)
}

/** Reserve and exclude the message from normal delivery before any steer bytes can be sent. */
export function reserveManagedCodexFollowUp(
    db: Database, sessionId: string, request: ManagedCodexFollowUpRequest
): { id: string; first: boolean; status: ManagedCodexFollowUpResult } {
    return db.transaction(() => {
        const existing = db.query<DbMessageRow, [string, string]>(
            'SELECT * FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
        ).get(sessionId, request.clientMessageId)
        if (existing) {
            const content = safeJsonParse(existing.content)
            const message = isObject(content) ? content.content : null
            const meta = isObject(content) && isObject(content.meta) ? content.meta.managedCodexFollowUp : null
            const status = ManagedCodexFollowUpResultSchema.safeParse(isObject(meta) ? meta.status : null)
            if (!isObject(meta) || meta.expectedTurnId !== request.expectedTurnId || !status.success
                || !isObject(message) || message.text !== request.text) {
                throw new Error('This message id already belongs to a different request')
            }
            return { id: existing.id, first: false, status: status.data }
        }
        const msg = addMessage(db, sessionId, {
            role: 'user',
            content: { type: 'text', text: request.text },
            meta: {
                sentFrom: 'webapp',
                managedCodexFollowUp: { expectedTurnId: request.expectedTurnId, status: 'unconfirmed' }
            }
        }, request.clientMessageId)
        markMessagesInvoked(db, sessionId, [request.clientMessageId], msg.createdAt)
        return { id: msg.id, first: true, status: 'unconfirmed' as const }
    })()
}

export function settleManagedCodexFollowUp(
    db: Database, sessionId: string, id: string, status: ManagedCodexFollowUpResult
): StoredMessage {
    // A FIFO fallback gets a fresh sequence so a reconnect cursor that passed
    // the reserved (non-deliverable) row will still see it as new input.
    const row = db.query<DbMessageRow, [string, string, string, string, string]>(`
        UPDATE messages AS messages_to_update SET
            content = json_set(content, '$.meta.managedCodexFollowUp.status', ?),
            invoked_at = CASE WHEN ? = 'queued' THEN NULL ELSE invoked_at END,
            seq = CASE WHEN ? = 'queued'
                THEN (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages WHERE session_id = messages_to_update.session_id)
                ELSE seq END
        WHERE session_id = ? AND id = ?
        RETURNING *
    `).get(status, status, status, sessionId, id)
    if (!row) throw new Error('Could not save the Codex follow-up receipt')
    return toStoredMessage(row)
}

export function copyMessageToSession(
    db: Database,
    sessionId: string,
    message: CopyStoredMessageInput
): StoredMessage {
    const createdAt = Number.isFinite(message.createdAt) ? message.createdAt : Date.now()
    const nextSeq = getMaxSeq(db, sessionId) + 1

    let localId = message.localId
    if (localId) {
        const collision = db.prepare(
            'SELECT 1 FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
        ).get(sessionId, localId) as { 1: number } | undefined
        if (collision) {
            // 中文注释：重复会话合并时如果 localId 撞车，给复制进目标会话的消息生成一个新 localId，避免误判成同一条已存在消息。
            localId = `${localId}:merged:${randomUUID().slice(0, 8)}`
        }
    }

    if (message.scheduledAt != null && !localId && message.invokedAt === null) {
        // 中文注释：未来计划消息仍需要 ack 路径；异常情况下若源数据缺少 localId，这里补一个稳定可写的新值以保留调度语义。
        localId = `merged-scheduled:${randomUUID()}`
    }

    const invokedAt = localId ? message.invokedAt : (message.invokedAt ?? createdAt)
    const id = randomUUID()
    db.prepare(`
        INSERT INTO messages (
            id, session_id, content, created_at, seq, local_id, invoked_at, scheduled_at
        ) VALUES (
            @id, @session_id, @content, @created_at, @seq, @local_id, @invoked_at, @scheduled_at
        )
    `).run({
        id,
        session_id: sessionId,
        content: JSON.stringify(message.content),
        created_at: createdAt,
        seq: nextSeq,
        local_id: localId ?? null,
        invoked_at: invokedAt ?? null,
        scheduled_at: message.scheduledAt ?? null
    })

    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as DbMessageRow | undefined
    if (!row) {
        throw new Error('Failed to copy message into target session')
    }
    return toStoredMessage(row)
}

export function getLatestMessageCursor(db: Database, sessionId: string): Pick<StoredMessage, 'id' | 'seq'> | null {
    return db.query<Pick<StoredMessage, 'id' | 'seq'>, [string]>(
        'SELECT id, seq FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT 1'
    ).get(sessionId)
}

export function getMessages(
    db: Database,
    sessionId: string,
    limit: number = 200
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200

    const rows = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?'
    ).all(sessionId, safeLimit) as DbMessageRow[]

    return rows.reverse().map(toStoredMessage)
}

export function getAllMessages(
    db: Database,
    sessionId: string
): StoredMessage[] {
    const rows = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC'
    ).all(sessionId) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

/** Read message bodies one at a time; closing the iterator releases the SQLite statement. */
export function* iterateSessionMessages(db: Database, sessionId: string): Generator<StoredMessage> {
    const statement = db.prepare<DbMessageRow, [string]>(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC'
    )
    try {
        for (const row of statement.iterate(sessionId)) {
            yield toStoredMessage(row)
        }
    } finally {
        statement.finalize()
    }
}

/** Search newest first without materializing the whole conversation. */
export function findLatestMessage(
    db: Database,
    sessionId: string,
    matches: (message: StoredMessage) => boolean,
    order: 'sequence' | 'position' = 'sequence'
): StoredMessage | null {
    const orderBy = order === 'position' ? 'COALESCE(invoked_at, created_at) DESC, seq DESC' : 'seq DESC'
    const statement = db.prepare<DbMessageRow, [string]>(
        `SELECT * FROM messages WHERE session_id = ? ORDER BY ${orderBy}`
    )
    try {
        for (const row of statement.iterate(sessionId)) {
            const message = toStoredMessage(row)
            if (matches(message)) return message
        }
        return null
    } finally {
        statement.finalize()
    }
}

export function getFirstMessages(
    db: Database,
    sessionId: string,
    limit: number = 50
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 50

    const rows = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC LIMIT ?'
    ).all(sessionId, safeLimit) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

/** CLI reconnect backfill: returns messages above the seq cursor that are
 *  deliverable now, i.e. excludes future-scheduled rows (scheduled_at > now).
 *  Without this filter, a CLI reconnect between schedule time and release time
 *  would replay future-scheduled rows via the normal message stream and the
 *  runner would consume them immediately, bypassing the mature-scan path.
 *  Only the CLI backfill route should use this; the Web thread API still calls
 *  byPosition / getMessages and needs the full set so scheduled rows surface in
 *  the queued floating bar. */
export function getDeliverableMessagesAfter(
    db: Database,
    sessionId: string,
    afterSeq: number,
    now: number,
    limit: number = 200
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const safeAfterSeq = Number.isFinite(afterSeq) ? afterSeq : 0

    const rows = db.prepare(`
        SELECT * FROM messages
        WHERE session_id = ?
          AND seq > ?
          AND (scheduled_at IS NULL OR scheduled_at <= ?)
          -- Reserved/accepted steer input is never replayed as a queued turn.
          AND (invoked_at IS NULL OR COALESCE(local_id, '') NOT GLOB '${MANAGED_CODEX_FOLLOW_UP_ID_PREFIX}*')
          -- Workbench dispatch is live-only. Replaying a prompt after a lost
          -- receipt can run a task that the operator already saw as uncertain.
          AND (local_id IS NULL OR (
              local_id NOT GLOB 'work-draft:*' AND local_id NOT GLOB 'work-handoff:*'
              -- Only passive, unconsumed summaries can survive a reconnect.
              -- Never replay an instruction after an uncertain send or route
              -- a queued summary to a different agent, machine or project.
              AND (local_id NOT GLOB 'work-relay:*' OR (invoked_at IS NULL AND EXISTS (
                  SELECT 1 FROM sessions s JOIN work_handoffs h
                    ON h.namespace=s.namespace AND h.request_id=substr(messages.local_id,12)
                  WHERE s.id=messages.session_id AND h.session_id=s.id
                    AND json_extract(h.relay,'$.message')=messages.id AND json_extract(h.relay,'$.summaryOnly')=1
                    AND json_extract(h.relay,'$.machine')=json_extract(s.metadata,'$.machineId')
                    AND json_extract(h.relay,'$.path')=json_extract(s.metadata,'$.path')
                    AND json_extract(h.relay,'$.flavor')=json_extract(s.metadata,'$.flavor')
                    AND json_extract(s.agent_state,'$.controlledByUser')=0
                    AND json_extract(s.metadata,'$.controlOwner') IS NOT 'external'
                    AND coalesce(json_extract(s.metadata,'$.lifecycleState'),'') NOT IN ('archived','imported')
                    AND coalesce(json_extract(s.metadata,'$.monitorSession'),0)=0
                    AND (json_extract(s.metadata,'$.flavor')='codex' OR json_extract(s.metadata,'$.startedFromRunner')=1
                         OR json_extract(s.metadata,'$.startedBy')='runner')
              )))
              AND NOT EXISTS (
                  SELECT 1 FROM (
                      SELECT namespace, local_id FROM work_tasks
                      UNION ALL
                      SELECT namespace, local_id FROM work_task_retired_dispatches
                  ) dispatch
                  WHERE dispatch.local_id = messages.local_id
                    AND dispatch.namespace = (SELECT namespace FROM sessions WHERE id = messages.session_id)
              )
          ))
        ORDER BY seq ASC
        LIMIT ?
    `).all(sessionId, safeAfterSeq, now, safeLimit) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

/** Paginate messages by COALESCE(invoked_at, created_at) DESC, seq DESC.
 *  Results are returned in ascending display order. */
export function getMessagesByPosition(
    db: Database,
    sessionId: string,
    limit: number,
    before?: { at: number; seq: number }
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const beforeClause = before
        ? 'AND (COALESCE(invoked_at, created_at) < @beforeAt OR (COALESCE(invoked_at, created_at) = @beforeAt AND seq < @beforeSeq))'
        : ''
    const rows = db.prepare(`
        SELECT *, COALESCE(invoked_at, created_at) AS position_at
        FROM messages
        WHERE session_id = @sessionId
          ${beforeClause}
        ORDER BY position_at DESC, seq DESC
        LIMIT @limit
    `).all({
        sessionId,
        beforeAt: before?.at ?? null,
        beforeSeq: before?.seq ?? null,
        limit: safeLimit
    }) as DbMessageRow[]
    // Reverse so results are in ascending display order (oldest first)
    return rows.reverse().map(toStoredMessage)
}

/** Paginate messages strictly newer than a composite display-position cursor.
 *  Results are returned in ascending display order, so the first result is
 *  adjacent to the supplied cursor. */
export function getMessagesAfterPosition(
    db: Database,
    sessionId: string,
    limit: number,
    after: { at: number; seq: number }
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const rows = db.prepare(`
        SELECT *, COALESCE(invoked_at, created_at) AS position_at
        FROM messages
        WHERE session_id = @sessionId
          AND (COALESCE(invoked_at, created_at) > @afterAt OR (COALESCE(invoked_at, created_at) = @afterAt AND seq > @afterSeq))
        ORDER BY position_at ASC, seq ASC
        LIMIT @limit
    `).all({
        sessionId,
        afterAt: after.at,
        afterSeq: after.seq,
        limit: safeLimit
    }) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

/** Returns user messages that have a localId but no invoked_at.
 *  Includes future scheduled messages — used to surface all queued messages
 *  (including scheduled) for the Web floating bar on refresh / secondary clients. */
export function getUninvokedLocalMessages(
    db: Database,
    sessionId: string
): StoredMessage[] {
    const rows = db.prepare(
        // Without INDEXED BY, SQLite can prefer the full session sequence index.
        `SELECT * FROM messages INDEXED BY idx_messages_pending_local
         WHERE session_id = ? AND invoked_at IS NULL AND local_id IS NOT NULL
         ORDER BY seq ASC`
    ).all(sessionId) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/** Returns scheduled messages across all sessions whose scheduled_at <= beforeTime
 *  and have not yet been invoked.  Used by the hub tick to emit mature messages to CLI.
 *  Ordered by scheduled_at ASC (oldest first). */
export function getMatureScheduledMessages(
    db: Database,
    beforeTime: number
): StoredMessage[] {
    const rows = db.prepare(
        'SELECT * FROM messages WHERE scheduled_at IS NOT NULL AND scheduled_at <= ? AND invoked_at IS NULL ORDER BY scheduled_at ASC'
    ).all(beforeTime) as DbMessageRow[]
    return rows.map(toStoredMessage)
}

/**
 * Total messages persisted for a session - any role, any state (including
 * future-scheduled and never-invoked queued rows). Used as the
 * "is this session non-trivial?" signal for the cursor migrator's size
 * sanity check; intentionally broad so a session with 6 000 unread agent
 * outputs and zero invoked user turns still counts as non-trivial.
 * tiann/hapi#872.
 */
export function countMessages(db: Database, sessionId: string): number {
    const row = db.prepare(
        'SELECT COUNT(*) AS count FROM messages WHERE session_id = ?'
    ).get(sessionId) as { count: number } | undefined
    return row?.count ?? 0
}

export type FutureScheduledStats = { count: number; nextAt: number }

/** Both session-list fields in one scan of the pending rows, not message history. */
export function getFutureScheduledStats(
    db: Database,
    sessionIds: string[],
    now: number
): Map<string, FutureScheduledStats> {
    if (sessionIds.length === 0) return new Map()

    const placeholders = sessionIds.map(() => '?').join(',')
    const rows = db.prepare(`
        SELECT session_id, COUNT(*) AS count, MIN(scheduled_at) AS next_at
        FROM messages INDEXED BY idx_messages_pending_local
        WHERE session_id IN (${placeholders})
          AND invoked_at IS NULL
          AND local_id IS NOT NULL
          AND scheduled_at > ?
        GROUP BY session_id
    `).all(...sessionIds, now) as { session_id: string; count: number; next_at: number }[]

    return new Map(rows.map((row) => [row.session_id, { count: row.count, nextAt: row.next_at }]))
}

export function getMaxSeq(db: Database, sessionId: string): number {
    const row = db.prepare(
        'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM messages WHERE session_id = ?'
    ).get(sessionId) as { maxSeq: number } | undefined
    return row?.maxSeq ?? 0
}

export type CancelQueuedMessageResult =
    | { status: 'cancelled'; localId: string | null }
    | { status: 'invoked'; message: StoredMessage }

/** Delete a queued (invoked_at IS NULL) message by session + message id.
 *
 * Runs inside a transaction to eliminate the SELECT-then-DELETE race window.
 * Returns a discriminated union so callers can distinguish two zero-delete cases:
 *   - 'cancelled': row was absent (already cancelled, or wrong id/session) — treat as success.
 *   - 'invoked':   row exists but invoked_at IS NOT NULL (CLI consumed it first) —
 *                  caller must revert any optimistic removal using the returned row,
 *                  not a stale client-side snapshot, so invokedAt is authoritative.
 *
 * The invoked_at IS NULL guard ensures cancel and invoke are mutually exclusive at
 * the DB level (first-write-wins, mirrors markMessagesInvoked). */
export function cancelQueuedMessage(
    db: Database,
    sessionId: string,
    messageId: string
): CancelQueuedMessageResult {
    return db.transaction(() => {
        // Accept either the server-assigned uuid (id) or the client localId.
        // This handles the pre-echo window where the web client still holds
        // msg.id === localId and passes that as the messageId parameter.
        // Note: local_id = ? evaluates to NULL (no match) when local_id IS NULL,
        // which is safe — messages without a localId are inserted with invoked_at set
        // and are never queued, so they cannot reach this code path anyway.
        const row = db.prepare(`
            SELECT * FROM messages
            WHERE session_id = ? AND (id = ? OR local_id = ?)
            LIMIT 1
        `).get(sessionId, messageId, messageId) as DbMessageRow | undefined

        if (!row) {
            // Row absent: already cancelled or wrong id — fold into 'cancelled'
            return { status: 'cancelled' as const, localId: null }
        }

        if (row.invoked_at !== null) {
            // CLI already consumed this message before the cancel arrived.
            // Return the full row so the web client can restore authoritative invoked state
            // rather than reverting to a stale queued snapshot (invokedAt: null).
            return { status: 'invoked' as const, message: toStoredMessage(row) }
        }

        db.prepare(`
            DELETE FROM messages
            WHERE session_id = ? AND (id = ? OR local_id = ?) AND invoked_at IS NULL
        `).run(sessionId, messageId, messageId)

        return { status: 'cancelled' as const, localId: row.local_id }
    })()
}

export type LookupQueuedMessageResult =
    | { status: 'absent' }
    | { status: 'invoked'; message: StoredMessage }
    | { status: 'queued'; localId: string | null; resolvedId: string; scheduledAt: number | null }

/** Look up a queued message without deleting it.
 *
 * Returns one of three discriminated states:
 *   - 'absent':  row not found (already cancelled or wrong id).
 *   - 'invoked': row exists but invoked_at IS NOT NULL (CLI consumed it first).
 *   - 'queued':  row exists and is cancellable; resolvedId is the server-assigned uuid.
 *
 * Used by the service layer to inspect state before issuing a CLI ack round-trip.
 * The actual DELETE (after CLI ack) is performed by deleteQueuedMessageById. */
export function lookupQueuedMessage(
    db: Database,
    sessionId: string,
    messageId: string
): LookupQueuedMessageResult {
    const row = db.prepare(`
        SELECT * FROM messages
        WHERE session_id = ? AND (id = ? OR local_id = ?)
        LIMIT 1
    `).get(sessionId, messageId, messageId) as DbMessageRow | undefined

    if (!row) {
        return { status: 'absent' as const }
    }

    if (row.invoked_at !== null) {
        return { status: 'invoked' as const, message: toStoredMessage(row) }
    }

    return { status: 'queued' as const, localId: row.local_id, resolvedId: row.id, scheduledAt: row.scheduled_at }
}

/** Delete a queued (invoked_at IS NULL) message by id or local_id.
 *
 * This is the "confirmed DELETE" step after the service layer has received a
 * CLI ack with removed:true.  Uses the same first-write-wins guard as the
 * original cancelQueuedMessage. */
export function deleteQueuedMessageById(
    db: Database,
    sessionId: string,
    messageId: string
): void {
    db.prepare(`
        DELETE FROM messages
        WHERE session_id = ? AND (id = ? OR local_id = ?) AND invoked_at IS NULL
    `).run(sessionId, messageId, messageId)
}

/** Mark messages as invoked at the given server timestamp.
 *  Only updates rows whose local_id is in localIds.
 *  First-write-wins: rows with a non-NULL invoked_at are not updated.  A duplicate
 *  ack (e.g. a CLI re-emit) would otherwise re-stamp the timestamp and shuffle
 *  the message's position in the byPosition-ordered thread. */
export function markMessagesInvoked(
    db: Database,
    sessionId: string,
    localIds: string[],
    invokedAt: number,
    codexTurnConfig?: CodexTurnConfig
): CodexTurnConfig | null {
    if (localIds.length === 0) return null
    if (codexTurnConfig && localIds.length === 1) {
        const row = db.query<{ configType: string | null }, [number, string, string, string]>(`
            UPDATE messages
            SET invoked_at = ?, content = CASE
                WHEN json_valid(content) THEN CASE
                    WHEN scheduled_at IS NULL AND json_extract(content, '$.role') = 'user'
                        AND json_extract(content, '$.meta.sentFrom') IN ('webapp', 'telegram-bot')
                    THEN json_set(content, '$.meta.codexTurnConfig', json(?))
                    ELSE content END
                ELSE content END
            WHERE session_id = ? AND local_id = ? AND invoked_at IS NULL
            RETURNING CASE WHEN json_valid(content) THEN json_type(content, '$.meta.codexTurnConfig') END AS configType
        `).get(invokedAt, JSON.stringify(codexTurnConfig), sessionId, localIds[0])
        return row?.configType === 'object' ? codexTurnConfig : null
    }
    const placeholders = localIds.map(() => '?').join(', ')
    db.prepare(
        `UPDATE messages
         SET invoked_at = ?
         WHERE session_id = ?
           AND local_id IN (${placeholders})
           AND invoked_at IS NULL`
    ).run(invokedAt, sessionId, ...localIds)
    return null
}

export function mergeSessionMessages(
    db: Database,
    fromSessionId: string,
    toSessionId: string
): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
    if (fromSessionId === toSessionId) {
        return { moved: 0, oldMaxSeq: 0, newMaxSeq: 0 }
    }

    const oldMaxSeq = getMaxSeq(db, fromSessionId)
    const newMaxSeq = getMaxSeq(db, toSessionId)

    try {
        db.exec('BEGIN')

        if (newMaxSeq > 0 && oldMaxSeq > 0) {
            db.prepare(
                'UPDATE messages SET seq = seq + ? WHERE session_id = ?'
            ).run(oldMaxSeq, toSessionId)
        }

        const collisions = db.prepare(`
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
            INTERSECT
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
        `).all(toSessionId, fromSessionId) as Array<{ local_id: string }>

        if (collisions.length > 0) {
            const localIds = collisions.map((row) => row.local_id)
            const placeholders = localIds.map(() => '?').join(', ')
            // Force-invoke the older copy: clearing local_id severs its ack path
            // (markMessagesInvoked matches by local_id), so leaving invoked_at
            // NULL would strand the row in the queued floating bar forever.
            // Use COALESCE so an already-invoked row keeps its server timestamp.
            db.prepare(
                `UPDATE messages
                 SET local_id = NULL,
                     invoked_at = COALESCE(invoked_at, created_at)
                 WHERE session_id = ? AND local_id IN (${placeholders})`
            ).run(fromSessionId, ...localIds)
        }

        const result = db.prepare(
            'UPDATE messages SET session_id = ? WHERE session_id = ?'
        ).run(toSessionId, fromSessionId)

        db.exec('COMMIT')
        return { moved: result.changes, oldMaxSeq, newMaxSeq }
    } catch (error) {
        db.exec('ROLLBACK')
        throw error
    }
}
