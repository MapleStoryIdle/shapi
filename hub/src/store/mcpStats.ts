import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import { isObject } from '@hapi/protocol'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import { SessionMcpStatsSchema, type SessionMcpStats } from '@hapi/protocol/schemas'
import { z } from 'zod'
import type { StoredMessage } from './types'
import { safeJsonParse } from './json'

type Tool = SessionMcpStats['tools'][number]
type Call = Tool['recent'][number]
type Row = { id: string; seq: number; createdAt: number; at: number; content: unknown }
type Group = { tool: Tool; measured: number }
type Start = { group: Group; call: Call | undefined; started: number | null }
const metric = z.number().nonnegative().nullable()
const endSchema = z.object({ failed: z.boolean(), tokens: metric, duration: metric, completed: metric })
type End = z.infer<typeof endSchema>
const groupSchema = z.object({ tool: SessionMcpStatsSchema.shape.tools.element, measured: z.number().int().nonnegative() })
// A single bounded matching window per session, not a ledger of past calls.
// The cursor prevents replays of already processed messages. Short hashes
// also suppress duplicate events delivered as new messages nearby.
const WINDOW = 128
const pendingSchema = z.object({ name: z.string().max(775), started: metric, seq: z.number() })
const fingerprint = z.string().length(22)
const windowSchema = z.object({
    pending: z.array(z.tuple([fingerprint, pendingSchema])).max(WINDOW),
    early: z.array(z.tuple([fingerprint, endSchema])).max(WINDOW),
    other: z.array(fingerprint).max(WINDOW),
    done: z.array(fingerprint).max(WINDOW)
})
type Progress = { cursor: number; groups: number }

function matchKey(scope: unknown, id: string) {
    return createHash('sha256').update(JSON.stringify([scope, id])).digest('base64url').slice(0, 22)
}

function retain<T>(map: Map<string, T>, key: string, value: T) {
    map.set(key, value)
    if (map.size > WINDOW) map.delete(map.keys().next().value!)
}

function remember(set: Set<string>, key: string) {
    set.add(key)
    if (set.size > WINDOW) set.delete(set.values().next().value!)
}

type Report = SessionMcpStats | 'large' | null

function number(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

// MCP transports have no per-call billing meter. Count only the serialized
// argument/result payload, never the model's round usage or tool definitions.
function estimate(payload: unknown) {
    if (payload == null) return null
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
    if (!text || /data:(?:image|audio)\/[^;]+;base64,|"(?:type|mimeType)"\s*:\s*"(?:image|audio)(?:"|\/)/i.test(text)) return null
    return Math.ceil(Buffer.byteLength(text) / 4)
}

function complete({ group, call, started }: Start, end: End) {
    const { tool } = group
    if (call) call.status = end.failed ? 'error' : 'success'
    if (end.failed) tool.errors++
    else tool.success++
    if (call) call.outputTokens = end.tokens
    if (end.tokens !== null) {
        tool.outputs++
        tool.outputTokens = (tool.outputTokens ?? 0) + end.tokens
    }
    const elapsed = end.duration ?? (started !== null && end.completed !== null ? end.completed - started : null)
    if (elapsed !== null && elapsed >= 0) {
        if (call) call.durationMs = elapsed
        group.measured++
        const average = tool.averageMs ?? 0
        tool.averageMs = average + (elapsed - average) / group.measured
    }
}

// No migration scan. A session has one checkpoint; deleting it drops only its
// derived data. Merging sessions invalidates jump positions.
export const MCP_STATS_SCHEMA = `
    CREATE TABLE IF NOT EXISTS mcp_progress (
        sid TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        cursor INTEGER NOT NULL DEFAULT 0, groups INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mcp_groups (
        sid TEXT NOT NULL REFERENCES mcp_progress(sid) ON DELETE CASCADE,
        name TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY (sid, name)
    );
    CREATE TABLE IF NOT EXISTS mcp_matching (
        sid TEXT PRIMARY KEY REFERENCES mcp_progress(sid) ON DELETE CASCADE, state TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS mcp_move AFTER UPDATE OF session_id ON messages
    BEGIN DELETE FROM mcp_progress WHERE sid IN (OLD.session_id, NEW.session_id); END;
    CREATE TRIGGER IF NOT EXISTS mcp_delete AFTER DELETE ON messages
    WHEN OLD.invoked_at IS NOT NULL OR OLD.local_id IS NULL
    BEGIN DELETE FROM mcp_progress WHERE sid = OLD.session_id AND cursor >= OLD.seq; END;
    CREATE TRIGGER IF NOT EXISTS mcp_cancel AFTER DELETE ON messages
    WHEN OLD.invoked_at IS NULL AND OLD.local_id IS NOT NULL
    BEGIN
        UPDATE mcp_progress SET cursor = COALESCE((SELECT MAX(seq) FROM messages WHERE session_id=OLD.session_id AND seq<OLD.seq),0)
            WHERE sid = OLD.session_id AND cursor = OLD.seq;
    END;
`

// The enclosing transaction commits the checkpoint, changed groups and
// dedup keys together. Never store the original arguments or output.
class Summary {
    private readonly dirty = new Map<string, Group>()

    constructor(private db: Database, private sid: string, readonly state: Progress) {}

    get large() { return this.state.groups > 1024 }

    private loadWindow() {
        const row = this.db.query<{ state: string }, [string]>('SELECT state FROM mcp_matching WHERE sid=?').get(this.sid)
        const saved = row ? windowSchema.parse(safeJsonParse(row.state)) : undefined
        return {
            pending: new Map(saved?.pending), early: new Map(saved?.early),
            other: new Set(saved?.other), done: new Set(saved?.done)
        }
    }

    private window?: ReturnType<Summary['loadWindow']>

    private get matching() {
        return this.window ??= this.loadWindow()
    }

    private group(name: string) {
        let group = this.dirty.get(name)
        if (group) return group
        const row = this.db.query<{ summary: string }, [string, string]>(
            'SELECT summary FROM mcp_groups WHERE sid=? AND name=?').get(this.sid, name)
        if (row) group = groupSchema.parse(safeJsonParse(row.summary))
        else {
            const split = name.indexOf('__', 5)
            this.state.groups++
            group = { measured: 0, tool: {
                server: name.slice(5, split), name: name.slice(split + 2), count: 0, success: 0, errors: 0,
                inputTokens: null, outputTokens: null, inputs: 0, outputs: 0, averageMs: null, recent: []
            } }
        }
        this.dirty.set(name, group)
        return group
    }

    save() {
        this.db.query('UPDATE mcp_progress SET cursor=?, groups=? WHERE sid=?')
            .run(this.state.cursor, this.state.groups, this.sid)
        if (this.window) {
            const { pending, early, other, done } = this.window
            const state = JSON.stringify({ pending: [...pending], early: [...early], other: [...other], done: [...done] })
            this.db.query(`INSERT INTO mcp_matching VALUES (?,?) ON CONFLICT(sid)
                DO UPDATE SET state=excluded.state`).run(this.sid, state)
        }
        for (const [name, group] of this.dirty) {
            this.db.query(`INSERT INTO mcp_groups VALUES (?,?,?) ON CONFLICT(sid,name)
                DO UPDATE SET summary=excluded.summary`).run(this.sid, name, JSON.stringify(group))
        }
    }

    private start(row: Row, key: string, id: string, name: unknown, input: unknown, started: unknown) {
        const { done, pending, early, other } = this.matching
        if (done.has(key) || pending.has(key)) return
        if (typeof name !== 'string' || !name.startsWith('mcp__')) {
            remember(other, key)
            return
        }
        const split = name.indexOf('__', 5)
        if (split <= 5 || split > 261 || split + 2 >= name.length || name.length - split - 2 > 512) return
        const group = this.group(name)
        other.delete(key)
        const { tool } = group
        const call: Call = {
            target: { id: row.id, createdAt: row.createdAt, anchor: 'tool-call:' + id,
                historyPosition: { seq: row.seq, at: row.at } },
            inputTokens: estimate(input), outputTokens: null, durationMs: null, status: 'pending'
        }
        tool.count++
        if (call.inputTokens !== null) {
            tool.inputs++
            tool.inputTokens = (tool.inputTokens ?? 0) + call.inputTokens
        }
        tool.recent.unshift(call)
        tool.recent.sort((a, b) => b.target.createdAt - a.target.createdAt)
        if (tool.recent.length > 5) tool.recent.pop()
        const result = early.get(key)
        if (result) {
            early.delete(key)
            complete({ group, call, started: number(started) }, result)
            remember(done, key)
        } else retain(pending, key, { name, seq: row.seq, started: number(started) })
    }

    private end(key: string, id: string, output: unknown, data: Record<string, unknown>) {
        const { done, pending, early, other } = this.matching
        if (done.has(key) || other.delete(key) || early.has(key)) return
        const end: End = {
            failed: data.is_error === true || data.isError === true || (isObject(output) && (output.isError === true || output.is_error === true)),
            tokens: estimate(output), duration: number(data.durationMs ?? data.duration_ms),
            completed: number(data.completedAt ?? data.completed_at)
        }
        const start = pending.get(key)
        if (!start) {
            retain(early, key, end)
            return
        }
        pending.delete(key)
        const group = this.group(start.name)
        // Late completions still contribute to totals after leaving the five recent rows.
        const call = group.tool.recent.find(item => item.target.historyPosition?.seq === start.seq
            && item.target.anchor === 'tool-call:' + id)
        complete({ group, call, started: start.started }, end)
        remember(done, key)
    }

    observe(row: Row) {
        const record = unwrapRoleWrappedRecordEnvelope(row.content)
        if (record?.role !== 'agent' || !isObject(record.content)) return
        const payload = record.content
        const data = payload.data
        if (!isObject(data)) return
        if (payload.type === 'codex') {
            const child = data.type === 'agent-run-trace'
            const item = child ? data.message : data
            if (!isObject(item) || typeof item.callId !== 'string' || !item.callId || item.callId.length > 500) return
            if (child && (typeof data.agentId !== 'string' || data.agentId.length > 512)) return
            const key = matchKey(child ? data.agentId : null, item.callId)
            if (item.type === 'tool-call') this.start(row, key, item.callId, item.name, item.input, item.startedAt ?? item.started_at)
            if (item.type === 'tool-call-result') this.end(key, item.callId, item.output, item)
        } else if (payload.type === 'output' && isObject(data.message) && Array.isArray(data.message.content)) {
            for (const block of data.message.content) {
                if (this.large) break
                if (!isObject(block)) continue
                const id = block.type === 'tool_use' ? block.id : block.tool_use_id
                if (typeof id !== 'string' || !id || id.length > 500) continue
                const key = matchKey(null, id)
                if (block.type === 'tool_use' && data.type === 'assistant') this.start(row, key, id, block.name, block.input, block.startedAt)
                if (block.type === 'tool_result' && data.type === 'user') this.end(key, id, block.content ?? data.toolUseResult, block)
            }
        }
    }
}

export class McpStats {
    private readonly active = new Map<string, { result: Promise<Report>; readers: Set<AbortSignal> }>()
    constructor(private readonly db: Database) {}

    async read(namespace: string, id: string, signal: AbortSignal, continuing = false): Promise<Report> {
        const key = JSON.stringify([namespace, id])
        if (signal.aborted) return null
        const job = this.active.get(key)
        if (job) {
            job.readers.add(signal)
            return job.result
        }
        if (this.active.size >= AGENT_REQUEST_LIMIT) return null
        const readers = new Set([signal])
        const result = this.collect(namespace, id, readers, continuing)
        this.active.set(key, { result, readers })
        try {
            return await result
        } finally {
            this.active.delete(key)
        }
    }

    // Called inside the message transaction. Never process an old session out
    // of order: any unindexed prefix is caught up only when its panel opens.
    append(message: StoredMessage) {
        const { sessionId, seq } = message
        const state = this.progress(sessionId)
        if (seq !== state.cursor + 1) return
        const summary = new Summary(this.db, sessionId, state)
        if (summary.large) return
        if (!state.cursor) this.initialize(sessionId)
        summary.observe({ ...message, at: message.invokedAt ?? message.createdAt })
        state.cursor = seq
        summary.save()
    }

    private initialize(id: string) {
        this.db.query('INSERT OR IGNORE INTO mcp_progress(sid) VALUES (?)').run(id)
    }

    private progress(id: string): Progress {
        return this.db.query<Progress, [string]>('SELECT cursor,groups FROM mcp_progress WHERE sid=?')
            .get(id) ?? { cursor: 0, groups: 0 }
    }

    private snapshot(id: string, through: number, total: number): SessionMcpStats {
        const tools = this.db.query<{ summary: string }, [string]>('SELECT summary FROM mcp_groups WHERE sid=?')
            .all(id).map(row => groupSchema.parse(safeJsonParse(row.summary)).tool)
        tools.sort((a, b) => b.count - a.count || a.server.localeCompare(b.server) || a.name.localeCompare(b.name))
        return through < total ? { tools, indexing: { through, total } } : { tools }
    }

    // Commit before yielding; an abort, restart or disconnect loses at most the
    // current SQLite transaction, not the whole scan. Never wait with a lock.
    private page(id: string, head: number, summary: Summary) {
        const before = summary.state.cursor
        if (!before) this.initialize(id)
        const deadline = performance.now() + 5
        const page = this.db.prepare<Row, [string, number, number]>(`
            SELECT id, seq, created_at AS createdAt, COALESCE(invoked_at, created_at) AS at,
                CASE WHEN instr(content, '"tool-call') OR instr(content, '"tool_use"') OR instr(content, '"tool_result"')
                THEN content END AS content FROM messages
            WHERE session_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT 64`)
        try {
            for (const row of page.iterate(id, before, head)) {
                if (typeof row.content === 'string') summary.observe({ ...row, content: safeJsonParse(row.content) })
                summary.state.cursor = row.seq
                if (summary.large || performance.now() >= deadline) break
            }
        } finally {
            page.finalize()
        }
        if (summary.state.cursor === before) return false
        summary.save()
        return true
    }

    private async collect(namespace: string, id: string, readers: Set<AbortSignal>, continuing: boolean): Promise<Report> {
        // Give the first paint priority. Follow-up requests do more per round
        // trip, but still yield after every page and stop when the drawer closes.
        let initial = !continuing
        const deadline = performance.now() + (continuing ? 1000 : 200)
        while (![...readers].every(signal => signal.aborted)) {
            // Recheck ownership and position on each slice: sessions can merge
            // or disappear while the event loop is processing other requests.
            const head = this.db.query<{ seq: number }, [string, string]>(`
                SELECT COALESCE((SELECT MAX(seq) FROM messages WHERE session_id=s.id),0) AS seq
                FROM sessions s WHERE id=? AND namespace=?`).get(id, namespace)
            if (!head) return null
            const state = this.progress(id)
            const summary = new Summary(this.db, id, state)
            if (summary.large) return 'large'
            if (state.cursor >= head.seq) return this.snapshot(id, state.cursor, head.seq)
            // On reopen, show the durable checkpoint without reading even one
            // message body. The visible drawer requests the next slice.
            if (initial && state.cursor > 0 && head.seq - state.cursor > 64) return this.snapshot(id, state.cursor, head.seq)
            initial = false
            if (!this.db.transaction(() => this.page(id, head.seq, summary))()) return null
            if (summary.large) return 'large'
            if (state.cursor === head.seq || performance.now() >= deadline) return this.snapshot(id, state.cursor, head.seq)
            await new Promise<void>(resolve => setImmediate(resolve))
        }
        return null
    }
}
