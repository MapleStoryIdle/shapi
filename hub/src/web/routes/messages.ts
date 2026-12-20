import type { InjectionPlan } from '../../store/growth'
import { exactMemory } from '../../store/memorySaveIntents'
import { autoRecall } from './autoRecall'
import { Hono } from 'hono'
import { MessagesQuerySchema, SendMessageRequestSchema } from '@hapi/protocol'
import { ManagedCodexFollowUpRequestSchema } from '@hapi/protocol/schemas'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'
import { ensureManagedSkillForSession } from '../../managedSkills'
import type { Store } from '../../store'

export function createMessagesRoutes(getSyncEngine: () => SyncEngine | null, store?: Store): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/sessions/:id/messages', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId

        const parsed = MessagesQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query', issues: parsed.error.flatten() }, 400)
        }

        const limit = parsed.data.limit ?? 50
        const before = parsed.data.beforeAt !== undefined && parsed.data.beforeSeq !== undefined
            ? { at: parsed.data.beforeAt, seq: parsed.data.beforeSeq }
            : null
        const after = parsed.data.afterAt !== undefined && parsed.data.afterSeq !== undefined
            ? { at: parsed.data.afterAt, seq: parsed.data.afterSeq }
            : null
        // The web client uses this endpoint to repair SSE gaps. Prevent an
        // intermediary or service worker from returning an older snapshot.
        c.header('Cache-Control', 'no-store, no-cache, must-revalidate')
        c.header('Pragma', 'no-cache')
        return c.json(engine.getMessagesPage(sessionId, { limit, before, after }))
    })

    app.delete('/sessions/:id/messages/:messageId', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId
        const messageId = c.req.param('messageId')

        const result = await engine.cancelQueuedMessage(sessionId, messageId)
        return c.json(result)
    })

    app.post('/sessions/:id/codex-follow-up', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const target = requireSessionFromParam(c, engine)
        if (target instanceof Response) return target
        const request = ManagedCodexFollowUpRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid Codex follow-up' }, 400)

        try {
            const status = await engine.sendManagedCodexFollowUp(target.sessionId, request.data)
            return c.json({ status })
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : 'Failed to send Codex follow-up' }, 409)
        }
    })

    app.post('/sessions/:id/messages', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const sessionResult = requireSessionFromParam(c, engine)
        if (sessionResult instanceof Response) {
            return sessionResult
        }
        const sessionId = sessionResult.sessionId
        if (!sessionResult.session.active && !sessionResult.session.metadata?.codexHibernated
            && !engine.waitForCodexAdoption?.(sessionId)) {
            return c.json({ error: 'Session is inactive', code: 'session_inactive' }, 409)
        }

        const body = await c.req.json().catch(() => null)
        const parsed = SendMessageRequestSchema.safeParse(body)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body', issues: parsed.error.flatten() }, 400)
        }

        // Require text or attachments
        if (!parsed.data.text && (!parsed.data.attachments || parsed.data.attachments.length === 0)) {
            return c.json({ error: 'Message requires text or attachments' }, 400)
        }

        try {
            await ensureManagedSkillForSession(
                engine,
                sessionId,
                parsed.data.text,
                store ? { store, namespace: c.get('namespace') } : undefined
            )
            const { machineId, path, controlOwner } = sessionResult.session.metadata ?? {}
            const { text, memoryTicket } = parsed.data
            let memory: InjectionPlan | undefined
            const auto = c.get('authMethod') === 'cookie' && c.get('accessKind') === 'web' && c.get('userId') === 1
                && !parsed.data.scheduledAt && !parsed.data.attachments?.length && !parsed.data.localId?.includes(':')
            if (store?.growth && machineId && path && controlOwner !== 'external' && (auto || memoryTicket)) {
                const owner = { namespace: c.get('namespace'), workspaceId: c.get('workspaceId'), userId: c.get('userId') }
                if (memoryTicket) memory = { owner, machineId, path, sessionId, ticket: memoryTicket }
                else if (auto && exactMemory(text) && store.growth.learningEnabled(owner)) {
                    const context = await Promise.race([
                        engine.projectMemoryContext(owner.namespace, machineId, path).catch(() => undefined),
                        new Promise<undefined>(resolve => AbortSignal.timeout(450).addEventListener('abort', () => resolve(undefined), { once: true }))
                    ])
                    if (context && !context.uncertain && context.path === path) {
                        memory = { owner, machineId, path, sessionId, context, remember: true }
                    }
                } else memory = await autoRecall(store.growth, engine, owner, { machineId, path }, text, sessionId, parsed.data.localId)
            }
            await engine.sendMessage(sessionId, {
                ...(memory ? { memory } : {}),
                text,
                localId: parsed.data.localId,
                attachments: parsed.data.attachments,
                sentFrom: 'webapp',
                scheduledAt: parsed.data.scheduledAt
            })
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Failed to send message'
            return c.json({ error: message }, 409)
        }
        return c.json({ ok: true })
    })

    return app
}
