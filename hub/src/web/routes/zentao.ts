import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ZenCommandSchema, ZenHookSchema } from '@hapi/protocol/schemas'
import type { WebAppEnv } from '../middleware/auth'
import type { ZenService } from '../../zentao/service'
import type { ZenStore } from '../../store/zentao'

export function zenHooks(store: ZenStore) {
    const app = new Hono()
    const limits = new Map<string, { at: number, count: number }>()
    app.post('/:token', bodyLimit({ maxSize: 65536 }), async c => {
        const ns = store.lookup(c.req.param('token'))
        if (!ns) return c.notFound()
        const now = Date.now()
        let bucket = limits.get(ns)
        if (!bucket || now - bucket.at >= 60000) limits.set(ns, bucket = { at: now, count: 0 })
        if (++bucket.count > 240) return c.json({ accepted: false }, 429)
        const hook = ZenHookSchema.safeParse(await c.req.json().catch(() => null))
        if (!hook.success) return c.json({ accepted: false }, 400)
        if (store.lookup(c.req.param('token')) !== ns) return c.notFound()
        store.atomic(() => store.receive(ns, hook.data.objectID, hook.data.action, now))
        return c.json({ accepted: true }, 202)
    })
    return app
}

export function zenRoutes(service: ZenService) {
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        c.header('Cache-Control', 'no-store')
        return next()
    })
    app.get('/status', c => c.json(service.status(c.get('namespace'))))
    app.get('/', c => c.json(service.dashboard(c.get('namespace'))))
    app.post('/', bodyLimit({ maxSize: 65536 }), async c => {
        if (!c.req.header('content-type')?.includes('application/json')) return c.json({ error: 'invalid' }, 415)
        const input = ZenCommandSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'invalid' }, 400)
        return c.json(await service.command(c.get('namespace'), input.data))
    })
    return app
}
