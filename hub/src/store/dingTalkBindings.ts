import type { Database } from 'bun:sqlite'
import { hasSubmittedMessage } from './messages'
import { randomUUID } from 'node:crypto'
import { MetadataSchema, type DingTalkBindingMode, type DingTalkLinkedSession } from '@hapi/protocol/schemas'
import { safeJsonParse } from './json'

export const DINGTALK_BINDINGS_SCHEMA = `
CREATE TABLE IF NOT EXISTS dingtalk_bindings (
    namespace TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    bot_id TEXT,
    target_name TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL CHECK (mode IN ('group', 'direct')),
    target_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (namespace, session_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dingtalk_active_target
    ON dingtalk_bindings(namespace, bot_id, mode, target_id) WHERE enabled = 1;
`

export function migrateDingTalkBindings(db: Database): void {
    const columns = db.query<{ name: string }, []>('PRAGMA table_info(dingtalk_bindings)').all()
    if (columns.length === 0 || columns.some(column => column.name === 'bot_id')) {
        if (columns.length && !columns.some(column => column.name === 'target_name')) {
            db.exec("ALTER TABLE dingtalk_bindings ADD COLUMN target_name TEXT NOT NULL DEFAULT ''")
        }
        db.exec(DINGTALK_BINDINGS_SCHEMA)
        return
    }
    if (columns.some(column => column.name === 'mode')) {
        db.transaction(() => {
            db.exec(`
                ALTER TABLE dingtalk_bindings ADD COLUMN bot_id TEXT;
                ALTER TABLE dingtalk_bindings ADD COLUMN target_name TEXT NOT NULL DEFAULT '';
                DROP INDEX IF EXISTS idx_dingtalk_active_target;
                UPDATE dingtalk_bindings
                SET bot_id = json_extract(target_id, '$[0]'), target_id = json_extract(target_id, '$[1]')
                WHERE mode = 'direct' AND CASE WHEN json_valid(target_id)
                    THEN json_type(target_id, '$[0]') = 'text' AND json_type(target_id, '$[1]') = 'text'
                    ELSE 0 END;
            `)
            db.exec(DINGTALK_BINDINGS_SCHEMA)
        })()
        return
    }
    db.transaction(() => {
        db.exec('ALTER TABLE dingtalk_bindings RENAME TO dingtalk_bindings_v35')
        db.exec(DINGTALK_BINDINGS_SCHEMA)
        db.exec(`
            INSERT INTO dingtalk_bindings(namespace, session_id, mode, target_id, binding_id)
            SELECT namespace, session_id, 'group', group_id, binding_id FROM dingtalk_bindings_v35;
            DROP TABLE dingtalk_bindings_v35;
        `)
    })()
}

type Binding = { bindingId: string; mode: DingTalkBindingMode; targetId: string; enabled: number; botId: string | null; name: string }
type BindResult = 'bound' | 'not_found' | 'audience_locked' | 'target_in_use'
const sessionLabelSchema = MetadataSchema.pick({ name: true, summary: true, path: true, lifecycleState: true }).partial()

export class DingTalkBindingStore {
    constructor(private readonly db: Database) {}

    listActive(namespace: string): DingTalkLinkedSession[] {
        type Row = Omit<DingTalkLinkedSession, 'sessionName' | 'archived'> & { metadata: string | null }
        const rows = this.db.query<Row, [string]>(`
            SELECT b.binding_id AS bindingId, b.session_id AS sessionId, b.bot_id AS botId,
                b.mode, b.target_name AS name, s.metadata
            FROM dingtalk_bindings b
            JOIN sessions s ON s.id = b.session_id AND s.namespace = b.namespace
            WHERE b.namespace = ? AND b.enabled = 1
            ORDER BY s.updated_at DESC, b.session_id
        `).all(namespace)
        return rows.map(({ metadata, ...row }) => {
            const parsed = sessionLabelSchema.safeParse(safeJsonParse(metadata))
            const session = parsed.data
            const sessionName = session?.name?.trim() || session?.summary?.text?.trim()
                || session?.path?.split('/').filter(Boolean).at(-1) || row.sessionId.slice(0, 8)
            return { ...row, sessionName: sessionName.slice(0, 200), archived: session?.lifecycleState === 'archived' }
        })
    }

    forSession(namespace: string, sessionId: string): Binding | null {
        return this.db.query<Binding, [string, string]>(
            'SELECT binding_id AS bindingId, mode, target_id AS targetId, bot_id AS botId, target_name AS name, enabled FROM dingtalk_bindings WHERE namespace = ? AND session_id = ?'
        ).get(namespace, sessionId)
    }

    hasSubmitted(namespace: string, sessionId: string, localId: string): boolean {
        return hasSubmittedMessage(this.db, namespace, sessionId, localId)
    }

    forTarget(namespace: string, botId: string, mode: DingTalkBindingMode, targetId: string): { sessionId: string; bindingId: string; name: string } | null {
        return this.db.query<{ sessionId: string; bindingId: string; name: string }, [string, string, string, string]>(`
            SELECT session_id AS sessionId, binding_id AS bindingId, target_name AS name
            FROM dingtalk_bindings WHERE namespace = ? AND bot_id = ? AND mode = ? AND target_id = ? AND enabled = 1
        `).get(namespace, botId, mode, targetId)
    }

    bind(namespace: string, sessionId: string, botId: string, mode: DingTalkBindingMode, targetId: string, name = ''): BindResult {
        return this.db.transaction((): BindResult => {
            const session = this.db.query('SELECT 1 FROM sessions WHERE namespace = ? AND id = ?').get(namespace, sessionId)
            if (!session) return 'not_found'
            const previous = this.forSession(namespace, sessionId)
            // Unbinding stops delivery, but doesn't clear the chat history.
            // Never publish the same history to a different audience type or DM owner.
            if (previous && (previous.mode !== mode || (mode === 'direct'
                && (previous.targetId !== targetId || previous.botId !== botId)))) return 'audience_locked'
            const current = this.forTarget(namespace, botId, mode, targetId)
            if (current && current.sessionId !== sessionId) return 'target_in_use'
            if (current) {
                this.db.query('UPDATE dingtalk_bindings SET target_name = ? WHERE namespace = ? AND session_id = ?').run(name, namespace, sessionId)
                return 'bound'
            }
            this.db.query(`
                INSERT INTO dingtalk_bindings(namespace, session_id, bot_id, mode, target_id, target_name, binding_id)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(namespace, session_id) DO UPDATE SET
                    bot_id = excluded.bot_id, target_id = excluded.target_id, target_name = excluded.target_name,
                    binding_id = excluded.binding_id, enabled = 1
            `).run(namespace, sessionId, botId, mode, targetId, name, randomUUID())
            return 'bound'
        })()
    }

    unbind(namespace: string, sessionId: string): void {
        this.db.query('UPDATE dingtalk_bindings SET enabled = 0 WHERE namespace = ? AND session_id = ?').run(namespace, sessionId)
    }

    moveToMergedSession(namespace: string, oldSessionId: string, newSessionId: string): void {
        // Disabled rows still lock the audience. Never replace an existing destination row.
        this.db.query(`
            UPDATE dingtalk_bindings
            SET session_id = ?
            WHERE namespace = ? AND session_id = ?
                AND EXISTS (SELECT 1 FROM sessions WHERE namespace = ? AND id = ?)
                AND NOT EXISTS (
                    SELECT 1 FROM dingtalk_bindings WHERE namespace = ? AND session_id = ?
                )
        `).run(newSessionId, namespace, oldSessionId, namespace, newSessionId, namespace, newSessionId)
    }

    unbindById(namespace: string, bindingId: string): string | null {
        return this.db.query<{ sessionId: string }, [string, string]>(`
            UPDATE dingtalk_bindings SET enabled = 0
            WHERE namespace = ? AND binding_id = ? AND enabled = 1
            RETURNING session_id AS sessionId
        `).get(namespace, bindingId)?.sessionId ?? null
    }
}
