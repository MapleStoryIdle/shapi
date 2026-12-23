import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { RuleError } from '../../store/eventRules'
import { AutomationActionSchema, AutomationConfigSchema, EventRuleConfigSchema, RulePreviewSchema, RuleToggleSchema } from '@hapi/protocol/schemas'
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
    app.onError((err, c) => err instanceof AutomationError || err instanceof RuleError
        ? c.json({ code: err.message }, err.message === 'missing' ? 404 : 409)
        : c.json({ code: 'failed' }, 500))
    app.get('/', c => c.json(service.index(c.get('namespace'))))
    app.post('/preview-delivery', async c => {
        if (c.get('userId') !== 1 || c.get('accessKind') !== 'web' || c.get('authMethod') !== 'cookie'
            || !c.get('webSessionId')) return c.json({ code: 'forbidden' }, 403)
        const input = AutomationConfigSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        return c.json(service.previewDelivery(c.get('namespace'), input.data))
    })
    app.get('/session/:sessionId', c => {
        const id = AutomationConfigSchema.shape.sourceSessionId.safeParse(c.req.param('sessionId'))
        if (!id.success) return c.json({ code: 'invalid' }, 400)
        return c.json(service.index(c.get('namespace'), id.data))
    })
    const rules = service.rules
    app.use('/rules/*', async (c, next) => {
        if (c.get('accessKind') === 'runner') return c.json({ code: 'forbidden' }, 403)
        return next()
    })
    app.get('/rules', c => c.json(rules.index(c.get('namespace'))))
    app.get('/rules/options', c => {
        const session = AutomationConfigSchema.shape.sourceSessionId.optional().safeParse(c.req.query('sessionId'))
        if (!session.success) return c.json({ code: 'invalid' }, 400)
        return c.json(rules.options(c.get('namespace'), session.data))
    })
    app.get('/rules/:id/history', c => {
        const before = c.req.query('before')
        if (before !== undefined && (!Number.isSafeInteger(Number(before)) || Number(before) <= 0)) return c.json({ code: 'invalid' }, 400)
        return c.json(rules.history(c.get('namespace'), c.req.param('id'), before ? Number(before) : undefined))
    })
    app.post('/rules/preview/:id?', async c => {
        const input = RulePreviewSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        return c.json(rules.preview(c.get('namespace'), input.data.config, input.data.taskId, c.req.param('id')))
    })
    app.post('/rules/save/:id?', async c => {
        const input = EventRuleConfigSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        rules.save(c.get('namespace'), input.data, c.req.param('id'))
        return c.json({ ok: true })
    })
    app.post('/rules/:id/toggle', async c => {
        const input = RuleToggleSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ code: 'invalid' }, 400)
        rules.toggle(c.get('namespace'), c.req.param('id'), input.data.enabled)
        return c.json({ ok: true })
    })
    app.delete('/rules/:id', c => {
        rules.remove(c.get('namespace'), c.req.param('id'))
        return c.json({ ok: true })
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
