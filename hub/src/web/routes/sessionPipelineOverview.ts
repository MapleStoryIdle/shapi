import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import {
    GithubRunLinkSchema, PipelineBranchSchema, PipelineProviderSchema, PipelineCardProviderSchema, type GitPushReceipt, type PipelineGitTarget, type PipelineOverview
} from '@hapi/protocol/schemas'
import type { PipelineClient } from '../../pipelines/provider'
import { PipelineProviderError } from '../../pipelines/provider'
import type { PipelineStore } from '../../store/pipelines'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'

const targetId = (target: PipelineGitTarget) => createHash('sha256').update(JSON.stringify([
    target.cwd, target.host, target.project, target.remote, target.branch, target.localBranch
])).digest('hex').slice(0, 32)
const targetSchema = z.string().regex(/^[a-f0-9]{32}$/)
const selectionSchema = z.object({
    target: targetSchema,
    branch: PipelineBranchSchema.optional(),
    provider: PipelineProviderSchema,
    pipelineId: z.string().regex(/^\d{1,24}$/).optional()
}).strict()
const cardSelection = selectionSchema.extend({ provider: PipelineCardProviderSchema })
const overviewSchema = cardSelection.partial({ provider: true })
const displaySchema = cardSelection.extend({ runId: z.string().regex(/^[\w-]{1,128}$/) })
const triggerTokenSchema = z.object({ token: z.string().trim().regex(/^[\x21-\x7e]{1,4096}$/) }).strict()

export function createSessionPipelineOverviewRoutes(store: PipelineStore, getEngine: () => SyncEngine | null, client: PipelineClient) {
    const app = new Hono<WebAppEnv>()
    type Catalog = Awaited<ReturnType<PipelineClient['listFlowDefinitions']>>
    type FlowDefinition = Catalog['definitions'][number]
    const targetsCache = new Map<string, { until: number; promise: Promise<PipelineGitTarget[]> }>()
    const flowCache = new Map<string, { until: number; promise: Promise<Catalog> }>()
    const intents = new Map<string, {
        until: number; sessionId: string; namespace: string; target: PipelineGitTarget; git: GitPushReceipt
        provider: 'gitlab' | 'yunxiao'; connectionId: string; definition?: FlowDefinition
    }>()
    function remember<T>(map: Map<string, { until: number; promise: Promise<T> }>, key: string, ttl: number, load: () => Promise<T>) {
        const current = map.get(key)
        if (current && current.until > Date.now()) return current.promise
        while (map.size >= 100) map.delete(map.keys().next().value!)
        const next = { until: Date.now() + ttl, promise: load() }
        map.set(key, next)
        void next.promise.catch(() => { if (map.get(key) === next) map.delete(key) })
        return next.promise
    }
    function targets(engine: SyncEngine, ns: string, session: { id: string; metadata?: { path?: string; machineId?: string } | null }) {
        const { path, machineId } = session.metadata ?? {}
        if (!path || !machineId) return Promise.resolve([])
        return remember(targetsCache, JSON.stringify([ns, session.id, machineId, path]), 15_000,
            async () => (await engine.probePipelineGit(ns, machineId, { cwd: path })).targets)
    }
    // Coalesce the same run, but don't let an agent receipt borrow a web
    // user's permission to attach older runs. Scope always comes from the session.
    const linking = new Map<string, Promise<boolean>>()
    store.attachGithubRun = async (ns, sessionId, link, dispatch) => {
        const engine = getEngine()
        const access = engine?.resolveSessionAccess(sessionId, ns)
        if (!engine || !access?.ok || access.sessionId !== sessionId || !GithubRunLinkSchema.safeParse(link).success) return false
        const key = JSON.stringify([ns, sessionId, link.project.toLowerCase(), link.runId, dispatch?.startedAt])
        const pending = linking.get(key)
        if (pending) return pending
        if (linking.size >= 8) return false
        const task = (async () => {
            const repo = { host: 'github.com', project: link.project }
            const conn = store.cardConnections(ns, repo).get('github')
            if (!conn) return false
            const checkouts = await targets(engine, ns, access.session)
            const checkout = checkouts.find(t => ['github.com', 'ssh.github.com'].includes(t.host) &&
                t.project.toLowerCase() === link.project.toLowerCase())
            if (!checkout || (dispatch && !dispatch.valid())) return false
            const result = await client.githubById(conn, { ...link, project: checkout.project }, { startedAt: dispatch?.startedAt })
            const current = engine.resolveSessionAccess(sessionId, ns)
            if (!result || !current.ok || current.sessionId !== sessionId ||
                current.session.metadata?.machineId !== access.session.metadata?.machineId ||
                current.session.metadata?.path !== access.session.metadata?.path || (dispatch && !dispatch.valid()) ||
                store.cardConnections(ns, repo).get('github')?.id !== conn.id) return false
            store.recordDisplayedRun(ns, sessionId, { ...result.git, host: checkout.host }, result.run)
            engine.handleRealtimeEvent?.({ type: 'session-pipelines-changed', namespace: ns, sessionId })
            return true
        })().finally(() => linking.delete(key))
        linking.set(key, task)
        return task
    }

    app.post('/sessions/:id/pipelines/github/attach', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const input = GithubRunLinkSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid GitHub run' }, 400)
        const linked = await store.attachGithubRun?.(c.get('namespace'), access.sessionId, input.data).catch(() => false)
        return linked ? c.json({ ok: true }) : c.json({ error: 'GitHub run unavailable', code: 'pipeline_run_unavailable' }, 404)
    })

    function sameGit(git: GitPushReceipt, target: PipelineGitTarget) {
        return git.host === target.host && git.project === target.project && git.branch === target.branch
    }

    // Only a web login can provision or use write credentials. Do not expose a generic Runner or HTTP proxy.
    app.put('/plugins/pipelines/:provider/trigger-token', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const provider = PipelineProviderSchema.safeParse(c.req.param('provider'))
        const input = triggerTokenSchema.safeParse(await c.req.json().catch(() => null))
        if (!provider.success || !input.success) return c.json({ error: 'Invalid trigger token' }, 400)
        if (!store.saveTriggerToken(c.get('namespace'), provider.data, input.data.token)) return c.json({ error: 'Configure the connection first' }, 409)
        return c.json({ ok: true })
    })
    app.delete('/plugins/pipelines/:provider/trigger-token', c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const provider = PipelineProviderSchema.safeParse(c.req.param('provider'))
        if (!provider.success) return c.json({ error: 'Invalid provider' }, 400)
        store.deleteTriggerToken(c.get('namespace'), provider.data)
        return c.json({ ok: true })
    })

    app.get('/sessions/:id/pipeline-targets', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const ns = c.get('namespace')
        try {
            const candidates = await targets(engine, ns, access.session)
            const lastPush = store.listPushes(ns, access.sessionId).filter(push => push.origin !== 'manual' && push.origin !== 'display').at(-1)
            const matches = lastPush ? candidates.filter(target => sameGit(lastPush.git, target)) : []
            return c.json({ targets: candidates.map(target => ({ ...target, id: targetId(target) })),
                ...(matches.length === 1 ? { suggestedId: targetId(matches[0]) } : {}) })
        } catch {
            return c.json({ error: 'Cannot inspect the checkout on its Runner', code: 'pipeline_runner_unavailable' }, 503)
        }
    })

    async function loadOverview(ns: string, sessionId: string, target: PipelineGitTarget,
        selection: z.infer<typeof overviewSchema>, web: boolean): Promise<PipelineOverview> {
        const overview: PipelineOverview = { providers: [], runs: [], partial: false }
        const connections = store.cardConnections(ns, target, () => { overview.partial = true })
        const gitlab = connections.get('gitlab')
        const yunxiao = connections.get('yunxiao')
        if (gitlab && new URL(gitlab.baseUrl).host === target.host) {
            overview.providers.push({ provider: 'gitlab', pipelines: [],
                triggerEnabled: web && store.triggerEnabled(gitlab) })
        }
        for (const provider of ['github', 'cnb'] as const) {
            if (connections.has(provider)) overview.providers.push({ provider, triggerEnabled: false, pipelines: [] })
        }
        const catalog = yunxiao ? await remember(flowCache, JSON.stringify([ns, yunxiao.id, target.host, target.project]), 60_000,
            () => client.listFlowDefinitions(yunxiao, target)).catch(() => ({ definitions: [], partial: true })) : null
        if (yunxiao && catalog?.definitions.length) {
            overview.providers.push({ provider: 'yunxiao', triggerEnabled: web && store.triggerEnabled(yunxiao),
                pipelines: catalog.definitions.map(({ id, name, canTrigger }) => ({ id, name, canTrigger })) })
        }
        overview.partial ||= catalog?.partial ?? false
        const selected = selection.provider ?? overview.providers[0]?.provider
        if (selected === 'github' || selected === 'cnb') {
            const conn = connections.get(selected)
            if (conn) overview.runs = await client.hostedRuns(conn, target).catch(() => { overview.partial = true; return [] })
            return overview
        }
        if (selected === 'gitlab' && gitlab && new URL(gitlab.baseUrl).host === target.host) {
            overview.runs = await client.listGitlabRuns(gitlab, target).catch(() => { overview.partial = true; return [] })
        } else if (selected === 'yunxiao' && yunxiao && catalog) {
            const definitions = selection.pipelineId ? catalog.definitions.filter(item => item.id === selection.pipelineId) : catalog.definitions
            const { runs, partial } = await client.listFlowRuns(yunxiao, target, definitions, definitions.length > 1)
            overview.runs = runs
            overview.partial ||= partial
        }
        // A run we just started can be absent from the provider's list briefly.
        const seen = new Set(overview.runs.map(run => JSON.stringify([run.provider, run.pipelineId, run.id])))
        const flowId = selection.pipelineId ?? (catalog?.definitions.length === 1 ? catalog.definitions[0].id : undefined)
        for (const push of store.listPushes(ns, sessionId).slice(-20)) {
            if (push.origin !== 'manual' || !sameGit(push.git, target) || Date.now() - push.pushedAt > 120_000) continue
            if (overview.runs.some(run => (run.startedAt ?? 0) > push.pushedAt)) continue
            for (const run of push.runs) {
                const key = JSON.stringify([run.provider, run.pipelineId, run.id])
                if (run.provider !== selected || (selected === 'gitlab' && run.connectionId !== gitlab?.id) ||
                    (selected === 'yunxiao' && (run.connectionId !== yunxiao?.id || (flowId && run.pipelineId !== flowId))) ||
                    seen.has(key)) continue
                const existing = overview.runs[0]
                if (existing && existing.pipelineId === run.pipelineId &&
                    (existing.id.length > run.id.length || existing.id.length === run.id.length && existing.id > run.id)) continue
                overview.runs.unshift({ ...run, sha: push.git.sha })
                seen.add(key)
            }
        }
        return overview
    }

    app.get('/sessions/:id/pipeline-targets/:target/branches', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const ns = c.get('namespace')
        const search = z.string().trim().max(512).safeParse(c.req.query('search') ?? '')
        if (!search.success) return c.json({ error: 'Invalid branch search' }, 400)
        const metadata = access.session.metadata
        try {
            const target = (await targets(engine, ns, access.session)).find(item => targetId(item) === c.req.param('target'))
            if (!target || !metadata?.machineId || !metadata.path) return c.json({ error: 'Checkout changed', code: 'pipeline_target_changed' }, 409)
            const result = await engine.probePipelineGit(ns, metadata.machineId, {
                cwd: metadata.path, target, branchSearch: search.data
            })
            if (!result.branches) return c.json({ error: 'Remote branch lookup unavailable' }, 503)
            return c.json({ branches: result.branches, hasMore: !!result.hasMore })
        } catch {
            return c.json({ error: 'Remote branch lookup unavailable', code: 'pipeline_runner_unavailable' }, 503)
        }
    })

    app.post('/sessions/:id/pipeline-display', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const input = displaySchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid pipeline selection' }, 400)
        const ns = c.get('namespace')
        try {
            const checkout = (await targets(engine, ns, access.session)).find(item => targetId(item) === input.data.target)
            if (!checkout) return c.json({ error: 'Checkout changed', code: 'pipeline_target_changed' }, 409)
            const target = { ...checkout, branch: input.data.branch ?? checkout.branch }
            // Re-read with read credentials; never trust a status, link or revision supplied by the browser.
            const overview = await loadOverview(ns, access.sessionId, target, input.data, false)
            const run = overview.runs[0]
            if (!run || run.id !== input.data.runId || run.provider !== input.data.provider ||
                run.pipelineId !== input.data.pipelineId || (run.provider === 'gitlab' && !run.sha)) {
                return c.json({ error: 'Latest run changed', code: 'pipeline_run_changed' }, 409)
            }
            const git = { host: target.host, project: target.project, branch: target.branch, sha: run.sha ?? '' }
            store.recordDisplayedRun(ns, access.sessionId, git, run)
            return c.json({ ok: true })
        } catch {
            return c.json({ error: 'Cannot display pipeline', code: 'pipeline_unavailable' }, 502)
        }
    })

    app.get('/sessions/:id/pipeline-overview', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const query = overviewSchema.safeParse(c.req.query())
        if (!query.success) return c.json({ error: 'Invalid pipeline selection' }, 400)
        const ns = c.get('namespace')
        try {
            const target = (await targets(engine, ns, access.session)).find(item => targetId(item) === query.data.target)
            if (!target) return c.json({ error: 'Checkout changed', code: 'pipeline_target_changed' }, 409)
            const overview = await loadOverview(ns, access.sessionId,
                { ...target, branch: query.data.branch ?? target.branch }, query.data, c.get('accessKind') === 'web')
            return c.json(overview)
        } catch {
            return c.json({ error: 'Cannot load pipeline overview', code: 'pipeline_unavailable' }, 502)
        }
    })

    app.get('/sessions/:id/pipeline-targets/:target/ref', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const ns = c.get('namespace')
        const metadata = access.session.metadata
        try {
            const target = (await targets(engine, ns, access.session)).find(item => targetId(item) === c.req.param('target'))
            if (!target || !metadata?.machineId || !metadata.path) return c.json({ sha: null })
            const branch = PipelineBranchSchema.optional().safeParse(c.req.query('branch'))
            if (!branch.success) return c.json({ error: 'Invalid branch' }, 400)
            const probe = await engine.probePipelineGit(ns, metadata.machineId, { cwd: metadata.path, target,
                ...(branch.data && branch.data !== target.branch ? { verifyBranch: branch.data } : {}) })
            return c.json({ sha: probe.remoteSha ?? null })
        } catch {
            return c.json({ sha: null })
        }
    })

    app.post('/sessions/:id/pipeline-trigger/prepare', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const input = selectionSchema.safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid pipeline selection' }, 400)
        const ns = c.get('namespace')
        const metadata = access.session.metadata
        try {
            const target = (await targets(engine, ns, access.session)).find(item => targetId(item) === input.data.target)
            if (!target || !metadata?.machineId || !metadata.path) return c.json({ error: 'Checkout changed', code: 'pipeline_target_changed' }, 409)
            const conn = store.cardConnections(ns, target).get(input.data.provider)
            if (!conn || !store.triggerEnabled(conn)) return c.json({ error: 'Trigger is not authorized', code: 'pipeline_trigger_disabled' }, 403)
            let definition: FlowDefinition | undefined
            if (conn.provider === 'gitlab') {
                if (new URL(conn.baseUrl).host !== target.host || input.data.pipelineId) return c.json({ error: 'Pipeline does not match repository' }, 409)
            } else {
                definition = input.data.pipelineId ? (await client.flowDefinition(conn, target, input.data.pipelineId)) ?? undefined : undefined
                if (!definition?.canTrigger) return c.json({ error: 'Select a matching single-source pipeline', code: 'pipeline_source_mismatch' }, 409)
            }
            const branch = input.data.branch ?? target.branch
            const probe = await engine.probePipelineGit(ns, metadata.machineId, { cwd: metadata.path, target,
                ...(branch !== target.branch ? { verifyBranch: branch } : {}) })
            if (!probe.remoteSha) return c.json({ error: 'Cannot verify the remote branch', code: 'pipeline_ref_unavailable' }, 409)
            const git = { host: target.host, project: target.project, branch, sha: probe.remoteSha }
            for (const [key, entry] of intents) if (entry.until <= Date.now()) intents.delete(key)
            while (intents.size >= 200) intents.delete(intents.keys().next().value!)
            const id = randomUUID()
            intents.set(id, { until: Date.now() + 60_000, sessionId: access.sessionId, namespace: ns,
                target, git, provider: input.data.provider, connectionId: conn.id, definition })
            return c.json({ id, git, provider: conn.provider, pipelineName: definition?.name })
        } catch (error) {
            if (error instanceof PipelineProviderError && error.kind === 'unauthorized') return c.json({ error: 'Pipeline access denied', code: 'pipeline_access_denied' }, 403)
            return c.json({ error: 'Unable to prepare trigger', code: 'pipeline_unavailable' }, 502)
        }
    })

    app.post('/sessions/:id/pipeline-trigger', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const input = z.object({ id: z.uuid() }).strict().safeParse(await c.req.json().catch(() => null))
        if (!input.success) return c.json({ error: 'Invalid pipeline confirmation' }, 400)
        const ns = c.get('namespace')
        const intent = intents.get(input.data.id)
        if (!intent || intent.until <= Date.now() || intent.namespace !== ns || intent.sessionId !== access.sessionId) {
            return c.json({ error: 'Confirmation expired or was already submitted', code: 'pipeline_confirmation_expired' }, 409)
        }
        intents.delete(input.data.id)
        let submitted = false
        const metadata = access.session.metadata
        try {
            if (!metadata?.machineId || !metadata.path) return c.json({ error: 'Checkout changed', code: 'pipeline_target_changed' }, 409)
            const probe = await engine.probePipelineGit(ns, metadata.machineId, { cwd: metadata.path, target: intent.target,
                ...(intent.git.branch !== intent.target.branch ? { verifyBranch: intent.git.branch } : {}) })
            if (probe.remoteSha !== intent.git.sha) return c.json({ error: 'The remote branch or commit changed', code: 'pipeline_target_changed' }, 409)
            const conn = store.cardConnections(ns, intent.target).get(intent.provider)
            if (!conn || conn.id !== intent.connectionId) return c.json({ error: 'Pipeline connection changed', code: 'pipeline_target_changed' }, 409)
            if (intent.definition) {
                const current = await client.flowDefinition(conn, intent.git, intent.definition.id)
                if (!current?.canTrigger || current.source !== intent.definition.source || current.branchMode !== intent.definition.branchMode) {
                    return c.json({ error: 'Pipeline code source changed', code: 'pipeline_target_changed' }, 409)
                }
            }
            const token = store.triggerToken(conn)
            if (!token) return c.json({ error: 'Trigger is not authorized', code: 'pipeline_trigger_disabled' }, 403)
            submitted = true
            const result = await client.triggerRun(conn, token, intent.git, intent.definition)
            store.recordTriggeredRun(ns, access.sessionId, result.git, result.run)
            return c.json(result)
        } catch (error) {
            if (error instanceof PipelineProviderError && error.kind === 'unauthorized') return c.json({ error: 'Pipeline access denied', code: 'pipeline_access_denied' }, 403)
            if (error instanceof PipelineProviderError && error.kind === 'rejected') return c.json({ error: 'Provider rejected the trigger', code: 'pipeline_trigger_rejected' }, 409)
            return c.json({ error: submitted ? 'Trigger result unknown; check provider history before retrying' : 'Unable to prepare trigger',
                code: submitted ? 'pipeline_trigger_unknown' : 'pipeline_unavailable' }, 502)
        }
    })

    return app
}
