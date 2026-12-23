import type { MemoryMatches, MemoryProvider, RecallRequest } from './memoryProvider'
import type { GrowthCostStore } from './growthCosts'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { MemoryEmbeddingResultSchema, type GrowthView } from '@hapi/protocol/schemas'
import { MemoryIndex, scopeKeys } from './memoryIndex'

type Health = Pick<NonNullable<GrowthView['retrieval']>, 'active' | 'indexed' | 'fts' | 'qdrant' | 'status'>
type Row = { id: string; bucket: string; point: string; vector: Uint8Array }
const matches = z.object({ result: z.object({ points: z.array(z.object({
    id: z.uuid(), score: z.number().finite().min(-1.001).max(1.001)
})).max(32) }) })

function unit(values: number[]) {
    const norm = Math.hypot(...values)
    if (!Number.isFinite(norm) || norm < 1e-10) throw Error('Invalid embedding')
    return Float32Array.from(values, x => x / norm)
}

function vector(blob: Uint8Array) {
    return new Float32Array(Uint8Array.from(blob).buffer, 0, blob.byteLength / 4)
}

export class MemoryVectors implements MemoryProvider {
    private readonly url?: string
    private readonly initialized = new Set<string>()
    private readonly qdrantBackoff = new Map<string, number>()
    private readonly models = new Map<string, string>()
    private purging = false

    constructor(private db: Database, private index: MemoryIndex, private costs: GrowthCostStore, endpoint?: string) {
        if (!endpoint) return
        try {
            const url = new URL(endpoint)
            if (url.username || url.password || url.search || url.hash) return
            if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) return
            this.url = url.href.replace(/\/$/, '')
        } catch { /* invalid operator config never prevents Hub startup */ }
    }

    get available() { return !!this.url }

    health(owner: string, now: number, status: Health['status']): Health {
        const counts = this.db.query<{ active: number; indexed: number }, [string, number]>(`
            SELECT count(*) active,count(v.id) "indexed" FROM memory_notes n LEFT JOIN memory_vectors v ON v.id=n.id
            WHERE n.owner=? AND n.state='active' AND (expires IS NULL OR expires>?)`).get(owner, now)!
        return { ...counts, fts: this.index.fts, qdrant: this.available, status }
    }

    reset(owner: string) {
        this.qdrantBackoff.delete(owner)
        this.db.query('DELETE FROM memory_vectors WHERE owner=?').run(owner)
    }

    private async request(model: string, suffix: string, method: string, body: unknown, signal: AbortSignal) {
        if (!this.url || !/^[a-f0-9]{64}$/.test(model)) throw Error('Unavailable')
        const key = process.env.SHAPI_MEMORY_QDRANT_KEY
        const response = await fetch(this.url + '/collections/shapi_' + model + suffix, {
            method, signal, redirect: 'error', headers: { 'content-type': 'application/json', ...(key ? { 'api-key': key } : {}) },
            body: JSON.stringify(body)
        })
        if (!response.ok) {
            await response.body?.cancel()
            if (!suffix && response.status === 409) return
            if (response.status === 404) {
                this.initialized.delete(model)
                this.db.query('UPDATE memory_vectors SET remote=0 WHERE model=?').run(model)
                if (suffix.startsWith('/points/delete')) return
            }
            throw Error('Vector service unavailable')
        }
        if (!response.body) throw Error('Invalid vector result')
        const reader = response.body.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        while (true) {
            const { value, done } = await reader.read()
            if (done) break
            if ((size += value.byteLength) > 128 * 1024) {
                await reader.cancel()
                throw Error('Invalid vector result')
            }
            chunks.push(value)
        }
        return JSON.parse(Buffer.concat(chunks).toString()) as unknown
    }

    // Durable deletion queue; never trust a point without an active local row.
    async purge(now = Date.now()) {
        if (this.purging) return
        this.purging = true
        try {
            this.db.query('DELETE FROM memory_vectors WHERE id IN (SELECT id FROM memory_notes WHERE expires<=?)').run(now)
            if (!this.url) return
            const group = this.db.query<{ model: string }, []>('SELECT model FROM memory_purge LIMIT 1').get()
            if (!group) return
            const points = this.db.query<{ point: string }, [string]>(
                'SELECT point FROM memory_purge WHERE model=? LIMIT 128').all(group.model).map(row => row.point)
            await this.request(group.model, '/points/delete?wait=true', 'POST', { points }, AbortSignal.timeout(2000))
            this.db.query('DELETE FROM memory_purge WHERE point IN (SELECT value FROM json_each(?))').run(JSON.stringify(points))
        } catch { /* retry on the next sweep */ } finally { this.purging = false }
    }

    private rows(owner: string, model: string, buckets: string[], remote: boolean) {
        return this.db.query<Row, [string, string, string, number, number, number]>(`
            SELECT v.id,n.bucket,v.point,v.vector FROM memory_vectors v JOIN memory_notes n ON v.id=n.id
            WHERE v.owner=? AND v.model=? AND n.bucket IN (SELECT value FROM json_each(?))
            AND (n.expires IS NULL OR n.expires>?) AND v.remote<=? ORDER BY n.seq DESC LIMIT ?
        `).all(owner, model, JSON.stringify(buckets), Date.now(), remote ? 0 : 1, remote ? 24 : 1024)
    }

    private async remote(owner: string, model: string, buckets: string[], q: Float32Array, signal: AbortSignal) {
        if (!this.initialized.has(model)) {
            await this.request(model, '', 'PUT', { vectors: { size: q.length, distance: 'Cosine' } }, signal)
            this.initialized.add(model)
        }
        const batch = this.rows(owner, model, buckets, true)
        if (batch.length) {
            const points = batch.map(row => ({ id: row.point, vector: [...vector(row.vector)], payload: { bucket: row.bucket } }))
            // -1 means attempted: a timeout can still leave a point on the server.
            this.db.query('UPDATE memory_vectors SET remote=-1 WHERE point IN (SELECT value FROM json_each(?))')
                .run(JSON.stringify(batch.map(row => row.point)))
            try {
                await this.request(model, '/points?wait=true', 'PUT', { points }, signal)
            } finally {
                for (const row of batch) {
                    const exists = this.db.query('SELECT 1 FROM memory_vectors WHERE point=?').get(row.point)
                    if (!exists) this.db.query('INSERT OR IGNORE INTO memory_purge VALUES(?,?)').run(row.point, model)
                }
            }
            this.db.query('UPDATE memory_vectors SET remote=1 WHERE point IN (SELECT value FROM json_each(?))')
                .run(JSON.stringify(batch.map(row => row.point)))
        }
        const result = matches.parse(await this.request(model, '/points/query', 'POST', {
            query: [...q], limit: 32, with_payload: false, with_vector: false,
            filter: { must: [{ key: 'bucket', match: { any: buckets } }] }
        }, signal))
        const scores = new Map<string, number>()
        for (const { id, score } of result.result.points) {
            const row = this.db.query<{ id: string }, [string, string, string]>(
                'SELECT id FROM memory_vectors WHERE point=? AND owner=? AND model=?').get(id, owner, model)
            if (row) scores.set(row.id, score)
        }
        return scores
    }

    private local(owner: string, model: string, buckets: string[], q: Float32Array, overlay?: Map<string, Float32Array>) {
        const scores = new Map<string, number>()
        const compare = (id: string, v: Float32Array) => {
            if (v.length !== q.length) return
            let score = 0
            for (let i = 0; i < v.length; i++) score += q[i] * v[i]
            if (score > 0.5) scores.set(id, score)
        }
        for (const row of this.rows(owner, model, buckets, false)) {
            if (!overlay?.has(row.id)) compare(row.id, vector(row.vector))
        }
        overlay?.forEach((value, id) => compare(id, value))
        return new Map([...scores].sort((a, b) => b[1] - a[1]).slice(0, 32))
    }

    async search({ owner, backend, project, context, text, embed, current, signal, readOnly }: RecallRequest): Promise<MemoryMatches> {
        const empty: MemoryMatches = { scores: new Map(), status: 'idle' }
        if (!embed) return empty
        const source = JSON.stringify([owner, project.machineId])
        const model = this.models.get(source) ?? 'unknown'
        const buckets = scopeKeys(owner, project, context)
        const missing = this.index.scoped(owner, project, context, Date.now(), { missing: model, limit: 13 })
        if (!missing.length && !this.index.scoped(owner, project, context, Date.now(), { limit: 1 }).length) return empty
        if (signal.aborted || !current()) return empty
        const texts = [text, ...missing.slice(0, 12).map(n => n.text)]
        const gate = this.costs.policies.begin(owner, 'retrieval')
        if (!gate) return empty
        let result: ReturnType<typeof MemoryEmbeddingResultSchema.parse>
        try {
            // Threshold previews are strictly read-only. Never bypass a cap
            // with a call whose cost cannot be written to the ledger.
            if (readOnly && (gate.policy.dailyCalls || gate.policy.dailyUsd || gate.policy.monthlyUsd)) return empty
            result = MemoryEmbeddingResultSchema.parse(await embed({ path: context.path, texts }))
            if (!readOnly) this.costs.record({ owner, feature: 'retrieval' }, result)
        } finally {
            gate.finish()
        }
        if (signal.aborted || !current()) return empty
        if (result.vectors.length !== texts.length || result.vectors.some(v => v.length !== result.vectors[0].length)) {
            throw Error('Embedding shape mismatch')
        }
        const vectors = result.vectors.map(unit)
        const q = vectors[0]
        const status = missing.length > 12 ? 'partial' : 'ready'
        if (readOnly) {
            // Never warm the durable index, publish points to Qdrant or change
            // the active model on behalf of a settings preview.
            const overlay = new Map<string, Float32Array>()
            const batch = missing.slice(0, 12)
            const fresh = batch.length
                ? this.index.scoped(owner, project, context, Date.now(), { ids: batch.map(note => note.id) }) : []
            for (const [i, note] of batch.entries()) {
                if (!fresh.some(row => row.id === note.id && row.revision === note.revision)) throw Error('Memory changed')
                overlay.set(note.id, vectors[i + 1])
            }
            return { source: 'cosine', embedding: result.provider,
                scores: this.local(owner, result.model, buckets, q, overlay), status }
        }
        this.models.set(source, result.model)
        this.db.transaction(() => {
            for (const [i, note] of missing.slice(0, 12).entries()) {
                if (this.index.find(owner, note.id)?.revision !== note.revision) continue
                const previous = this.db.query<{ model: string }, [string]>('SELECT model FROM memory_vectors WHERE id=?').get(note.id)
                if (previous?.model === result.model) continue
                this.db.query('DELETE FROM memory_vectors WHERE id=?').run(note.id)
                this.db.query('INSERT INTO memory_vectors(id,owner,model,point,vector) VALUES(?,?,?,?,?)')
                    .run(note.id, owner, result.model, crypto.randomUUID(), new Uint8Array(vectors[i + 1].buffer))
            }
        }).immediate()
        if (backend === 'qdrant') {
            if ((this.qdrantBackoff.get(owner) ?? 0) <= Date.now()) {
                try {
                    return { source: 'qdrant', embedding: result.provider, scores: await this.remote(owner, result.model, buckets, q, signal), status }
                } catch {
                    if (signal.aborted || !current()) return empty
                    this.qdrantBackoff.set(owner, Date.now() + 30_000)
                }
            }
            return { source: 'cosine', embedding: result.provider, scores: this.local(owner, result.model, buckets, q), status: 'fallback' }
        }
        return { source: 'cosine', embedding: result.provider, scores: this.local(owner, result.model, buckets, q), status }
    }
}
