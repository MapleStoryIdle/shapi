import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import type { GrowthProject, MemoryBudget } from '@hapi/protocol/schemas'
import { learningDay } from './predictionLearning'
import { digest } from './memoryIndex'
import { estimateTokens, fingerprints, selectNotes, type Candidate, type Recent } from './injectionPolicy'

export const nativeChannel = (namespace: string, machine: string, session: string) => 'n:' + digest(namespace, machine, session)
export const deliveryHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex')
type Entry = { owner: string; epoch: string; tokens: number; refs: string; manual: number; notes: number;
    duplicate: number; blocked: number; avoided: number; proof: string }
type Counts = Partial<Pick<Entry, 'tokens' | 'manual' | 'notes' | 'duplicate' | 'blocked' | 'avoided'>>
type Ticket = { id: string; revision: number; project: GrowthProject; sessionId: string }
type Reservation = {
    owner: string; channel: string; epoch: string; localId: string; input: string
    manual?: { note: Candidate; span: string; ticket: string }
    candidates: Candidate[]; budget: MemoryBudget
}
const version = 1
const day = 86400000
const empty = { tokens: 0, refs: [] as string[], notes: 0, duplicate: 0, blocked: 0, avoided: 0, suffix: '' }

// turn -1 = unspent quote proof, 0 = queued, positive = consumption order.
// No message bodies, paths, embedding payloads or model credentials.
export class MemoryInjections {
    constructor(private db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS memory_injections (
            channel TEXT NOT NULL, mid TEXT NOT NULL, owner TEXT NOT NULL, epoch TEXT NOT NULL, at INTEGER NOT NULL,
            turn INTEGER NOT NULL, tokens INTEGER NOT NULL, refs TEXT NOT NULL, manual INTEGER NOT NULL,
            notes INTEGER NOT NULL, duplicate INTEGER NOT NULL, blocked INTEGER NOT NULL, avoided INTEGER NOT NULL,
            proof TEXT NOT NULL, PRIMARY KEY(channel,mid)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS injection_recent ON memory_injections(owner,channel,epoch,turn);
        CREATE INDEX IF NOT EXISTS injection_expiry ON memory_injections(at);
        CREATE TABLE IF NOT EXISTS memory_injection_daily (
            owner TEXT NOT NULL, day INTEGER NOT NULL, version INTEGER NOT NULL, auto INTEGER NOT NULL, manual INTEGER NOT NULL,
            messages INTEGER NOT NULL, notes INTEGER NOT NULL, duplicate INTEGER NOT NULL, blocked INTEGER NOT NULL,
            avoided INTEGER NOT NULL, mcp INTEGER NOT NULL, returns INTEGER NOT NULL,
            automatic INTEGER NOT NULL DEFAULT 0, quoted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,day,version)
        ) WITHOUT ROWID`)
        // Old messages remain unattributed rather than guessed from token sums.
        for (const name of ['automatic', 'quoted']) {
            if (!db.query("SELECT 1 FROM pragma_table_info('memory_injection_daily') WHERE name=?").get(name)) {
                db.exec(`ALTER TABLE memory_injection_daily ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
            }
        }
        if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='messages'").get()) {
            db.exec(`CREATE TRIGGER IF NOT EXISTS injection_cancel AFTER DELETE ON messages
                WHEN OLD.local_id IS NOT NULL AND OLD.invoked_at IS NULL BEGIN
                DELETE FROM memory_injections WHERE channel='s:'||OLD.session_id AND mid=OLD.local_id AND turn=0;
            END;
            CREATE TRIGGER IF NOT EXISTS injection_move AFTER UPDATE OF session_id ON messages
                WHEN NEW.local_id IS NOT NULL AND NEW.session_id!=OLD.session_id BEGIN
                UPDATE OR IGNORE memory_injections SET channel='s:'||NEW.session_id
                    WHERE channel='s:'||OLD.session_id AND mid=NEW.local_id;
            END`)
        }
    }

    ticket(owner: string, { id, revision, sessionId, project }: Ticket) {
        const token = crypto.randomUUID()
        this.db.query(`INSERT INTO memory_injections VALUES ('quote',?,?,?,?,-1,0,'[]',0,0,0,0,0,?)`)
            .run(token, owner, digest(project.machineId, sessionId), Date.now(), JSON.stringify({ id, revision, path: digest(project.path) }))
        return token
    }

    quote(owner: string, token: string, machine: string, session: string, path?: string) {
        const row = this.db.query<{ proof: string }, [string, string, string, number]>(`SELECT proof FROM memory_injections
            WHERE channel='quote' AND mid=? AND owner=? AND epoch=? AND at>=?`)
            .get(token, owner, digest(machine, session), Date.now() - day)
        if (!row) return
        const data = JSON.parse(row.proof) as { id: string; revision: number; path: string }
        return !path || data.path === digest(path) ? data : undefined
    }

    // Called inside the message insertion transaction. Pending messages reserve
    // capacity but cannot age out older confirmed turns. Bound the queue read.
    reserve({ owner, channel, epoch, localId, input, manual, candidates, budget }: Reservation) {
        if (this.db.query('SELECT 1 FROM memory_injections WHERE channel=? AND mid=?').get(channel, localId)) return input
        let selection = empty
        if (manual) {
            const stripped = input.slice(0, -manual.span.length)
            const tokens = Math.max(0, estimateTokens(input) - estimateTokens(stripped))
            selection = { ...empty, tokens, refs: fingerprints(manual.note), notes: 1 }
            this.db.query("DELETE FROM memory_injections WHERE channel='quote' AND mid=? AND owner=?").run(manual.ticket, owner)
        } else if (candidates.length) {
            const recent = (filter: string): Recent[] => this.db.query<Recent, [string, string, string]>(
                `SELECT tokens,refs FROM memory_injections WHERE owner=? AND channel=? AND epoch=? AND ${filter}`
            ).all(owner, channel, epoch)
            const pending = recent('turn=0 LIMIT 32')
            if (pending.length === 32) pending.push({ tokens: Infinity, refs: '' })
            selection = selectNotes(input, candidates, budget, recent('turn>0 ORDER BY turn DESC LIMIT 15'), pending)
        }
        const { tokens, refs, notes, duplicate, blocked, avoided, suffix } = selection
        this.db.query('INSERT INTO memory_injections VALUES (?,?,?,?,?,0,?,?,?,?,?,?,?,?)')
            .run(channel, localId, owner, epoch, Date.now(), tokens, refs.join(','), Number(!!manual), notes,
                duplicate, blocked, avoided, channel.startsWith('n:') ? deliveryHash(input) : '')
        return input + suffix
    }

    // A native tab can retry into a newly managed thread. Only move an
    // unconfirmed receipt for the exact same viewer, original id and bytes.
    handoff(owner: string, from: string, to: string, epoch: string, id: string, input: string) {
        return this.db.query(`UPDATE OR IGNORE memory_injections SET channel=?,epoch=?,proof=''
            WHERE owner=? AND channel=? AND mid=? AND turn=0 AND proof=?`)
            .run(to, epoch, owner, from, id, deliveryHash(input)).changes > 0
    }

    discard(channel: string, ids: string[]) {
        for (const id of ids) this.db.query('DELETE FROM memory_injections WHERE channel=? AND mid=? AND turn=0').run(channel, id)
    }

    consume(channel: string, ids: string[], now: number, proof = '') {
        try {
            this.db.transaction(() => {
                for (const id of ids) {
                    const row = this.db.query<Entry, [string, string]>(
                        'SELECT * FROM memory_injections WHERE channel=? AND mid=? AND turn=0').get(channel, id)
                    if (!row || row.proof !== proof) continue
                    this.db.query(`UPDATE memory_injections SET turn=1+(SELECT max(turn) FROM memory_injections
                        WHERE owner=? AND channel=? AND epoch=?) WHERE channel=? AND mid=?`)
                        .run(row.owner, channel, row.epoch, channel, id)
                    if (row.notes || row.blocked || row.duplicate) this.increment(row.owner, now, row)
                }
            })()
        } catch { console.warn('[Growth] Could not confirm injection') }
    }

    mcp(owner: string, result: unknown) {
        try { this.increment(owner, Date.now(), {}, estimateTokens(JSON.stringify(result))) }
        catch { console.warn('[Growth] Could not meter search response') }
    }

    private increment(owner: string, now: number, row: Counts, mcp = 0) {
        const tokens = row.tokens ?? 0
        this.db.query(`INSERT INTO memory_injection_daily
            (owner,day,version,auto,manual,messages,notes,duplicate,blocked,avoided,mcp,returns,automatic,quoted)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(owner,day,version) DO UPDATE SET auto=auto+excluded.auto,manual=manual+excluded.manual,
            automatic=automatic+excluded.automatic,quoted=quoted+excluded.quoted,
            messages=messages+excluded.messages,notes=notes+excluded.notes,duplicate=duplicate+excluded.duplicate,
            blocked=blocked+excluded.blocked,avoided=avoided+excluded.avoided,mcp=mcp+excluded.mcp,returns=returns+excluded.returns`)
            .run(owner, learningDay(now), version, row.manual ? 0 : tokens, row.manual ? tokens : 0, Number(!!row.notes),
                row.notes ?? 0, row.duplicate ?? 0, row.blocked ?? 0, row.avoided ?? 0, mcp, Number(mcp > 0),
                Number(!!row.notes && !row.manual), Number(!!row.notes && !!row.manual))
    }

    clear(owner: string) {
        this.db.query('DELETE FROM memory_injections WHERE owner=?').run(owner)
    }

    purge(now: number) {
        this.db.query(`DELETE FROM memory_injections WHERE (channel,mid) IN
            (SELECT channel,mid FROM memory_injections WHERE at<? ORDER BY at LIMIT 256)`).run(now - 30 * day)
    }
}
