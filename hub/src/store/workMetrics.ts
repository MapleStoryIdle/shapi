import type { Database } from 'bun:sqlite'

const metadata = 'CASE WHEN json_valid(s.metadata) THEN s.metadata END'
const managedCodex = `
    json_extract(${metadata}, '$.flavor') = 'codex'
    AND COALESCE(json_extract(${metadata}, '$.controlOwner'), 'shapi') = 'shapi'
    AND COALESCE(json_extract(${metadata}, '$.lifecycleState'), '') <> 'imported'
`
export const WORK_METRICS_SCHEMA = `
    CREATE INDEX IF NOT EXISTS idx_work_metrics_sessions
    ON sessions(namespace, updated_at DESC, id);
`
export const WORK_METRICS_ACK_SCHEMA = `
    CREATE INDEX IF NOT EXISTS idx_work_metrics_ack
    ON messages(session_id, invoked_at DESC, seq DESC)
    WHERE invoked_at IS NOT NULL AND local_id IS NOT NULL;
`

export const WORK_TEXT_LIMIT = 600
export const WORK_FILE_LIMIT = 128
const SESSION_LIMIT = 160
const SESSION_ROW_LIMIT = 600
const TOTAL_ROW_LIMIT = 4_000
const CONTEXT_ROW_LIMIT = 32

type WorkSession = {
    id: string
    startedBy: string | null
    title: string | null
    path: string
    os: string | null
    machineId: string | null
}

export type WorkMessage = {
    messageId?: string
    usageInfo?: string | null
    seq: number
    at: number
    createdAt: number
    invokedAt: number | null
    scheduledAt: number | null
    localId: string | null
    acceptanceContract: number
    role: string | null
    source: string | null
    configuredModel: string | null
    reasoningEffort: string | null
    serviceTier: string | null
    envelope: string | null
    kind: string | null
    text: string | null
    stream: string | null
    turnId: string | null
    outcome: string | null
    mode: string | null
    callId: string | null
    paths: string | null
    success: number | null
}

const position = 'COALESCE(invoked_at, created_at)'
const payload = '(CASE WHEN json_valid(content) THEN content END)'
const outerData = '$.content.data'
const child = `json_extract(${payload}, '${outerData}.type') = 'agent-run-trace'`
const data = `(CASE WHEN ${child} THEN '${outerData}.message' ELSE '${outerData}' END)`
const field = (name: string) => `json_extract(${payload}, ${data} || '.${name}')`
const patch = `${field('type')} = 'tool-call' AND ${field('name')} = 'CodexPatch'`

// Project only the fields the report uses. No attachment data, tool logs, or diff bodies leave SQLite.
const fields = `
    id AS messageId,
    CASE WHEN ${field('type')}='token_count' AND NOT (${child}) THEN
        substr(${field('info')}, 1, 4096) END AS usageInfo,
    seq, ${position} AS at, created_at AS createdAt, invoked_at AS invokedAt,
    scheduled_at AS scheduledAt, local_id AS localId,
    CASE WHEN local_id IS NOT NULL AND json_extract(${payload}, '$.role') = 'user'
        THEN EXISTS(SELECT 1 FROM work_tasks task WHERE task.local_id = messages.local_id
            AND task.session_id = messages.session_id AND task.acceptance IS NOT NULL)
        ELSE 0 END AS acceptanceContract,
    json_extract(${payload}, '$.role') AS role,
    json_extract(${payload}, '$.meta.sentFrom') AS source,
    json_extract(${payload}, '$.meta.codexTurnConfig.model') AS configuredModel,
    json_extract(${payload}, '$.meta.codexTurnConfig.reasoningEffort') AS reasoningEffort,
    json_extract(${payload}, '$.meta.codexTurnConfig.serviceTier') AS serviceTier,
    json_extract(${payload}, '$.content.type') AS envelope,
    ${field('type')} AS kind,
    CASE
        WHEN json_extract(${payload}, '$.content.type') = 'text' AND json_type(${payload}, '$.content.text') = 'text'
            THEN substr(json_extract(${payload}, '$.content.text'), 1, ${WORK_TEXT_LIMIT})
        WHEN NOT (${child}) AND ${field('type')} IN ('message', 'message-snapshot') AND json_type(${payload}, ${data} || '.message') = 'text'
            THEN substr(${field('message')}, 1, ${WORK_TEXT_LIMIT})
    END AS text,
    COALESCE(${field('streamId')}, ${field('itemId')}) AS stream,
    CASE WHEN NOT (${child}) THEN COALESCE(${field('turnId')}, ${field('turn_id')}) END AS turnId,
    CASE WHEN NOT (${child}) THEN ${field('outcome')} END AS outcome,
    ${field('mode')} AS mode,
    CASE WHEN ${field('callId')} IS NOT NULL
        THEN json_array(json_extract(${payload}, '${outerData}.agentId'), ${field('callId')}) END AS callId,
    CASE WHEN ${patch} THEN (
        SELECT json_group_array(json_array(path, moved)) FROM (
            SELECT key AS path, CASE WHEN type = 'object'
                THEN COALESCE(value ->> '$.kind.move_path', value ->> '$.kind.movePath') END AS moved
            FROM json_each(${payload}, ${data} || '.input.changes')
            WHERE typeof(key) = 'text'
            LIMIT ${WORK_FILE_LIMIT + 1}
        )
    ) END AS paths,
    CASE json_type(${payload}, ${data} || '.output.success')
        WHEN 'true' THEN 1
        WHEN 'false' THEN 0
    END AS success
`

function messageQuery(range: string, order: 'ASC' | 'DESC'): string {
    return `
        SELECT ${fields} FROM messages
        WHERE session_id = $id AND ${range}
        ORDER BY ${position} ${order}, seq ${order}
        LIMIT $limit
    `
}

export class WorkMetricsStore {
    constructor(private readonly db: Database) {}

    readDay(namespace: string, from: number, to: number, brief = false) {
        const scope = brief ? `
            COALESCE(json_extract(${metadata}, '$.controlOwner'), 'shapi') = 'shapi'
            AND COALESCE(json_extract(${metadata}, '$.lifecycleState'), '') <> 'imported'
        ` : managedCodex
        const sessions = this.db.query<WorkSession, { namespace: string; from: number; to: number }>(`
            SELECT s.id,
                json_extract(${metadata}, '$.startedBy') AS startedBy,
                substr(COALESCE(json_extract(${metadata}, '$.name'), json_extract(${metadata}, '$.summary.text')), 1, 200) AS title,
                COALESCE(json_extract(${metadata}, '$.path'), '') AS path,
                json_extract(${metadata}, '$.os') AS os,
                json_extract(${metadata}, '$.machineId') AS machineId
            FROM sessions s
            WHERE s.namespace = $namespace AND ${scope}
                AND EXISTS (
                    SELECT 1 FROM messages m
                    WHERE m.session_id = s.id AND ${position} >= $from AND ${position} < $to
                )
                -- The readonly draft generator must never summarize its own sessions.
                AND NOT EXISTS (
                    SELECT 1 FROM messages d
                    WHERE d.session_id = s.id AND d.local_id >= 'work-draft:' AND d.local_id < 'work-draft;'
                )
            ORDER BY s.updated_at DESC, s.id
            LIMIT ${SESSION_LIMIT + 1}
        `).all({ namespace, from, to })

        const inDay = this.db.query<WorkMessage, { id: string; from: number; to: number; limit: number }>(
            messageQuery(`${position} >= $from AND ${position} < $to`, brief ? 'DESC' : 'ASC')
        )
        const before = this.db.query<WorkMessage, { id: string; from: number; limit: number }>(
            messageQuery(`${position} < $from`, 'DESC')
        )
        // At the context cutoff, only an older acknowledged message can leave a
        // Hub turn unpaired. Check the narrow partial index, not old JSON bodies.
        type Position = { at: number; seq: number }
        const priorAck = this.db.query<Position, { id: string; at: number; seq: number }>(`
            SELECT invoked_at AS at, seq FROM messages WHERE session_id = $id
                AND invoked_at IS NOT NULL AND local_id IS NOT NULL
                AND (invoked_at, seq) < ($at, $seq)
            ORDER BY invoked_at DESC, seq DESC
            LIMIT 1
        `)
        // A persisted ready signal immediately after that ack proves the old
        // queue went idle even when unrelated background messages filled the tail.
        const priorReady = this.db.query<{ ready: number }, {
            id: string; at: number; seq: number; cutoffAt: number; cutoffSeq: number
        }>(`
            WITH nearby AS MATERIALIZED (
                SELECT content FROM messages WHERE session_id = $id
                    AND ${position} >= $at AND (${position}, seq) > ($at, $seq)
                    AND ${position} <= $cutoffAt AND (${position}, seq) < ($cutoffAt, $cutoffSeq)
                ORDER BY ${position}, seq LIMIT ${CONTEXT_ROW_LIMIT}
            )
            SELECT 1 AS ready FROM nearby
            WHERE json_extract(${payload}, '$.role') = 'agent'
                AND json_extract(${payload}, '$.content.type') = 'event'
                AND json_extract(${payload}, '$.content.data.type') = 'ready'
            LIMIT 1
        `)
        const activity: Array<{
            session: WorkSession; rows: WorkMessage[]; contextMissing: boolean; priorAckMissing: boolean
        }> = []
        let remaining = TOTAL_ROW_LIMIT
        let truncated = sessions.length > SESSION_LIMIT
        for (const session of sessions.slice(0, SESSION_LIMIT)) {
            if (remaining === 0) {
                truncated = true
                break
            }
            const limit = Math.min(SESSION_ROW_LIMIT, remaining)
            const rows = inDay.all({ id: session.id, from, to, limit: limit + 1 })
            const clipped = brief && rows.length > limit
            if (rows.length > limit) {
                truncated = true
                // Do not split a same-ms consumption batch at the page boundary.
                const lastAt = rows[limit - 1]?.at
                rows.splice(limit)
                while (rows.at(-1)?.at === lastAt) rows.pop()
            }
            if (brief) rows.reverse()
            remaining -= rows.length
            if (clipped) {
                // A long day keeps the most recent actions. Do not join turns
                // across the discarded segment or subtract yesterday's usage.
                activity.push({ session, rows, contextMissing: true, priorAckMissing: false })
                continue
            }
            const previous = before.all({ id: session.id, from, limit: CONTEXT_ROW_LIMIT + 1 })
            const cutoff = previous.length > CONTEXT_ROW_LIMIT ? previous[CONTEXT_ROW_LIMIT - 1] : undefined
            const ack = cutoff && priorAck.get({ id: session.id, at: cutoff.at, seq: cutoff.seq })
            const priorAckMissing = !!cutoff && !!ack && !priorReady.get({
                id: session.id, at: ack.at, seq: ack.seq, cutoffAt: cutoff.at, cutoffSeq: cutoff.seq
            })
            activity.push({ session, rows: [...previous.slice(0, CONTEXT_ROW_LIMIT).reverse(), ...rows],
                contextMissing: !!cutoff, priorAckMissing })
        }
        return { activity, truncated }
    }
}
