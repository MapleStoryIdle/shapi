import { LearningBoardSchema, LearningPolicyChangeSchema } from '@hapi/protocol/schemas'
import { scheduledOwner } from '../../store/growthCosts'
import { refineNote, type RefinementEngine } from '../../workbench/growthLearning'
import { MemoryRefineSchema, MemoryLibrarySchema, MemoryBrowseSchema, MemoryCheckSchema, type MemoryCheck, GrowthCostPeriodSchema, GrowthActionSchema, MemoryPreviewProjectSchema, type GrowthSaveResult, type GrowthProject, type MemoryContext } from '@hapi/protocol/schemas'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { keyOf } from '../../store/viewerKey'
import { GrowthProjectSchema, ScenarioChangeSchema } from '@hapi/protocol/schemas'
import { MemoryAuditRequestSchema, MemoryHistoryEvaluationSchema, MemoryThresholdTestSchema } from '@hapi/protocol/schemas'
import { replayHistory } from '../../store/memoryReplay'
import type { GrowthStore } from '../../store/growth'
import type { WebAppEnv } from '../middleware/auth'

export function createGrowthRoutes(growth: GrowthStore,
    resolve?: (namespace: string, project: GrowthProject) => Promise<MemoryContext | undefined>,
    embed?: (namespace: string, machineId: string, input: import('@hapi/protocol/schemas').MemoryEmbeddingRequest) => Promise<unknown>,
    getEngine?: () => RefinementEngine | null | undefined,
    jobs?: Pick<import('../../store/automations').AutomationStore, 'learningSummary'>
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
    const refining = new Set<string>()
    app.post('/refine', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const input = MemoryRefineSchema.safeParse(await c.req.json().catch(() => undefined))
        if (!input.success) return c.json({ error: 'Confirm one revision' }, 400)
        const user = owner(c)
        const key = keyOf(user)
        const { id, revision } = input.data
        const original = growth.refinementInput(user, id, revision)
        if (!original) return c.json({ error: 'Note unavailable or ineligible' }, 409)
        const engine = getEngine?.()
        if (!engine) return c.json({ error: 'Runner unavailable' }, 503)
        if (refining.has(key)) return c.json({ error: 'Already refining' }, 429)
        refining.add(key)
        try {
            const text = await refineNote(engine, user.namespace, key, original, c.req.raw.signal)
            if (!text) return c.json({ error: 'No safe excerpt' }, 422)
            const current = growth.refinementInput(user, id, revision)
            if (current?.text !== original.text || current.machine !== original.machine) return c.json({ error: 'Note changed' }, 409)
            return c.json({ text })
        } catch {
            return c.json({ error: 'Refinement failed' }, 502)
        } finally {
            refining.delete(key)
        }
    })
    app.get('/scenarios', c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        return c.json(growth.scenarios.view(keyOf(owner(c))))
    })
    app.post('/scenarios', async c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        const cmd = ScenarioChangeSchema.safeParse(await c.req.json<unknown>().catch(() => null)).data
        if (!cmd) return c.json({ error: 'Invalid scenario' }, 400)
        const user = owner(c)
        const project = cmd.action === 'create' && cmd.project ? GrowthProjectSchema.safeParse(cmd.project).data : undefined
        const context = project && await resolve?.(user.namespace, project).catch(() => undefined)
        const ok = growth.scenarios.change(keyOf(user), cmd, project && context ? { machineId: project.machineId, context } : undefined)
        if (!ok) return c.json({ error: 'Scenario unavailable, unverified or changed' }, 409)
        return c.json({ ok })
    })
    app.get('/capability-observations', c => {
        if (!mcpEligible(c) || !c.get('webSessionId')) return c.json({ error: 'Owner login required' }, 403)
        return c.json(growth.capabilityLearning.observations(keyOf(owner(c)), Date.now(), true))
    })
    app.get('/learning', c => {
        if (!c.get('webSessionId')) return c.json({ error: 'Login required' }, 403)
        const user = owner(c)
        const admin = mcpEligible(c)
        return c.json(LearningBoardSchema.parse({ ...growth.learningBoard(user, admin),
            jobs: admin ? jobs?.learningSummary(user.namespace) : undefined }))
    })
    app.post('/learning', async c => {
        if (!c.get('webSessionId')) return c.json({ error: 'Login required' }, 403)
        const input = LearningPolicyChangeSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid policy' }, 400)
        const shared = input.data.scope === 'workspace'
        if (shared && !mcpEligible(c)) return c.json({ error: 'Owner login required' }, 403)
        const user = owner(c)
        const key = shared ? scheduledOwner(user.namespace) : keyOf(user)
        if (!growth.costs.policies.change(key, input.data)) return c.json({ error: 'Stale policy' }, 409)
        return c.json({ ok: true })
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
        const project = action.action === 'quote' || action.action === 'remember' ? action.project
            : (action.action === 'approve' || action.action === 'edit') && action.scope !== 'global'
            ? growth.projectOf(user, action.id, action.action === 'edit' ? action.scope : undefined) : undefined
        const context = project ? await resolve?.(user.namespace, project).catch(() => undefined) : undefined
        let review: GrowthSaveResult | undefined
        if (!growth.apply(user, action, Date.now(), context, result => { review = result })) {
            if (review) return c.json(review)
            return c.json({ error: 'Growth item no longer available' }, 409)
        }
        const ticket = action.action === 'quote' && action.sessionId
            ? growth.costs.injections.ticket(keyOf(user), { ...action, sessionId: action.sessionId }) : undefined
        return c.json({ ok: true, ticket })
    })
    return app
}
