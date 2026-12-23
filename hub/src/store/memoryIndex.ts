import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import { memoryRules, GrowthTextSchema, libraryVisible, type GrowthItem, type GrowthProject, type MemoryContext, type MemoryInventory } from '@hapi/protocol/schemas'
import { memoryTerms, normalized, describeMemory, profileTerms } from '@hapi/protocol/memoryRank'
import { matchesScope, projectIdentity, scopedItems, sharedProject } from './memoryScope'
import { topicWinner } from './scenarioPolicy'

export type StoredItem = GrowthItem & {
    fingerprint: string; triedModel?: boolean; queuedAt?: number; directAt?: number
    evidence?: { session: string; at: number; binding: string; repeated?: boolean }
    learned?: boolean; rejectedDays?: number; rejectedDay?: number
}
export type ScopedLexicalPool = { ordered?: GrowthItem[]; complete?: boolean }
const day = 86_400_000
const queued = "coalesce(json_extract(body,'$.queuedAt'),json_extract(body,'$.lastSeen'))"
// A single indexed deadline covers old libraries as well as newly written notes.
const deadline = `CASE state WHEN 'pending' THEN ${queued} + ${14 * day}
    WHEN 'ignored' THEN ${queued} + ${7 * day} ELSE expires + ${7 * day} END`
const rolling = "state='active' AND json_extract(body,'$.lifetime')='rolling'"
// Keep this predicate in sync with libraryVisible for pending notes.
const visiblePending = `state='pending' AND (json_extract(body,'$.source')='mcp' OR json_extract(body,'$.revision')>1)`
// Shared by cold retrieval, topic overrides and revalidation after a cache
// hit or async model call. Validity can change without a new revision.
const activeAt = `state='active' AND (expires IS NULL OR expires>?)
    AND (json_extract(body,'$.validFrom') IS NULL OR json_extract(body,'$.validFrom')<=?)
    AND (json_extract(body,'$.validUntil') IS NULL OR json_extract(body,'$.validUntil')>?)
    AND json_extract(body,'$.supersededById') IS NULL AND json_extract(body,'$.useful') IS NOT 0`
export const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

export function scopeKey(owner: string, item: Pick<GrowthItem, 'scope' | 'binding' | 'project'>) {
    const scope = sharedProject(item) ? 'repository' : item.scope ?? 'exact'
    return digest(owner, scope, scope === 'global' || scope === 'repository' ? '' : item.project.machineId,
        scope === 'global' ? '' : item.binding ?? item.project.path)
}

// Pre-filter *before* applying candidate limits. matchesScope is still the
// final authority, including nested repositories and uncertain probes.
export function scopeKeys(owner: string, project: GrowthProject, ctx?: MemoryContext) {
    const keys = [digest(owner, 'global', '', ''), digest(owner, 'exact', project.machineId, project.path)]
    if (!ctx) return keys
    if (ctx.sessionId && !ctx.uncertain) keys.push(digest(owner, 'session', project.machineId, ctx.sessionId))
    if (!ctx.uncertain) {
        if (ctx.repository && ctx.root) keys.push(digest(owner, 'repository', '', ctx.repository))
        else keys.push(digest(owner, 'project', project.machineId, projectIdentity(ctx)))
    }
    let dir = ctx.path
    while (dir) {
        keys.push(digest(owner, 'directory', project.machineId, dir))
        if (ctx.uncertain || dir === ctx.root) break
        const parent = dir.replace(/[\\/][^\\/]*$/, '')
        if (parent === dir) break
        dir = parent
    }
    if (!ctx.root && !ctx.uncertain) keys.push(digest(owner, 'directory', project.machineId,
        ctx.path.startsWith('/') ? '/' : ctx.path.slice(0, 3)))
    return keys
}

function topicKey(note: GrowthItem) {
    if (note.topic) return 'topic:' + normalized(note.topic)
    // Very conservative implicit conflict detection: only literal opposites
    // with the exact same remaining content. Never infer a replacement from cosine.
    const text = note.text.normalize('NFKC').toLowerCase()
    return 'text:' + text.replace(/不要|禁止|必须|允许|不允许|不需要|需要|始终|never |always |[。.!！ ]/g, '')
}

export class MemoryIndex {
    fts = false
    constructor(private db: Database, private sceneEnabled?: (owner: string) => boolean) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS memory_notes (
                seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, id TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
                bucket TEXT NOT NULL, fingerprint TEXT NOT NULL, topic TEXT NOT NULL,
                expires INTEGER, body TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS memory_by_owner ON memory_notes(owner,state,seq);
            CREATE INDEX IF NOT EXISTS memory_notes_visible_pending ON memory_notes(owner) WHERE ${visiblePending};
            CREATE INDEX IF NOT EXISTS memory_by_bucket ON memory_notes(bucket,state,seq);
            CREATE INDEX IF NOT EXISTS memory_expiring ON memory_notes(expires) WHERE expires IS NOT NULL;
            CREATE INDEX IF NOT EXISTS memory_by_fingerprint ON memory_notes(owner,fingerprint);
            CREATE INDEX IF NOT EXISTS memory_by_topic ON memory_notes(bucket,topic,state);
            CREATE INDEX IF NOT EXISTS memory_by_content_hash ON memory_notes(owner,json_extract(body,'$.contentHash'));
            CREATE INDEX IF NOT EXISTS memory_cleanup ON memory_notes(${deadline});
            CREATE INDEX IF NOT EXISTS memory_rolling ON memory_notes(owner,expires,seq) WHERE ${rolling};
            CREATE TABLE IF NOT EXISTS memory_vectors (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, model TEXT NOT NULL, point TEXT NOT NULL UNIQUE,
                vector BLOB NOT NULL, remote INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS memory_by_model ON memory_vectors(owner,model);
            CREATE TABLE IF NOT EXISTS memory_purge (point TEXT PRIMARY KEY, model TEXT NOT NULL);
            CREATE TRIGGER IF NOT EXISTS memory_vector_deleted AFTER DELETE ON memory_vectors WHEN old.remote!=0
                BEGIN INSERT OR IGNORE INTO memory_purge VALUES(old.point,old.model); END;
        `)
        // Fresh 1.0.53 installs claimed MemoryDaily's index name for notes.
        // Release only the misplaced index; never drop the actual daily queue.
        if (db.query(`SELECT 1 FROM sqlite_master WHERE type='index'
            AND name='memory_review_queue' AND tbl_name='memory_notes'`).get()) {
            db.exec('DROP INDEX memory_review_queue')
        }
        // Rebuild on the first FTS-capable boot, including after a prior
        // installation without FTS. Don't silently treat an empty index as valid.
        try {
            db.transaction(() => {
                const present = db.query("SELECT 1 FROM sqlite_master WHERE name='memory_terms'").get()
                db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_terms USING fts5(terms)')
                if (!present) {
                    const insert = db.query('INSERT INTO memory_terms(rowid,terms) VALUES(?,?)')
                    for (const row of db.query<{ seq: number; body: string }, []>(
                        "SELECT seq,body FROM memory_notes WHERE state='active'"
                    ).iterate()) {
                        const item = JSON.parse(row.body) as StoredItem
                        insert.run(row.seq, memoryTerms(profileTerms(item.text, item.profile)).join(' '))
                    }
                }
            }).immediate()
            this.fts = true
        } catch { /* builds without FTS5 use bounded scoped ranking */ }
        db.transaction(() => {
            for (const row of db.query<{ owner: string; body: string }, []>(
                "SELECT owner,body FROM project_growth WHERE json_type(body,'$.items')='array'"
            ).all()) {
                const state = JSON.parse(row.body) as { items?: StoredItem[] }
                for (const note of state.items!.reverse()) this.put(row.owner, note)
                delete state.items
                db.query('UPDATE project_growth SET body=? WHERE owner=?').run(JSON.stringify(state), row.owner)
            }
        }).immediate()
    }

    read(owner: string, filter = '1', params: (string | number)[] = [], limit = 500, offset = 0) {
        return this.db.query<{ body: string }, (string | number)[]>(`SELECT body FROM memory_notes WHERE owner=? AND ${filter}
            ORDER BY seq DESC LIMIT ? OFFSET ?`).all(owner, ...params, limit, offset).map(row => JSON.parse(row.body) as StoredItem)
    }

    pendingCount(owner: string) {
        // An optional optimization must not be a prerequisite for opening the board.
        return this.db.query<{ n: number }, [string]>(
            `SELECT count(*) n FROM memory_notes WHERE owner=? AND ${visiblePending}`).get(owner)!.n
    }

    // Explicit library views only. The owner index bounds this to one user's
    // retained notes (1024 pinned + 512 rolling + two queues of 160), never
    // other workspaces or the much busier draft / semantic retrieval paths.
    *library(owner: string) {
        const rows = this.db.query<{ body: string }, [string]>(
            'SELECT body FROM memory_notes INDEXED BY memory_by_owner WHERE owner=? ORDER BY state DESC,seq DESC')
        for (const row of rows.iterate(owner)) yield JSON.parse(row.body) as StoredItem
    }

    find(owner: string, id: string) {
        return this.read(owner, 'id=?', [id], 1)[0] as StoredItem | undefined
    }

    /**
     * Bounded bulk lookup used by Memory Fabric canonicalization. Keeping the
     * owner predicate in SQL prevents a provider result from widening the
     * caller's scope, while avoiding one SQLite statement per candidate.
     */
    findMany(owner: string, ids: readonly string[]) {
        if (!ids.length) return [] as StoredItem[]
        const unique = [...new Set(ids)].slice(0, 32)
        const rows = this.db.query<{ body: string }, (string | number)[]>(
            'SELECT body FROM memory_notes WHERE owner=? AND id IN (SELECT value FROM json_each(?))'
        ).all(owner, JSON.stringify(unique))
        const byId = new Map(rows.map(row => {
            const item = JSON.parse(row.body) as StoredItem
            return [item.id, item] as const
        }))
        return unique.map(id => byId.get(id)).filter((item): item is StoredItem => !!item)
    }

    conflict(owner: string, note: StoredItem) {
        return this.read(owner, "bucket=? AND topic=? AND state='active' AND id!=?",
            [scopeKey(owner, note), topicKey(note), note.id], 1)[0] as StoredItem | undefined
    }

    // Only on an interactive save, never per query/keystroke. Approximate
    // matches are suggestions; they cannot silently displace an active rule.
    similar(owner: string, note: StoredItem, now: number) {
        const terms = new Set(memoryTerms(note.text))
        if (terms.size < 4) return
        const candidates = this.read(owner, "bucket=? AND state='active' AND id!=? AND (expires IS NULL OR expires>?)",
            [scopeKey(owner, note), note.id, now], 48)
        let best: StoredItem | undefined
        let score = 0.72
        for (const candidate of candidates) {
            if (candidate.topic && note.topic && candidate.topic !== note.topic) continue
            const words = memoryTerms(candidate.text)
            const overlap = words.filter(word => terms.has(word)).length
            const similarity = 2 * overlap / (terms.size + words.length)
            if (similarity > score && overlap >= 4) {
                best = candidate
                score = similarity
            }
        }
        return best
    }

    purge(now: number) {
        return this.db.transaction(() => {
            const batch = this.db.query<{ owner: string; id: string }, [number]>(
                `SELECT owner,id FROM memory_notes WHERE ${deadline}<=? ORDER BY ${deadline} LIMIT 64`
            ).all(now)
            for (const row of batch) this.remove(row.owner, row.id)
            return batch.length
        })()
    }

    // Never silently evict pinned notes. Allow updates and same-topic replacements at capacity.
    hasRoom(owner: string, note: StoredItem, replaced?: StoredItem) {
        if (note.lifetime === 'rolling') return true
        return !this.db.query(`SELECT 1 FROM memory_notes WHERE owner=? AND state='active'
            AND json_extract(body,'$.lifetime') IS NOT 'rolling' AND id NOT IN (?,?) LIMIT 1 OFFSET 1023`)
            .get(owner, note.id, replaced?.id ?? '')
    }

    // Automatic decisions may never displace an approved rule at capacity.
    canAddRolling(owner: string, note: StoredItem) {
        return !this.db.query(`SELECT 1 FROM memory_notes WHERE owner=? AND bucket=? AND ${rolling} LIMIT 1 OFFSET 63`)
            .get(owner, scopeKey(owner, note)) &&
            !this.db.query(`SELECT 1 FROM memory_notes WHERE owner=? AND ${rolling} LIMIT 1 OFFSET 511`).get(owner)
    }

    trimRolling(owner: string, note: StoredItem, now: number) {
        // Expiry tracks explicit use, not passive search hits. Exclude the just-approved note.
        const bucket = scopeKey(owner, note)
        for (const local of [true, false]) {
            const rows = this.db.query<{ body: string }, (string | number)[]>(`
                SELECT body FROM memory_notes WHERE owner=? AND ${rolling} AND id!=?
                ${local ? 'AND bucket=?' : ''} ORDER BY expires DESC,seq DESC LIMIT -1 OFFSET ?
            `).all(owner, note.id, ...(local ? [bucket, 63] : [511]))
            for (const row of rows) {
                const old = JSON.parse(row.body) as StoredItem
                this.put(owner, { ...old, state: 'ignored', queuedAt: now, revision: old.revision + 1 })
            }
        }
    }

    trimQueue(owner: string, state: 'pending' | 'ignored') {
        const rows = this.db.query<{ id: string }, [string, string]>(`
            SELECT id FROM memory_notes WHERE owner=? AND state=?
            ORDER BY ${queued} DESC,seq DESC LIMIT -1 OFFSET 160
        `).all(owner, state)
        for (const row of rows) this.remove(owner, row.id)
    }

    remove(owner: string, id: string) {
        const row = this.db.query<{ seq: number }, [string, string]>(
            'DELETE FROM memory_notes WHERE owner=? AND id=? RETURNING seq').get(owner, id)
        if (!row) return undefined
        this.db.query('DELETE FROM memory_vectors WHERE id=?').run(id)
        if (this.fts) this.db.query('DELETE FROM memory_terms WHERE rowid=?').run(row.seq)
        return row.seq
    }

    clear(owner: string) {
        if (this.fts) this.db.query('DELETE FROM memory_terms WHERE rowid IN (SELECT seq FROM memory_notes WHERE owner=?)').run(owner)
        this.db.query('DELETE FROM memory_vectors WHERE owner=?').run(owner)
        this.db.query('DELETE FROM memory_notes WHERE owner=?').run(owner)
    }

    put(owner: string, item: StoredItem, previous?: StoredItem) {
        if (previous?.revision === item.revision && previous.state === item.state && previous.text === item.text) {
            this.db.query('UPDATE memory_notes SET body=?,expires=? WHERE owner=? AND id=?')
                .run(JSON.stringify(item), item.expiresAt ?? null, owner, item.id)
            return
        }
        if (!item.profile || (previous && previous.text !== item.text && JSON.stringify(item.profile) === JSON.stringify(previous.profile))) {
            item.profile = describeMemory(item.text)
        }
        const seq = this.remove(owner, item.id)
        const { lastInsertRowid } = this.db.query(`INSERT INTO memory_notes(seq,owner,id,state,bucket,fingerprint,topic,expires,body)
            VALUES(?,?,?,?,?,?,?,?,?)`).run(seq ?? null, owner, item.id, item.state, scopeKey(owner, item), item.fingerprint,
                topicKey(item), item.expiresAt ?? null, JSON.stringify(item))
        if (this.fts && item.state === 'active') {
            this.db.query('INSERT INTO memory_terms(rowid,terms) VALUES(?,?)').run(lastInsertRowid, memoryTerms(profileTerms(item.text, item.profile)).join(' '))
        }
    }

    // Explicit diagnostic only. Count eligible notes before query ranking/topic
    // overrides. Never walk unrelated projects or return any stored material.
    inventory(owner: string, project: GrowthProject, context: MemoryContext, now: number, projectPending?: StoredItem[],
        observe?: (item: StoredItem, state: 'active' | 'candidate' | 'pending' | 'reviewable' | 'expired' | 'ignored' | 'filtered') => void): MemoryInventory {
        const empty = () => ({ active: 0, pending: 0, reviewable: 0, expired: 0, ignored: 0, filtered: 0 })
        const levels = { session: empty(), directory: empty(), project: empty(), global: empty() }
        const limit = observe ? 64 : 2048
        const rows = this.db.query<{ body: string }, [string, string, number]>(`
            SELECT body FROM memory_notes INDEXED BY memory_by_bucket
            WHERE owner=? AND bucket IN (SELECT value FROM json_each(?)) LIMIT ?`)
            .iterate(owner, JSON.stringify(scopeKeys(owner, project, context)), limit + 1)
        let scanned = 0, total = 0, active = 0
        for (const row of rows) {
            // Drain the one sentinel row. Breaking a bun:sqlite iterator
            // leaves the cached statement busy on the next inventory call.
            if (++scanned > limit) continue
            const item = JSON.parse(row.body) as StoredItem
            if (!matchesScope(item, project, context)) continue
            const group = levels[item.scope === 'repository' ? 'project' : item.scope ?? 'project']
            total++
            const state = item.state === 'pending' || item.state === 'ignored' ? item.state
                : (item.expiresAt !== undefined && item.expiresAt <= now) ||
                    (item.validUntil !== undefined && item.validUntil <= now) ? 'expired'
                : item.useful === false || item.supersededById || (item.validFrom !== undefined && item.validFrom > now)
                    || !GrowthTextSchema.safeParse(item.text).success ? 'filtered' : 'active'
            group[state]++
            if (state === 'active') active++
            if (state === 'pending' && group === levels.project) projectPending?.push(item)
            const reviewable = state === 'pending' && libraryVisible(item)
            if (reviewable) group.reviewable++
            observe?.(item, reviewable ? 'reviewable' : item.candidate && state === 'active' ? 'candidate' : state)
        }
        const truncated = scanned > limit
        return { levels, total, active, truncated,
            binding: context.repository ? 'git_origin' : context.commonRoot ? 'worktree' : context.root ? 'root' : 'directory',
            reason: truncated ? 'partial' : active ? 'available' : total ? 'no_active' : 'empty_scope' }
    }

    scoped(owner: string, project: GrowthProject, context: MemoryContext | undefined, now: number,
        options: { bm25?: boolean; reviewPool?: ScopedLexicalPool; terms?: string[]; required?: boolean;
            ids?: string[]; missing?: string; limit?: number } = {}) {
        const params: (string | number)[] = [JSON.stringify(scopeKeys(owner, project, context)), now, now, now]
        let filter = `bucket IN (SELECT value FROM json_each(?)) AND ${activeAt}`
        const limit = options.limit ?? memoryRules.localDepth
        // Existence probe only: avoid sorting a user's library or walking other projects.
        if (limit === 1 && !options.ids && !options.missing && !options.terms) {
            const row = this.db.query<{ body: string }, (string | number)[]>(`
                SELECT body FROM memory_notes INDEXED BY memory_by_bucket WHERE owner=? AND ${filter} LIMIT 1`)
                .get(owner, ...params)
            if (!row) return []
            const item = JSON.parse(row.body) as StoredItem
            return GrowthTextSchema.safeParse(item.text).success ? scopedItems([item], project, context) : []
        }
        if (options.ids) {
            filter += ' AND id IN (SELECT value FROM json_each(?))'
            params.push(JSON.stringify(options.ids))
        }
        if (options.missing) {
            filter += ' AND NOT EXISTS (SELECT 1 FROM memory_vectors v WHERE v.id=memory_notes.id AND model=?)'
            params.push(options.missing)
        }
        const terms = options.terms
        const valid = (items: StoredItem[]) => {
            const visible = scopedItems(items.filter(i => i.useful !== false &&
                GrowthTextSchema.safeParse(i.text).success), project, context)
            // Scope before ranking. A local override need not mention the same
            // words as the global rule. Resolve only the explicit topics found,
            // in one indexed lookup (not one scan per document).
            if (options.missing || !visible.some(n => n.topic)) return visible
            const topics = [...new Set(visible.filter(n => n.topic).map(topicKey))]
            const rows = this.db.query<{ body: string }, [string, string, string, number, number, number]>(`
                SELECT body FROM memory_notes INDEXED BY memory_by_topic WHERE owner=?
                AND bucket IN (SELECT value FROM json_each(?)) AND topic IN (SELECT value FROM json_each(?))
                AND ${activeAt} LIMIT 512`).all(owner, JSON.stringify(scopeKeys(owner, project, context)), JSON.stringify(topics), now, now, now)
            const byTopic = new Map<string, GrowthItem[]>()
            const scoped = !!context && !context.uncertain && this.sceneEnabled?.(owner)
            if (scoped && rows.length === 512) return visible.filter(n => !n.topic)
            for (const n of scopedItems(rows.map(r => JSON.parse(r.body) as StoredItem), project, context)) {
                const key = topicKey(n)
                const list = byTopic.get(key)
                if (!list) byTopic.set(key, [n])
                else if (scoped) list.push(n)
            }
            const winners = new Map([...byTopic].map(([key, group]) => [key, scoped && context && group.length > 1
                ? topicWinner(owner, project.machineId, context, now, group) : group[0].id]))
            return visible.filter(n => !n.topic || winners.get(topicKey(n)) === n.id)
        }
        if (terms?.length && this.fts) {
            try {
                const rows = this.db.query<{ body: string }, (string | number)[]>(`
                    SELECT n.body FROM memory_terms JOIN memory_notes n ON n.seq=memory_terms.rowid
                    WHERE memory_terms MATCH ? AND n.owner=? AND ${filter}
                    ORDER BY rank LIMIT ?`).all(terms.map(t => '"' + t + '"').join(options.required ? ' AND ' : ' OR '), owner, ...params, limit)
                const items = rows.map(r => JSON.parse(r.body) as StoredItem)
                const approved = valid(items)
                if (!options.bm25 && !options.reviewPool) return approved
                // scopedItems sorts by specificity. Keep its vetoes, not its order.
                const visible = new Set(approved)
                const ordered = items.filter(item => visible.has(item))
                if (options.reviewPool) {
                    options.reviewPool.ordered = ordered
                    // Scope vetoes can shrink even a truncated FTS result.
                    options.reviewPool.complete = rows.length < limit
                }
                return options.bm25 ? ordered : approved
            } catch { this.fts = false }
        }
        return valid(this.read(owner, filter, params, limit))
    }
}
