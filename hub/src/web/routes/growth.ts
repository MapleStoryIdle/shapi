import { GrowthActionSchema } from '@hapi/protocol/schemas'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { GrowthStore } from '../../store/growth'
import type { WebAppEnv } from '../middleware/auth'

export function createGrowthRoutes(growth: GrowthStore): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.use('*', bodyLimit({ maxSize: 128 * 1024, onError: c => c.json({ error: 'Request too large' }, 413) }))
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.req.method === 'POST' && !c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
            return c.json({ error: 'Use application/json' }, 415)
        }
        return next()
    })

    const owner = (c: Context<WebAppEnv>) => ({
        namespace: c.get('namespace'), workspaceId: c.get('workspaceId'), userId: c.get('userId')
    })
    app.get('/', c => c.json(growth.view(owner(c), c.req.query('active') === '1')))
    app.post('/', async c => {
        const parsed = GrowthActionSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid growth action' }, 400)
        if (!growth.apply(owner(c), parsed.data)) return c.json({ error: 'Growth item no longer available' }, 409)
        return c.json({ ok: true })
    })
    return app
}
