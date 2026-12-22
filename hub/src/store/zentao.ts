import type { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { ZenProfileSchema, ZenRoutesSchema, type ZenDashboard, type ZenJob, type ZenProfile, type ZenRoutes } from '@hapi/protocol/schemas'

export type Connection = { machineId: string, profile: ZenProfile, routes: ZenRoutes, enabled: boolean }
type Receipt = { id: number, generation: number, attempt: number, action: string }
const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export function revision(cfg: Connection) {
    return digest(JSON.stringify([cfg.machineId, cfg.profile.id, cfg.routes]))
}

export function queueOrder(a: ZenJob, b: ZenJob) {
    return (a.bug.priority || 5) - (b.bug.priority || 5) || (a.bug.severity || 5) - (b.bug.severity || 5)
        || a.updated - b.updated || a.bug.id - b.bug.id
}

export class ZenStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS zen_connections (
                ns TEXT PRIMARY KEY, machine TEXT NOT NULL, profile TEXT NOT NULL,
                routes TEXT NOT NULL, enabled INTEGER NOT NULL, hook TEXT UNIQUE
            );
            CREATE TABLE IF NOT EXISTS zen_inbox (
                ns TEXT NOT NULL, id INTEGER NOT NULL, action TEXT NOT NULL, generation INTEGER NOT NULL,
                first_at INTEGER NOT NULL, due INTEGER, attempt INTEGER NOT NULL, PRIMARY KEY(ns,id)
            );
            CREATE TABLE IF NOT EXISTS zen_jobs (
                ns TEXT NOT NULL, id INTEGER NOT NULL, updated INTEGER NOT NULL, state TEXT NOT NULL,
                request_id TEXT, data TEXT NOT NULL, PRIMARY KEY(ns,id)
            );
            CREATE INDEX IF NOT EXISTS zen_pending ON zen_jobs(ns,state);
            CREATE TABLE IF NOT EXISTS zen_log (
                seq INTEGER PRIMARY KEY, ns TEXT NOT NULL, id INTEGER NOT NULL,
                action TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS zen_log_ns ON zen_log(ns,seq);
            CREATE TABLE IF NOT EXISTS zen_writes (
                ns TEXT NOT NULL, id INTEGER NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL,
                PRIMARY KEY(ns,id,version)
            );
        `)
    }

    atomic<T>(fn: () => T) { return this.db.transaction(fn).immediate() }

    status(ns: string) {
        const row = this.db.query<{ enabled: number }, [string]>('SELECT enabled FROM zen_connections WHERE ns=?').get(ns)
        return { configured: !!row, enabled: row?.enabled === 1 }
    }

    config(ns: string): Connection | null {
        const row = this.db.query<{ machine: string, profile: string, routes: string, enabled: number }, [string]>(
            'SELECT machine,profile,routes,enabled FROM zen_connections WHERE ns=?').get(ns)
        return row && { machineId: row.machine, profile: ZenProfileSchema.parse(JSON.parse(row.profile)),
            routes: ZenRoutesSchema.parse(JSON.parse(row.routes)), enabled: Boolean(row.enabled) }
    }

    connect(ns: string, machineId: string, profile: ZenProfile) {
        const prev = this.config(ns)
        if (prev && prev.profile.id !== profile.id) return false
        this.db.run(`INSERT INTO zen_connections(ns,machine,profile,routes,enabled) VALUES(?,?,?,?,1)
            ON CONFLICT(ns) DO UPDATE SET machine=excluded.machine,profile=excluded.profile`,
            [ns, machineId, JSON.stringify(profile), JSON.stringify({ assignees: [profile.account], rules: [] })])
        return true
    }

    enable(ns: string, enabled: boolean) {
        this.db.run('UPDATE zen_connections SET enabled=? WHERE ns=?', [Number(enabled), ns])
    }

    routes(ns: string, routes: ZenRoutes) {
        this.db.run('UPDATE zen_connections SET routes=? WHERE ns=?', [JSON.stringify(routes), ns])
    }

    rotate(ns: string) {
        const token = randomBytes(32).toString('hex')
        this.db.run('UPDATE zen_connections SET hook=? WHERE ns=?', [digest(token), ns])
        return '/hooks/zentao/' + token
    }

    lookup(token: string) {
        return this.db.query<{ ns: string }, [string]>('SELECT ns FROM zen_connections WHERE hook=? AND enabled=1')
            .get(digest(token))?.ns
    }

    active() {
        return this.db.query<{ ns: string }, []>(`SELECT ns FROM zen_connections c WHERE enabled=1 AND
            (EXISTS(SELECT 1 FROM zen_inbox WHERE ns=c.ns AND due IS NOT NULL)
            OR EXISTS(SELECT 1 FROM zen_jobs WHERE ns=c.ns AND state IN ('queued','running')))`).all()
    }

    // Bounded recovery for missed callbacks. Never bootstrap historical bugs automatically.
    refreshTracked(now: number) {
        this.atomic(() => {
            const rows = this.db.query<{ ns: string, id: number }, [number]>(`
                SELECT j.ns,j.id FROM zen_jobs j JOIN zen_connections c ON c.ns=j.ns
                WHERE c.enabled=1 AND j.updated>=? AND j.state NOT IN ('running','cancelled','uncertain')
                AND NOT EXISTS(SELECT 1 FROM zen_inbox WHERE ns=j.ns AND id=j.id)
                ORDER BY j.updated DESC`).all(now - 30 * 86400000)
            const counts = new Map<string, number>()
            for (const { ns, id } of rows) {
                const count = counts.get(ns) ?? 0
                if (count >= 100) continue
                counts.set(ns, count + 1)
                this.db.run("INSERT INTO zen_inbox VALUES(?,?,'sync',1,?,?,0)", [ns, id, now, now + count * 5000])
            }
        })
    }

    receive(ns: string, id: number, action: string, now: number) {
        const delay = ['opened', 'edited', 'commented', 'activated'].includes(action) ? 15000 : 0
        this.db.run(`INSERT INTO zen_inbox VALUES(?,?,?,1,?,?,0) ON CONFLICT(ns,id) DO UPDATE SET
            action=excluded.action, generation=generation+1, attempt=0,
            first_at=CASE WHEN due IS NULL THEN excluded.first_at ELSE first_at END,
            due=CASE WHEN due IS NULL THEN excluded.due ELSE MIN(first_at+60000,excluded.due) END`,
            [ns, id, action, now, now + delay])
        this.log(ns, id, action, 'received')
    }

    due(ns: string, now: number) {
        return this.db.query<Receipt, [string, number]>(`SELECT id,generation,attempt,action FROM zen_inbox
            WHERE ns=? AND due<=? ORDER BY due LIMIT 1`).get(ns, now)
    }

    pending(ns: string, id: number) {
        return !!this.db.query('SELECT 1 FROM zen_inbox WHERE ns=? AND id=?').get(ns, id)
    }

    consume(ns: string, row: Receipt) {
        return this.db.run('DELETE FROM zen_inbox WHERE ns=? AND id=? AND generation=?',
            [ns, row.id, row.generation]).changes > 0
    }

    defer(ns: string, row: Receipt, now: number, failed: boolean) {
        const attempt = row.attempt + Number(failed)
        const due = attempt >= 5 ? null : now + (failed ? 5000 * 2 ** attempt : 5000)
        this.db.run('UPDATE zen_inbox SET due=?,attempt=? WHERE ns=? AND id=? AND generation=?',
            [due, attempt, ns, row.id, row.generation])
    }

    get(ns: string, id: number): ZenJob | undefined {
        const row = this.db.query<{ data: string }, [string, number]>('SELECT data FROM zen_jobs WHERE ns=? AND id=?').get(ns, id)
        return row ? JSON.parse(row.data) : undefined
    }

    jobs(ns: string, live = false): ZenJob[] {
        const filter = live ? "AND state IN ('queued','running')" : ''
        return this.db.query<{ data: string }, [string]>(`SELECT data FROM zen_jobs WHERE ns=? ${filter}
            ORDER BY state IN ('running','approval') DESC,state='queued' DESC,updated DESC ${live ? '' : 'LIMIT 100'}`)
            .all(ns).map(row => JSON.parse(row.data))
    }

    save(ns: string, job: ZenJob) {
        this.db.run(`INSERT INTO zen_jobs VALUES(?,?,?,?,?,?) ON CONFLICT(ns,id) DO UPDATE SET
            updated=excluded.updated,state=excluded.state,request_id=excluded.request_id,data=excluded.data`,
            [ns, job.bug.id, job.updated, job.state, job.requestId, JSON.stringify(job)])
        this.log(ns, job.bug.id, 'job', job.state)
    }

    flowLocks(ns: string): ZenJob[] {
        const rows = this.db.query<{ data: string }, [string]>(`SELECT data FROM zen_jobs WHERE ns=?
            AND state IN ('running','queued','approval') AND json_extract(data,'$.flow') IS NOT NULL`).all(ns)
        return rows.map((r): ZenJob => JSON.parse(r.data)).filter(j => j.state === 'running' || j.proof)
    }

    canDispatch(ns: string, taskId: string) {
        const row = this.db.query<{ data: string }, [string, string]>(`SELECT j.data FROM zen_jobs j JOIN work_tasks t ON t.request_id=j.request_id AND t.namespace=j.ns
            JOIN zen_connections c ON c.ns=j.ns WHERE j.ns=? AND t.id=? AND j.state='running' AND c.enabled=1
            AND NOT EXISTS(SELECT 1 FROM zen_inbox WHERE ns=j.ns AND id=j.id)`).get(ns, taskId)
        return row ? JSON.parse(row.data) as ZenJob : undefined
    }

    reserve(ns: string, id: number, version: string) {
        return this.db.run("INSERT OR IGNORE INTO zen_writes VALUES(?,?,?,'pending')", [ns, id, version]).changes === 1
    }

    finish(ns: string, id: number, version: string, status: string) {
        if (status === 'verified' || status === 'uncertain') {
            this.db.run('UPDATE zen_writes SET status=? WHERE ns=? AND id=? AND version=?', [status, ns, id, version])
        } else {
            // Definitive preflight failure: no mutation was sent.
            this.db.run('DELETE FROM zen_writes WHERE ns=? AND id=? AND version=?', [ns, id, version])
        }
    }

    log(ns: string, id: number, action: string, status: string) {
        this.db.run('INSERT INTO zen_log(ns,id,action,at,status) VALUES(?,?,?,?,?)', [ns, id, action, Date.now(), status])
        this.db.run('DELETE FROM zen_log WHERE ns=? AND seq < (SELECT seq FROM zen_log WHERE ns=? ORDER BY seq DESC LIMIT 1 OFFSET 499)', [ns, ns])
    }

    dashboard(ns: string): ZenDashboard {
        const cfg = this.config(ns)
        const events = this.db.query<ZenDashboard['events'][number], [string]>(
            'SELECT id,action,at,status FROM zen_log WHERE ns=? ORDER BY seq DESC LIMIT 100').all(ns)
        const pending = this.db.query<{ count: number }, [string]>('SELECT COUNT(*) count FROM zen_inbox WHERE ns=?').get(ns)
        const failed = this.db.query<{ id: number }, [string]>('SELECT id FROM zen_inbox WHERE ns=? AND due IS NULL LIMIT 100').all(ns)
        const rank = (j: ZenJob) => j.state === 'running' ? 0 : j.state === 'queued' ? 1 : 2
        const positions = new Map<string, number>()
        const jobs = this.jobs(ns).sort((a, b) => rank(a) - rank(b)
            || (a.state === 'queued' ? queueOrder(a, b) : b.updated - a.updated))
            .map(({ bug: { id, title, assignedTo, priority, severity, version, product, story, status }, ...job }) => {
                let position: number | undefined
                if (job.sessionId && job.state === 'queued') {
                    position = (positions.get(job.sessionId) ?? 0) + 1
                    positions.set(job.sessionId, position)
                }
                return { ...job, position, bug: { id, title, assignedTo, priority, severity, version, product, story, status } }
            })
        return { revision: cfg ? revision(cfg) : undefined, targets: [], profile: cfg?.profile ?? null, machineId: cfg?.machineId ?? null, enabled: !!cfg?.enabled,
            routes: cfg?.routes ?? { assignees: [], rules: [] }, jobs, events, pending: pending?.count ?? 0,
            failed: failed.map(row => row.id) }
    }
}
