import type { Database } from 'bun:sqlite'
import type { BotDeliveryReceipt } from '@hapi/protocol/schemas'

import type { StoredMessage, StoredSession, VersionedUpdateResult } from './types'
import {
    deleteSession,
    getOrCreateSession,
    getSession,
    getSessionByNamespace,
    getSessions,
    getSessionsByNamespace,
    recordSessionTodoBackfillMiss,
    setSessionEffort,
    setSessionModel,
    setSessionModelReasoningEffort,
    setSessionServiceTier,
    setSessionTeamState,
    setSessionTodos,
    touchSessionUpdatedAt,
    updateSessionAgentState,
    updateSessionMetadata
} from './sessions'

export const SESSION_REMOVAL_INDEXES = `
    -- SQLite cascades look up each child by session_id alone.
    CREATE INDEX IF NOT EXISTS idx_pipeline_pushes_session_fk ON pipeline_pushes(session_id);
    CREATE INDEX IF NOT EXISTS idx_dingtalk_bindings_session_fk ON dingtalk_bindings(session_id);
    CREATE INDEX IF NOT EXISTS idx_wechat_bots_session_fk ON wechat_bots(session_id) WHERE session_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_cleanup_kanban_source ON kanban_tasks(namespace, source_session_id);
    CREATE INDEX IF NOT EXISTS idx_cleanup_work_target ON work_tasks(namespace, session_id)
        WHERE state NOT IN ('completed', 'failed', 'blocked', 'cancelled');
    CREATE INDEX IF NOT EXISTS idx_cleanup_work_source ON work_tasks(namespace, source_session_id)
        WHERE state NOT IN ('completed', 'failed', 'blocked', 'cancelled');
    CREATE INDEX IF NOT EXISTS idx_cleanup_managed_pin ON session_pins(namespace, session_id)
        WHERE source_type = 'managed' AND pinned = 1;
    CREATE INDEX IF NOT EXISTS idx_cleanup_monitor_target ON monitors(namespace, json_extract(config, '$.targetSession.sessionId'))
        WHERE json_valid(config);
`

export class SessionStore {
    private readonly db: Database

    constructor(db: Database) {
        this.db = db
    }

    getOrCreateSession(
        tag: string,
        metadata: unknown,
        agentState: unknown,
        namespace: string,
        model?: string,
        effort?: string,
        modelReasoningEffort?: string
    ): StoredSession {
        return getOrCreateSession(this.db, tag, metadata, agentState, namespace, model, effort, modelReasoningEffort)
    }

    updateSessionMetadata(
        id: string,
        metadata: unknown,
        expectedVersion: number,
        namespace: string,
        options?: { touchUpdatedAt?: boolean }
    ): VersionedUpdateResult<unknown | null> {
        return updateSessionMetadata(this.db, id, metadata, expectedVersion, namespace, options)
    }

    updateSessionAgentState(
        id: string,
        agentState: unknown,
        expectedVersion: number,
        namespace: string
    ): VersionedUpdateResult<unknown | null> {
        return updateSessionAgentState(this.db, id, agentState, expectedVersion, namespace)
    }

    setSessionTodos(id: string, todos: unknown, todosUpdatedAt: number, namespace: string): boolean {
        return setSessionTodos(this.db, id, todos, todosUpdatedAt, namespace)
    }

    recordSessionTodoBackfillMiss(id: string, namespace: string, cursor: Pick<StoredMessage, 'id' | 'seq'> | null): void {
        recordSessionTodoBackfillMiss(this.db, id, namespace, cursor)
    }

    setSessionTeamState(id: string, teamState: unknown, updatedAt: number, namespace: string): boolean {
        return setSessionTeamState(this.db, id, teamState, updatedAt, namespace)
    }

    setSessionModel(id: string, model: string | null, namespace: string, options?: { touchUpdatedAt?: boolean }): boolean {
        return setSessionModel(this.db, id, model, namespace, options)
    }

    setSessionModelReasoningEffort(
        id: string,
        modelReasoningEffort: string | null,
        namespace: string,
        options?: { touchUpdatedAt?: boolean }
    ): boolean {
        return setSessionModelReasoningEffort(this.db, id, modelReasoningEffort, namespace, options)
    }

    setSessionEffort(id: string, effort: string | null, namespace: string, options?: { touchUpdatedAt?: boolean }): boolean {
        return setSessionEffort(this.db, id, effort, namespace, options)
    }

    setSessionServiceTier(id: string, serviceTier: string | null, namespace: string, options?: { touchUpdatedAt?: boolean }): boolean {
        return setSessionServiceTier(this.db, id, serviceTier, namespace, options)
    }


    touchSessionUpdatedAt(id: string, updatedAt: number, namespace: string): boolean {
        return touchSessionUpdatedAt(this.db, id, updatedAt, namespace)
    }

    getSession(id: string): StoredSession | null {
        return getSession(this.db, id)
    }

    getSessionByNamespace(id: string, namespace: string): StoredSession | null {
        return getSessionByNamespace(this.db, id, namespace)
    }

    getSessions(): StoredSession[] {
        return getSessions(this.db)
    }

    getSessionsByNamespace(namespace: string): StoredSession[] {
        return getSessionsByNamespace(this.db, namespace)
    }

    getPushChannelsBySession(namespace: string): Map<string, BotDeliveryReceipt['channel'][]> {
        type Channel = BotDeliveryReceipt['channel']
        const rows = this.db.query<{ sessionId: string; channel: Channel }, [string, string]>(`
            SELECT session_id AS sessionId, 'dingtalk' AS channel FROM dingtalk_bindings
            WHERE namespace = ? AND enabled = 1 AND bot_id <> ''
            UNION ALL
            SELECT session_id AS sessionId, 'wechat' AS channel FROM wechat_bots
            WHERE namespace = ? AND session_id IS NOT NULL
        `).all(namespace, namespace)
        const channels = new Map<string, Channel[]>()
        for (const { sessionId, channel } of rows) {
            const existing = channels.get(sessionId)
            if (existing) existing.push(channel)
            else channels.set(sessionId, [channel])
        }
        return channels
    }

    // Re-read persisted activity and references immediately before deletion.
    // Binding, pin and queue changes need not advance sessions.updated_at.
    historyCleanupRevision(namespace: string, id: string, cutoff: number): string | null {
        const row = this.db.query(`
            SELECT printf('%d:%d:%d:%d', s.updated_at, s.seq, s.metadata_version, s.agent_state_version) AS revision
            FROM sessions s
            WHERE s.namespace = $namespace AND s.id = $id AND s.active = 0
              AND s.created_at < $cutoff AND s.updated_at < $cutoff AND COALESCE(s.active_at, 0) < $cutoff
              AND NOT EXISTS (SELECT 1 FROM messages m INDEXED BY idx_messages_session_position WHERE m.session_id = s.id
                  AND COALESCE(m.invoked_at, m.created_at) >= $cutoff)
              AND NOT EXISTS (SELECT 1 FROM messages m INDEXED BY idx_messages_pending_local
                  WHERE m.session_id = s.id AND m.local_id IS NOT NULL AND m.invoked_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM messages m INDEXED BY idx_cleanup_schedule_without_local_id
                  WHERE m.session_id = s.id AND m.scheduled_at IS NOT NULL AND m.invoked_at IS NULL AND m.local_id IS NULL)
              AND NOT EXISTS (SELECT 1 FROM dingtalk_bindings WHERE session_id = s.id AND namespace = s.namespace)
              AND NOT EXISTS (SELECT 1 FROM wechat_bots WHERE session_id = s.id AND namespace = s.namespace)
              AND NOT EXISTS (SELECT 1 FROM pipeline_pushes WHERE session_id = s.id AND namespace = s.namespace)
              AND NOT EXISTS (SELECT 1 FROM boss_tasks WHERE namespace = s.namespace AND session_id = s.id)
              AND NOT EXISTS (SELECT 1 FROM kanban_tasks WHERE source_session_id = s.id AND namespace = s.namespace)
              AND NOT EXISTS (SELECT 1 FROM work_tasks WHERE namespace = s.namespace AND session_id = s.id
                  AND state NOT IN ('completed', 'failed', 'blocked', 'cancelled'))
              AND NOT EXISTS (SELECT 1 FROM work_tasks WHERE namespace = s.namespace AND source_session_id = s.id
                  AND state NOT IN ('completed', 'failed', 'blocked', 'cancelled'))
              AND NOT EXISTS (SELECT 1 FROM session_pins p WHERE p.namespace = s.namespace AND p.pinned = 1
                  AND p.source_type = 'managed' AND p.session_id = s.id)
              AND NOT EXISTS (SELECT 1 FROM session_pins p WHERE p.namespace = s.namespace AND p.pinned = 1
                  AND p.source_type = 'native-codex' AND p.machine_id = json_extract(s.metadata, '$.machineId')
                  AND p.session_id = json_extract(s.metadata, '$.codexSessionId'))
              AND NOT EXISTS (SELECT 1 FROM monitors m WHERE m.namespace = s.namespace AND json_valid(m.config) AND
                  json_extract(m.config, '$.targetSession.sessionId') IN (s.id, json_extract(s.metadata, '$.codexSessionId')))
        `).get({ namespace, id, cutoff }) as { revision: string } | null
        return row?.revision ?? null
    }

    deleteSession(id: string, namespace: string): boolean {
        return deleteSession(this.db, id, namespace)
    }
}
