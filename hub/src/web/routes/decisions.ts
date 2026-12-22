import { Hono, type Context } from 'hono'
import { ZodError } from 'zod'
import { randomUUID } from 'node:crypto'
import { DecisionRequestSchema, DecisionSubmissionSchema, decisionAnswersToLegacy, legacyQuestionToDecision } from '@hapi/protocol'
import type { DecisionRequest } from '@hapi/protocol'
import type { Store } from '../../store'
import type { WebAppEnv } from '../middleware/auth'
import type { Session, SyncEngine } from '../../sync/syncEngine'

const STATUS_VALUES: DecisionRequest['status'][] = ['pending', 'submitted', 'canceled', 'expired', 'failed']

function sessionExists(store: Store, namespace: string, sessionId: string): boolean {
    return store.sessions.getSessionByNamespace(sessionId, namespace) !== null
}

function invalidSubmission(c: Context<WebAppEnv>, message: string, issues?: unknown) {
    return c.json({ error: message, code: 'invalid_decision_submission', ...(issues ? { issues } : {}) }, 400)
}

function materializeLegacyDecisions(store: Store, namespace: string, workspaceId: string, session: Session): DecisionRequest[] {
    const decisions: DecisionRequest[] = []
    for (const [callId, pending] of Object.entries(session.agentState?.requests ?? {})) {
        let converted: DecisionRequest | null
        try {
            converted = legacyQuestionToDecision({
                decisionId: randomUUID(),
                id: callId,
                sessionId: session.id,
                tool: pending.tool,
                arguments: pending.arguments,
                createdAt: pending.createdAt,
            })
        } catch {
            converted = null
        }
        if (!converted) continue
        const existing = store.decisions.findByCallId(namespace, workspaceId, session.id, callId)
        if (existing) {
            decisions.push(existing)
            continue
        }
        try {
            decisions.push(store.decisions.create(namespace, workspaceId, converted))
        } catch (error) {
            // Another browser tab can materialize the same legacy request first.
            if (error instanceof Error && /UNIQUE|constraint/i.test(error.message)) {
                const raced = store.decisions.findByCallId(namespace, workspaceId, session.id, callId)
                if (raced) decisions.push(raced)
            } else {
                throw error
            }
        }
    }
    return decisions
}

export function createDecisionRoutes(store: Store, getSyncEngine: () => SyncEngine | null = () => null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.use('/sessions/:sessionId/decisions*', async (c, next) => {
        c.header('Cache-Control', 'private, no-store')
        return next()
    })

    app.post('/sessions/:sessionId/decisions', async c => {
        const namespace = c.get('namespace')
        const workspaceId = c.get('workspaceId')
        const sessionId = c.req.param('sessionId')
        if (!sessionId) return c.json({ error: 'Session id is required' }, 400)
        if (!sessionExists(store, namespace, sessionId)) return c.json({ error: 'Session not found' }, 404)
        const body = DecisionRequestSchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid decision request', code: 'invalid_decision_request', issues: body.error.flatten() }, 400)
        if (body.data.sessionId !== sessionId) return c.json({ error: 'Decision session does not match the route', code: 'decision_session_mismatch' }, 400)
        if (body.data.status !== 'pending' || body.data.resolvedAt !== null) {
            return c.json({ error: 'New decisions must be pending', code: 'invalid_decision_status' }, 400)
        }
        try {
            const decision = store.decisions.create(namespace, workspaceId, body.data)
            return c.json({ decision }, 201)
        } catch (error) {
            // The primary key makes retries safe to detect without leaking DB errors.
            if (error instanceof Error && /UNIQUE|constraint/i.test(error.message)) {
                return c.json({ error: 'Decision already exists', code: 'decision_exists' }, 409)
            }
            throw error
        }
    })

    app.get('/sessions/:sessionId/decisions', c => {
        const namespace = c.get('namespace')
        const workspaceId = c.get('workspaceId')
        const sessionId = c.req.param('sessionId')
        if (!sessionId) return c.json({ error: 'Session id is required' }, 400)
        if (!sessionExists(store, namespace, sessionId)) return c.json({ error: 'Session not found' }, 404)
        const liveSession = getSyncEngine()?.getSessionByNamespace(sessionId, namespace)
        if (liveSession) materializeLegacyDecisions(store, namespace, workspaceId, liveSession)
        const rawStatus = c.req.query('status')
        if (rawStatus !== undefined && !STATUS_VALUES.includes(rawStatus as DecisionRequest['status'])) {
            return c.json({ error: 'Invalid decision status', code: 'invalid_decision_status' }, 400)
        }
        const status = rawStatus as DecisionRequest['status'] | undefined
        return c.json({ decisions: store.decisions.list(namespace, workspaceId, sessionId, status) })
    })

    app.get('/sessions/:sessionId/decisions/:decisionId', c => {
        const namespace = c.get('namespace')
        const workspaceId = c.get('workspaceId')
        const sessionId = c.req.param('sessionId')
        const decisionId = c.req.param('decisionId')
        if (!sessionId || !decisionId) return c.json({ error: 'Decision path is incomplete' }, 400)
        if (!sessionExists(store, namespace, sessionId)) return c.json({ error: 'Session not found' }, 404)
        const liveSession = getSyncEngine()?.getSessionByNamespace(sessionId, namespace)
        if (liveSession) materializeLegacyDecisions(store, namespace, workspaceId, liveSession)
        const decision = store.decisions.get(namespace, workspaceId, sessionId, decisionId)
        return decision ? c.json({ decision }) : c.json({ error: 'Decision not found' }, 404)
    })

    const submit = async (c: Context<WebAppEnv>, expectedAction: 'submit' | 'cancel') => {
        const namespace = c.get('namespace')
        const workspaceId = c.get('workspaceId')
        const sessionId = c.req.param('sessionId')
        const decisionId = c.req.param('decisionId')
        if (!sessionId || !decisionId) return c.json({ error: 'Decision path is incomplete' }, 400)
        if (!sessionExists(store, namespace, sessionId)) return c.json({ error: 'Session not found' }, 404)
        const engine = getSyncEngine()
        const liveSession = engine?.getSessionByNamespace(sessionId, namespace)
        if (liveSession) materializeLegacyDecisions(store, namespace, workspaceId, liveSession)
        const body = DecisionSubmissionSchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return invalidSubmission(c, 'Invalid decision submission', body.error.flatten())
        if (body.data.requestId !== decisionId) return invalidSubmission(c, 'Decision ID does not match the route')
        if (body.data.action !== expectedAction) return invalidSubmission(c, `Expected ${expectedAction} action`)

        const storedDecision = store.decisions.get(namespace, workspaceId, sessionId, decisionId)
        if (!storedDecision) return c.json({ error: 'Decision not found' }, 404)
        const legacyRequest = storedDecision.source === 'compatibility' && storedDecision.callId
            ? liveSession?.agentState?.requests?.[storedDecision.callId]
            : undefined
        if (storedDecision.source === 'compatibility' && (!engine || !liveSession || !legacyRequest)) {
            return c.json({ error: 'Legacy permission is no longer connected', code: 'decision_resume_unavailable' }, 409)
        }

        try {
            const result = store.decisions.submit(
                namespace,
                workspaceId,
                sessionId,
                body.data,
                String(c.get('userId')),
            )
            if (result.kind === 'not_found') return c.json({ error: 'Decision not found' }, 404)
            if (result.kind === 'stale') return c.json({ error: 'Decision version is stale', code: 'decision_stale', decision: result.decision }, 409)
            if (result.kind === 'expired') return c.json({ error: 'Decision has expired', code: 'decision_expired', decision: result.decision }, 409)
            if (result.kind === 'conflict') return c.json({ error: 'Decision is already resolved', code: 'decision_already_resolved', decision: result.decision }, 409)
            if (result.kind === 'accepted' && storedDecision.source === 'compatibility' && engine && legacyRequest) {
                try {
                    if (body.data.action === 'cancel') {
                        await engine.denyPermission(sessionId, storedDecision.callId!, 'abort')
                    } else {
                        const answers = decisionAnswersToLegacy(storedDecision, legacyRequest.arguments, body.data.answers)
                        await engine.approvePermission(sessionId, storedDecision.callId!, undefined, undefined, 'approved', answers)
                    }
                } catch (error) {
                    store.decisions.markFailed(namespace, workspaceId, sessionId, storedDecision.id)
                    const message = error instanceof Error ? error.message : 'Failed to resume legacy permission'
                    return c.json({ error: message, code: 'decision_resume_failed' }, 502)
                }
            }
            return c.json({
                ok: true as const,
                decisionId: result.decision.id,
                status: result.kind,
                acceptedAt: result.acceptedAt,
            })
        } catch (error) {
            if (error instanceof ZodError) {
                return invalidSubmission(c, 'Decision answers failed server validation', error)
            }
            throw error
        }
    }

    app.post('/sessions/:sessionId/decisions/:decisionId/submit', c => submit(c, 'submit'))
    app.post('/sessions/:sessionId/decisions/:decisionId/cancel', c => submit(c, 'cancel'))
    return app
}

