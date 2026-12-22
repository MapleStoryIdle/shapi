import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import type { WorkHandoffInput } from '@hapi/protocol/schemas'

// A receipt, not another copy of the transcript. A crash after claiming a
// request must never cause a second session or prompt on a browser retry.
export const WORK_HANDOFF_SCHEMA = `
    CREATE TABLE IF NOT EXISTS work_handoffs (
        namespace TEXT NOT NULL,
        request_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        session_id TEXT,
        relay TEXT,
        delivered INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, request_id)
    );
`

function digestOf(input: WorkHandoffInput): string {
    const value = JSON.stringify([input.text, input.nextInstruction, input.destination])
    return createHash('sha256').update(value).digest('hex')
}

export class WorkHandoffStore {
    constructor(private readonly db: Database) {
        if (!db.query<{ name: string }, []>('PRAGMA table_info(work_handoffs)').all().some(c => c.name === 'relay')) {
            db.exec('ALTER TABLE work_handoffs ADD COLUMN relay TEXT')
        }
    }

    hasMessage(sessionId: string, localId: string) {
        return !!this.db.query('SELECT 1 FROM messages WHERE session_id=? AND local_id=?').get(sessionId, localId)
    }

    // Bind to one persisted message, never just a client-supplied localId. Store
    // the destination, not a second copy of the source summary or instructions.
    bindRelay(namespace: string, input: WorkHandoffInput, text: string): boolean {
        const dest = input.destination
        if (!dest) return false
        const relay = JSON.stringify({ machine: dest.machineId, path: dest.path, flavor: dest.flavor,
            summaryOnly: !input.nextInstruction })
        return this.db.query(`UPDATE work_handoffs AS h SET relay=json_set(?, '$.message', m.id)
            FROM messages AS m
            WHERE h.namespace=? AND h.request_id=? AND h.session_id=? AND h.relay IS NULL
              AND m.session_id=h.session_id AND m.local_id='work-relay:' || h.request_id
              AND m.scheduled_at IS NULL AND json_extract(m.content, '$.role')='user'
              AND json_extract(m.content, '$.content.type')='text' AND json_extract(m.content, '$.content.text')=?`)
            .run(relay, namespace, input.requestId, dest.id, text).changes === 1
    }

    // A single pending-index scan; don't load every candidate's message bodies.
    queuedSessions(namespace: string): Set<string> {
        const rows = this.db.query<{ session_id: string }, [string, number]>(
            `SELECT DISTINCT m.session_id FROM messages m INDEXED BY idx_messages_pending_local
             JOIN sessions s ON s.id = m.session_id
             WHERE s.namespace = ? AND m.invoked_at IS NULL AND m.local_id IS NOT NULL
               AND (m.scheduled_at IS NULL OR m.scheduled_at <= ?)`
        ).all(namespace, Date.now())
        return new Set(rows.map(row => row.session_id))
    }

    // Retries can arrive after the recipient has switched between busy and idle.
    // Check both delivery IDs before choosing a route; never replay an uncertain steer.
    coordinationReceipt(namespace: string, sessionId: string, localId: string, steerId: string) {
        return this.db.query<{ text: string; status: string | null }, [string, string, string, string]>(`
            SELECT json_extract(m.content, '$.content.text') AS text,
                   json_extract(m.content, '$.meta.managedCodexFollowUp.status') AS status
            FROM messages m JOIN sessions s ON s.id = m.session_id
            WHERE s.namespace = ? AND m.session_id = ? AND m.local_id IN (?, ?) LIMIT 1
        `).get(namespace, sessionId, localId, steerId)
    }

    hasReadyMessage(sessionId: string): boolean {
        return this.db.query(`
            SELECT 1 FROM messages INDEXED BY idx_messages_pending_local
            WHERE session_id = ? AND invoked_at IS NULL AND local_id IS NOT NULL
              AND (scheduled_at IS NULL OR scheduled_at <= ?) LIMIT 1
        `).get(sessionId, Date.now()) !== null
    }

    links(namespace: string, id: string) {
        return this.db.query<{ source: string; destination: string }, [string, string, string]>(
            `SELECT source_id AS source, session_id AS destination FROM work_handoffs h
            WHERE namespace=? AND (source_id=? OR session_id=?) AND (delivered=1 OR EXISTS (
                SELECT 1 FROM messages m WHERE m.session_id=h.session_id
                    AND m.local_id='work-relay:' || h.request_id AND m.invoked_at IS NOT NULL
                    AND m.id=json_extract(h.relay, '$.message')
            ))
            GROUP BY source_id, session_id ORDER BY MAX(created_at) DESC LIMIT 12`
        ).all(namespace, id, id)
    }

    find(namespace: string, input: WorkHandoffInput): 'conflict' | { sessionId: string | null; delivered: boolean; queued?: boolean } | null {
        const existing = this.db.query<{ session_id: string | null; delivered: number; source_id: string; digest: string }, [string, string]>(
            'SELECT session_id, delivered, source_id, digest FROM work_handoffs WHERE namespace=? AND request_id=?'
        ).get(namespace, input.requestId)
        if (!existing) return null
        if (existing.source_id !== input.sourceSessionId
            || existing.digest !== digestOf(input)) return 'conflict'
        const message = input.destination && existing.session_id ? this.db.query<{ invoked_at: number | null }, [string, string]>(
            `SELECT m.invoked_at FROM work_handoffs h JOIN messages m ON m.id=json_extract(h.relay,'$.message')
             WHERE h.namespace=? AND h.request_id=? AND m.session_id=h.session_id AND m.local_id='work-relay:' || h.request_id`
        ).get(namespace, input.requestId) : null
        return { sessionId: existing.session_id, delivered: Boolean(existing.delivered) || message?.invoked_at != null,
            ...(message?.invoked_at === null ? { queued: true } : {}) }
    }

    claim(namespace: string, input: WorkHandoffInput): boolean {
        const digest = digestOf(input)
        const { requestId, sourceSessionId } = input
        const result = this.db.query(`INSERT INTO work_handoffs(namespace, request_id, source_id, digest, created_at)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(namespace, requestId, sourceSessionId, digest, Date.now())
        return result.changes === 1
    }

    record(namespace: string, requestId: string, sessionId: string, delivered: boolean): void {
        this.db.query('UPDATE work_handoffs SET session_id=?, delivered=? WHERE namespace=? AND request_id=?')
            .run(sessionId, Number(delivered), namespace, requestId)
    }
}
