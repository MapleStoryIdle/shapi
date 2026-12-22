import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'
import { dataCard, parseData, type ParsedData } from '@hapi/protocol/dataView'
import { DataCardSchema, type DataCard, type DataImport } from '@hapi/protocol/schemas'

export const DATA_VIEWS_SCHEMA = `
CREATE TABLE IF NOT EXISTS data_views (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0,
    card TEXT NOT NULL,
    source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_views_owner ON data_views(namespace, created_at DESC);
`
const lifetime = 24 * 3600_000
type RecordRow = { card: string; favorite: number }
function readCard(row: RecordRow): DataCard {
    return DataCardSchema.parse({ ...JSON.parse(row.card), favorite: !!row.favorite })
}

export class DataViewStore {
    private cache?: { id: string; data: ParsedData }
    private timer: ReturnType<typeof setInterval>

    constructor(private db: Database) {
        this.prune()
        this.timer = setInterval(() => this.prune(), 15 * 60_000)
        this.timer.unref()
    }

    close() {
        clearInterval(this.timer)
        this.cache = undefined
    }

    private prune() {
        const result = this.db.query('DELETE FROM data_views WHERE favorite=0 AND created_at<=?').run(Date.now() - lifetime)
        if (result.changes) this.cache = undefined
    }

    create(namespace: string, sessionId: string | null, input: DataImport): DataCard {
        this.prune()
        const usage = this.db.query('SELECT count(*) n, sum(length(CAST(source AS BLOB))) bytes FROM data_views WHERE namespace=?')
            .get(namespace) as { n: number; bytes: number | null }
        if (usage.n >= 200 || (usage.bytes ?? 0) + Buffer.byteLength(input.source) > 128 * 1024 * 1024) throw Error('Storage full')
        const data = parseData(input)
        const card = DataCardSchema.parse(dataCard(input, data, randomUUID(), sessionId))
        this.db.query('INSERT INTO data_views(id,namespace,created_at,card,source) VALUES(?,?,?,?,?)')
            .run(card.id, namespace, card.createdAt, JSON.stringify(card), input.source)
        this.cache = { id: card.id, data }
        return card
    }

    list(namespace: string) {
        this.prune()
        const rows = this.db.query('SELECT card,favorite FROM data_views WHERE namespace=? ORDER BY created_at DESC')
            .all(namespace) as RecordRow[]
        return rows.map(readCard)
    }

    get(namespace: string, id: string) {
        const row = this.db.query('SELECT card,favorite FROM data_views WHERE namespace=? AND id=? AND (favorite=1 OR created_at>?)')
            .get(namespace, id, Date.now() - lifetime) as RecordRow | null
        return row ? readCard(row) : null
    }

    read(namespace: string, id: string) {
        const card = this.get(namespace, id)
        if (!card) return null
        const source = () => (this.db.query('SELECT source FROM data_views WHERE namespace=? AND id=?')
            .get(namespace, id) as { source: string }).source
        if (this.cache?.id !== id) this.cache = { id, data: parseData({ ...card, source: source() }) }
        return { card, source, data: this.cache.data }
    }

    favorite(namespace: string, id: string, favorite: boolean) {
        this.db.query('UPDATE data_views SET favorite=? WHERE namespace=? AND id=? AND (favorite=1 OR created_at>?)')
            .run(Number(favorite), namespace, id, Date.now() - lifetime)
        return this.get(namespace, id)
    }

    delete(namespace: string, id: string) {
        if (this.cache?.id === id) this.cache = undefined
        return this.db.query('DELETE FROM data_views WHERE namespace=? AND id=?').run(namespace, id).changes === 1
    }
}
