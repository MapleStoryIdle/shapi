import type { Database } from 'bun:sqlite'
import { GrowthTextSchema, type MemoryContext, type MemoryScope } from '@hapi/protocol/schemas'
import { digest } from './memoryIndex'

// Only the owner-authenticated message handler can arm a save. No capability
// string in chat history, no substring matching, no implicit global grants.
export function exactMemory(input: string) {
    if (input.length > 240 || /[\r\n]|〔SHAPI|[?？]/.test(input)) return
    const match = /^(?:请)?(会话|目录|项目|全局)?(?:记住|记一下|remember)[:：] *(.+)$/i.exec(input.trim())
    if (!match || /^(?:全局|跨项目|所有项目|global\b|上面|刚才|这条|这个)/i.test(match[2].trim())) return
    const text = GrowthTextSchema.safeParse(match[2]).data
    const scope: MemoryScope = match[1] === '会话' ? 'session' : match[1] === '目录' ? 'directory' : match[1] === '全局' ? 'global' : 'project'
    return text ? { text, scope } : undefined
}

const ttl = 300_000
type Receipt = { mid: string; at: number; saved: string | null }
export class MemorySaveIntents {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS memory_save_intents (
            owner TEXT NOT NULL, sid TEXT NOT NULL, mid TEXT NOT NULL, proof TEXT NOT NULL,
            at INTEGER NOT NULL, saved TEXT, bucket TEXT, PRIMARY KEY(owner,sid,proof)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS save_intent_expiry ON memory_save_intents(at)`)
        if (!db.query("SELECT 1 FROM pragma_table_info('memory_save_intents') WHERE name='bucket'").get()) {
            db.exec('ALTER TABLE memory_save_intents ADD COLUMN bucket TEXT')
        }
    }

    private proof(machine: string, ctx: MemoryContext, text: string, epoch: string, scope: MemoryScope) {
        return digest(machine, ctx.path, ctx.root, ctx.repository, ctx.commonRoot, text, epoch, scope)
    }

    stage(owner: string, sid: string, mid: string, machine: string, ctx: MemoryContext, text: string, epoch: string, scope: MemoryScope,
        at: number, bucket?: string) {
        // Bind the immutable server id, not a reusable client-generated retry key.
        return !!this.db.query(`INSERT OR REPLACE INTO memory_save_intents(owner,sid,mid,proof,at,saved,bucket)
            SELECT ?,session_id,id,?,?,NULL,? FROM messages WHERE session_id=? AND local_id=?`)
            .run(owner, this.proof(machine, ctx, text, epoch, scope), at, bucket ?? null, sid, mid).changes
    }

    receipt(owner: string, sid: string, machine: string, ctx: MemoryContext, text: string, now: number, epoch: string, scope: MemoryScope) {
        const proof = this.proof(machine, ctx, text, epoch, scope)
        const row = this.db.query<Receipt, [string, string, string]>(`SELECT mid,saved,at FROM memory_save_intents
            WHERE owner=? AND sid=? AND proof=?`).get(owner, sid, proof)
        if (!row) return { reason: 'no_exact_intent' } as const
        if (row.at < now - ttl) return { reason: 'intent_expired' } as const
        // Deleted, cancelled, unconsumed or moved messages cannot authorize a save.
        if (!this.db.query('SELECT 1 FROM messages WHERE session_id=? AND id=? AND invoked_at IS NOT NULL').get(sid, row.mid)) return { reason: 'not_consumed' } as const
        return {
            saved: row.saved,
            consume: (id: string) => {
                if (this.db.query('UPDATE memory_save_intents SET saved=? WHERE owner=? AND sid=? AND proof=? AND saved IS NULL')
                    .run(id, owner, sid, proof).changes !== 1) throw Error('Memory intent changed')
            }
        }
    }

    clear(owner: string) {
        this.db.query('DELETE FROM memory_save_intents WHERE owner=?').run(owner)
    }

    // Expired proof without direct confirmation is not evidence the agent never tried.
    // Count only consumed messages, in the existing bounded sweep, without reading bodies.
    purge(now: number, unconfirmed: (owner: string, count: number, bucket: string | null, at: number) => void) {
        const expired = this.db.query<{ owner: string; sid: string; mid: string; saved: string | null; bucket: string | null; at: number }, [number]>(
            `DELETE FROM memory_save_intents WHERE (owner,sid,proof) IN
                (SELECT owner,sid,proof FROM memory_save_intents WHERE at<? ORDER BY at LIMIT 128)
                RETURNING owner,sid,mid,saved,bucket,at`).all(now - ttl).filter(row => !row.saved)
        if (!expired.length) return
        const counts = this.db.query<{ owner: string; n: number; bucket: string | null; at: number }, [string]>(`
            SELECT json_extract(x.value,'$.owner') AS owner, json_extract(x.value,'$.bucket') AS bucket,
                min(json_extract(x.value,'$.at')) AS at, count(*) AS n
            FROM json_each(?) x CROSS JOIN messages m ON m.id=json_extract(x.value,'$.mid')
                AND m.session_id=json_extract(x.value,'$.sid')
            WHERE m.invoked_at IS NOT NULL GROUP BY 1,2,(json_extract(x.value,'$.at')+28800000)/86400000`).all(JSON.stringify(expired))
        for (const { owner, n, bucket, at } of counts) unconfirmed(owner, n, bucket, at)
    }
}
