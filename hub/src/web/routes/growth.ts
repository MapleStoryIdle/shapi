import { BrowserLearningSchema, MemoryLibrarySchema, MemoryBrowseSchema, MemoryCheckSchema, type MemoryCheck, GrowthCostPeriodSchema, GrowthActionSchema, MemoryPreviewProjectSchema, type GrowthSaveResult, type GrowthProject, type MemoryContext } from '@hapi/protocol/schemas'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { keyOf } from '../../store/viewerKey'
import { CapabilityTrialDecisionSchema, MemoryAuditRequestSchema, MemoryHistoryEvaluationSchema, MemoryThresholdTestSchema } from '@hapi/protocol/schemas'
import { replayHistory } from '../../store/memoryReplay'
import type { GrowthStore } from '../../store/growth'
import type { WebAppEnv } from '../middleware/auth'

export function createGrowthRoutes(growth: GrowthStore,
    resolve?: (namespace: string, project: GrowthProject) => Promise<MemoryContext | undefined>,
    embed?: (namespace: string, machineId: string, input: import('@hapi/protocol/schemas').MemoryEmbeddingRequest) => Promise<unknown>
): Hono<WebAppEnv> {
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
    const mcpEligible = (c: Context<WebAppEnv>) => c.get('userId') === 1
        && c.get('accessKind') === 'web' && c.get('authMethod') === 'cookie'
    app.get('/memory-runtime', c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        return c.json(growth.memoryRuntime(owner(c)))
    })
    app.post('/search-audit', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const input = MemoryAuditRequestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid audit request' }, 400)
        const result = growth.searchAudit(owner(c), input.data)
        return result ? c.json(result) : c.json({ error: 'Audit unavailable' }, 403)
    })
    let replaying = false
    app.post('/history-evaluation', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const parsed = MemoryHistoryEvaluationSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid history request' }, 400)
        const user = owner(c)
        const { evaluation } = parsed.data
        if (evaluation && replaying) return c.json({ error: 'Replay busy' }, 429)
        const snapshot = growth.historyEvaluation(user, parsed.data)
        if (!snapshot) return c.json({ error: 'History unavailable' }, 404)
        if (!evaluation) return c.json(snapshot)
        if (snapshot.fingerprint !== evaluation.fingerprint) return c.json({ error: 'Snapshot changed' }, 409)
        if (evaluation.gold.length !== snapshot.draft.turns.length) return c.json({ error: 'Missing labels' }, 400)
        replaying = true
        try {
            const turns = snapshot.draft.turns.map((t, i) => ({ ...t, gold: evaluation.gold[i] }))
            const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(3000)])
            // A web request never runs an external model on historical text.
            const report = await replayHistory({ ...snapshot.draft, backend: 'local', turns }, undefined, signal)
            if (signal.aborted || growth.historyEvaluation(user, parsed.data)?.fingerprint !== snapshot.fingerprint) {
                return c.json({ error: 'Snapshot changed' }, 409)
            }
            return c.json({ coverage: snapshot.coverage, configuredBackend: snapshot.configuredBackend, report })
        } catch {
            return c.json({ error: 'Replay unavailable or invalid labels' }, 422)
        } finally { replaying = false }
    })
    app.get('/evolution', c => c.json(growth.learningPolicy(owner(c), c.req.query('tools') === '1')))
    app.get('/capability-observations', c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        return c.json(growth.capabilityLearning.observations(keyOf(owner(c))))
    })
    app.get('/capability-trials', c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const current = owner(c)
        return c.json(growth.learningEnabled(current) ? growth.capabilityLearning.list(keyOf(current)) : [])
    })
    app.post('/capability-trials', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const input = CapabilityTrialDecisionSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid trial decision' }, 400)
        const current = owner(c)
        if (!growth.learningEnabled(current) || !growth.capabilityLearning.decide(keyOf(current), input.data)) {
            return c.json({ error: 'Trial unavailable or changed' }, 409)
        }
        return c.json({ ok: true })
    })
    app.post('/evolution', async c => {
        if (c.get('accessKind') !== 'web' || c.get('authMethod') !== 'cookie') return c.json({ ok: false }, 403)
        const input = BrowserLearningSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ ok: false }, 400)
        return c.json({ ok: growth.feedbackSignal(owner(c), input.data) })
    })
    app.get('/costs', c => {
        const period = GrowthCostPeriodSchema.safeParse(c.req.query('period'))
        const offset = Number(c.req.query('offset') ?? '0')
        if (!period.success || !Number.isSafeInteger(offset) || offset < 0 || offset > 520) {
            return c.json({ error: 'Invalid cost period' }, 400)
        }
        return c.json(growth.costs.read(owner(c), period.data, offset))
    })
    app.get('/', c => {
        const offset = Number(c.req.query('offset') ?? '0')
        if (!Number.isSafeInteger(offset) || offset < 0) return c.json({ error: 'Invalid offset' }, 400)
        const active = c.req.query('active') === '1'
        const view = !active && !offset && c.req.query('overview') === '1'
            ? growth.overview(owner(c)) : growth.view(owner(c), active, Date.now(), offset)
        return c.json({ ...view, mcpEligible: mcpEligible(c) })
    })
    app.get('/review/:id', c => {
        if (!mcpEligible(c)) return c.json({ error: 'Owner login required' }, 403)
        const item = growth.pendingReview(owner(c), c.req.param('id'))
        return item ? c.json(item) : c.json({ error: 'Unavailable' }, 404)
    })
    app.post('/library', async c => {
        const input = MemoryLibrarySchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid filter' }, 400)
        const result = growth.library(owner(c), input.data)
        return result ? c.json(result) : c.json({ error: 'Search disabled' }, 403)
    })
    app.post('/catalog', async c => {
        const input = MemoryBrowseSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid filter' }, 400)
        const result = growth.catalog(owner(c), input.data)
        return result ? c.json(result) : c.json({ error: 'Search disabled' }, 403)
    })
    app.post('/threshold-test', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const input = MemoryThresholdTestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid question, project or thresholds' }, 400)
        const user = owner(c)
        if (!growth.searchEnabled(user, true)) return c.json({ error: 'Search disabled' }, 403)
        const { project } = input.data
        const context = await resolve?.(user.namespace, project)
        if (!context || context.uncertain || c.req.raw.signal.aborted) return c.json({ error: 'Project not available' }, 409)
        const result = await growth.testThresholds(user, context, input.data,
            embed ? data => embed(user.namespace, project.machineId, data) : undefined, c.req.raw.signal)
        return result ? c.json(result) : c.json({ error: 'Comparison unavailable or stale' }, 409)
    })
    app.post('/check', async c => {
        if (!mcpEligible(c)) return c.json({ error: 'Owner login required' }, 403)
        const input = MemoryCheckSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid question or project' }, 400)
        const user = owner(c)
        const { project, text } = input.data
        const check: MemoryCheck = { method: 'skipped', items: [] }
        if (!growth.searchEnabled(user)) return c.json({ error: 'Search disabled' }, 403)
        if (!growth.canSearch(user)) return c.json({ ...check, reason: growth.explainMiss(user, project, text) })
        const context = await resolve?.(user.namespace, project)
        if (!context || context.uncertain) return c.json({ error: 'Project not available' }, 409)
        const result = await growth.recall(user, project, context, text, 'check',
            embed ? data => embed(user.namespace, project.machineId, data) : undefined,
            c.req.raw.signal, undefined, { check, sessionId: input.data.sessionId })
        if (result && !check.items.length) {
            check.reason = growth.explainMiss(user, project, text, { ...context, sessionId: input.data.sessionId }, check.reason)
        }
        return result ? c.json(check) : c.json({ error: 'Search unavailable' }, 409)
    })
    app.post('/active', async c => {
        const project = MemoryPreviewProjectSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!project.success) return c.json({ error: 'Invalid project' }, 400)
        const user = owner(c)
        if (!growth.canSearch(user)) return c.json(growth.forProject(user, project.data))
        const { sessionId, ...base } = project.data
        const context = await resolve?.(user.namespace, base)
        // Re-read permissions and approvals after the RPC, not from the stale snapshot.
        return c.json(growth.forProject(user, base, context && { ...context, sessionId }))
    })
    app.post('/', async c => {
        const parsed = GrowthActionSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid growth action' }, 400)
        const action = parsed.data
        const user = owner(c)
        if (!mcpEligible(c) && ((action.action === 'approve' && growth.pendingReview(user, action.id)) ||
            action.action === 'remember' || action.action === 'retrieval' || action.action === 'reviewModel' || action.action === 'model' ||
            (action.action === 'enable' && action.feature === 'auto') ||
            (action.action === 'enable' && action.enabled && growth.needsOwnerConsent(user, action.feature)))) {
            return c.json({ error: 'Workspace owner session required' }, 403)
        }
        if (action.action === 'quote' && !growth.canSearch(user)) return c.json({ error: 'Search disabled' }, 409)
        if (action.action === 'observe' && action.outcomes?.length && !mcpEligible(c)) {
            if (!action.observations.length && !action.replies?.length && !action.current?.suggestion) {
                return c.json({ error: 'Workspace owner session required' }, 403)
            }
            delete action.outcomes
        }
        const discovery: Extract<GrowthSaveResult, { ok: true }> = { ok: true }
        const observing = action.action === 'observe' && !!action.current && mcpEligible(c)
        const project = observing && growth.needsDiscoveryContext(user, action, Date.now()) ? action.project
            : action.action === 'quote' || action.action === 'remember' ? action.project
            : (action.action === 'approve' || action.action === 'edit') && action.scope !== 'global'
            ? growth.projectOf(user, action.id, action.action === 'edit' ? action.scope : undefined) : undefined
        const context = project ? await resolve?.(user.namespace, project).catch(() => undefined) : undefined
        let review: GrowthSaveResult | undefined
        if (!growth.apply(user, action, Date.now(), context, result => { review = result }, undefined, observing ? discovery : undefined)) {
            if (review) return c.json(review)
            return c.json({ error: 'Growth item no longer available' }, 409)
        }
        const ticket = action.action === 'quote' && action.sessionId
            ? growth.costs.injections.ticket(keyOf(user), { ...action, sessionId: action.sessionId }) : undefined
        return c.json({ ok: true, autoSaved: discovery.autoSaved, ticket })
    })
    return app
}
