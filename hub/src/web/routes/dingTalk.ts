import {
    DingTalkBindingIdSchema, DingTalkBotIdSchema, DingTalkBotInputSchema, DingTalkBotUpdateSchema,
    DingTalkPairingConfirmSchema, DingTalkPairingRequestSchema, DingTalkRetrySchema,
    type DingTalkBindingStatus, type DingTalkBotsResponse
} from '@hapi/protocol/schemas'
import { Hono, type Context } from 'hono'
import { canUseDingTalkSession } from '../../dingtalk/bridge'
import type { DingTalkManager } from '../../dingtalk/manager'
import type { Store } from '../../store'
import type { Session, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'

type Manager = Pick<DingTalkManager, 'connected' | 'reload' | 'pairings' | 'lastDelivery' | 'failuresFor' | 'retryDelivery'>
const BOTS_PATH = '/settings/dingtalk/bots'
const SESSION_PATH = '/sessions/:id/dingtalk'

function canConfigure(c: Context<WebAppEnv>): boolean {
    return c.get('authMethod') === 'cookie' && Boolean(c.get('webSessionId'))
}

export function createDingTalkRoutes(
    getEngine: () => SyncEngine | null, store: Store, manager?: Manager | null,
    notifyPushChannels?: (namespace: string) => void
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const listBots = (c: Context<WebAppEnv>): DingTalkBotsResponse => {
        const namespace = c.get('namespace')
        const canManage = Boolean(manager && canConfigure(c))
        return {
            bots: store.dingTalkBots.list(namespace).map(bot => ({ ...bot, connected: manager?.connected(namespace, bot.id) ?? false })),
            bindings: canManage ? store.dingTalkBindings.listActive(namespace) : [],
            canManage
        }
    }
    const status = (session: Session, browser = false): DingTalkBindingStatus => {
        const row = store.dingTalkBindings.forSession(session.namespace, session.id)
        return {
            failures: browser && row?.enabled && row.botId
                ? manager?.failuresFor(session.namespace, row.botId, session.id, row.bindingId) : undefined,
            delivery: row?.enabled && row.botId
                ? manager?.lastDelivery(session.namespace, row.botId, session.id, row.bindingId) : undefined,
            binding: row?.enabled && row.botId ? { botId: row.botId, mode: row.mode, name: row.name } : null,
            audience: row?.mode ?? null,
            eligible: canUseDingTalkSession(session)
        }
    }

    app.get(BOTS_PATH, c => {
        c.header('Cache-Control', 'no-store')
        return c.json(listBots(c))
    })
    app.post(BOTS_PATH, async c => {
        if (!manager || !canConfigure(c)) return c.json({ error: 'A browser session is required' }, 403)
        c.header('Cache-Control', 'no-store')
        const body = DingTalkBotInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid bot settings' }, 400)
        const namespace = c.get('namespace')
        try {
            const result = store.dingTalkBots.create(namespace, body.data)
            if (result !== 'ok') return c.json({ error: 'Bot cannot be added', code: `dingtalk_bot_${result}` }, 409)
            manager.reload(namespace, body.data.clientId)
            return c.json(listBots(c), 201)
        } catch {
            return c.json({ error: 'Could not save bot settings' }, 500)
        }
    })
    app.on(['PUT', 'DELETE'], `${BOTS_PATH}/:botId`, async c => {
        if (!manager || !canConfigure(c)) return c.json({ error: 'A browser session is required' }, 403)
        c.header('Cache-Control', 'no-store')
        const id = DingTalkBotIdSchema.safeParse(c.req.param('botId'))
        if (!id.success) return c.json({ error: 'Invalid bot' }, 400)
        const namespace = c.get('namespace')
        try {
            if (c.req.method === 'DELETE') {
                if (!store.dingTalkBots.remove(namespace, id.data)) return c.json({ error: 'Bot not found' }, 404)
                manager.pairings.cancelBot(namespace, id.data)
                manager.reload(namespace, id.data)
                notifyPushChannels?.(namespace)
            } else {
                const body = DingTalkBotUpdateSchema.safeParse(await c.req.json().catch(() => null))
                if (!body.success) return c.json({ error: 'Invalid bot settings' }, 400)
                if (!store.dingTalkBots.update(namespace, id.data, body.data)) return c.json({ error: 'Bot not found' }, 404)
                if (body.data.clientSecret !== undefined) manager.reload(namespace, id.data)
            }
            return c.json(listBots(c))
        } catch {
            return c.json({ error: 'Could not save bot settings' }, 500)
        }
    })

    app.delete('/settings/dingtalk/bindings/:bindingId', c => {
        if (!manager || !canConfigure(c)) return c.json({ error: 'A browser session is required' }, 403)
        c.header('Cache-Control', 'no-store')
        const id = DingTalkBindingIdSchema.safeParse(c.req.param('bindingId'))
        if (!id.success) return c.json({ error: 'Invalid binding' }, 400)
        const namespace = c.get('namespace')
        const sessionId = store.dingTalkBindings.unbindById(namespace, id.data)
        if (!sessionId) return c.json({ error: 'Binding not found' }, 404)
        manager.pairings.cancelSession(namespace, sessionId)
        getEngine()?.handleRealtimeEvent?.({ type: 'session-dingtalk-changed', namespace, sessionId })
        notifyPushChannels?.(namespace)
        return c.json(listBots(c))
    })

    app.on(['GET', 'DELETE'], SESSION_PATH, c => {
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine)
        if (target instanceof Response) return target
        c.header('Cache-Control', 'no-store')
        if (c.req.method === 'DELETE') {
            if (!manager || !canConfigure(c)) return c.json({ error: 'A browser session is required' }, 403)
            store.dingTalkBindings.unbind(target.session.namespace, target.sessionId)
            manager.pairings.cancelSession(target.session.namespace, target.sessionId)
            engine.handleRealtimeEvent?.({ type: 'session-dingtalk-changed', namespace: target.session.namespace, sessionId: target.sessionId })
            notifyPushChannels?.(target.session.namespace)
        }
        return c.json(status(target.session, canConfigure(c)))
    })

    app.post(`${SESSION_PATH}/retry`, async c => {
        c.header('Cache-Control', 'no-store')
        if (!manager || !canConfigure(c)) return c.json({ error: 'A browser session is required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine)
        if (target instanceof Response) return target
        const request = DingTalkRetrySchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid retry ticket' }, 400)
        const { session, sessionId } = target
        const row = store.dingTalkBindings.forSession(session.namespace, sessionId)
        if (!canUseDingTalkSession(session) || !row?.enabled || !row.botId
            || !await manager.retryDelivery(session.namespace, row.botId, sessionId, row.bindingId, request.data.ticket)) {
            return c.json({ error: 'Reply unavailable or busy' }, 409)
        }
        return c.json(status(session, true))
    })

    app.on(['GET', 'POST'], `${SESSION_PATH}/pairing`, async c => {
        const webSessionId = c.get('webSessionId')
        if (!manager || !canConfigure(c) || !webSessionId) return c.json({ error: 'Pairing unavailable' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine)
        if (target instanceof Response) return target
        const owner = { namespace: target.session.namespace, sessionId: target.sessionId, webSessionId }
        c.header('Cache-Control', 'no-store')
        if (c.req.method === 'GET') return c.json({ pairing: manager.pairings.status(owner) })
        if (!canUseDingTalkSession(target.session)) return c.json({ error: 'Use an active, remote Codex session' }, 409)
        const request = DingTalkPairingRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid pairing parameters' }, 400)
        const { mode, botId } = request.data
        if (!store.dingTalkBots.list(owner.namespace).some(bot => bot.id === botId)) return c.json({ error: 'Bot not found' }, 404)
        const previous = store.dingTalkBindings.forSession(owner.namespace, owner.sessionId)
        if (previous && (previous.mode !== mode || (mode === 'direct' && previous.botId !== botId))) {
            return c.json({ error: 'Use a separate session for a different chat type or direct owner', code: 'dingtalk_audience_locked' }, 409)
        }
        const pairing = manager.pairings.create(owner, request.data)
        return pairing ? c.json({ pairing }, 201) : c.json({ error: 'Too many pending pairings' }, 429)
    })
    app.post(`${SESSION_PATH}/pairing/confirm`, async c => {
        const webSessionId = c.get('webSessionId')
        if (!manager || !canConfigure(c) || !webSessionId) return c.json({ error: 'Pairing unavailable' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine)
        if (target instanceof Response) return target
        c.header('Cache-Control', 'no-store')
        if (!canUseDingTalkSession(target.session)) return c.json({ error: 'Use an active, remote Codex session' }, 409)
        const request = DingTalkPairingConfirmSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Confirmation is required' }, 400)
        const owner = { namespace: target.session.namespace, sessionId: target.sessionId, webSessionId }
        const result = manager.pairings.confirm(owner, request.data.pairingId)
        if (result !== 'bound') return c.json({ error: 'Could not confirm pairing', code: `dingtalk_${result}` }, 409)
        engine.handleRealtimeEvent?.({ type: 'session-dingtalk-changed', namespace: owner.namespace, sessionId: owner.sessionId })
        notifyPushChannels?.(owner.namespace)
        return c.json(status(target.session, true))
    })
    return app
}
