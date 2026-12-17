import { Hono } from 'hono'
import {
    DEFAULT_JEV_CONTEXT_FILTER_SETTINGS,
    JevContextFilterSettingsSchema
} from '@hapi/protocol/schemas'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'

/** Browser settings for the Runner-local Jev terminal context filter. */
export function createJevContextFilterRoutes(store: Store): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/plugins/jev-context-filter', c => {
        return c.json(store.jevContextFilter.get(c.get('namespace')))
    })

    app.put('/plugins/jev-context-filter', async c => {
        const parsed = JevContextFilterSettingsSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid Jev context filter setting' }, 400)
        return c.json(store.jevContextFilter.set(c.get('namespace'), parsed.data))
    })

    return app
}

/** CLI endpoint deliberately exposes a read-only fallback when a Hub is old. */
export function getJevContextFilterSettings(store: Store | undefined, namespace: string) {
    return store?.jevContextFilter.get(namespace) ?? { ...DEFAULT_JEV_CONTEXT_FILTER_SETTINGS }
}
