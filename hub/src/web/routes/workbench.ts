import { z } from 'zod'
import { BriefActionSchema, WorkEvidenceReviewInputSchema } from '@hapi/protocol/schemas'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { CreateWorkTasksSchema, HandoffTurnsInputSchema, WorkCoordinationSchema, WorkDraftInputSchema, WorkHandoffInputSchema, WorkPlanInputSchema, WorkScheduleSchema, WorkWindowSchema } from '@hapi/protocol/schemas'
import type { Automations } from '../../workbench/automations'
import type { WorkReports } from '../../workbench/reports'
import { WorkAssistantError, type WorkAssistant } from '../../workbench/assistant'
import { WorkTaskError, type WorkTasks } from '../../workbench/tasks'
import type { WorkMetrics } from '../../workbench/metrics'
import type { WebAppEnv } from '../middleware/auth'

export type Workbench = {
    metrics: Pick<WorkMetrics, 'day' | 'conflicts'>
    tasks: Pick<WorkTasks, 'create' | 'list' | 'cancel' | 'approve' | 'retry' | 'reviewEvidence'>
    assistant: Pick<WorkAssistant, 'draft' | 'handoff' | 'handoffTurns' | 'handoffTargets' | 'plan' | 'coordinate' | 'links'>
    automations?: Automations
    briefs?: import('../../workbench/briefs').Briefs
    reports?: WorkReports
}

export function createWorkbenchRoutes({ metrics, tasks, assistant, reports, briefs }: Workbench): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.use('*', bodyLimit({ maxSize: 640 * 1024, onError: c => c.json({ error: 'Request too large' }, 413) }))
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.req.method === 'POST' && !c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
            return c.json({ error: 'Use application/json' }, 415)
        }
        return next()
    })
    app.onError((error, c) => {
        if (error instanceof WorkTaskError) return c.json({ error: error.message }, 400)
        if (error instanceof WorkAssistantError) return c.json({ error: error.message, sessionId: error.sessionId }, 409)
        return c.json({ error: 'Operation failed' }, 500)
    })

    if (briefs) {
        app.get('/brief', async c => {
            const date = z.iso.date().optional().safeParse(c.req.query('day'))
            if (!date.success) return c.json({ error: 'Invalid date' }, 400)
            return c.json(await briefs.view({
                namespace: c.get('namespace'), workspaceId: c.get('workspaceId'), userId: c.get('userId')
            }, Date.now(), undefined, date.data, c.req.query('status') === '1'))
        })
        app.post('/brief', async c => {
            const parsed = BriefActionSchema.safeParse(await c.req.json<unknown>().catch(() => null))
            if (!parsed.success) return c.json({ error: 'Invalid brief action' }, 400)
            const namespace = c.get('namespace')
            if (parsed.data.action === 'settings' && reports?.get(namespace).schedule) reports.configure(namespace, null)
            return c.json(await briefs.view({
                namespace, workspaceId: c.get('workspaceId'), userId: c.get('userId')
            }, Date.now(), parsed.data))
        })
    }
    app.get('/day', c => {
        const range = WorkWindowSchema.safeParse({ from: Number(c.req.query('from')), to: Number(c.req.query('to')) })
        if (!range.success) return c.json({ error: 'Invalid time window' }, 400)
        return c.json(metrics.day(c.get('namespace'), range.data.from, range.data.to))
    })
    app.get('/conflicts', c => c.json({ conflicts: metrics.conflicts(c.get('namespace')) }))
    app.post('/coordinate', async c => {
        const parsed = WorkCoordinationSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid coordination' }, 400)
        const input = parsed.data
        const namespace = c.get('namespace')
        if (!metrics.conflicts(namespace).some(row => row.machineId === input.machineId && row.path === input.path
            && row.sessionIds.includes(input.ownerId) && row.sessionIds.includes(input.notifyId))) {
            return c.json({ error: 'Conflict no longer active' }, 409)
        }
        return c.json(await assistant.coordinate(namespace, input))
    })
    app.get('/links/:id', c => c.json({ links: assistant.links(c.get('namespace'), c.req.param('id')) }))
    if (reports) {
        app.get('/report', c => c.json(reports.get(c.get('namespace'))))
        app.post('/report', async c => {
            const parsed = WorkScheduleSchema.nullable().safeParse(await c.req.json<unknown>().catch(() => undefined))
            if (!parsed.success) return c.json({ error: 'Invalid schedule' }, 400)
            return c.json(reports.configure(c.get('namespace'), parsed.data))
        })
    }
    app.post('/plan', async c => {
        const parsed = WorkPlanInputSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid work plan request' }, 400)
        return c.json(await assistant.plan(c.get('namespace'), parsed.data, c.req.raw.signal))
    })
    app.get('/tasks', c => c.json({ tasks: tasks.list(c.get('namespace')) }))
    app.post('/tasks', async c => {
        const parsed = CreateWorkTasksSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid work task batch' }, 400)
        return c.json({ tasks: tasks.create(c.get('namespace'), parsed.data, 'workbench') }, 201)
    })
    app.post('/tasks/:id/cancel', c => {
        if (!tasks.cancel(c.get('namespace'), c.req.param('id'))) return c.json({ error: 'Task not waiting' }, 409)
        return c.json({ ok: true })
    })
    app.post('/tasks/:id/approve', c => {
        if (!tasks.approve(c.get('namespace'), c.req.param('id'))) return c.json({ error: 'Approval no longer available' }, 409)
        return c.json({ ok: true })
    })
    app.post('/tasks/:id/evidence-review', bodyLimit({
        maxSize: 4_096, onError: c => c.json({ error: 'Request too large' }, 413)
    }), async c => {
        // Only the workspace's authenticated Web session can make this decision.
        // Runner and bearer credentials must never approve evidence.
        if (c.get('userId') !== 1 || c.get('authMethod') !== 'cookie' || c.get('accessKind') !== 'web' || !c.get('webSessionId')) {
            return c.json({ error: 'Workspace browser session required' }, 403)
        }
        const parsed = WorkEvidenceReviewInputSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid evidence review' }, 400)
        if (!tasks.reviewEvidence(c.get('namespace'), c.req.param('id'), parsed.data)) {
            return c.json({ error: 'Evidence review no longer available' }, 409)
        }
        return c.json({ ok: true })
    })
    app.post('/tasks/:id/retry', c => {
        if (!tasks.retry(c.get('namespace'), c.req.param('id'))) return c.json({ error: 'Task cannot be retried' }, 409)
        return c.json({ ok: true })
    })
    app.post('/draft', async c => {
        const parsed = WorkDraftInputSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid summary request' }, 400)
        return c.json(await assistant.draft(c.get('namespace'), parsed.data, c.req.raw.signal))
    })
    app.post('/handoff/turns', async c => {
        const parsed = HandoffTurnsInputSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid handoff scope' }, 400)
        return c.json(await assistant.handoffTurns(c.get('namespace'), parsed.data, c.req.raw.signal))
    })
    app.get('/handoff/targets/:id', c => c.json(assistant.handoffTargets(c.get('namespace'), c.req.param('id'))))
    app.post('/handoff', async c => {
        const parsed = WorkHandoffInputSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid handoff request' }, 400)
        return c.json(await assistant.handoff(c.get('namespace'), parsed.data))
    })
    return app
}
