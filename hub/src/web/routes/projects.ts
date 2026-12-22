import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { ProjectCommandSchema, ProjectCreateSchema, ProjectInputSchema } from '@hapi/protocol/schemas'
import type { ProjectService } from '../../projects/service'
import { ProjectError, type ProjectStore } from '../../store/projects'
import { WorkAssistantError } from '../../workbench/assistant'
import { WorkTaskError } from '../../workbench/tasks'
import type { WebAppEnv } from '../middleware/auth'

const limit = bodyLimit({ maxSize: 32 * 1024 })
export function projectHooks(store: ProjectStore) {
    const app = new Hono()
    const rates = new Map<string, { until: number; count: number }>()
    app.post('/', limit, async c => {
        const token = /^Bearer ([\da-f]{64})$/.exec(c.req.header('authorization') ?? '')?.[1]
        if (!token) return c.notFound()
        const dest = store.lookup(token)
        if (!dest) return c.notFound()
        let rate = rates.get(dest.id)
        if (!rate || rate.until <= Date.now()) rates.set(dest.id, rate = { until: Date.now() + 60000, count: 0 })
        if (++rate.count > 60) return c.json({ accepted: false }, 429)
        if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ accepted: false }, 415)
        const input = ProjectInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ accepted: false }, 400)
        if (store.lookup(token)?.id !== dest.id) return c.notFound()
        try {
            const ticket = store.ingest(dest.ns, dest.id, input.data, true)
            return c.json({ accepted: true, ticket }, 202)
        } catch (error) {
            if (error instanceof ProjectError) return c.json({ accepted: false }, 409)
            throw error
        }
    })
    return app
}

export function projectRoutes(service: ProjectService) {
    const app = new Hono<WebAppEnv>()
    app.use('*', limit)
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        if (c.req.method === 'POST' && !c.req.header('content-type')?.startsWith('application/json')) {
            return c.json({ error: 'Use application/json' }, 415)
        }
        return next()
    })
    app.onError((error, c) => {
        if (error instanceof ProjectError || error instanceof WorkAssistantError || error instanceof WorkTaskError) {
            return c.json({ error: error.message }, 409)
        }
        return c.json({ error: 'Project operation failed' }, 500)
    })
    app.get('/', c => c.json(service.list(c.get('namespace'))))
    app.get('/:id', c => c.json(service.board(c.get('namespace'), c.req.param('id'), c.req.query('ticket'), c.req.query('progress') === '1')))
    app.post('/', async c => {
        const input = ProjectCreateSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid project' }, 400)
        if ('pmSessionId' in input.data && c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        return c.json(await service.create(c.get('namespace'), input.data), 201)
    })
    app.post('/:id', async c => {
        const input = ProjectCommandSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid project command' }, 400)
        if ((['automation', 'pm', 'syncRepositories', 'rotate', 'revoke', 'enablePipeline', 'disablePipeline'].includes(input.data.op)
            || c.req.query('pm') !== undefined || input.data.op === 'update' && input.data.boundPm !== undefined)
            && c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const ns = c.get('namespace')
        const id = c.req.param('id')
        if ((c.get('authMethod') !== 'cookie' || !c.get('webSessionId')) && service.needsWebSession(ns, id, input.data)) {
            return c.json({ error: '请在浏览器登录并确认 / Confirm in a signed-in browser' }, 403)
        }
        return c.json(await service.execute(ns, id, input.data, c.req.query('pm')))
    })
    return app
}
