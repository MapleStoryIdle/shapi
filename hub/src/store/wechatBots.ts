import type { Database } from 'bun:sqlite'
import type { WechatCredentials } from '../wechat/ilink'
import { MonitorTokenCipher } from './monitorTokenCipher'

export const WECHAT_BOTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS wechat_bots (
    namespace TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    cursor TEXT NOT NULL DEFAULT '',
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    bound_at INTEGER
);
`

type BotRow = { botId: string; ownerId: string; origin: string; ciphertext: string; cursor: string; sessionId: string | null; boundAt: number | null }

export class WechatBotStore {
    private readonly cipher: MonitorTokenCipher
    constructor(private readonly db: Database, dbPath: string) {
        this.cipher = new MonitorTokenCipher(dbPath, 'wechat-key')
    }

    namespaces(): { namespace: string }[] {
        return this.db.query<{ namespace: string }, []>('SELECT namespace FROM wechat_bots').all()
    }

    credentials(namespace: string): (WechatCredentials & { cursor: string }) | null {
        const row = this.db.query<BotRow, [string]>(`
            SELECT bot_id AS botId, owner_id AS ownerId, origin, ciphertext, cursor, session_id AS sessionId, bound_at AS boundAt
            FROM wechat_bots WHERE namespace = ?
        `).get(namespace)
        if (!row) return null
        return { botId: row.botId, ownerId: row.ownerId, origin: row.origin, cursor: row.cursor,
            token: this.cipher.decrypt(row.ciphertext, JSON.stringify([namespace, row.botId])) }
    }

    get(namespace: string): { botId: string; sessionId: string | null; boundAt: number | null } | null {
        return this.db.query<{ botId: string; sessionId: string | null; boundAt: number | null }, [string]>(
            'SELECT bot_id AS botId, session_id AS sessionId, bound_at AS boundAt FROM wechat_bots WHERE namespace = ?'
        ).get(namespace)
    }

    connect(namespace: string, value: WechatCredentials): 'connected' | 'conflict' | 'limit' {
        return this.db.transaction(() => {
            if (this.get(namespace) || this.db.query('SELECT 1 FROM wechat_bots WHERE bot_id = ?').get(value.botId)) return 'conflict'
            const count = this.db.query<{ count: number }, []>('SELECT count(*) AS count FROM wechat_bots').get()?.count ?? 0
            if (count >= 32) return 'limit'
            const encrypted = this.cipher.encrypt(value.token, JSON.stringify([namespace, value.botId]), count === 0)
            this.db.query('INSERT INTO wechat_bots (namespace, bot_id, owner_id, origin, ciphertext) VALUES (?, ?, ?, ?, ?)')
                .run(namespace, value.botId, value.ownerId, value.origin, encrypted)
            return 'connected'
        })()
    }

    saveCursor(namespace: string, botId: string, cursor: string): void {
        this.db.query('UPDATE wechat_bots SET cursor = ? WHERE namespace = ? AND bot_id = ?').run(cursor, namespace, botId)
    }

    bind(namespace: string, botId: string, sessionId: string): boolean {
        return this.db.query(`UPDATE wechat_bots SET session_id = ?, bound_at = ? WHERE namespace = ? AND bot_id = ? AND session_id IS NULL
            AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)`)
            .run(sessionId, Date.now(), namespace, botId, sessionId, namespace).changes === 1
    }

    moveToMergedSession(namespace: string, oldSessionId: string, newSessionId: string): void {
        // Keep the original pairing time, cursor and encrypted credentials.
        this.db.query(`UPDATE wechat_bots SET session_id = ?
            WHERE namespace = ? AND session_id = ?
              AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)
              AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND namespace = ?)`)
            .run(newSessionId, namespace, oldSessionId, oldSessionId, namespace, newSessionId, namespace)
    }

    unbind(namespace: string, sessionId: string): void {
        this.db.query('UPDATE wechat_bots SET session_id = NULL, bound_at = NULL WHERE namespace = ? AND session_id = ?').run(namespace, sessionId)
    }

    hasSubmitted(namespace: string, sessionId: string, localId: string): boolean {
        return this.db.query(`SELECT 1 FROM sessions s JOIN messages m ON m.session_id = s.id
            WHERE s.namespace = ? AND s.id = ? AND m.local_id = ?`).get(namespace, sessionId, localId) !== null
    }

    disconnect(namespace: string): void {
        this.db.query('DELETE FROM wechat_bots WHERE namespace = ?').run(namespace)
    }
}
