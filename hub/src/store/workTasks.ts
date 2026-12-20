import { randomUUID } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import { WorkWorkerSchema, type CreateWorkTasks, type WorkTask } from '@hapi/protocol/schemas'
import type { EventRuleStore } from './eventRules'
import { safeJsonParse } from './json'

export const WORK_TASK_SCHEMA = `
    CREATE TABLE IF NOT EXISTS work_tasks (
        id TEXT PRIMARY KEY NOT NULL,
        namespace TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        batch_title TEXT,
        request_id TEXT NOT NULL,
        node_key TEXT NOT NULL,
        session_id TEXT NOT NULL,
        source_session_id TEXT,
        worker TEXT,
        approval_required INTEGER NOT NULL DEFAULT 0,
        approved_at INTEGER,
        prompt TEXT NOT NULL,
        depends_on TEXT NOT NULL,
        local_id TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN (
            'approval', 'waiting', 'spawning', 'dispatching', 'running', 'completed', 'failed', 'blocked', 'cancelled', 'uncertain'
        )),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        error TEXT,
        result TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        rule_project TEXT,
        ack_seq INTEGER,
        ack_at INTEGER,
        UNIQUE (namespace, batch_id, node_key)
    );
    CREATE INDEX IF NOT EXISTS idx_work_tasks_request ON work_tasks(namespace, request_id);
    CREATE INDEX IF NOT EXISTS idx_work_tasks_list ON work_tasks(namespace, created_at DESC, batch_id);
    CREATE INDEX IF NOT EXISTS idx_work_tasks_state ON work_tasks(state, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_work_tasks_in_flight
        ON work_tasks(namespace, session_id) WHERE state IN ('dispatching', 'running');
    CREATE TABLE IF NOT EXISTS work_task_retired_dispatches (
        namespace TEXT NOT NULL,
        local_id TEXT NOT NULL,
        PRIMARY KEY (namespace, local_id)
    );
`

export function migrateWorkTasks(db: Database): void {
    db.transaction(() => {
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(work_tasks)').all()
        if (columns.length > 0 && !columns.some(column => column.name === 'source_session_id')) {
            db.exec(`
                ALTER TABLE work_tasks RENAME TO work_tasks_v42;
                DROP INDEX IF EXISTS idx_work_tasks_request;
                DROP INDEX IF EXISTS idx_work_tasks_list;
                DROP INDEX IF EXISTS idx_work_tasks_state;
                DROP INDEX IF EXISTS idx_work_tasks_in_flight;
                ${WORK_TASK_SCHEMA}
                INSERT INTO work_tasks (
                    id, namespace, batch_id, request_id, node_key, session_id, prompt, depends_on, local_id,
                    state, created_at, updated_at, error, ack_seq, ack_at
                ) SELECT id, namespace, batch_id, request_id, node_key, session_id, prompt, depends_on, local_id,
                    state, created_at, updated_at, error, ack_seq, ack_at
                FROM work_tasks_v42 ORDER BY rowid;
                DROP TABLE work_tasks_v42;
            `)
        } else {
            db.exec(WORK_TASK_SCHEMA)
            if (columns.length > 0 && !columns.some(column => column.name === 'retry_count')) {
                db.exec('ALTER TABLE work_tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
            }
        }
    }).immediate()
}

export class WorkTaskError extends Error {}
export const WORK_TASK_WITHDRAWAL_WARNING = '. Task prompt may still run; withdrawal is not confirmed'

type State = WorkTask['state'] | 'spawning'
type PendingState = 'approval' | 'waiting' | 'spawning' | 'dispatching' | 'running'
type TerminalState = Exclude<State, PendingState>

type TaskRow = {
    id: string
    namespace: string
    batch_id: string
    batch_title: string | null
    node_key: string
    session_id: string
    source_session_id: string | null
    worker: string | null
    approval_required: number
    prompt: string
    depends_on: string
    local_id: string
    state: State
    created_at: number
    updated_at: number
    error: string | null
    result: string | null
    retry_count: number
    ack_seq: number | null
    ack_at: number | null
}

export type WorkTaskEntry = {
    task: WorkTask
    state: State
    namespace: string
    localId: string
    ackSeq: number | null
    ackAt: number | null
    retryCount: number
}

type MessageRow = { id: string; seq: number; created_at: number; invoked_at: number | null; scheduled_at: number | null; content: string }
type MessageEvidence = { id: string; seq: number; createdAt: number; invokedAt: number | null; scheduledAt: number | null; content: unknown }

function messageEvidence(row: MessageRow): MessageEvidence {
    return {
        id: row.id, seq: row.seq, createdAt: row.created_at, invokedAt: row.invoked_at,
        scheduledAt: row.scheduled_at, content: safeJsonParse(row.content)
    }
}

function publicTask(row: TaskRow): WorkTask {
    const worker = row.worker === null ? undefined : WorkWorkerSchema.parse(safeJsonParse(row.worker))
    return {
        id: row.id,
        batchId: row.batch_id,
        ...(row.batch_title && { batchTitle: row.batch_title }),
        key: row.node_key,
        sessionId: row.session_id,
        prompt: row.prompt,
        dependsOn: JSON.parse(row.depends_on) as string[],
        state: row.state === 'spawning' ? 'dispatching' : row.state,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        error: row.error,
        ...(worker && { worker }),
        ...(row.source_session_id !== null && { sourceSessionId: row.source_session_id }),
        ...(row.approval_required ? { approvalRequired: true } : {}),
        ...(row.result !== null && { result: row.result })
    }
}

function entry(row: TaskRow): WorkTaskEntry {
    return { task: publicTask(row), state: row.state, namespace: row.namespace, localId: row.local_id, ackSeq: row.ack_seq, ackAt: row.ack_at, retryCount: row.retry_count }
}

function encodeWorker(worker: WorkTask['worker']): string | null {
    if (!worker) return null
    const { model, effort, readOnly } = worker
    return JSON.stringify({ model, effort, readOnly })
}

function validateGraph(nodes: CreateWorkTasks['nodes']): void {
    if (nodes.some(node => node.worker)) {
        if (nodes.length > 6) throw new WorkTaskError('At most six workers per batch')
        if (nodes.some(node => !node.worker || node.sessionId !== nodes[0].sessionId)) {
            throw new WorkTaskError('Workers in a batch must share one source session')
        }
    }
    const byKey = new Map(nodes.map(node => [node.key, node]))
    if (byKey.size !== nodes.length) throw new WorkTaskError('Duplicate work task key')

    for (const { dependsOn } of nodes) {
        if (new Set(dependsOn).size !== dependsOn.length) throw new WorkTaskError('Duplicate work task dependency')
        if (dependsOn.some(key => !byKey.has(key))) throw new WorkTaskError('Unknown work task dependency')
    }

    const visiting = new Set<string>()
    const visited = new Set<string>()
    function visit(key: string): void {
        if (visiting.has(key)) throw new WorkTaskError('Cyclic work task dependencies')
        if (visited.has(key)) return
        visiting.add(key)
        for (const dependency of byKey.get(key)?.dependsOn ?? []) visit(dependency)
        visiting.delete(key)
        visited.add(key)
    }
    for (const key of byKey.keys()) visit(key)
}

const DEPENDENCIES = `
    json_each(task.depends_on) edge
    JOIN work_tasks dependency
      ON dependency.namespace = task.namespace
      AND dependency.batch_id = task.batch_id
      AND dependency.node_key = edge.value
`

const READY_DEPENDENCIES = `NOT EXISTS (SELECT 1 FROM ${DEPENDENCIES} WHERE dependency.state <> 'completed')`
const FAILED_DEPENDENCY = `EXISTS (
    SELECT 1 FROM ${DEPENDENCIES} WHERE dependency.state IN ('failed', 'blocked', 'cancelled', 'uncertain')
)`
const NEEDS_WORKER = `task.source_session_id = task.session_id`
const HAS_TARGET = `(task.source_session_id IS NULL OR task.source_session_id <> task.session_id)`
const CAN_SCHEDULE = `
    state = 'waiting'
    AND (approval_required = 0 OR approved_at IS NOT NULL)
    AND ${READY_DEPENDENCIES}
`
const CAN_DISPATCH = `
    ${HAS_TARGET}
    AND NOT EXISTS (
        SELECT 1 FROM work_tasks busy
        WHERE busy.namespace = task.namespace AND busy.session_id = task.session_id
            AND busy.state IN ('dispatching', 'running')
    )
`

export class WorkTaskStore {
    constructor(private readonly db: Database, private readonly rules: EventRuleStore) {}

    dispatchIds(namespace: string, from: number) {
        const rows = this.db.query<{ local_id: string }, [string, number]>(
            'SELECT local_id FROM work_tasks WHERE namespace=? AND updated_at>=?'
        ).all(namespace, from)
        return new Set(rows.map(row => row.local_id))
    }

    onTerminal?: (id: string) => void

    byId(namespace: string, id: string) {
        const row = this.db.query<TaskRow, [string, string]>(
            'SELECT * FROM work_tasks WHERE namespace = ? AND id = ?'
        ).get(namespace, id)
        return row ? publicTask(row) : undefined
    }

    byRequest(namespace: string, requestId: string): WorkTask | undefined {
        const row = this.db.query<TaskRow, [string, string]>(
            'SELECT * FROM work_tasks WHERE namespace = ? AND request_id = ? LIMIT 1'
        ).get(namespace, requestId)
        return row ? publicTask(row) : undefined
    }

    list(namespace: string): WorkTask[] {
        return this.db.query<TaskRow, [string, string, string]>(`
            SELECT * FROM work_tasks
            WHERE namespace = ? AND (
                batch_id IN (
                    SELECT batch_id FROM work_tasks WHERE namespace = ?
                        AND state IN ('approval', 'waiting', 'spawning', 'dispatching', 'running')
                )
                OR batch_id IN (
                    SELECT batch_id FROM work_tasks WHERE namespace = ? GROUP BY batch_id
                    HAVING MAX(state IN ('approval', 'waiting', 'spawning', 'dispatching', 'running')) = 0
                    ORDER BY MAX(created_at) DESC, MAX(rowid) DESC LIMIT 32
                )
            )
            ORDER BY created_at DESC, batch_id, rowid
        `).all(namespace, namespace, namespace).map(publicTask)
    }

    create(namespace: string, input: CreateWorkTasks, checkSession: (sessionId: string) => void | string): WorkTask[] {
        return this.db.transaction(() => {
            const existing = this.db.query<TaskRow, [string, string]>(`
                SELECT * FROM work_tasks WHERE namespace = ? AND request_id = ? ORDER BY rowid
            `).all(namespace, input.requestId)
            if (existing.length > 0) {
                if (existing.length !== input.nodes.length || !existing.every((row, i) => {
                    const node = input.nodes[i]
                    return row.node_key === node.key && (row.source_session_id ?? row.session_id) === node.sessionId
                        && row.batch_title === (input.batchTitle ?? null)
                        && row.worker === encodeWorker(node.worker) && Boolean(row.approval_required) === Boolean(node.approvalRequired)
                        && row.prompt === node.prompt && row.depends_on === JSON.stringify(node.dependsOn)
                })) {
                    throw new WorkTaskError('Work task request ID already used')
                }
                return existing.map(publicTask)
            }

            validateGraph(input.nodes)
            const projects = new Map<string, string | null>()
            for (const { sessionId } of input.nodes) {
                if (!projects.has(sessionId)) projects.set(sessionId, checkSession(sessionId) ?? null)
            }
            const batchId = randomUUID()
            const now = Date.now()
            const insert = this.db.query<TaskRow, [string, string, string, string | null, string, string, string, string | null, string | null, number, string, string, string, string, number, number, string | null]>(`
                INSERT INTO work_tasks (
                    id, namespace, batch_id, batch_title, request_id, node_key, session_id, source_session_id, worker, approval_required,
                    prompt, depends_on, local_id, state, created_at, updated_at, rule_project
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
            `)
            return input.nodes.map(node => publicTask(insert.get(
                randomUUID(), namespace, batchId, input.batchTitle ?? null, input.requestId, node.key, node.sessionId, node.worker ? node.sessionId : null,
                encodeWorker(node.worker), node.approvalRequired ? 1 : 0, node.prompt,
                JSON.stringify(node.dependsOn), randomUUID(), node.approvalRequired && !node.dependsOn.length ? 'approval' : 'waiting', now, now, projects.get(node.sessionId) ?? null
            )!))
        }).immediate()
    }

    advanceWaiting(now: number): void {
        const update = this.db.query(`
            UPDATE work_tasks AS task SET state = 'blocked', error = 'Prerequisite did not complete', updated_at = ?
            WHERE state IN ('waiting', 'approval') AND ${FAILED_DEPENDENCY}
        `)
        // A failed prerequisite can block a chain, regardless of input order.
        while (update.run(now).changes > 0) {}
        this.db.query(`
            UPDATE work_tasks AS task SET state = 'approval', updated_at = ?
            WHERE state = 'waiting' AND approval_required = 1 AND approved_at IS NULL AND ${READY_DEPENDENCIES}
        `).run(now)
    }

    ready(): WorkTaskEntry[] {
        return this.db.query<TaskRow, []>(`
            SELECT * FROM work_tasks AS task WHERE ${CAN_SCHEDULE} AND (${NEEDS_WORKER} OR (${CAN_DISPATCH}))
            ORDER BY created_at, rowid
        `).all().map(entry)
    }

    prerequisites(namespace: string, id: string): WorkTask[] {
        return this.db.query<TaskRow, [string, string]>(`
            SELECT dependency.* FROM work_tasks task CROSS JOIN ${DEPENDENCIES}
            WHERE task.namespace = ? AND task.id = ? AND dependency.state = 'completed' AND dependency.session_id <> task.session_id
            ORDER BY edge.key
        `).all(namespace, id).map(publicTask)
    }

    approve(namespace: string, id: string, now: number): boolean {
        return this.db.query(`
            UPDATE work_tasks AS task SET state = 'waiting', approved_at = ?, updated_at = ?
            WHERE namespace = ? AND id = ? AND state IN ('waiting', 'approval')
                AND approval_required = 1 AND approved_at IS NULL AND ${READY_DEPENDENCIES}
        `).run(now, now, namespace, id).changes === 1
    }

    cancel(namespace: string, id: string, now: number): boolean {
        const changed = this.db.query(`
            UPDATE work_tasks SET state = 'cancelled', updated_at = ?
            WHERE namespace = ? AND id = ? AND state IN ('waiting', 'approval')
        `).run(now, namespace, id).changes === 1
        if (changed) this.onTerminal?.(id)
        return changed
    }

    retry(namespace: string, id: string, now: number, resetAttempts = true): boolean {
        return this.db.transaction(() => {
            const failed = this.db.query<{ batch_id: string; local_id: string }, [string, string]>(`
                SELECT batch_id, local_id FROM work_tasks WHERE namespace = ? AND id = ? AND state = 'failed' AND node_key NOT GLOB 'project:*'
            `).get(namespace, id)
            if (!failed) return false
            // The old dispatch's message remains in Web history, but must never
            // be replayed to the Runner in a reconnect backfill.
            this.db.query('INSERT INTO work_task_retired_dispatches (namespace, local_id) VALUES (?, ?)').run(namespace, failed.local_id)
            this.db.query(`
                UPDATE work_tasks SET state = CASE WHEN approval_required = 1 THEN 'approval' ELSE 'waiting' END,
                    local_id = ?, approved_at = NULL, ack_at = NULL, ack_seq = NULL, result = NULL, error = NULL,
                    retry_count = CASE WHEN ? THEN 0 ELSE retry_count END, updated_at = ?
                WHERE namespace = ? AND id = ?
            `).run(randomUUID(), resetAttempts ? 1 : 0, now, namespace, id)
            const unblock = this.db.query(`
                UPDATE work_tasks AS task SET state = 'waiting', error = NULL, updated_at = ?
                WHERE namespace = ? AND batch_id = ? AND state = 'blocked' AND NOT (${FAILED_DEPENDENCY})
            `)
            while (unblock.run(now, namespace, failed.batch_id).changes > 0) {}
            return true
        }).immediate()
    }

    claimSpawn(namespace: string, id: string, now: number): boolean {
        return this.db.query(`
            UPDATE work_tasks AS task SET state = 'spawning', updated_at = ?
            WHERE namespace = ? AND id = ? AND ${CAN_SCHEDULE} AND ${NEEDS_WORKER}
        `).run(now, namespace, id).changes === 1
    }

    bindWorker(namespace: string, id: string, sessionId: string, now: number): boolean {
        return this.db.query(`
            UPDATE work_tasks AS task SET state = 'waiting', session_id = ?, updated_at = ?
            WHERE namespace = ? AND id = ? AND state = 'spawning' AND source_session_id <> ?
                AND NOT EXISTS (SELECT 1 FROM work_tasks other WHERE other.namespace = task.namespace AND other.session_id = ?)
        `).run(sessionId, now, namespace, id, sessionId, sessionId).changes === 1
    }

    claim(namespace: string, id: string, now: number): boolean {
        return this.db.query(`
            UPDATE work_tasks AS task SET state = 'dispatching', updated_at = ?
            WHERE namespace = ? AND id = ? AND ${CAN_SCHEDULE} AND ${CAN_DISPATCH}
        `).run(now, namespace, id).changes === 1
    }

    inFlight(): WorkTaskEntry[] {
        return this.db.query<TaskRow, []>(`
            SELECT * FROM work_tasks WHERE state IN ('spawning', 'dispatching', 'running')
        `).all().map(entry)
    }

    pendingWithdrawals(): WorkTaskEntry[] {
        return this.db.query<TaskRow, []>(`
            SELECT task.* FROM work_tasks task
            JOIN sessions session ON session.id = task.session_id AND session.namespace = task.namespace
            JOIN messages message ON message.session_id = task.session_id AND message.local_id = task.local_id
            WHERE task.state = 'uncertain' AND message.invoked_at IS NULL
            ORDER BY task.updated_at
        `).all().map(entry)
    }

    noteWithdrawal(namespace: string, id: string, now: number): void {
        this.db.query(`
            UPDATE work_tasks SET error = replace(error, ?, '. Queued task prompt withdrawn from Hub'), updated_at = ?
            WHERE namespace = ? AND id = ? AND state = 'uncertain'
        `).run(WORK_TASK_WITHDRAWAL_WARNING, now, namespace, id)
    }

    acknowledge(namespace: string, id: string, seq: number, invokedAt: number, now: number): boolean {
        return this.db.query(`
            UPDATE work_tasks SET state = 'running', ack_seq = ?, ack_at = ?, updated_at = ?
            WHERE namespace = ? AND id = ? AND state = 'dispatching'
        `).run(seq, invokedAt, now, namespace, id).changes === 1
    }

    finish(namespace: string, id: string, from: PendingState, state: TerminalState, error: string | null, now: number, result: string | null = null, retryCountDelta = 0): boolean {
        const finish = () => this.db.query(`
            UPDATE work_tasks SET state = ?, error = ?, result = ?, retry_count = retry_count + ?, updated_at = ?
            WHERE namespace = ? AND id = ? AND state = ?
        `).run(state, error, result, retryCountDelta, now, namespace, id, from).changes === 1
        const changed = this.rules.capture(namespace, id, finish)
        if (changed) this.onTerminal?.(id)
        return changed
    }

    message(namespace: string, sessionId: string, localId: string): MessageEvidence | null {
        const row = this.db.query<MessageRow, [string, string, string]>(`
            SELECT message.id, message.seq, message.created_at, message.invoked_at, message.scheduled_at, message.content
            FROM messages message JOIN sessions session ON session.id = message.session_id
            WHERE session.namespace = ? AND message.session_id = ? AND message.local_id = ?
        `).get(namespace, sessionId, localId)
        return row ? messageEvidence(row) : null
    }

    messagesAfter(namespace: string, sessionId: string, seq: number): MessageEvidence[] {
        return this.db.query<MessageRow, [string, string, number]>(`
            SELECT message.id, message.seq, message.created_at, message.invoked_at, message.scheduled_at, message.content
            FROM messages message JOIN sessions session ON session.id = message.session_id
            WHERE session.namespace = ? AND message.session_id = ? AND message.seq > ?
            ORDER BY message.seq LIMIT 1000
        `).all(namespace, sessionId, seq).map(messageEvidence)
    }
}
