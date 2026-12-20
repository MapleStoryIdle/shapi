import { PromptTemplateInputSchema } from '@hapi/protocol/schemas'
import { Hono } from 'hono'
import type { PromptTemplateStore } from '../../store/promptTemplates'
import type { WebAppEnv } from '../middleware/auth'

export function createPromptTemplateRoutes(store: PromptTemplateStore): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const path = '/prompt-templates'

    app.use(`${path}/*`, async (c, next) => {
        c.header('Cache-Control', 'no-store')
        await next()
    })
    app.get(path, c => c.json({ templates: store.list(c.get('namespace')) }))
    app.post(path, async c => {
        const input = PromptTemplateInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid prompt template' }, 400)
        return c.json(store.create(c.get('namespace'), input.data), 201)
    })
    app.put(`${path}/:id`, async c => {
        const input = PromptTemplateInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid prompt template' }, 400)
        const template = store.update(c.get('namespace'), c.req.param('id'), input.data)
        if (!template) return c.json({ error: 'Prompt template not found' }, 404)
        return c.json(template)
    })
    app.delete(`${path}/:id`, c => {
        if (!store.delete(c.get('namespace'), c.req.param('id'))) return c.json({ error: 'Prompt template not found' }, 404)
        return c.json({ ok: true })
    })
    app.post(`${path}/:id/use`, c => {
        const template = store.recordUse(c.get('namespace'), c.req.param('id'))
        if (!template) return c.json({ error: 'Prompt template not found' }, 404)
        return c.json(template)
    })
    return app
}
