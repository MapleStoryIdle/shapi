import type { Database } from 'bun:sqlite'
import {
    DecisionRequestSchema,
    DecisionSubmissionSchema,
    type DecisionRequest,
    type DecisionSubmission,
    validateDecisionSubmission,
} from '@hapi/protocol'

/** Durable, workspace-scoped storage for structured agent questions. */
export const DECISION_REQUEST_SCHEMA = `
    CREATE TABLE IF NOT EXISTS decision_requests (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        call_id TEXT,
        version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','submitted','canceled','expired','failed')),
        client_request_id TEXT,
        answer_json TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        resolved_at INTEGER,
        resolved_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_decision_requests_scope
        ON decision_requests(namespace, workspace_id, session_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_decision_requests_status
        ON decision_requests(namespace, workspace_id, session_id, status, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_requests_client_request
        ON decision_requests(id, client_request_id)
        WHERE client_request_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_decision_requests_call
        ON decision_requests(namespace, workspace_id, session_id, call_id)
        WHERE call_id IS NOT NULL;
`

type DecisionRow = {
    id: string
    namespace: string
    workspace_id: string
    session_id: string
    call_id: string | null
    version: number
    payload_json: string
    status: DecisionRequest['status']
    client_request_id: string | null
    answer_json: string | null
    created_at: number
    expires_at: number | null
    resolved_at: number | null
    resolved_by: string | null
}

export type DecisionMutationResult =
    | { kind: 'accepted'; decision: DecisionRequest; acceptedAt: number }
    | { kind: 'already_resolved'; decision: DecisionRequest; acceptedAt: number }
    | { kind: 'not_found' }
    | { kind: 'stale'; decision: DecisionRequest }
    | { kind: 'expired'; decision: DecisionRequest }
    | { kind: 'conflict'; decision: DecisionRequest }

function parseDecision(row: DecisionRow): DecisionRequest {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>
    if (payload.resolvedAnswers === undefined && row.answer_json) {
        const parsed = DecisionSubmissionSchema.safeParse(JSON.parse(row.answer_json))
        if (parsed.success && parsed.data.action === 'submit') {
            payload.resolvedAnswers = parsed.data.answers
        }
    }
    return DecisionRequestSchema.parse(payload)
}

function withStatus(decision: DecisionRequest, status: DecisionRequest['status'], resolvedAt: number | null): DecisionRequest {
    return DecisionRequestSchema.parse({ ...decision, status, resolvedAt })
}

export class DecisionRequestStore {
    constructor(private readonly db: Database) {}

    create(namespace: string, workspaceId: string, input: DecisionRequest): DecisionRequest {
        const decision = DecisionRequestSchema.parse(input)
        if (!this.db.query('SELECT 1 FROM sessions WHERE id=? AND namespace=?').get(decision.sessionId, namespace)) {
            throw new Error('Decision session is not in the requested workspace')
        }
        if (!this.db.query('SELECT 1 FROM workspaces WHERE id=? AND data_namespace=?').get(workspaceId, namespace)) {
            throw new Error('Decision workspace is not in the requested namespace')
        }
        this.db.query(`
            INSERT INTO decision_requests
            (id, namespace, workspace_id, session_id, call_id, version, payload_json, status,
             created_at, expires_at, resolved_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            decision.id,
            namespace,
            workspaceId,
            decision.sessionId,
            decision.callId,
            decision.version,
            JSON.stringify(decision),
            decision.status,
            decision.createdAt,
            decision.expiresAt,
            decision.resolvedAt,
        )
        return decision
    }

    get(namespace: string, workspaceId: string, sessionId: string, id: string, now = Date.now()): DecisionRequest | null {
        const row = this.db.query<DecisionRow, [string, string, string, string]>(`
            SELECT * FROM decision_requests
            WHERE namespace=? AND workspace_id=? AND session_id=? AND id=?
        `).get(namespace, workspaceId, sessionId, id)
        if (!row) return null
        const decision = parseDecision(row)
        if (decision.status === 'pending' && decision.expiresAt !== null && decision.expiresAt <= now) {
            return this.expire(row, decision, now)
        }
        return decision
    }

    findByCallId(namespace: string, workspaceId: string, sessionId: string, callId: string, now = Date.now()): DecisionRequest | null {
        const row = this.db.query<DecisionRow, [string, string, string, string]>(`
            SELECT * FROM decision_requests
            WHERE namespace=? AND workspace_id=? AND session_id=? AND call_id=?
            ORDER BY created_at DESC LIMIT 1
        `).get(namespace, workspaceId, sessionId, callId)
        if (!row) return null
        const decision = parseDecision(row)
        if (decision.status === 'pending' && decision.expiresAt !== null && decision.expiresAt <= now) {
            return this.expire(row, decision, now)
        }
        return decision
    }

    list(namespace: string, workspaceId: string, sessionId: string, status?: DecisionRequest['status'], now = Date.now()): DecisionRequest[] {
        const rows = this.db.query<DecisionRow, [string, string, string, DecisionRequest['status'] | null, DecisionRequest['status'] | null, DecisionRequest['status'] | null, number]>(`
            SELECT * FROM decision_requests
            WHERE namespace=? AND workspace_id=? AND session_id=?
              AND (? IS NULL OR status=? OR (?='expired' AND status='pending' AND expires_at IS NOT NULL AND expires_at<=?))
            ORDER BY created_at ASC, id ASC
        `).all(namespace, workspaceId, sessionId, status ?? null, status ?? null, status ?? null, now)
        const decisions: DecisionRequest[] = []
        for (const row of rows) {
            const decision = parseDecision(row)
            if (decision.status === 'pending' && decision.expiresAt !== null && decision.expiresAt <= now) {
                const expired = this.expire(row, decision, now)
                if (!status || status === expired.status) decisions.push(expired)
                continue
            }
            decisions.push(decision)
        }
        return decisions.filter(decision => !status || decision.status === status)
    }

    submit(
        namespace: string,
        workspaceId: string,
        sessionId: string,
        input: unknown,
        resolvedBy: string,
        now = Date.now(),
    ): DecisionMutationResult {
        const submission = DecisionSubmissionSchema.parse(input)
        const row = this.db.query<DecisionRow, [string, string, string, string]>(`
            SELECT * FROM decision_requests
            WHERE namespace=? AND workspace_id=? AND session_id=? AND id=?
        `).get(namespace, workspaceId, sessionId, submission.requestId)
        if (!row) return { kind: 'not_found' }

        let decision = parseDecision(row)
        if (decision.status === 'pending' && decision.expiresAt !== null && decision.expiresAt <= now) {
            decision = this.expire(row, decision, now)
        }
        if (submission.version !== decision.version) return { kind: 'stale', decision }
        if (decision.status !== 'pending') {
            if (row.client_request_id === submission.clientRequestId) {
                return { kind: 'already_resolved', decision, acceptedAt: decision.resolvedAt ?? now }
            }
            return decision.status === 'expired' ? { kind: 'expired', decision } : { kind: 'conflict', decision }
        }

        // This is intentionally repeated on the server after the route parser.
        // The request may have changed or expired between the two reads.
        const validated = validateDecisionSubmission(decision, submission)
        const nextStatus = validated.action === 'cancel' ? 'canceled' : 'submitted'
        const resolvedAt = now
        const next = withStatus({
            ...decision,
            resolvedAnswers: validated.action === 'submit' ? validated.answers : null
        }, nextStatus, resolvedAt)
        const result = this.db.query(`
            UPDATE decision_requests SET payload_json=?, status=?, client_request_id=?, answer_json=?,
                resolved_at=?, resolved_by=?
            WHERE id=? AND namespace=? AND workspace_id=? AND session_id=? AND status='pending' AND version=?
        `).run(
            JSON.stringify(next),
            nextStatus,
            validated.clientRequestId,
            JSON.stringify(validated),
            resolvedAt,
            resolvedBy,
            decision.id,
            namespace,
            workspaceId,
            sessionId,
            decision.version,
        )
        if (result.changes === 0) {
            const current = this.get(namespace, workspaceId, sessionId, decision.id, now)
            if (!current) return { kind: 'not_found' }
            if (current.status === 'expired') return { kind: 'expired', decision: current }
            if (current.status !== 'pending') return { kind: 'already_resolved', decision: current, acceptedAt: current.resolvedAt ?? now }
            return { kind: 'stale', decision: current }
        }
        return { kind: 'accepted', decision: next, acceptedAt: resolvedAt }
    }

    markFailed(namespace: string, workspaceId: string, sessionId: string, id: string, now = Date.now()): DecisionRequest | null {
        const row = this.db.query<DecisionRow, [string, string, string, string]>(`
            SELECT * FROM decision_requests
            WHERE namespace=? AND workspace_id=? AND session_id=? AND id=?
        `).get(namespace, workspaceId, sessionId, id)
        if (!row) return null
        const decision = parseDecision(row)
        const next = withStatus(decision, 'failed', decision.resolvedAt ?? now)
        this.db.query(`
            UPDATE decision_requests SET payload_json=?, status='failed'
            WHERE id=? AND namespace=? AND workspace_id=? AND session_id=?
        `).run(JSON.stringify(next), id, namespace, workspaceId, sessionId)
        return next
    }

    private expire(row: DecisionRow, decision: DecisionRequest, now: number): DecisionRequest {
        const next = withStatus(decision, 'expired', now)
        const result = this.db.query(`
            UPDATE decision_requests SET payload_json=?, status='expired', resolved_at=?, resolved_by=NULL
            WHERE id=? AND namespace=? AND workspace_id=? AND session_id=? AND status='pending'
        `).run(JSON.stringify(next), now, row.id, row.namespace, row.workspace_id, row.session_id)
        if (result.changes === 0) {
            const current = this.db.query<DecisionRow, [string, string, string, string]>(`
                SELECT * FROM decision_requests
                WHERE id=? AND namespace=? AND workspace_id=? AND session_id=?
            `).get(row.id, row.namespace, row.workspace_id, row.session_id)
            if (current) return parseDecision(current)
        }
        return next
    }
}

