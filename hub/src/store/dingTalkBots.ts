import type { Database } from 'bun:sqlite'
import type { DingTalkBotInput, DingTalkBotUpdate } from '@hapi/protocol/schemas'
import { MonitorTokenCipher } from './monitorTokenCipher'

export const DINGTALK_BOTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS dingtalk_bots (
    client_id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    name TEXT NOT NULL,
    ciphertext TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dingtalk_bots_namespace ON dingtalk_bots(namespace);
`

type Row = { id: string; namespace: string; name: string; ciphertext: string }
export type DingTalkBotCredentials = Omit<Row, 'ciphertext'> & { clientSecret: string }

export class DingTalkBotStore {
    private readonly cipher: MonitorTokenCipher
    constructor(private readonly db: Database, dbPath: string) {
        this.cipher = new MonitorTokenCipher(dbPath, 'dingtalk-key')
    }

    list(namespace: string): { id: string; name: string }[] {
        return this.db.query<{ id: string; name: string }, [string]>(
            'SELECT client_id AS id, name FROM dingtalk_bots WHERE namespace = ? ORDER BY name, client_id'
        ).all(namespace)
    }

    registeredTargets(): { id: string; namespace: string }[] {
        return this.db.query<{ id: string; namespace: string }, []>('SELECT client_id AS id, namespace FROM dingtalk_bots').all()
    }

    credentials(namespace: string, id: string): DingTalkBotCredentials | null {
        const row = this.db.query<Row, [string, string]>(`
            SELECT client_id AS id, namespace, name, ciphertext FROM dingtalk_bots WHERE namespace = ? AND client_id = ?
        `).get(namespace, id)
        if (!row) return null
        return { id, namespace, name: row.name, clientSecret: this.cipher.decrypt(row.ciphertext, JSON.stringify([namespace, id])) }
    }

    create(namespace: string, input: DingTalkBotInput): 'ok' | 'conflict' | 'limit' {
        return this.db.transaction(() => {
            const targets = this.registeredTargets()
            if (targets.some(bot => bot.id === input.clientId)) return 'conflict'
            if (targets.length >= 100 || targets.filter(bot => bot.namespace === namespace).length >= 10) return 'limit'
            const encrypted = this.cipher.encrypt(input.clientSecret, JSON.stringify([namespace, input.clientId]), targets.length === 0)
            this.db.query('INSERT INTO dingtalk_bots (client_id, namespace, name, ciphertext) VALUES (?, ?, ?, ?)')
                .run(input.clientId, namespace, input.name, encrypted)
            return 'ok'
        })()
    }

    update(namespace: string, id: string, input: DingTalkBotUpdate): boolean {
        if (input.clientSecret === undefined) {
            return this.db.query('UPDATE dingtalk_bots SET name = ? WHERE namespace = ? AND client_id = ?')
                .run(input.name, namespace, id).changes > 0
        }
        if (!this.list(namespace).some(bot => bot.id === id)) return false
        const encrypted = this.cipher.encrypt(input.clientSecret, JSON.stringify([namespace, id]), false)
        return this.db.query('UPDATE dingtalk_bots SET name = ?, ciphertext = ? WHERE namespace = ? AND client_id = ?')
            .run(input.name, encrypted, namespace, id).changes > 0
    }

    remove(namespace: string, id: string): boolean {
        return this.db.transaction(() => {
            const deleted = this.db.query('DELETE FROM dingtalk_bots WHERE namespace = ? AND client_id = ?').run(namespace, id).changes
            if (!deleted) return false
            this.db.query('UPDATE dingtalk_bindings SET enabled = 0 WHERE namespace = ? AND bot_id = ?').run(namespace, id)
            return true
        })()
    }
}
