import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { DataImportSchema, DataQuerySchema, DATA_VIEW_LIMIT } from '@hapi/protocol/schemas'
import { matching, queryData, toCsv } from '@hapi/protocol/dataView'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'

export function createDataViewRoutes(store: Store) {
    const app = new Hono<WebAppEnv>()
    const db = store.dataViews
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'private, no-store')
        return next()
    })
    app.get('/', c => c.json(db.list(c.get('namespace'))))
    app.post('/', bodyLimit({ maxSize: DATA_VIEW_LIMIT * 2 + 8192 }), async c => {
        const input = DataImportSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid import' }, 400)
        try {
            return c.json(db.create(c.get('namespace'), null, input.data), 201)
        } catch {
            return c.json({ error: 'Invalid data or quota exceeded' }, 400)
        }
    })
    app.get('/:id', c => {
        const card = db.get(c.get('namespace'), c.req.param('id'))
        return card ? c.json(card) : c.notFound()
    })
    app.patch('/:id', bodyLimit({ maxSize: 1024 }), async c => {
        const input = z.object({ favorite: z.boolean() }).safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid favorite' }, 400)
        const ns = c.get('namespace'), id = c.req.param('id')
        if (!db.get(ns, id)) return c.notFound()
        return c.json(db.favorite(ns, id, input.data.favorite))
    })
    app.delete('/:id', c => db.delete(c.get('namespace'), c.req.param('id')) ? c.json({ ok: true }) : c.notFound())
    app.get('/:id/source', c => {
        const view = db.read(c.get('namespace'), c.req.param('id'))
        return view ? c.json({ source: view.source() }) : c.notFound()
    })
    app.post('/:id/query', bodyLimit({ maxSize: 65536 }), async c => {
        const parsed = DataQuerySchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid query' }, 400)
        const view = db.read(c.get('namespace'), c.req.param('id'))
        if (!view) return c.notFound()
        const format = c.req.query('export')
        if (format === 'csv' || format === 'json') {
            const rows = matching(view.data, parsed.data).map(r => r.row)
            return c.json({ source: format === 'csv' ? toCsv(rows, view.data.columns) : JSON.stringify(rows) })
        }
        return c.json(queryData(view.data, parsed.data, view.card.groupBy))
    })
    return app
}
