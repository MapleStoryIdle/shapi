import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { MfaWriteSchema } from '@hapi/protocol/schemas'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'

export function createMfaVaultRoutes(store: Store): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.use('/mfa/vault', async (c, next) => {
        c.header('Cache-Control', 'private, no-store')
        if (c.get('accessKind') !== 'web' || !c.get('workspaceId') || c.get('accessKeyId') === 'telegram') {
            return c.json({ error: 'Web workspace authentication required' }, 403)
        }
        return next()
    })
    app.get('/mfa/vault', c => {
        const known = Number(c.req.query('known') ?? -1)
        return c.json(store.mfaVault.get(c.get('workspaceId'), Number.isSafeInteger(known) ? known : -1))
    })
    app.put('/mfa/vault', bodyLimit({ maxSize: 530_000 }), async c => {
        const input = MfaWriteSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid encrypted vault' }, 400)
        const workspaceId = c.get('workspaceId')
        if (input.data.workspaceId !== workspaceId) return c.json({ error: 'Workspace changed' }, 403)
        if (!store.mfaVault.put(workspaceId, input.data)) return c.json({ error: 'Vault changed' }, 409)
        return c.json({ workspaceId, revision: input.data.revision + 1, vault: null })
    })
    return app
}
