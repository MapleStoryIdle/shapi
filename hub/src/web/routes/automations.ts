import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AutomationActionSchema, AutomationConfigSchema } from '@hapi/protocol/schemas'
import { AutomationError, type Automations } from '../../workbench/automations'
import type { WebAppEnv } from '../middleware/auth'

export function createAutomationRoutes(service: Automations) {
    const app = new Hono<WebAppEnv>()
    app.use('*', bodyLimit({ maxSize: 65536, onError: c => c.json({ code: 'invalid' }, 413) }))
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.req.method === 'POST' && !c.req.header('content-type')?.includes('application/json')) {
            return c.json({ code: 'invalid' }, 415)
        }
        return next()
    })
    app.onError((err, c) => err instanceof AutomationError
        ? c.json({ code: err.message }, err.message === 'missing' ? 404 : 409)
        : c.json({ code: 'failed' }, 500))
    app.get('/', c => c.json(service.index(c.get('namespace'))))
    app.get('/session/:sessionId', c => {
        const id = AutomationConfigSchema.shape.sourceSessionId.safeParse(c.req.param('sessionId'))
        if (!id.success) return c.json({ code: 'invalid' }, 400)
        return c.json(service.index(c.get('namespace'), id.data))
    })
    app.get('/:id', c => c.json(service.get(c.get('namespace'), c.req.param('id'))))
    app.post('/save/:id?', async c => {
        const input = AutomationConfigSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        return c.json(service.save(c.get('namespace'), input.data, c.req.param('id')))
    })
    app.post('/:id/action', async c => {
        const input = AutomationActionSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        return c.json(service.action(c.get('namespace'), c.req.param('id'), input.data))
    })
    app.delete('/:id', c => {
        service.remove(c.get('namespace'), c.req.param('id'))
        return c.json({ ok: true })
    })
    return app
}
