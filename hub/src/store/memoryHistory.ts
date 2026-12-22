import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { GrowthTextSchema, MemoryOperationSchema, type MemoryBackend, type MemoryBudget, type MemoryHistoryEvaluation } from '@hapi/protocol/schemas'
import { splitMemoryReference } from '@hapi/protocol/memoryReference'
import { normalized } from '@hapi/protocol/memoryRank'
import { digest, type MemoryIndex } from './memoryIndex'
import { keyOf, type ScopedViewer } from './viewerKey'

const message = z.object({
    role: z.literal('user'),
    meta: z.object({ sentFrom: z.literal('webapp') }),
    content: z.object({ type: z.literal('text'), text: z.string().max(960), attachments: z.array(z.never()).max(0).optional() })
})
const queryText = MemoryOperationSchema.options[0].shape.text
const retention = 30 * 86400000

// A session belongs to a namespace, not necessarily to the requesting user.
// Start with a bounded range of that user's consumed receipts. No fallback
// to inferring authorship from the session, role or send channel alone.
const receipts = `WITH recent AS MATERIALIZED (
    SELECT mid, at, notes, manual, proof FROM memory_injections INDEXED BY injection_recent
    WHERE owner=$owner AND channel='s:'||$sid AND epoch='' AND turn>0
    ORDER BY turn DESC LIMIT 16
)
SELECT r.at, r.notes, m.content FROM recent r
CROSS JOIN sessions s ON s.id=$sid AND s.namespace=$namespace AND s.machine_id=$machine
CROSS JOIN messages m INDEXED BY idx_messages_local_id ON m.session_id=s.id AND m.local_id=r.mid
WHERE r.manual=0 AND r.proof='' AND m.local_id IS NOT NULL AND instr(m.local_id, ':')=0
    AND m.invoked_at IS NOT NULL AND m.scheduled_at IS NULL
    AND m.created_at BETWEEN r.at AND r.at+1000 AND r.at BETWEEN $since AND $now
    AND length(CAST(m.content AS BLOB))<=4096 AND json_valid(s.metadata)
    AND json_extract(s.metadata,'$.machineId')=$machine AND json_extract(s.metadata,'$.path')=$path
    AND json_extract(s.metadata,'$.controlOwner') IS NOT 'external'
    AND json_extract(s.metadata,'$.lifecycleState') IS NOT 'imported'`

type Row = { at: number; notes: number; content: string }
type Turn = { at: number; session: string; query: string; mode: 'auto' }
type Revision = { id: string; scope: 'project' | 'global' | 'session'; session?: string; from: number; until: number | null; text: string }

function original(row: Row) {
    try {
        const result = message.safeParse(JSON.parse(row.content))
        if (!result.success) return
        const text = result.data.content.text
        const suffix = splitMemoryReference(text)
        if ((suffix && !suffix.automatic) || (suffix?.count ?? 0) !== row.notes) return
        const query = queryText.safeParse(suffix?.body ?? text)
        return query.success ? query.data : undefined
    } catch { return }
}

export function historyDraft(db: Database, index: MemoryIndex, viewer: ScopedViewer,
    input: MemoryHistoryEvaluation, policy: { backend: MemoryBackend; budget?: MemoryBudget }, now: number) {
    const owner = keyOf(viewer)
    const { sessionIds, project, testFrom } = input
    const aliases = new Map(sessionIds.map((sid, i) => [sid, 's' + (i + 1)]))
    // Reject rather than trying to mask arbitrary paths, IPs or personal identifiers.
    const safe = (text: string) => !/〔SHAPI|[\\/]|\b(?:\d{1,3}\.){3}\d{1,3}\b|\d{6,}|[\w-]+\.[a-z]{2,}\b/i.test(text)
        && ![...sessionIds, project.path, project.machineId].some(x => x.length >= 4 && text.includes(x))
    const turns: Turn[] = []
    const read = db.query<Row, [Record<string, string | number>]>(receipts)
    for (const [sid, session] of aliases) {
        const rows = read.all({ owner, sid, namespace: viewer.namespace, machine: project.machineId,
            path: project.path, since: now - retention, now })
        const before = turns.length
        for (const row of rows) {
            const query = original(row)
            if (query && safe(query)) turns.push({ at: row.at, session, query, mode: 'auto' })
        }
        // Missing, foreign, empty and unsupported sessions look identical.
        if (turns.length === before) return
    }
    turns.sort((a, b) => a.at - b.at)
    const development = new Set<string>()
    const prompts = new Set<string>()
    let previous = 0
    for (const turn of turns) {
        const key = normalized(turn.query).replace(/[\s，。！？,.?!]/g, '')
        if (turn.at <= previous) return
        previous = turn.at
        if (turn.at < testFrom) {
            development.add(turn.session)
            prompts.add(key)
        } else if (development.has(turn.session) || prompts.has(key)) return
    }
    if (!development.size || development.size === aliases.size) return

    // Surviving revisions only. Do not resurrect deleted/expired notes or
    // project later feedback, aliases or generated profiles into the past.
    const notes: Revision[] = []
    const active = index.read(owner, "state='active'", [], 257)
    if (active.length > 256) return
    for (const n of active) {
        const from = n.approvedAt
        if (!from || from >= previous || n.useful === false || (n.expiresAt && n.expiresAt <= now)
            || !GrowthTextSchema.safeParse(n.text).success || !safe(n.text)) continue
        if (n.scope !== 'global' && n.scope !== 'project' && n.scope !== 'session') continue
        if (n.scope !== 'global' && (n.project.machineId !== project.machineId || n.project.path !== project.path)) continue
        const session = n.scope === 'session' ? aliases.get(n.sessionId) : undefined
        if (n.scope === 'session' && (!session || n.binding !== n.sessionId ||
            !turns.some(t => t.session === session && t.at > from))) continue
        notes.push({ id: 'n' + (notes.length + 1), scope: n.scope, session, from,
            until: n.expiresAt ?? null, text: n.text })
    }
    if (!notes.length || notes.length > 128) return
    // Preserve order and age, not actual dates or internal identifiers.
    const offset = Math.min(turns[0].at, ...notes.map(n => n.from)) - 1
    for (const t of turns) t.at -= offset
    for (const n of notes) {
        n.from -= offset
        if (n.until !== null) n.until -= offset
    }
    const draft = { source: 'redacted-history', backend: policy.backend === 'qdrant' ? 'local' : policy.backend,
        budget: policy.budget ?? 'balanced', inputUsdPerMillion: null,
        testFrom: testFrom - offset, notes, turns } as const
    return { draft, configuredBackend: policy.backend, fingerprint: digest(owner, project, sessionIds, testFrom, policy.backend, draft),
        coverage: 'surviving-revisions-only' as const }
}
