import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import {
    PIPELINE_RECENT_WINDOW_MS, PipelineConnectionInputSchema, PipelineProviderSchema, pipelineIsFinal,
    type PipelineProvider, type PipelinePush, type PipelineRun
} from '@hapi/protocol/schemas'
import { approvedPipelineOrigin, PipelineClient, PipelineProviderError } from '../../pipelines/provider'
import { receiptKey, type PipelineStore } from '../../store/pipelines'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'
import { createSessionPipelineOverviewRoutes } from './sessionPipelineOverview'

const DISCOVERY_MS = 60_000
const MIN_REFRESH_MS = 2_000

export function createPipelineRoutes(store: PipelineStore, getEngine: () => SyncEngine | null, client = new PipelineClient(globalThis.fetch,
    async (namespace, runnerId, request) => await getEngine()?.queryPipelineProvider(namespace, runnerId, request) ?? { status: 503 })): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const refreshing = new Map<string, Promise<PipelinePush | null>>()

    // Paired Runners must not manage these workspace credentials.
    app.use('/plugins/pipelines/*', async (c, next) => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        return next()
    })
    app.get('/plugins/pipelines', c => c.json({ connections: store.listConnections(c.get('namespace')) }))
    app.put('/plugins/pipelines/:provider', async c => {
        const provider = PipelineProviderSchema.safeParse(c.req.param('provider'))
        const input = PipelineConnectionInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!provider.success || !input.success) return c.json({ error: 'Invalid pipeline connection' }, 400)
        const baseUrl = approvedPipelineOrigin(input.data.baseUrl, provider.data)
        if (!baseUrl) return c.json({ error: 'Pipeline service origin is not allowed on this Hub', code: 'origin_not_allowed' }, 400)
        const namespace = c.get('namespace')
        const organizationId = provider.data === 'yunxiao' ? input.data.organizationId : undefined
        const runnerId = input.data.runnerId
        if (runnerId && getEngine()?.getMachine(runnerId)?.namespace !== namespace) {
            return c.json({ error: 'Runner is not available in this workspace', code: 'runner_unavailable' }, 403)
        }
        const connection = { provider: provider.data, baseUrl, ...(organizationId ? { organizationId } : {}), ...(runnerId ? { runnerId } : {}) }
        try {
            const saved = input.data.token ? null : store.credentials(namespace, provider.data)
            const token = input.data.token ?? (saved?.baseUrl === baseUrl && saved.organizationId === organizationId && saved.runnerId === runnerId ? saved.token : null)
            if (!token) return c.json({ error: 'Enter a read-only token for this endpoint', code: 'token_required' }, 400)
            // Check with a read-only request before committing changes.
            await client.test({ ...connection, token, namespace, id: '' })
            if (c.req.query('test') === '1') return c.json({ connection, tested: true })
            return c.json({ connection: store.saveConnection(namespace, connection, token), tested: true })
        } catch (error) {
            if (error instanceof PipelineProviderError && error.kind === 'unauthorized') {
                return c.json({ error: 'Pipeline token has no access', code: 'access_denied' }, 403)
            }
            return c.json({ error: 'Cannot connect to the pipeline service', code: 'service_unavailable' }, 502)
        }
    })
    app.delete('/plugins/pipelines/:provider', c => {
        const provider = PipelineProviderSchema.safeParse(c.req.param('provider'))
        if (!provider.success) return c.json({ error: 'Invalid pipeline provider' }, 400)
        store.deleteConnection(c.get('namespace'), provider.data)
        return c.json({ ok: true })
    })

    async function refresh(namespace: string, sessionId: string, id: string): Promise<PipelinePush | null> {
        const push = store.getPush(namespace, sessionId, id)
        if (!push) return null
        const now = Date.now()
        if (push.checkedAt !== null && now - push.checkedAt < MIN_REFRESH_MS) return push
        const next = await resolvePush(namespace, push, now)
        store.updatePush(namespace, sessionId, next)
        return next
    }

    async function resolvePush(namespace: string, push: PipelinePush, now: number, onError?: () => void): Promise<PipelinePush> {
        const enabled = new Set(store.listConnections(namespace).map(conn => conn.provider))
        const blocked = new Set(push.blockedProviders)
        const discover = push.discovering
        const runs = new Map(push.runs.map(run => [runKey(run), run]))
        const update = async (provider: PipelineProvider): Promise<void> => {
            if (blocked.has(provider)) return
            if (!enabled.has(provider)) {
                if (push.runs.some(run => run.provider === provider)) blocked.add(provider)
                return
            }
            try {
                const conn = store.credentials(namespace, provider)
                if (!conn) return
                const current = push.runs.filter(run => run.provider === provider)
                const inProgress = current.filter(run => !pipelineIsFinal(run.status))
                const results = await Promise.all(inProgress.map(run => client.refresh(conn, push.git, run)))
                for (const run of results) runs.set(runKey(run), run)
                if (discover && !current.length) {
                    const found = provider === 'gitlab'
                        ? await client.discoverGitlab(conn, push.git, push.pushStartedAt)
                        : await client.discoverYunxiao(conn, enabled.has('gitlab') ? store.credentials(namespace, 'gitlab') : null, push.git, push.pushStartedAt)
                    for (const run of found) runs.set(runKey(run), run)
                }
            } catch (error) {
                onError?.()
                // A provider failure never replaces a published run status.
                if (error instanceof PipelineProviderError && error.kind === 'unauthorized') blocked.add(provider)
            }
        }
        await Promise.all([update('gitlab'), update('yunxiao')])
        return {
            ...push, checkedAt: now, runs: Array.from(runs.values()), blockedProviders: Array.from(blocked),
            discovering: discover && now - push.pushedAt < DISCOVERY_MS && (
                (enabled.has('gitlab') && !blocked.has('gitlab') && ![...runs.values()].some(run => run.provider === 'gitlab')) ||
                (enabled.has('yunxiao') && !blocked.has('yunxiao') && ![...runs.values()].some(run => run.provider === 'yunxiao'))
            )
        }
    }

    // Manual recovery only. Never stage speculative receipts: the normal five-minute
    // discovery queue is for observed session pushes, not directory history.
    const scans = new Map<string, Promise<{ added: number; partial: boolean }>>()
    async function scan(engine: SyncEngine, namespace: string, sessionId: string, machineId: string, cwd: string) {
        if (!store.listConnections(namespace).length) return { added: 0, partial: false }
        const { recentRefs } = await engine.probePipelineGit(namespace, machineId, { cwd, recent: true })
        if (!recentRefs) throw new Error('Runner does not support recent Git activity')
        const now = Date.now()
        const refs = recentRefs.filter(ref => ref.pushedAt >= now - PIPELINE_RECENT_WINDOW_MS && ref.pushedAt <= now + 5000)
        let added = 0
        let partial = false
        const seen = new Set(store.listPushes(namespace, sessionId).filter(push => push.runs.length)
            .map(push => receiptKey(push.git)))
        const matches = refs.filter(ref => {
            const key = receiptKey(ref.git)
            if (seen.has(key)) return false
            seen.add(key)
            return true
        })
        for (let i = 0; i < matches.length; i += 2) {
            await Promise.all(matches.slice(i, i + 2).map(async ({ git, pushedAt }) => {
                const candidate: PipelinePush = {
                    id: randomUUID(), git, pushedAt, pushStartedAt: pushedAt, checkedAt: null,
                    origin: 'scan', discovering: true, blockedProviders: [], runs: []
                }
                const result = await resolvePush(namespace, candidate, now, () => { partial = true })
                if (result.runs.length && store.recordScannedPush(namespace, sessionId, result)) added++
            }))
        }
        return { added, partial }
    }

    app.post('/sessions/:id/pipelines/scan', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const { path, machineId } = access.session.metadata ?? {}
        if (!path || !machineId) return c.json({ added: 0, partial: false })
        const namespace = c.get('namespace')
        const key = JSON.stringify([namespace, access.sessionId, machineId, path])
        let task = scans.get(key)
        if (!task) {
            task = scan(engine, namespace, access.sessionId, machineId, path).finally(() => scans.delete(key))
            scans.set(key, task)
        }
        try {
            return c.json(await task)
        } catch {
            return c.json({ error: 'Cannot inspect recent pushes on this Runner', code: 'pipeline_runner_unavailable' }, 503)
        }
    })

    app.get('/sessions/:id/pipelines', c => {
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        return c.json({ pushes: store.listPushes(c.get('namespace'), access.sessionId) })
    })

    app.post('/sessions/:id/pipelines/:pushId/refresh', async c => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const access = requireSessionFromParam(c, engine)
        if (access instanceof Response) return access
        const namespace = c.get('namespace')
        const id = c.req.param('pushId')
        const key = JSON.stringify([namespace, access.sessionId, id])
        let task = refreshing.get(key)
        if (!task) {
            task = refresh(namespace, access.sessionId, id).finally(() => refreshing.delete(key))
            refreshing.set(key, task)
        }
        const push = await task
        return push ? c.json({ push }) : c.json({ error: 'Pipeline push not found' }, 404)
    })

    app.route('/', createSessionPipelineOverviewRoutes(store, getEngine, client))
    return app
}

function runKey(run: PipelineRun): string {
    return JSON.stringify([run.provider, run.pipelineId, run.id])
}
