import { Hono, type Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { WechatLoginPollSchema, WechatPairingConfirmSchema, WechatPairingRequestSchema } from '@hapi/protocol/schemas'
import type { WechatManager, WechatWebOwner } from '../../wechat/manager'
import type { WebAppEnv } from '../middleware/auth'

const path = '/settings/wechat'

export function createWechatRoutes(
    manager?: WechatManager | null, notifyPushChannels?: (namespace: string) => void
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    if (!manager) return app
    app.use(path, authorize)
    app.use(`${path}/*`, authorize)

    app.get(path, c => {
        const owner = webOwner(c)
        return c.json(manager.status(owner))
    })
    app.get(`${path}/sessions`, c => c.json({ sessions: manager.sessions(webOwner(c).namespace) }))
    app.post(`${path}/login`, async c => {
        const owner = webOwner(c)
        if (!await manager.beginLogin(owner)) return c.json({ error: '微信已连接，或另一个网页正在扫码。' }, 409)
        return c.json(manager.status(owner))
    })
    app.post(`${path}/login/poll`, async c => {
        const owner = webOwner(c)
        const data = WechatLoginPollSchema.safeParse(await c.req.json().catch(() => null))
        if (!data.success) return c.json({ error: '无效的微信确认请求。' }, 400)
        await manager.pollLogin(owner, data.data.pin)
        return c.json(manager.status(owner))
    })
    app.post(`${path}/pairing`, async c => {
        const owner = webOwner(c)
        const data = WechatPairingRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!data.success) return c.json({ error: '请选择 Codex 会话。' }, 400)
        if (!manager.beginPairing(owner, data.data.sessionId)) return c.json({ error: '请确认微信已连接，且会话由 SHAPI 远程控制。' }, 409)
        return c.json(manager.status(owner))
    })
    app.post(`${path}/pairing/confirm`, async c => {
        const owner = webOwner(c)
        const data = WechatPairingConfirmSchema.safeParse(await c.req.json().catch(() => null))
        if (!data.success) return c.json({ error: '无效的绑定确认。' }, 400)
        if (!manager.confirm(owner, data.data.pairingId)) return c.json({ error: '绑定未确认或已过期。' }, 409)
        notifyPushChannels?.(owner.namespace)
        return c.json(manager.status(owner))
    })
    app.delete(`${path}/pairing`, c => {
        const owner = webOwner(c)
        manager.unbind(owner.namespace)
        notifyPushChannels?.(owner.namespace)
        return c.json(manager.status(owner))
    })
    app.delete(path, c => {
        const owner = webOwner(c)
        manager.disconnect(owner.namespace)
        notifyPushChannels?.(owner.namespace)
        return c.json(manager.status(owner))
    })
    return app
}

const authorize = createMiddleware<WebAppEnv>(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const webSessionId = c.get('webSessionId')
    if (c.get('authMethod') !== 'cookie' || !webSessionId) return c.json({ error: '请直接打开 Hub 网页并登录工作区。' }, 403)
    return next()
})

function webOwner(c: Context<WebAppEnv>): WechatWebOwner {
    // The browser-session middleware has already required a nonempty webSessionId.
    return { namespace: c.get('namespace'), webSessionId: c.get('webSessionId') ?? '' }
}
