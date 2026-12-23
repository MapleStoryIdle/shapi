import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Hono } from 'hono'
import {
    PIPELINE_RECENT_WINDOW_MS, PipelineConnectionInputSchema, PipelineCardProviderSchema, pipelineIsFinal,
    type PipelineCardProvider, type PipelinePush, type PipelineRun
} from '@hapi/protocol/schemas'
import { approvedPipelineOrigin, HOSTED_RUN_LIMIT, PipelineClient, PipelineProviderError } from '../../pipelines/provider'
import { connectionConflict } from '../../pipelines/routing'
import { DISCOVERY_WINDOW_MS } from '../../pipelines/discovery'
import { receiptKey, type PipelineStore } from '../../store/pipelines'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine } from './guards'
import { createSessionPipelineOverviewRoutes } from './sessionPipelineOverview'

const SIBLING_PROVIDER_WINDOW_MS = 60_000
const MIN_REFRESH_MS = 2_000

export function createPipelineRoutes(store: PipelineStore, getEngine: () => SyncEngine | null, client = new PipelineClient(globalThis.fetch,
    async (namespace, runnerId, request) => await getEngine()?.queryPipelineProvider(namespace, runnerId, request) ?? { status: 503 })): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const refreshing = new Map<string, Promise<PipelinePush | null>>()
    store.enableDiscovery((ns, session, id) => refreshOnce(ns, session, id, 'discovery'))
    store.refreshWatched = (ns, session, id, rotation) => refreshOnce(ns, session, id, rotation)

    // Paired Runners must not manage these workspace credentials.
    app.use('/plugins/pipelines/*', async (c, next) => {
        if (c.get('accessKind') === 'runner') return c.json({ error: 'Web access required' }, 403)
        return next()
    })
    app.get('/plugins/pipelines', c => c.json({
        connections: store.listConnections(c.get('namespace')), inherited: store.inheritedApis(c.get('namespace'))
    }))
    app.get('/plugins/pipelines/github/account', async c => {
        if (c.get('accessKind') !== 'web') return c.json({ error: 'Web access required' }, 403)
        const namespace = c.get('namespace')
        const runner = PipelineConnectionInputSchema.shape.runnerId.unwrap().safeParse(c.req.query('runnerId'))
        if (!runner.success || getEngine()?.getMachine(runner.data)?.namespace !== namespace) {
            return c.json({ error: 'Runner unavailable', code: 'runner_unavailable' }, 403)
        }
        c.header('Cache-Control', 'no-store')
        try {
            return c.json({ account: await client.githubAccount(namespace, runner.data) })
        } catch (err) {
            return err instanceof PipelineProviderError && err.kind === 'unauthorized'
                ? c.json({ error: 'GitHub login unavailable', code: 'github_login' }, 403)
                : c.json({ error: 'Runner unavailable', code: 'runner_unavailable' }, 502)
        }
    })
    app.put('/plugins/pipelines/:provider', async c => {
        const provider = PipelineCardProviderSchema.safeParse(c.req.param('provider'))
        const input = PipelineConnectionInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!provider.success || !input.success) return c.json({ error: 'Invalid pipeline connection', code: 'invalid_scope' }, 400)
        const baseUrl = approvedPipelineOrigin(input.data.baseUrl, provider.data)
        if (!baseUrl) return c.json({ error: 'Pipeline service origin is not allowed on this Hub', code: 'origin_not_allowed' }, 400)
        const namespace = c.get('namespace')
        const organizationId = provider.data === 'yunxiao' ? input.data.organizationId : undefined
        const runnerId = input.data.runnerId
        if (runnerId && getEngine()?.getMachine(runnerId)?.namespace !== namespace) {
            return c.json({ error: 'Runner is not available in this workspace', code: 'runner_unavailable' }, 403)
        }
        const { slot, name, gitHost, scope, cardEnabled, githubAccount } = input.data
        if (githubAccount && (c.get('accessKind') !== 'web' || provider.data !== 'github' || !runnerId || input.data.token)) {
            return c.json({ error: 'Invalid GitHub login reference', code: 'github_login' }, 400)
        }
        if (gitHost && provider.data !== 'yunxiao') return c.json({ error: 'Unexpected Git host' }, 400)
        const connection = { provider: provider.data, baseUrl, organizationId, runnerId, slot, name, gitHost, scope, cardEnabled, githubAccount }
        const conflict = () => {
            const existing = store.listConnections(namespace)
            return (c.req.query('create') === '1' && existing.some(item => item.provider === provider.data && item.slot === slot))
                || connectionConflict(existing, connection)
        }
        if (conflict()) return c.json({ error: 'Conflicting pipeline scope or limit reached', code: 'scope_conflict' }, 409)
        try {
            const saved = input.data.token || githubAccount ? null : store.credentials(namespace, provider.data, slot)
            const token = githubAccount ? '' : input.data.token ?? (saved?.baseUrl === baseUrl && !saved.githubAccount &&
                saved.organizationId === organizationId && saved.runnerId === runnerId ? saved.token : null)
            if (token === null) return c.json({ error: 'Enter a connection token for this endpoint', code: 'token_required' }, 400)
            // A paused reference can stay paused even when its original account is offline.
            const unchanged = githubAccount && store.listConnections(namespace).some(c => c.provider === 'github' &&
                c.slot === slot && c.runnerId === runnerId && c.githubAccount?.id === githubAccount.id && c.githubAccount.login === githubAccount.login)
            if (cardEnabled !== false || (!saved && !unchanged) || c.req.query('test') === '1') {
                await client.test({ ...connection, token, namespace, id: '' })
            }
            if (c.req.query('test') === '1') return c.json({ connection, tested: true })
            if (conflict()) return c.json({ error: 'Conflicting pipeline scope or limit reached', code: 'scope_conflict' }, 409)
            return c.json({ connection: store.saveConnection(namespace, connection, token), tested: true })
        } catch (error) {
            if (error instanceof PipelineProviderError && error.kind === 'unauthorized') {
                if (githubAccount) return c.json({ error: 'GitHub account changed or unavailable', code: 'github_login' }, 403)
                return c.json({ error: 'Pipeline token has no access', code: 'access_denied' }, 403)
            }
            return c.json({ error: 'Cannot connect to the pipeline service', code: 'service_unavailable' }, 502)
        }
    })
    app.delete('/plugins/pipelines/:provider', c => {
        const provider = PipelineCardProviderSchema.safeParse(c.req.param('provider'))
        if (!provider.success) return c.json({ error: 'Invalid pipeline provider' }, 400)
        const slot = PipelineConnectionInputSchema.shape.slot.safeParse(c.req.query('slot'))
        if (!slot.success) return c.json({ error: 'Invalid connection' }, 400)
        store.deleteConnection(c.get('namespace'), provider.data, slot.data)
        return c.json({ ok: true })
    })

    function refreshOnce(namespace: string, sessionId: string, id: string, rotation?: number | 'discovery') {
        const key = JSON.stringify([namespace, sessionId, id])
        let task = refreshing.get(key)
        if (!task) {
            task = refresh(namespace, sessionId, id, rotation).finally(() => refreshing.delete(key))
            refreshing.set(key, task)
        }
        return task
    }

    async function refresh(namespace: string, sessionId: string, id: string, rotation?: number | 'discovery'): Promise<PipelinePush | null> {
        const push = store.getPush(namespace, sessionId, id)
        if (!push) return null
        const now = Date.now()
        if (push.checkedAt !== null && now - push.checkedAt < MIN_REFRESH_MS) return push
        const revision = store.queryRevision
        const next = await resolvePush(namespace, push, now, undefined, rotation)
        // A live lookup can replace the displayed run while the old request is in flight.
        if (push.runs.length && revision !== store.queryRevision) {
            const current = store.getPush(namespace, sessionId, id)
            if (!current || current.checkedAt !== push.checkedAt || current.queryStartedAt !== push.queryStartedAt ||
                current.runs.some((run, index) => run.id !== push.runs[index]?.id || run.status !== push.runs[index]?.status)) return current
        }
        // A matrix job may finish without changing the workflow's overall status.
        const changed = next.runs.length !== push.runs.length || next.runs.some((run, index) => {
            const previous = push.runs[index]
            return run.status !== previous?.status || (run.provider === 'github' && !isDeepStrictEqual(run.stages, previous.stages))
        })
        if (rotation !== undefined && next.discovering === push.discovering && !changed &&
            next.blockedProviders.length === push.blockedProviders.length && push.runs.length) return push
        store.updatePush(namespace, sessionId, next)
        if (next.runs.length > push.runs.length || (push.origin === 'display' && changed)) {
            getEngine()?.handleRealtimeEvent?.({ type: 'session-pipelines-changed', namespace, sessionId })
        }
        return next
    }

    async function resolvePush(namespace: string, push: PipelinePush, now: number, onError?: () => void, rotation?: number | 'discovery'): Promise<PipelinePush> {
        const connections = store.cardConnections(namespace, push.git, () => onError?.())
        const blocked = new Set(push.blockedProviders)
        const discover = push.discovering
        const runs = new Map(push.runs.map(run => [runKey(run), run]))
        const update = async (provider: PipelineCardProvider): Promise<void> => {
            if (blocked.has(provider)) return
            const conn = connections.get(provider)
            if (!conn) {
                if (push.runs.some(run => run.provider === provider)) blocked.add(provider)
                return
            }
            try {
                const current = push.runs.filter(run => run.provider === provider)
                // Never silently switch an existing card to another account.
                if (current.some(run => run.connectionId !== conn.id)) {
                    blocked.add(provider)
                    return
                }
                const unfinished = current.filter(run => !pipelineIsFinal(run.status))
                if (provider === 'github' && push.origin === 'display' && current.length === 1) {
                    const run = current[0]
                    if (!unfinished.length) return
                    const next = await client.githubById(conn, { project: push.git.project, runId: run.id },
                        { expected: { git: push.git, run } })
                    if (next && store.cardConnections(namespace, push.git).get('github')?.id === conn.id) {
                        runs.set(runKey(run), next.run)
                    }
                    return
                }
                if (provider === 'github' || provider === 'cnb') {
                    const findMore = typeof rotation !== 'number' && discover && current.length < HOSTED_RUN_LIMIT
                    if (!findMore && !unfinished.length) return
                    const found = await client.hostedRuns(conn, push.git, {
                        sha: push.git.sha, pushedAt: push.pushStartedAt, previous: current, discover: findMore, background: rotation !== undefined
                    })
                    for (const run of found) runs.set(runKey(run), run)
                    return
                }
                // Discovery looks for a missing sibling, not details already on a hidden card.
                if (rotation === 'discovery' && current.length) return
                // Background tracking checks one run per provider, rotating siblings.
                const inProgress = typeof rotation === 'number' && unfinished.length
                    ? [unfinished[rotation % unfinished.length]] : unfinished
                // One unavailable run must not discard its siblings' new statuses.
                const results = await Promise.allSettled(inProgress.map(run => client.refresh(conn, push.git, run)))
                for (const result of results) {
                    if (result.status === 'fulfilled') {
                        runs.set(runKey(result.value), result.value)
                    } else {
                        onError?.()
                        if (result.reason instanceof PipelineProviderError && result.reason.kind === 'unauthorized') blocked.add(provider)
                    }
                }
                if (typeof rotation !== 'number' && discover && !current.length) {
                    const found = provider === 'gitlab'
                        ? await client.discoverGitlab(conn, push.git, push.pushStartedAt)
                        : await client.discoverYunxiao(conn, connections.get('gitlab') ?? null, push.git, push.pushStartedAt)
                    for (const run of found) runs.set(runKey(run), run)
                }
            } catch (error) {
                onError?.()
                // A provider failure never replaces a published run status.
                if (error instanceof PipelineProviderError && error.kind === 'unauthorized') blocked.add(provider)
            }
        }
        await Promise.all([...new Set([...connections.keys(), ...push.runs.map(r => r.provider)])].map(update))
        // Hosted workflows can appear in waves after a single push.
        const hosted = connections.has('github') || connections.has('cnb')
        const windowMs = runs.size && !hosted ? SIBLING_PROVIDER_WINDOW_MS : DISCOVERY_WINDOW_MS
        return {
            ...push, checkedAt: now, runs: Array.from(runs.values()), blockedProviders: Array.from(blocked),
            discovering: discover && push.origin !== 'scan' && now - push.pushedAt < windowMs && [...connections.keys()].some(provider => {
                if (blocked.has(provider)) return false
                const limit = provider === 'github' || provider === 'cnb' ? HOSTED_RUN_LIMIT : 1
                return [...runs.values()].filter(run => run.provider === provider).length < limit
            })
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
        const push = await refreshOnce(namespace, access.sessionId, id)
        return push ? c.json({ push }) : c.json({ error: 'Pipeline push not found' }, 404)
    })

    app.route('/', createSessionPipelineOverviewRoutes(store, getEngine, client))
    return app
}

function runKey(run: PipelineRun): string {
    return JSON.stringify([run.connectionId, run.provider, run.pipelineId, run.id])
}
