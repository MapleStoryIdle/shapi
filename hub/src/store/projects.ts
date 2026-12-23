import type { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { ProjectCosts } from './projectCosts'
import {
    ProjectSchema, ProjectTicketSchema, type Project, type ProjectBoard, type ProjectInput, type ProjectTicket, type ProjectMilestone
} from '@hapi/protocol/schemas'

export class ProjectError extends Error {}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
type Row = { data: string }
type Link = { ns: string; project: string; id: string; task: string }
const open = "state IN ('running','blocked','approval','acceptance')"

export class ProjectStore {
    readonly costs: ProjectCosts
    constructor(private readonly db: Database) {
        this.costs = new ProjectCosts(db)
        db.exec(`
            CREATE TABLE IF NOT EXISTS projects (
                ns TEXT NOT NULL, id TEXT NOT NULL, machine TEXT NOT NULL, path TEXT NOT NULL, source TEXT NOT NULL,
                data TEXT NOT NULL, hook TEXT UNIQUE, PRIMARY KEY(ns,id), UNIQUE(ns,machine,path), UNIQUE(ns,source)
            );
            CREATE INDEX IF NOT EXISTS project_pm ON projects(ns,json_extract(data,'$.members.pm'));
            CREATE TABLE IF NOT EXISTS project_tickets (
                ns TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL,
                updated INTEGER NOT NULL, task TEXT, data TEXT NOT NULL, PRIMARY KEY(ns,project,id),
                FOREIGN KEY(ns,project) REFERENCES projects(ns,id)
            );
            CREATE UNIQUE INDEX IF NOT EXISTS project_active ON project_tickets(ns,project) WHERE ${open};
            CREATE UNIQUE INDEX IF NOT EXISTS project_dispatch ON project_tickets(task) WHERE task IS NOT NULL;
            CREATE INDEX IF NOT EXISTS project_inbox ON project_tickets(ns,project) WHERE state='inbox';
            CREATE INDEX IF NOT EXISTS project_board ON project_tickets(ns,project,updated DESC);
            CREATE TABLE IF NOT EXISTS project_milestones (
                seq INTEGER PRIMARY KEY, ns TEXT NOT NULL, project TEXT NOT NULL, ticket TEXT NOT NULL,
                at INTEGER NOT NULL, kind TEXT NOT NULL, stage TEXT NOT NULL, author TEXT NOT NULL, summary TEXT NOT NULL,
                FOREIGN KEY(ns,project,ticket) REFERENCES project_tickets(ns,project,id)
            );
            CREATE INDEX IF NOT EXISTS project_activity ON project_milestones(ns,project,seq DESC);
            CREATE INDEX IF NOT EXISTS project_item_activity ON project_milestones(ns,project,ticket,seq DESC);
            CREATE TABLE IF NOT EXISTS project_receipts (
                ns TEXT NOT NULL, project TEXT NOT NULL, event TEXT NOT NULL, digest TEXT NOT NULL, ticket TEXT NOT NULL,
                PRIMARY KEY(ns,project,event), FOREIGN KEY(ns,project,ticket) REFERENCES project_tickets(ns,project,id)
            );
            CREATE INDEX IF NOT EXISTS zen_project_locks ON zen_jobs(ns,json_extract(data,'$.cwd'))
                WHERE state IN ('running','queued','approval') AND json_extract(data,'$.flow') IS NOT NULL;
            CREATE INDEX IF NOT EXISTS zen_project ON zen_jobs(ns,json_extract(data,'$.sessionId'),updated DESC);
        `)
        const createDeliveries = `
            CREATE TABLE IF NOT EXISTS project_deliveries (
                ns TEXT NOT NULL, project TEXT NOT NULL, bug INTEGER NOT NULL, branch TEXT NOT NULL, sha TEXT NOT NULL,
                status TEXT NOT NULL, run TEXT, repo TEXT NOT NULL, PRIMARY KEY(ns,project,repo,branch,sha), FOREIGN KEY(ns,project) REFERENCES projects(ns,id)
            );
        `
        // Old receipts lack a repository. Conservatively prevent replays for any checkout.
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(project_deliveries)').all()
        if (columns.length && !columns.some(c => c.name === 'repo')) {
            const branch = columns.some(c => c.name === 'branch') ? 'branch' : "'test'"
            this.atomic(() => db.exec(`
                ALTER TABLE project_deliveries RENAME TO project_test_receipts;
                ${createDeliveries}
                INSERT INTO project_deliveries SELECT ns,project,bug,${branch},sha,status,run,'' FROM project_test_receipts ORDER BY rowid;
                DROP TABLE project_test_receipts;
            `))
        } else db.exec(createDeliveries)
    }

    atomic<T>(fn: () => T) { return this.db.transaction(fn).immediate() }

    list(ns: string) {
        return this.db.query<Row, [string]>('SELECT data FROM projects WHERE ns=? ORDER BY rowid DESC')
            .all(ns).map(r => ProjectSchema.parse(JSON.parse(r.data)))
    }

    get(ns: string, id: string) {
        const row = this.db.query<Row, [string, string]>('SELECT data FROM projects WHERE ns=? AND id=?').get(ns, id)
        if (!row) throw new ProjectError('项目不存在')
        return ProjectSchema.parse(JSON.parse(row.data))
    }

    bySource(ns: string, source: string) {
        const row = this.db.query<Row, [string, string]>('SELECT data FROM projects WHERE ns=? AND source=?').get(ns, source)
        return row ? ProjectSchema.parse(JSON.parse(row.data)) : undefined
    }

    byPm(ns: string, session: string) {
        return this.db.query<{ id: string }, [string, string, string, string]>(`
            SELECT id FROM projects WHERE ns=? AND source=? AND json_extract(data,'$.boundPm')=1
            UNION ALL SELECT id FROM projects WHERE ns=? AND json_extract(data,'$.members.pm')=?
                AND NOT coalesce(json_extract(data,'$.boundPm'),0) LIMIT 1`).get(ns, session, ns, session)?.id
    }

    add(ns: string, project: Project) {
        const p = ProjectSchema.parse(project)
        const ok = this.db.query('INSERT OR IGNORE INTO projects(ns,id,machine,path,source,data) VALUES(?,?,?,?,?,?)')
            .run(ns, p.id, p.machineId, p.path, p.sourceSessionId, JSON.stringify(p)).changes
        if (!ok) throw new ProjectError('该目录已有项目')
    }

    save(ns: string, p: Project) {
        this.db.run('UPDATE projects SET data=?,source=? WHERE ns=? AND id=?',
            [JSON.stringify(ProjectSchema.parse(p)), p.sourceSessionId, ns, p.id])
    }

    hook(ns: string, id: string, enable: boolean) {
        const token = enable ? randomBytes(32).toString('hex') : undefined
        this.db.run('UPDATE projects SET hook=? WHERE ns=? AND id=?', [token ? hash(token) : null, ns, id])
        return token
    }

    lookup(token: string) {
        return this.db.query<{ ns: string; id: string }, [string]>('SELECT ns,id FROM projects WHERE hook=?').get(hash(token))
    }

    ticket(ns: string, project: string, id: string) {
        const row = this.db.query<Row, [string, string, string]>(
            'SELECT data FROM project_tickets WHERE ns=? AND project=? AND id=?').get(ns, project, id)
        if (!row) throw new ProjectError('需求不存在')
        return ProjectTicketSchema.parse(JSON.parse(row.data))
    }

    hasZenLock(ns: string, machine: string, path: string) {
        return !!this.db.query(`SELECT 1 FROM zen_jobs AS j JOIN zen_connections AS c ON j.ns=c.ns
            WHERE j.ns=? AND c.machine=? AND json_extract(j.data,'$.cwd')=? AND j.state IN ('running','queued','approval')
            AND json_extract(j.data,'$.flow') IS NOT NULL AND (j.state='running' OR json_extract(j.data,'$.proof') IS NOT NULL)
            LIMIT 1`).get(ns, machine, path)
    }

    checkout(ns: string, machine: string, path: string) {
        return this.db.query<{ id: string }, [string, string, string]>(
            'SELECT id FROM projects WHERE ns=? AND machine=? AND path=?').get(ns, machine, path)?.id
    }

    busy(ns: string, machine: string, path: string) {
        const project = this.checkout(ns, machine, path)
        return !!project && !!this.active(ns, project)
    }

    active(ns: string, project: string) {
        return this.db.query<{ id: string }, [string, string]>(
            'SELECT id FROM project_tickets WHERE ns=? AND project=? AND ' + open).get(ns, project)?.id
    }

    put(ns: string, project: string, t: ProjectTicket, historyStart = t.history.length) {
        t.version++
        t.updated = Date.now()
        if (t.version === 1) t.created = t.history[0]?.at ?? t.updated
        this.db.run(`INSERT INTO project_tickets VALUES(?,?,?,?,?,?,?) ON CONFLICT(ns,project,id)
            DO UPDATE SET state=excluded.state, updated=excluded.updated, task=excluded.task, data=excluded.data`,
            [ns, project, t.id, t.state, t.updated, t.taskId ?? null, JSON.stringify(ProjectTicketSchema.parse(t))])
        const record = this.db.query(`INSERT INTO project_milestones(ns,project,ticket,at,kind,stage,author,summary)
            VALUES(?,?,?,?,?,?,?,?)`)
        if (t.version === 1) record.run(ns, project, t.id, t.created!, 'created', 'intake', t.external ? 'hub' : 'owner', '')
        for (const h of t.history.slice(historyStart)) {
            if (h.milestone) record.run(ns, project, t.id, h.at, h.milestone, h.stage, h.from,
                h.text === h.milestone ? '' : h.text.slice(0, 200))
        }
    }

    received(ns: string, task: string, role: string, at: number) {
        // The runner has acknowledged this exact task, not merely queued a message.
        this.db.query(`INSERT INTO project_milestones(ns,project,ticket,at,kind,stage,author,summary)
            SELECT ns,project,id,?,'received',json_extract(data,'$.stage'),?,
                CASE WHEN json_extract(data,'$.pmReview') IS NOT NULL THEN 'review'
                     WHEN json_extract(data,'$.question.from')='pm' THEN 'pm'
                     WHEN json_extract(data,'$.question') IS NOT NULL THEN 'question'
                     WHEN json_extract(data,'$.stage')='analysis' OR (json_extract(data,'$.stage')='develop'
                         AND json_extract(data,'$.reworks')=0) THEN 'pm'
                     ELSE '' END
            FROM project_tickets WHERE task=? AND ns=? AND state='running'`).run(at, role, task, ns)
    }

    link(task: string) {
        return this.db.query<Link, [string]>('SELECT ns,project,id,task FROM project_tickets WHERE task=?').get(task)
    }

    running() {
        return this.db.query<Link, []>('SELECT ns,project,id,task FROM project_tickets WHERE task IS NOT NULL').all()
    }

    ingest(ns: string, project: string, input: ProjectInput, external: boolean, onPmRequest?: (ticket: ProjectTicket) => void) {
        return this.atomic(() => {
            const find = this.db.query<{ digest: string; ticket: string }, [string, string, string]>(
                'SELECT digest,ticket FROM project_receipts WHERE ns=? AND project=? AND event=?')
            const event = (external ? 'hook:' : onPmRequest ? 'pm:' : 'web:') + input.eventId
            const digest = hash(JSON.stringify(input))
            const previous = find.get(ns, project, event)
            if (previous) {
                if (previous.digest !== digest) throw new ProjectError('事件编号已使用')
                return previous.ticket
            }
            let ticket: ProjectTicket
            if (input.kind === 'testcase') {
                const target = external ? find.get(ns, project, 'hook:' + input.target)?.ticket : input.target
                if (!target) throw new ProjectError('未找到关联需求')
                ticket = this.ticket(ns, project, target)
                if (external && ticket.eventId !== input.target) throw new ProjectError('请关联原始需求')
                const tests = [ticket.tests, input.content].filter(Boolean).join('\n')
                if (ticket.state !== 'inbox' || tests.length > 1600) throw new ProjectError('只能在启动前补充用例，总长不超过 1600 字')
                ticket.tests = tests
            } else {
                const count = this.db.query<{ n: number }, [string, string]>(
                    "SELECT COUNT(*) n FROM project_tickets WHERE ns=? AND project=? AND state='inbox'").get(ns, project)
                if (count && count.n >= 50) throw new ProjectError('收件箱已满')
                ticket = { ...input, id: randomUUID(), external, stage: 'intake', state: 'inbox', tasks: [], cursor: 0,
                    reworks: 0, questions: 0, issues: [], history: [], version: 0, updated: Date.now() }
            }
            if (onPmRequest) {
                ticket.pmRequest = true
                onPmRequest(ticket)
            } else this.put(ns, project, ticket)
            this.db.run('INSERT INTO project_receipts VALUES(?,?,?,?,?)', [ns, project, event, digest, ticket.id])
            return ticket.id
        })
    }

    board(ns: string, id: string, ticket?: string, progress = false): ProjectBoard {
        const project = this.get(ns, id)
        type Card = ProjectBoard['tickets'][number]
        type Projected<T> = Omit<T, 'report'> & { report: 0 | 1 }
        const reportFlag = (value: 0 | 1): true | undefined => value ? true : undefined
        const tickets = this.db.query<Projected<Card>, [string, string]>(`
            SELECT id,state,updated,json_extract(data,'$.title') title,json_extract(data,'$.kind') kind,
                json_extract(data,'$.stage') stage,json_extract(data,'$.external') external,
                json_type(data,'$.source') IS 'object' report
            FROM project_tickets WHERE ns=? AND project=? ORDER BY updated DESC,rowid DESC LIMIT 80
        `).all(ns, id).map(t => ({ ...t, external: Boolean(t.external), report: reportFlag(t.report) }))
        const current = ticket || this.active(ns, id) || tickets[0]?.id
        const zen = this.db.query<ProjectBoard['zen'][number], [string, string]>(`
            SELECT id,state,json_extract(data,'$.bug.title') title,json_extract(data,'$.stage') stage
            FROM zen_jobs WHERE ns=? AND json_extract(data,'$.sessionId')=? ORDER BY updated DESC LIMIT 15
        `).all(ns, project.sourceSessionId)
        const deliveries = this.db.query<ProjectBoard['deliveries'][number], [string, string]>(
            'SELECT bug,repo,branch,sha,status,run FROM project_deliveries WHERE ns=? AND project=? ORDER BY rowid DESC LIMIT 15').all(ns, id)
        const hookEnabled = !!this.db.query('SELECT 1 FROM projects WHERE ns=? AND id=? AND hook IS NOT NULL').get(ns, id)
        // Only the progress view reads the bounded event index. Never load a history per card.
        const milestones = progress ? this.db.query<Projected<ProjectMilestone>, [string, string]>(`
            SELECT m.seq,m.ticket,m.at,m.kind,m.stage,m.author,m.summary,json_extract(t.data,'$.title') title,
                json_type(t.data,'$.source') IS 'object' report
            FROM project_milestones m JOIN project_tickets t ON t.ns=m.ns AND t.project=m.project AND t.id=m.ticket
            WHERE m.ns=? AND m.project=? ORDER BY m.seq DESC LIMIT 40`).all(ns, id)
            .map(m => ({ ...m, report: reportFlag(m.report) })) : undefined
        const costs = progress ? { project: this.costs.read(ns, id), ticket: current ? this.costs.read(ns, id, current) : [] } : undefined
        const selected = current ? this.ticket(ns, id, current) : undefined
        const itemMilestones = progress && selected ? this.db.query<ProjectMilestone, [string, string, string, string]>(`
            SELECT seq,ticket,at,kind,stage,author,summary,? title FROM project_milestones
            WHERE ns=? AND project=? AND ticket=? ORDER BY seq DESC LIMIT 120`).all(selected.title, ns, id, selected.id)
            .map(m => ({ ...m, report: selected.source ? true as const : undefined })) : undefined
        return { project, tickets, hookEnabled, selected, zen, deliveries, milestones, costs, itemMilestones }
    }

    reserve(ns: string, id: string, bug: number, branch: string, sha: string, repo: string) {
        return this.db.query(`INSERT OR IGNORE INTO project_deliveries SELECT ?,?,?,?,?,'uncertain',NULL,?
            WHERE NOT EXISTS (SELECT 1 FROM project_deliveries WHERE ns=? AND project=? AND repo='' AND branch=? AND sha=?)`)
            .run(ns, id, bug, branch, sha, repo, ns, id, branch, sha).changes === 1
    }

    delivery(ns: string, id: string, branch: string, sha: string, repo: string, status: string, run?: string) {
        this.db.run('UPDATE project_deliveries SET status=?,run=? WHERE ns=? AND project=? AND branch=? AND sha=? AND repo=?',
            [status, run ?? null, ns, id, branch, sha, repo])
    }
}
