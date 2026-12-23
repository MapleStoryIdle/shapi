import { AGENT_REQUEST_LIMIT, GithubRunLinkSchema, type GithubRunLink, type YunxiaoPipelineQuery } from '@hapi/protocol/schemas'
import { z } from 'zod'
import { GithubActionJobSchema as actionJob, GithubActionRunSchema as actionRun, GithubActionStateSchema as actionState } from '@hapi/protocol/schemas'
import { GitPushReceiptSchema, PipelineGithubAccountSchema, pipelineIsFinal, type GitPushReceipt, type PipelineGitTarget, type PipelineProvider, type PipelineRun, type PipelineStep, type PipelineStatus, type PipelineReadRequest, type PipelineReadResponse, type SessionPipelineQuery } from '@hapi/protocol/schemas'
import type { PipelineCredentials } from '../store/pipelines'
import { approvedPipelineOrigin, readPipelineApi } from '@hapi/protocol/pipelineTransport'
export { approvedPipelineOrigin }

const idField = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,24}$/)]).transform(String)
const PUSH_CLOCK_SKEW_MS = 1_000
const PUSH_EXECUTION_WINDOW_MS = 120_000
const FLOW_CATALOG_LIMIT = 30
const flowStatuses = { running: 'RUNNING', success: 'SUCCESS', failed: 'FAIL', waiting: 'WAITING', canceled: 'CANCELED' }
const PIPELINE_LOOKUP_CONCURRENCY = AGENT_REQUEST_LIMIT
export const HOSTED_RUN_LIMIT = 12
const FLOW_OVERVIEW_PIPELINE_LIMIT = 12
const dict = z.record(z.string(), z.unknown())
const gitDetail = z.object({
    id: idField, sha: z.string(), ref: z.string(), status: z.string(),
    name: z.string().nullish(), web_url: z.string().nullish(), created_at: z.string().nullish(),
    started_at: z.string().nullish(), finished_at: z.string().nullish(), duration: z.number().nullish()
})
const cnbBuild = z.object({
    sn: z.string().regex(/^[\w-]{1,128}$/), sha: GitPushReceiptSchema.shape.sha, event: z.string(), sourceRef: z.string(),
    slug: z.string().optional(), sourceSlug: z.string().optional(), status: z.string(), createTime: z.string(),
    title: z.string().optional(), buildLogUrl: z.string().optional(),
    pipelines: z.array(z.object({ id: z.string(), labels: z.string().optional(), status: z.string() })).nullish()
})
const cnbStatus = z.object({
    pipelinesStatus: z.record(z.string(), z.object({
        id: z.string().optional(), name: z.string().optional(), status: z.string(),
        stages: z.array(z.object({ name: z.string(), status: z.string() })).nullish()
    })).nullish()
})
const commitStatus = z.object({
    sha: z.string(), ref: z.string().nullish(), target_url: z.string().nullish(), targetUrl: z.string().nullish(),
    name: z.string().nullish(), context: z.string().nullish(), created_at: z.string().nullish(), createdAt: z.string().nullish()
})
const flowTiming = z.object({
    status: z.string().nullish(), startTime: z.number().nullish(), endTime: z.number().nullish()
})
const flowDetail = z.object({
    pipelineId: idField, pipelineRunId: idField, pipelineName: z.string().nullish(),
    status: z.string(), startTime: z.number().nullish(), endTime: z.number().nullish(), webUrl: z.string().nullish(),
    sources: z.array(z.object({ data: dict })).nullish(),
    stages: z.array(z.object({
        name: z.string(), stageInfo: flowTiming.extend({
            jobs: z.array(flowTiming.extend({ name: z.string() })).nullish().catch([])
        }).nullish()
    })).nullish()
})

export class PipelineProviderError extends Error {
    constructor(readonly kind: 'unauthorized' | 'unavailable' | 'rejected' | 'not-found') {
        super(kind)
    }
}

type RepositoryRef = Pick<PipelineGitTarget, 'host' | 'project' | 'branch'>
type FlowDefinition = {
    id: string; name: string; source: string; branchMode: boolean; canTrigger: boolean; defaultBranches: string[]
    envId?: number; envName?: string
}

function linkAtOrigin(raw: string | null | undefined, origins: string[]): string | null {
    if (!raw) return null
    try {
        const url = new URL(raw)
        if (!origins.includes(url.origin) || url.username || url.password) return null
        return url.href
    } catch {
        return null
    }
}

function status(value?: string | null): PipelineStatus {
    switch (value?.toLowerCase()) {
        case 'pending': case 'scheduled': case 'created': case 'queued': case 'preparing': case 'waiting_for_resource': return 'queued'
        case 'running': case 'canceling': case 'cancelling': case 'waiting_for_callback': return 'running'
        case 'manual': case 'waiting': case 'paused': return 'waiting'
        case 'success': return 'success'
        case 'failed': case 'fail': case 'failure': return 'failed'
        case 'canceled': case 'cancelled': return 'canceled'
        case 'skipped': case 'skip': return 'skipped'
        default: return 'unknown'
    }
}

function date(value?: string | null): number | null {
    const time = value ? Date.parse(value) : NaN
    return Number.isFinite(time) ? time : null
}

function epoch(value?: number | null): number | null {
    return value && value >= 946684800000 && value < 4_102_444_800_000 ? value : null
}

function flowPath(conn: PipelineCredentials, service: 'flow' | 'codeup'): string {
    return '/oapi/v1/' + service + (conn.organizationId ? '/organizations/' + encodeURIComponent(conn.organizationId) : '')
}

export class PipelineClient {
    constructor(
        private readonly fetcher: typeof globalThis.fetch = globalThis.fetch,
        private readonly runnerRead?: (namespace: string, runnerId: string, request: PipelineReadRequest) => Promise<PipelineReadResponse>
    ) {}

    private async get(conn: PipelineCredentials, path: string, query = new URLSearchParams(), missing: boolean = false,
        trigger?: PipelineReadRequest['trigger']): Promise<unknown> {
        const origin = approvedPipelineOrigin(conn.baseUrl, conn.provider)
        if (!origin) throw new PipelineProviderError('unauthorized')
        if (conn.githubAccount && (conn.provider !== 'github' || !conn.runnerId || trigger || conn.token)) {
            throw new PipelineProviderError('unauthorized')
        }
        const request: PipelineReadRequest = conn.githubAccount
            ? { provider: 'github', origin: 'https://api.github.com', path, query: query.toString(), githubAccount: conn.githubAccount }
            : { provider: conn.provider, origin, path, query: query.toString(), token: conn.token, ...(trigger ? { trigger } : {}) }
        const response = conn.runnerId && conn.namespace && this.runnerRead
            ? await this.runnerRead(conn.namespace, conn.runnerId, request)
            : !conn.runnerId ? await readPipelineApi(request, this.fetcher) : { status: 502 }
        if (response.status === 404 && missing) return null
        if (response.status === 401 || response.status === 403) throw new PipelineProviderError('unauthorized')
        if (trigger && response.status >= 400 && response.status < 500) throw new PipelineProviderError('rejected')
        if (response.status < 200 || response.status >= 300 || response.body === undefined) throw new PipelineProviderError('unavailable')
        return response.body
    }

    async githubAccount(namespace: string, runnerId: string) {
        const result = await this.runnerRead?.(namespace, runnerId, {
            provider: 'github', origin: 'https://api.github.com', path: '/user', query: '', githubAccount: 'current'
        })
        if (result?.status === 403 || result?.status === 401) throw new PipelineProviderError('unauthorized')
        if (result?.status !== 200) throw new PipelineProviderError('unavailable')
        return PipelineGithubAccountSchema.parse(result.body)
    }

    async test(conn: PipelineCredentials): Promise<void> {
        if (conn.githubAccount) {
            const current = PipelineGithubAccountSchema.parse(await this.get(conn, '/user'))
            if (current.id !== conn.githubAccount.id || current.login !== conn.githubAccount.login) {
                throw new PipelineProviderError('unauthorized')
            }
            return
        }
        if (conn.provider === 'github' || conn.provider === 'cnb') {
            const user = await this.get(conn, conn.provider === 'github' ? '/user' : '/user/whoami')
            z.object({}).parse(user)
            return
        }
        const path = conn.provider === 'gitlab' ? '/api/v4/user' : flowPath(conn, 'flow') + '/pipelines'
        await this.get(conn, path, new URLSearchParams({ perPage: '1' }))
    }

    async gitlabBranchSha(conn: PipelineCredentials, project: string, branch: string) {
        const path = '/api/v4/projects/' + encodeURIComponent(project) + '/repository/branches/' + encodeURIComponent(branch)
        const reply = await this.get(conn, path, undefined, true)
        const ref = z.object({ name: z.literal(branch), commit: z.object({ id: GitPushReceiptSchema.shape.sha }) }).safeParse(reply)
        return ref.success ? ref.data.commit.id : null
    }

    // Only the displayed run needs the same timing and stage graph as a push.
    // Share its jobs with the failure summary; never fetch traces.
    async queryGitlabCi(conn: PipelineCredentials, repo: Pick<RepositoryRef, 'host' | 'project'>, query: SessionPipelineQuery) {
        if (conn.provider !== 'gitlab' || new URL(conn.baseUrl).host !== repo.host) throw new PipelineProviderError('unauthorized')
        const root = '/api/v4/projects/' + encodeURIComponent(repo.project)
        const params = new URLSearchParams({ per_page: '5' })
        let sha = query.sha
        if (sha && sha.length < 40) {
            const commit = await this.get(conn, root + '/repository/commits/' + sha, new URLSearchParams({ stats: 'false' }), true)
            if (!commit) throw new PipelineProviderError('not-found')
            const full = z.object({ id: GitPushReceiptSchema.shape.sha }).parse(commit).id
            if (!full.startsWith(sha)) throw new PipelineProviderError('unavailable')
            sha = full
        }
        if (!query.mr) {
            if (query.branch) params.set('ref', query.branch)
            if (sha) params.set('sha', sha)
            params.set('order_by', 'id')
            params.set('sort', 'desc')
        }
        const path = root + (query.mr ? '/merge_requests/' + query.mr : '') + '/pipelines'
        const rows = await this.get(conn, path, params, true)
        if (!rows) throw new PipelineProviderError('not-found')
        const matches = z.array(gitDetail).parse(rows)
            .filter(run => (!sha || run.sha === sha) && (!query.branch || run.ref === query.branch)
                && GitPushReceiptSchema.shape.sha.safeParse(run.sha).success)
            .sort((a, b) => b.id.length - a.id.length || b.id.localeCompare(a.id))
        const runs = [...new Map(matches.map(r => [r.id, r])).values()].slice(0, 5)
        const card = query.display === false ? undefined : runs[0]
        const jobsById = new Map<string, z.infer<typeof gitJobs>>()
        const reads: Array<() => Promise<void>> = []
        let verified = card
        if (card) reads.push(async () => {
            const detail = gitDetail.parse(await this.get(conn, root + '/pipelines/' + card.id))
            if (detail.id !== card.id || detail.sha !== card.sha || detail.ref !== card.ref) {
                verified = undefined
                return
            }
            verified = { ...card, ...detail, name: detail.name ?? card.name,
                web_url: detail.web_url ?? card.web_url, created_at: detail.created_at ?? card.created_at }
        })
        for (const run of runs) {
            if (run !== card && status(run.status) !== 'failed') continue
            reads.push(async () => {
                const jobs = await this.gitlabJobs(conn, root + '/pipelines/' + run.id, run !== card)
                jobsById.set(run.id, jobs)
            })
        }
        // Enrichment is best effort. A denied detail request must not lose the list.
        await lookupPipelineBatch(reads, read => read())
        if (card && !verified) jobsById.delete(card.id)
        // On large pipelines the first page can omit the failing job. Keep
        // the scoped failure lookup in that case without paging the whole run.
        const failurePage = verified && status(verified.status) === 'failed' && jobsById.get(verified.id)?.length === 100
            ? await this.gitlabJobs(conn, root + '/pipelines/' + verified.id, true).catch(() => undefined)
            : undefined
        return runs.map(row => {
            const run = row === card && verified ? verified : row
            const all = jobsById.get(row.id) ?? []
            const summary = row === card && failurePage ? failurePage : all
            const jobs = status(run.status) === 'failed' ? summary.filter(j => j.status === 'failed' && !j.allow_failure) : []
            return {
                snapshot: run === verified ? this.gitlabSnapshot(conn, run, all) : undefined,
                id: run.id, name: run.name ?? 'GitLab #' + run.id, status: status(run.status),
                branch: run.ref, sha: run.sha, createdAt: date(run.created_at),
                failed: [...new Set(jobs.map(j => j.stage))].slice(0, 4),
                failedJobs: jobs.slice(0, 4).map(j => j.name),
                partial: status(run.status) === 'failed' && (summary.length >= 100 || !jobs.length || jobs.length > 4)
            }
        })
    }

    async listGitlabRuns(conn: PipelineCredentials, git: RepositoryRef): Promise<PipelineRun[]> {
        if (new URL(conn.baseUrl).host !== git.host) return []
        const path = '/api/v4/projects/' + encodeURIComponent(git.project) + '/pipelines'
        const candidates = z.array(gitDetail).parse(await this.get(conn, path, new URLSearchParams({
            ref: git.branch, per_page: '5', order_by: 'id', sort: 'desc'
        }), true) ?? [])
        return await Promise.all(candidates.filter(run => run.ref === git.branch && GitPushReceiptSchema.shape.sha.safeParse(run.sha).success)
            .sort((a, b) => b.id.length - a.id.length || b.id.localeCompare(a.id))
            .slice(0, 5).map(async run => ({
                ...await this.gitlabRun(conn, { ...git, sha: run.sha }, run.id), sha: run.sha
            })))
    }

    async flowDefinition(conn: PipelineCredentials, git: RepositoryRef, id: string, fallbackName?: string): Promise<FlowDefinition | null> {
        if (!/^\d{1,24}$/.test(id)) return null
        const path = flowPath(conn, 'flow') + '/pipelines/' + id
        const raw = await this.get(conn, path, undefined, true)
        if (!raw) return null
        const source = z.object({ data: z.object({ repo: z.string().nullish(), branch: z.string().nullish(), isBranchMode: z.boolean().nullish() }) })
        const value = z.object({
            pipelineId: idField.optional(), name: z.string().optional(), pipelineName: z.string().optional(),
            envId: z.number().int().nonnegative().optional().catch(undefined), envName: z.string().optional().catch(undefined),
            pipelineConfig: z.object({ sources: z.array(source).optional() }).optional(),
            sources: z.array(source).optional()
        }).parse(raw)
        if (value.pipelineId && value.pipelineId !== id) throw new PipelineProviderError('unavailable')
        const sources = value.pipelineConfig?.sources ?? value.sources ?? []
        const matches = sources.filter(item => item.data.repo && sameSourceRepo(item.data.repo, git))
        const match = matches[0]?.data
        if (!match?.repo) return null
        // Do not silently run other code sources at the platform's defaults.
        return { id, name: value.name ?? value.pipelineName ?? fallbackName ?? '云效 #' + id, source: match.repo,
            envId: value.envId, envName: value.envName,
            branchMode: match.isBranchMode === true, canTrigger: sources.length === 1,
            defaultBranches: matches.flatMap(({ data }) => data.branch ? [data.branch.replace(/^refs\/heads\//, '')] : []) }
    }

    // One upstream page per explicit request. Flow's list has no repository
    // selector, so verify each candidate before returning even its name or ID.
    async queryFlow(conn: PipelineCredentials, git: RepositoryRef, query: YunxiaoPipelineQuery,
        label: (value: string) => string, signal: AbortSignal) {
        if (conn.provider !== 'yunxiao' || (query.project && query.project !== git.project)) {
            throw new PipelineProviderError('unauthorized')
        }
        const path = flowPath(conn, 'flow') + '/pipelines'
        const page = query.page ?? 1
        const size = query.pipelineId ? 5 : 10
        const params = new URLSearchParams({ page: String(page), perPage: String(size) })
        if (query.status) params.set(query.pipelineId ? 'status' : 'statusList', flowStatuses[query.status])
        const envelope = (count: number, partial: boolean) => ({
            pluginId: 'pipeline' as const, source: 'yunxiao' as const, project: git.project, checkedAt: Date.now(),
            partial: partial || count > size || (page === 1000 && count === size),
            ...(count >= size && page < 1000 && { nextPage: page + 1 })
        })
        signal.throwIfAborted()
        if (!query.pipelineId) {
            if (query.pipelineName) params.set('pipelineName', query.pipelineName)
            const rows = z.array(z.object({ pipelineId: idField, pipelineName: z.string().optional() }))
                .parse(await this.get(conn, path, params))
            const names = new Map(rows.slice(0, size).map(row => [row.pipelineId, row.pipelineName]))
            const matches = await flowPage([...names.keys()], signal, id => this.flowDefinition(conn, git, id, names.get(id)))
            const items = matches.values.flatMap(def => {
                if (!def || query.branch && !def.defaultBranches.includes(query.branch)) return []
                if (query.pipelineName && !def.name.toLowerCase().includes(query.pipelineName.toLowerCase())) return []
                return [{ pipelineId: def.id, name: label(def.name), singleSource: def.canTrigger,
                    envId: def.envId, envName: def.envName ? label(def.envName) : undefined,
                    branchMode: def.branchMode, defaultBranches: def.defaultBranches.slice(0, 8).map(label) }]
            })
            return { ...envelope(rows.length, matches.partial), kind: 'definitions' as const, items }
        }

        const definition = await this.flowDefinition(conn, git, query.pipelineId)
        if (!definition) throw new PipelineProviderError('rejected')
        signal.throwIfAborted()
        const rows = query.runId ? [{ pipelineRunId: query.runId }] : z.array(z.object({
            pipelineId: idField.refine(id => id === definition.id).optional(),
            pipelineRunId: idField
        })).parse(await this.get(conn, path + '/' + definition.id + '/runs', params))
        const ids = [...new Set(rows.slice(0, size).map(row => row.pipelineRunId))]
        const matches = await flowPage(ids, signal, id => this.flowDetail(conn, definition.id, id))
        let partial = matches.partial
        const summarize = (step: PipelineStep) => ({
            name: label(step.name), status: step.status, durationMs: step.durationMs ?? null
        })
        const items = matches.values.flatMap(detail => {
            const source = detail.sources?.find(({ data }) => typeof data.repo === 'string' && sameSourceRepo(data.repo, git))
            // A pipeline can change repositories after a run; verify the run itself.
            if (!source) {
                if (query.runId) throw new PipelineProviderError('rejected')
                partial = true
                return []
            }
            const branch = typeof source.data.branch === 'string' ? source.data.branch.replace(/^refs\/heads\//, '') : null
            const sha = GitPushReceiptSchema.shape.sha.safeParse(sourceCommit(source.data)).data
            const run = this.flowSnapshot(conn, detail, null)
            if (query.branch && branch !== query.branch || query.sha && !sha?.startsWith(query.sha)
                || query.status && run.status !== query.status) return []
            const failed = run.stages.filter(stage => stage.status === 'failed')
            const failedJobs = run.stages.flatMap(stage => stage.jobs?.filter(job => job.status === 'failed') ?? [])
            if (failed.length > 8 || failedJobs.length > 12 || (query.runId && (run.stages.length > 12
                || run.stages.some(stage => (stage.jobs?.length ?? 0) > 12)))) partial = true
            return [{ runId: run.id, status: run.status, startedAt: run.startedAt, durationMs: run.durationMs,
                branch: branch ? label(branch) : null, sha, failed: failed.slice(0, 8).map(s => label(s.name)),
                failedJobs: failedJobs.slice(0, 12).map(job => label(job.name)),
                ...(query.runId && { stages: run.stages.slice(0, 12).map(stage => ({
                    ...summarize(stage), jobs: (stage.jobs ?? []).slice(0, 12).map(summarize)
                })) }) }]
        })
        return { ...envelope(rows.length, partial), kind: 'runs' as const, pipelineId: definition.id, name: label(definition.name), items }
    }

    async listFlowDefinitions(conn: PipelineCredentials, git: RepositoryRef): Promise<{ definitions: FlowDefinition[]; partial: boolean }> {
        const path = flowPath(conn, 'flow') + '/pipelines'
        const ids = new Set<string>()
        const pageSchema = z.array(z.object({ pipelineId: idField }))
        let partial = false
        for (let page = 1; page <= 3; page++) {
            const rows = await this.get(conn, path, new URLSearchParams({
                page: String(page), perPage: String(FLOW_CATALOG_LIMIT)
            })).then(body => pageSchema.parse(body)).catch((error: unknown) => {
                if (page === 1) throw error
                partial = true
                return []
            })
            const priorSize = ids.size
            for (const { pipelineId } of rows) ids.add(pipelineId)
            if (rows.length < FLOW_CATALOG_LIMIT) break
            if (ids.size === priorSize || page === 3) {
                partial = true
                break
            }
        }
        const definitions: FlowDefinition[] = []
        let readable = 0
        let denied = 0
        for (const result of await lookupPipelineBatch([...ids], id => this.flowDefinition(conn, git, id))) {
            if (result.status === 'fulfilled') {
                readable++
                if (result.value) definitions.push(result.value)
            } else if (result.reason instanceof PipelineProviderError && result.reason.kind === 'unauthorized') {
                // Flow may list pipeline names the account isn't allowed to open.
                denied++
            } else partial = true
        }
        return { definitions, partial: partial || (readable === 0 && denied > 0) }
    }

    async listFlowRuns(conn: PipelineCredentials, git: RepositoryRef, definitions: FlowDefinition[], automatic: boolean):
        Promise<{ runs: PipelineRun[]; partial: boolean }> {
        // Prefer pipelines configured for this branch, but keep a small sample of
        // other definitions: manual and push-triggered runs can override the default.
        const ordered = automatic ? [
            ...definitions.filter(item => item.defaultBranches.includes(git.branch)),
            ...definitions.filter(item => !item.defaultBranches.includes(git.branch))
        ].slice(0, FLOW_OVERVIEW_PIPELINE_LIMIT) : definitions
        const rowSchema = z.object({
            pipelineRunId: idField, status: z.string().nullish(), startTime: z.number().nullish(), endTime: z.number().nullish()
        })
        const pageSize = automatic ? 3 : 8
        const pages = await lookupPipelineBatch(ordered, async definition => {
            const path = flowPath(conn, 'flow') + '/pipelines/' + definition.id + '/runs'
            return z.array(rowSchema).parse(await this.get(conn, path, new URLSearchParams({ perPage: String(pageSize) })))
                .slice(0, pageSize).map(item => ({ item, definition }))
        })
        const candidates = pages.flatMap(result => result.status === 'fulfilled' ? result.value : [])
        // The latest run can already be finished even though an older one is still running.
        candidates.sort((a, b) => (b.item.startTime ?? 0) - (a.item.startTime ?? 0)
            || b.item.pipelineRunId.length - a.item.pipelineRunId.length || b.item.pipelineRunId.localeCompare(a.item.pipelineRunId))
        const results = await lookupPipelineBatch(candidates.slice(0, 12), async ({ item, definition }) => {
            const detail = await this.flowDetail(conn, definition.id, item.pipelineRunId)
            const source = detail.sources?.find(({ data }) =>
                (data.branch === git.branch || data.branch === 'refs/heads/' + git.branch) &&
                typeof data.repo === 'string' && sameSourceRepo(data.repo, git))
            if (!source) return []
            const run = { ...detail, startTime: detail.startTime ?? item.startTime, endTime: detail.endTime ?? item.endTime }
            const snapshot = this.flowSnapshot(conn, run, flowRunLink(conn, run.webUrl)?.url ?? null, definition.name)
            const sha = GitPushReceiptSchema.shape.sha.safeParse(sourceCommit(source.data))
            return [sha.success ? { ...snapshot, sha: sha.data } : snapshot]
        })
        return {
            runs: results.flatMap(result => result.status === 'fulfilled' ? result.value : []).slice(0, 5),
            partial: ordered.length < definitions.length || candidates.length > 12 || [...pages, ...results].some(result => result.status === 'rejected')
        }
    }

    async triggerRun(conn: PipelineCredentials, token: string, git: GitPushReceipt, definition?: FlowDefinition): Promise<{ git: GitPushReceipt; run: PipelineRun }> {
        const write = { ...conn, token }
        if (conn.provider === 'gitlab' && new URL(conn.baseUrl).host === git.host) {
            const raw = await this.get(write, '/api/v4/projects/' + encodeURIComponent(git.project) + '/pipeline',
                undefined, false, { branch: git.branch })
            const value = gitDetail.parse(raw)
            const attached = GitPushReceiptSchema.parse({ ...git, branch: value.ref, sha: value.sha })
            if (attached.branch !== git.branch) throw new PipelineProviderError('unavailable')
            const state = status(value.status)
            return { git: attached, run: { provider: 'gitlab', connectionId: conn.id, id: value.id,
                name: value.name ?? 'GitLab #' + value.id, status: state, url: linkAtOrigin(value.web_url, [conn.baseUrl]),
                startedAt: date(value.started_at), finishedAt: date(value.finished_at) ?? undefined,
                durationMs: typeof value.duration === 'number' ? value.duration * 1000 : null, stages: [] } }
        }
        if (conn.provider === 'yunxiao' && definition?.canTrigger) {
            const id = idField.parse(await this.get(write, flowPath(conn, 'flow') + '/pipelines/' + definition.id + '/runs',
                undefined, false, { branch: git.branch, source: definition.source, branchMode: definition.branchMode }))
            return { git, run: { provider: 'yunxiao', connectionId: conn.id, id, pipelineId: definition.id,
                name: definition.name, status: 'queued', url: null, startedAt: null, durationMs: null, stages: [] } }
        }
        throw new PipelineProviderError('rejected')
    }

    private async githubJobs(conn: PipelineCredentials, project: string, id: string): Promise<PipelineRun['stages']> {
        const path = '/repos/' + project + '/actions/runs/' + id + '/jobs'
        const payload = await this.get(conn, path, new URLSearchParams({ per_page: '50' }))
        const { jobs } = z.object({ jobs: z.array(actionJob) }).parse(payload)
        return jobs.slice(0, 50).map(job => {
            const stage = step(job.name, actionStatus(job), date(job.started_at), date(job.completed_at))
            const failures = job.steps?.filter(s => actionStatus(s) === 'failed').slice(0, 10)
            return { ...stage, ...(job.id && (stage.status === 'failed' || stage.status === 'canceled') && { failedJobId: job.id }),
                ...(failures?.length && { jobs: failures.map(s => ({
                    ...step(s.name, 'failed', date(s.started_at), date(s.completed_at)), failedJobId: job.id
                })) }) }
        })
    }

    // A dispatch can target a different ref from the checkout. The exact run,
    // not the most recent workflow on that branch, supplies the card identity.
    async githubById(conn: PipelineCredentials, link: GithubRunLink, options: {
        startedAt?: number; expected?: { git: GitPushReceipt; run: PipelineRun }
    } = {}) {
        if (conn.provider !== 'github' || !GithubRunLinkSchema.safeParse(link).success) return null
        const { project, runId } = link
        const path = '/repos/' + project + '/actions/runs/' + runId
        const prior = options.expected
        // Only a pinned, previously verified run may batch both reads. This
        // lets the CLI transport share its before/after GitHub login checks.
        const metadata = this.get(conn, path, undefined, true)
        const jobs = () => this.githubJobs(conn, project, runId).catch(() => prior?.run.stages ?? [])
        const batch = prior && conn.githubAccount ? jobs() : undefined
        const row = actionRun.safeParse(await metadata).data
        if (!row || row.id !== runId || !row.head_branch || row.head_branch.length > 512 ||
            row.repository.full_name.toLowerCase() !== project.toLowerCase()) return null
        const created = date(row.created_at)
        if (options.startedAt !== undefined && (row.event !== 'workflow_dispatch' || !created ||
            created < options.startedAt - 5000 || created > Date.now() + 5000)) return null
        if (prior && (row.workflow_id !== prior.run.pipelineId || row.head_branch !== prior.git.branch ||
            row.head_sha !== prior.git.sha || conn.id !== prior.run.connectionId)) return null
        const git = { host: 'github.com', project, branch: row.head_branch, sha: row.head_sha }
        const parsed = githubRun(conn, git, row, false)
        if (!parsed) return null
        const { createdAt: _, ...run } = parsed
        run.url = 'https://github.com/' + project + '/actions/runs/' + runId
        // A workflow may return to queued while waiting for another platform.
        run.stages = await (batch ?? jobs())
        return { git, run }
    }

    // One list per push, not per workflow. Exact commit and branch evidence is
    // mandatory for automatic cards; the overview deliberately queries a branch.
    async hostedRuns(conn: PipelineCredentials, git: RepositoryRef, match?: {
        sha: string; pushedAt?: number; previous?: PipelineRun[]; discover: boolean; background?: boolean
    }): Promise<PipelineRun[]> {
        const github = conn.provider === 'github'
        if (github ? !['github.com', 'ssh.github.com'].includes(git.host) :
            conn.provider !== 'cnb' || git.host !== 'cnb.cool') return []
        if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(git.project) || git.project.split('/').some(p => p === '.' || p === '..')) return []
        const path = github ? '/repos/' + git.project + '/actions/runs' : '/' + git.project + '/-/build'
        const query = github ? new URLSearchParams({ ...(match && { event: 'push' }), branch: git.branch, per_page: '20' })
            : new URLSearchParams({ event: 'push', sourceRef: git.branch, page_size: '20' })
        if (match) query.set(github ? 'head_sha' : 'sha', match.sha)
        const payload = await this.get(conn, github ? path : path + '/logs', query, true)
        if (!payload) return []
        const items = z.array(z.unknown()).parse(dict.parse(payload)[github ? 'workflow_runs' : 'data'] ?? [])
        const selected: PipelineRun[] = []
        const seen = new Set<string>()
        // This budget spans every probe for the push, not just one response.
        const priorRuns = new Map(match?.previous?.filter(r => r.connectionId === conn.id).map(r => [r.id, r]))
        let remaining = (match ? HOSTED_RUN_LIMIT : 5) - priorRuns.size
        for (const item of items.slice(0, 20)) {
            const run: (PipelineRun & { createdAt: number | null }) | undefined = github
                ? githubRun(conn, git, item, !!match) : cnbRun(conn, git, item)
            if (!run || seen.has(run.id) || (match && run.sha !== match.sha)) continue
            const prior = priorRuns.get(run.id)
            if (prior) {
                if (prior.pipelineId !== run.pipelineId) continue
                if (prior.status === run.status && (match?.background || pipelineIsFinal(prior.status))) continue
            } else {
                if (remaining <= 0 || (match && (!match.discover || match.pushedAt == null ||
                    !belongsToPush(run.createdAt, match.pushedAt)))) continue
                remaining--
            }
            seen.add(run.id)
            const { createdAt: _, ...snapshot } = run
            selected.push(snapshot)
            if (selected.length >= (match ? HOSTED_RUN_LIMIT : 5)) break
        }
        const results = await lookupPipelineBatch(selected, async run => {
            if (run.status === 'queued') return run
            const previous = priorRuns.get(run.id)
            try {
                if (github) {
                    run.stages = await this.githubJobs(conn, git.project, run.id)
                } else {
                    const detail = cnbStatus.parse(await this.get(conn, path + '/status/' + run.id))
                    const stages = Object.entries(detail.pipelinesStatus ?? {}).slice(0, 50).map(([key, pipeline]) => ({
                        name: pipeline.name || key, status: buildStatus(pipeline.status),
                        jobs: pipeline.stages?.slice(0, 50).map(stage => ({ name: stage.name, status: buildStatus(stage.status) }))
                    }))
                    if (stages.length) run.stages = stages
                }
            } catch {
                // Detail permissions may be narrower than build history.
                if (!run.stages.length && previous?.status === run.status) run.stages = previous.stages
            }
            return run
        })
        return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    }

    async discoverGitlab(conn: PipelineCredentials, receipt: GitPushReceipt, pushedAt: number): Promise<PipelineRun[]> {
        if (new URL(conn.baseUrl).host !== receipt.host) return []
        const path = '/api/v4/projects/' + encodeURIComponent(receipt.project) + '/pipelines'
        const candidates = z.array(gitDetail).parse(await this.get(conn, path, new URLSearchParams({
            sha: receipt.sha, ref: receipt.branch, source: 'push', per_page: '10'
        }), true) ?? [])
        const matches = await Promise.allSettled(candidates.filter(run =>
            run.sha === receipt.sha && run.ref === receipt.branch && belongsToPush(date(run.created_at), pushedAt)
        ).slice(0, 5).map(run => this.gitlabRun(conn, receipt, run.id)))
        const found = matches.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
        if (!found.length && matches[0]?.status === 'rejected') throw matches[0].reason
        return found
    }

    private async gitlabRun(conn: PipelineCredentials, receipt: GitPushReceipt, id: string): Promise<PipelineRun> {
        const path = '/api/v4/projects/' + encodeURIComponent(receipt.project) + '/pipelines/' + encodeURIComponent(id)
        const value = gitDetail.parse(await this.get(conn, path))
        if (value.id !== id || value.sha !== receipt.sha || value.ref !== receipt.branch) throw new PipelineProviderError('unavailable')
        const jobs = status(value.status) !== 'queued' ? await this.gitlabJobs(conn, path).catch(() => []) : []
        return this.gitlabSnapshot(conn, value, jobs)
    }

    private async gitlabJobs(conn: PipelineCredentials, path: string, failedOnly = false) {
        const params = new URLSearchParams()
        if (failedOnly) params.set('scope[]', 'failed')
        params.set('per_page', '100')
        return gitJobs.parse(await this.get(conn, path + '/jobs', params))
    }

    private gitlabSnapshot(conn: PipelineCredentials, value: z.infer<typeof gitDetail>, jobs: z.infer<typeof gitJobs>): PipelineRun {
        const { id } = value
        const state = status(value.status)
        const startedAt = date(value.started_at)
        const finished = date(value.finished_at)
        return {
            provider: conn.provider, connectionId: conn.id, id, status: state,
            name: value.name ?? 'GitLab #' + id,
            url: linkAtOrigin(value.web_url, [conn.baseUrl]),
            startedAt, finishedAt: finished ?? undefined,
            durationMs: value.duration != null && value.duration >= 0 ? value.duration * 1000
                : pipelineIsFinal(state) && startedAt !== null && finished !== null ? Math.max(0, finished - startedAt) : null,
            stages: summarizeJobs(jobs)
        }
    }

    async discoverYunxiao(conn: PipelineCredentials, gitlab: PipelineCredentials | null, git: GitPushReceipt, pushedAt: number): Promise<PipelineRun[]> {
        const project = encodeURIComponent(git.project)
        let raw: unknown = null
        const gitlabSource = gitlab && new URL(gitlab.baseUrl).host === git.host
        if (gitlabSource) {
            raw = await this.get(gitlab, '/api/v4/projects/' + project + '/repository/commits/' + git.sha + '/statuses',
                new URLSearchParams({ ref: git.branch, per_page: '20' }), true).catch(() => null)
        } else if (git.host === 'codeup.aliyun.com' || git.host === new URL(conn.baseUrl).host) {
            raw = await this.get(conn, flowPath(conn, 'codeup') + '/repositories/' + project + '/commits/' + git.sha + '/statuses',
                new URLSearchParams({ perPage: '20' }), true).catch(() => null)
        }
        const matched = new Map<string, { pipelineId: string; runId: string; url: string; name?: string }>()
        for (const item of z.array(commitStatus).parse(raw ?? [])) {
            if (item.sha !== git.sha || (gitlabSource && item.ref !== git.branch) ||
                !belongsToPush(date(item.created_at ?? item.createdAt), pushedAt)) continue
            const target = flowRunLink(conn, item.target_url ?? item.targetUrl)
            if (target) matched.set(target.pipelineId + ':' + target.runId, { ...target, name: item.name ?? item.context ?? undefined })
        }
        const linked = await lookupPipelineBatch(Array.from(matched.values()).slice(0, 5), async entry => {
            const value = await this.flowDetail(conn, entry.pipelineId, entry.runId)
            // The GitLab commit status carries the ref; Codeup statuses don't, so require it in the run.
            if (!gitlabSource && !value.sources?.some(source => sourceMatches(source.data, git, false))) return null
            const snapshot = this.flowSnapshot(conn, value, entry.url, entry.name)
            return snapshot.startedAt !== null && snapshot.startedAt < pushedAt - PUSH_CLOCK_SKEW_MS ? null : snapshot
        })
        const confirmed = linked.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
        if (confirmed.length) return confirmed

        // Some organizations don't write commit statuses back to their code host.
        // Probe only a small recent window and require the run's own source SHA.
        const path = flowPath(conn, 'flow') + '/pipelines'
        const since = String(Math.max(0, pushedAt - PUSH_CLOCK_SKEW_MS))
        const until = String(pushedAt + PUSH_EXECUTION_WINDOW_MS)
        const pipelineEntry = z.object({ pipelineId: idField, pipelineName: z.string().optional() })
        const pipelines = z.array(pipelineEntry).parse(await this.get(conn, path, new URLSearchParams({
            executeStartTime: since, executeEndTime: until, perPage: String(FLOW_CATALOG_LIMIT)
        }))).slice(0, FLOW_CATALOG_LIMIT)
        const listCandidates = async (pipeline: z.infer<typeof pipelineEntry>) => {
            const items = z.array(z.object({ pipelineRunId: idField, startTime: z.number(), triggerMode: z.number().optional() }))
                .parse(await this.get(conn, path + '/' + pipeline.pipelineId + '/runs',
                    new URLSearchParams({ startTime: since, perPage: '10' })))
            return items.filter(item => belongsToPush(epoch(item.startTime), pushedAt) && item.triggerMode === 3)
                .map(item => ({ ...item, ...pipeline }))
        }
        // A listed pipeline may return 403 for its runs. Don't block the entire
        // connection: other pipelines can still be readable and match this push.
        const candidates = (await lookupPipelineBatch(pipelines, listCandidates))
            .flatMap(result => result.status === 'fulfilled' ? result.value : [])
            .sort((a, b) => b.startTime - a.startTime).slice(0, 6)
        const matches = await lookupPipelineBatch(candidates, async item => {
            const value = await this.flowDetail(conn, item.pipelineId, item.pipelineRunId)
            return value.sources?.some(source => sourceMatches(source.data, git, true))
                ? this.flowSnapshot(conn, value, flowRunLink(conn, value.webUrl)?.url ?? null, item.pipelineName)
                : null
        })
        return matches.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
    }

    private async flowDetail(conn: PipelineCredentials, pipelineId: string, id: string): Promise<z.infer<typeof flowDetail>> {
        if (!/^\d{1,24}$/.test(pipelineId) || !/^\d{1,24}$/.test(id)) throw new PipelineProviderError('unavailable')
        const raw = await this.get(conn, flowPath(conn, 'flow') + '/pipelines/' + pipelineId + '/runs/' + id, undefined, true)
        if (raw === null) throw new PipelineProviderError('not-found')
        const value = flowDetail.parse(raw)
        if (value.pipelineRunId !== id || value.pipelineId !== pipelineId) throw new PipelineProviderError('unavailable')
        return value
    }

    private flowSnapshot(conn: PipelineCredentials, value: z.infer<typeof flowDetail>, url: string | null, label?: string): PipelineRun {
        const { pipelineId, pipelineRunId: id } = value
        const state = status(value.status)
        const stages = (value.stages ?? []).map(stage => {
            const info = stage.stageInfo
            const jobs = (info?.jobs ?? []).map(job => step(job.name, status(job.status), epoch(job.startTime), epoch(job.endTime)))
            return stageSummary(stage.name, status(info?.status), jobs, epoch(info?.startTime), epoch(info?.endTime))
        })
        const starts = stages.flatMap(stage => stage.startedAt ?? [])
        const ends = stages.flatMap(stage => stage.startedAt != null && stage.durationMs != null
            ? stage.startedAt + stage.durationMs : [])
        const startedAt = state === 'queued' ? null : epoch(value.startTime) ?? (starts.length ? Math.min(...starts) : null)
        const end = epoch(value.endTime) ?? (ends.length ? Math.max(...ends) : null)
        return {
            provider: 'yunxiao', connectionId: conn.id, id, pipelineId, name: value.pipelineName ?? label ?? ('云效 #' + pipelineId), url,
            status: state, startedAt, finishedAt: pipelineIsFinal(state) ? end ?? undefined : undefined,
            durationMs: pipelineIsFinal(state) && end !== null && startedAt !== null && end >= startedAt ? end - startedAt : null,
            stages
        }
    }

    async refresh(conn: PipelineCredentials, receipt: GitPushReceipt, run: PipelineRun): Promise<PipelineRun> {
        if (conn.id !== run.connectionId) throw new PipelineProviderError('unauthorized')
        if (conn.provider === 'gitlab' && new URL(conn.baseUrl).host === receipt.host) return this.gitlabRun(conn, receipt, run.id)
        if (conn.provider === 'yunxiao' && run.pipelineId) {
            return this.flowSnapshot(conn, await this.flowDetail(conn, run.pipelineId, run.id), run.url, run.name)
        }
        throw new PipelineProviderError('unauthorized')
    }
}

async function flowPage<T>(ids: string[], signal: AbortSignal, lookup: (id: string) => Promise<T>) {
    const results = await lookupPipelineBatch(ids, async id => {
        signal.throwIfAborted()
        return lookup(id)
    })
    signal.throwIfAborted()
    const values = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!values.length && results[0]?.status === 'rejected') throw results[0].reason
    return { values, partial: values.length !== ids.length }
}

async function lookupPipelineBatch<T, R>(items: T[], lookup: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = []
    for (let offset = 0; offset < items.length; offset += PIPELINE_LOOKUP_CONCURRENCY) {
        results.push(...await Promise.allSettled(items.slice(offset, offset + PIPELINE_LOOKUP_CONCURRENCY).map(lookup)))
    }
    return results
}

function actionStatus(row: z.infer<typeof actionState>): PipelineStatus {
    switch (row.conclusion ?? row.status) {
        case 'in_progress': return 'running'
        case 'requested': return 'queued'
        case 'action_required': return row.status === 'completed' ? 'failed' : 'waiting'
        case 'timed_out': case 'startup_failure': case 'stale': return 'failed'
        case 'neutral': return 'skipped'
        default: return status(row.conclusion ?? row.status)
    }
}

function githubRun(conn: PipelineCredentials, git: RepositoryRef, item: unknown, pushOnly: boolean): (PipelineRun & { createdAt: number | null }) | undefined {
    const row = actionRun.safeParse(item).data
    if (!row || (pushOnly && row.event !== 'push') || row.head_branch !== git.branch ||
        row.repository.full_name.toLowerCase() !== git.project.toLowerCase()) return
    const state = actionStatus(row)
    const startedAt = state === 'queued' ? null : date(row.run_started_at)
    const end = pipelineIsFinal(state) ? date(row.updated_at) : null
    return {
        provider: conn.provider, connectionId: conn.id, id: row.id, pipelineId: row.workflow_id, sha: row.head_sha,
        name: (row.event === 'workflow_dispatch' && row.display_title) || row.name || 'Actions #' + row.workflow_id, status: state, createdAt: date(row.created_at),
        url: linkAtOrigin(row.html_url, ['https://github.com']), startedAt, finishedAt: end ?? undefined,
        durationMs: end && startedAt && end >= startedAt ? end - startedAt : null, stages: []
    }
}

function buildStatus(value: string): PipelineStatus {
    switch (value.toLowerCase()) {
        case 'error': return 'failed'
        case 'cancel': return 'canceled'
        case 'pending': return 'running'
        default: return status(value)
    }
}

function cnbRun(conn: PipelineCredentials, git: RepositoryRef, item: unknown) {
    const row = cnbBuild.safeParse(item).data
    if (!row || row.event !== 'push' || row.sourceRef.replace(/^refs\/heads\//, '') !== git.branch ||
        (row.slug && row.slug !== git.project) || (row.sourceSlug && row.sourceSlug !== git.project)) return
    const createdAt = date(row.createTime)
    return {
        provider: conn.provider, connectionId: conn.id, id: row.sn, sha: row.sha,
        name: row.title || 'CNB #' + row.sn, status: buildStatus(row.status), createdAt,
        url: linkAtOrigin(row.buildLogUrl, ['https://cnb.cool']), startedAt: null, durationMs: null,
        stages: (row.pipelines ?? []).slice(0, 50).map(p => ({ name: p.labels || p.id, status: buildStatus(p.status) }))
    }
}

function sourceCommit(data: Record<string, unknown>): unknown {
    try {
        let commit = data.commit ?? data.commint
        if (typeof commit === 'string' && /^[\[{]/.test(commit.trimStart())) commit = JSON.parse(commit) as unknown
        // Flow's commit array starts at the checked-out head. Older entries in
        // the same list are history, not independent matches for this run.
        if (Array.isArray(commit)) commit = commit[0]
        const object = dict.safeParse(commit)
        return data.sha ?? data.commitSha ?? data.commitId ?? (object.success ? object.data.commitId ?? object.data.sha ?? object.data.id : commit)
    } catch { return false }
}

function sourceMatches(data: Record<string, unknown>, git: GitPushReceipt, requireSha: boolean): boolean {
    if ((data.branch !== git.branch && data.branch !== 'refs/heads/' + git.branch) || typeof data.repo !== 'string') return false
    try {
        if (!sameSourceRepo(data.repo, git)) return false
        const sha = sourceCommit(data)
        return sha === git.sha || (!requireSha && sha == null)
    } catch { return false }
}

function sameSourceRepo(repo: string, git: RepositoryRef): boolean {
    try {
        const ssh = /^(?:[^@/:]+@)?([^:/]+):([^/].*)$/.exec(repo)
        const url = new URL(ssh && !repo.includes('://') ? 'ssh://' + ssh[1] + '/' + ssh[2] : repo)
        return (url.protocol === 'ssh:' ? url.hostname : url.host).toLowerCase() === git.host &&
            decodeURIComponent(url.pathname).replace(/^\/|\/$/g, '').replace(/\.git$/, '') === git.project
    } catch { return false }
}

function belongsToPush(at: number | null, pushedAt: number): boolean {
    return at !== null && at >= pushedAt - PUSH_CLOCK_SKEW_MS && at <= pushedAt + PUSH_EXECUTION_WINDOW_MS
}

function flowRunLink(conn: PipelineCredentials, raw?: string | null): { pipelineId: string; runId: string; url: string } | null {
    const safe = linkAtOrigin(raw, ['https://flow.aliyun.com', 'https://devops.aliyun.com', conn.baseUrl])
    if (!safe) return null
    const url = new URL(safe)
    const ids = /(?:^|\/)pipelines\/(\d{1,24})\/(?:runs\/|run\/|detail\/)?(\d{1,24})\/?$/.exec(url.pathname)
    const queryRunId = url.searchParams.get('pipelineRunId')
    const pipeline = /(?:^|\/)pipelines\/(\d{1,24})\/current\/?$/.exec(url.pathname)
    if (ids) return { pipelineId: ids[1], runId: ids[2], url: safe }
    return pipeline && queryRunId && /^\d{1,24}$/.test(queryRunId) ? { pipelineId: pipeline[1], runId: queryRunId, url: safe } : null
}

function step(name: string, state: PipelineStatus, start: number | null, end: number | null, seconds?: number | null): PipelineStep {
    const result: PipelineStep = { name, status: state }
    if (start !== null && state !== 'queued') result.startedAt = start
    if (pipelineIsFinal(state)) {
        if (start !== null && end !== null && end >= start) result.durationMs = end - start
        else if (seconds != null && seconds >= 0) result.durationMs = Math.round(seconds * 1000)
    }
    return result
}

function stageSummary(name: string, state: PipelineStatus, jobs: PipelineStep[], start: number | null = null,
    end: number | null = null): PipelineRun['stages'][number] {
    // Parallel jobs overlap. Measure wall time, not the sum of job durations.
    const starts = jobs.flatMap(job => job.startedAt ?? [])
    if (start === null && starts.length) start = Math.min(...starts)
    if (end === null && pipelineIsFinal(state)) {
        const executed = jobs.filter(job => job.status !== 'skipped' || job.startedAt != null)
        const ends = executed.flatMap(job => job.startedAt != null && job.durationMs != null
            ? job.startedAt + job.durationMs : [])
        if (ends.length && ends.length === executed.length) end = Math.max(...ends)
    }
    const stage = step(name, state, start, end)
    if (stage.durationMs == null && pipelineIsFinal(state) && jobs.length === 1 && jobs[0].durationMs != null) {
        stage.durationMs = jobs[0].durationMs
    }
    return jobs.length ? { ...stage, jobs } : stage
}

const gitJobs = z.array(z.object({
    id: idField.optional(), stage: z.string(), name: z.string(), status: z.string(), allow_failure: z.boolean().optional(),
    started_at: z.string().nullish(), finished_at: z.string().nullish(), duration: z.number().nullish()
}))

function summarizeJobs(jobs: z.infer<typeof gitJobs>): PipelineRun['stages'] {
    // GitLab returns jobs newest first. Preserve stage order when IDs are absent.
    if (jobs.every(job => job.id)) jobs.sort((a, b) => Number(a.id) - Number(b.id))
    const stages = new Map<string, { status: PipelineStatus; priority: number; jobs: PipelineStep[] }>()
    const order: PipelineStatus[] = ['unknown', 'skipped', 'success', 'canceled', 'queued', 'waiting', 'running', 'failed']
    for (const job of jobs) {
        const state = status(job.status)
        const stage = stages.get(job.stage) ?? { status: 'unknown', priority: -1, jobs: [] }
        // An optional failure or manual action must not mask a sibling that is still running.
        const priority = job.allow_failure && (state === 'failed' || state === 'waiting')
            ? order.indexOf('success') - 0.5 : order.indexOf(state)
        if (priority > stage.priority) {
            stage.status = state
            stage.priority = priority
        }
        const detail = step(job.name, state, date(job.started_at), date(job.finished_at), job.duration)
        if (state === 'failed' && !job.allow_failure && job.id) detail.failedJobId = job.id
        stage.jobs.push(detail)
        stages.set(job.stage, stage)
    }
    return Array.from(stages, ([name, stage]) => stageSummary(name, stage.status, stage.jobs))
}
