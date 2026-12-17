import { z } from 'zod'
import { GitPushReceiptSchema, pipelineIsFinal, type GitPushReceipt, type PipelineGitTarget, type PipelineProvider, type PipelineRun, type PipelineStep, type PipelineStatus, type PipelineReadRequest, type PipelineReadResponse } from '@hapi/protocol/schemas'
import type { PipelineCredentials } from '../store/pipelines'
import { approvedPipelineOrigin, readPipelineApi } from '@hapi/protocol/pipelineTransport'
export { approvedPipelineOrigin }

const idField = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,24}$/)]).transform(String)
const PUSH_CLOCK_SKEW_MS = 1_000
const PUSH_EXECUTION_WINDOW_MS = 120_000
const FLOW_CATALOG_LIMIT = 30
const FLOW_LOOKUP_CONCURRENCY = 4
const FLOW_OVERVIEW_PIPELINE_LIMIT = 12
const dict = z.record(z.string(), z.unknown())
const gitDetail = z.object({
    id: idField, sha: z.string(), ref: z.string(), status: z.string(),
    name: z.string().nullish(), web_url: z.string().nullish(), created_at: z.string().nullish(),
    started_at: z.string().nullish(), finished_at: z.string().nullish(), duration: z.number().nullish()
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
    constructor(readonly kind: 'unauthorized' | 'unavailable' | 'rejected') {
        super(kind)
    }
}

type RepositoryRef = Pick<PipelineGitTarget, 'host' | 'project' | 'branch'>
type FlowDefinition = { id: string; name: string; source: string; branchMode: boolean; canTrigger: boolean; defaultBranches: string[] }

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
        const request: PipelineReadRequest = { provider: conn.provider, origin, path, query: query.toString(), token: conn.token, ...(trigger ? { trigger } : {}) }
        const response = conn.runnerId && conn.namespace && this.runnerRead
            ? await this.runnerRead(conn.namespace, conn.runnerId, request)
            : !conn.runnerId ? await readPipelineApi(request, this.fetcher) : { status: 502 }
        if (response.status === 404 && missing) return null
        if (response.status === 401 || response.status === 403) throw new PipelineProviderError('unauthorized')
        if (trigger && response.status >= 400 && response.status < 500) throw new PipelineProviderError('rejected')
        if (response.status < 200 || response.status >= 300 || response.body === undefined) throw new PipelineProviderError('unavailable')
        return response.body
    }

    async test(conn: PipelineCredentials): Promise<void> {
        const path = conn.provider === 'gitlab' ? '/api/v4/user' : flowPath(conn, 'flow') + '/pipelines'
        await this.get(conn, path, new URLSearchParams({ perPage: '1' }))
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

    async flowDefinition(conn: PipelineCredentials, git: RepositoryRef, id: string): Promise<FlowDefinition | null> {
        if (!/^\d{1,24}$/.test(id)) return null
        const path = flowPath(conn, 'flow') + '/pipelines/' + id
        const raw = await this.get(conn, path, undefined, true)
        if (!raw) return null
        const source = z.object({ data: z.object({ repo: z.string().nullish(), branch: z.string().nullish(), isBranchMode: z.boolean().nullish() }) })
        const value = z.object({
            name: z.string().optional(), pipelineName: z.string().optional(),
            pipelineConfig: z.object({ sources: z.array(source).optional() }).optional(),
            sources: z.array(source).optional()
        }).parse(raw)
        const sources = value.pipelineConfig?.sources ?? value.sources ?? []
        const matches = sources.filter(item => item.data.repo && sameSourceRepo(item.data.repo, git))
        const match = matches[0]?.data
        if (!match?.repo) return null
        // Do not silently run other code sources at the platform's defaults.
        return { id, name: value.name ?? value.pipelineName ?? '云效 #' + id, source: match.repo,
            branchMode: match.isBranchMode === true, canTrigger: sources.length === 1,
            defaultBranches: matches.flatMap(({ data }) => data.branch ? [data.branch.replace(/^refs\/heads\//, '')] : []) }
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
        for (const result of await lookupFlowBatch([...ids], id => this.flowDefinition(conn, git, id))) {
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
        const pages = await lookupFlowBatch(ordered, async definition => {
            const path = flowPath(conn, 'flow') + '/pipelines/' + definition.id + '/runs'
            return z.array(rowSchema).parse(await this.get(conn, path, new URLSearchParams({ perPage: String(pageSize) })))
                .slice(0, pageSize).map(item => ({ item, definition }))
        })
        const candidates = pages.flatMap(result => result.status === 'fulfilled' ? result.value : [])
        // The latest run can already be finished even though an older one is still running.
        candidates.sort((a, b) => (b.item.startTime ?? 0) - (a.item.startTime ?? 0)
            || b.item.pipelineRunId.length - a.item.pipelineRunId.length || b.item.pipelineRunId.localeCompare(a.item.pipelineRunId))
        const results = await lookupFlowBatch(candidates.slice(0, 12), async ({ item, definition }) => {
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

    async discoverGitlab(conn: PipelineCredentials, receipt: GitPushReceipt, pushedAt: number): Promise<PipelineRun[]> {
        if (new URL(conn.baseUrl).host !== receipt.host) return []
        const path = '/api/v4/projects/' + encodeURIComponent(receipt.project) + '/pipelines'
        const candidates = z.array(gitDetail).parse(await this.get(conn, path, new URLSearchParams({
            sha: receipt.sha, ref: receipt.branch, source: 'push', per_page: '10'
        }), true) ?? [])
        return await Promise.all(candidates.filter(run =>
            run.sha === receipt.sha && run.ref === receipt.branch && belongsToPush(date(run.created_at), pushedAt)
        ).slice(0, 5).map(run => this.gitlabRun(conn, receipt, run.id)))
    }

    private async gitlabRun(conn: PipelineCredentials, receipt: GitPushReceipt, id: string): Promise<PipelineRun> {
        const path = '/api/v4/projects/' + encodeURIComponent(receipt.project) + '/pipelines/' + encodeURIComponent(id)
        const value = gitDetail.parse(await this.get(conn, path))
        if (value.id !== id || value.sha !== receipt.sha || value.ref !== receipt.branch) throw new PipelineProviderError('unavailable')
        const state = status(value.status)
        const startedAt = date(value.started_at)
        const finished = date(value.finished_at)
        const jobs = state !== 'queued'
            ? await this.get(conn, path + '/jobs', new URLSearchParams({ per_page: '100' })).catch(() => [])
            : []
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
        const linked = await lookupFlowBatch(Array.from(matched.values()).slice(0, 5), async entry => {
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
        const candidates = (await lookupFlowBatch(pipelines, listCandidates))
            .flatMap(result => result.status === 'fulfilled' ? result.value : [])
            .sort((a, b) => b.startTime - a.startTime).slice(0, 6)
        const matches = await lookupFlowBatch(candidates, async item => {
            const value = await this.flowDetail(conn, item.pipelineId, item.pipelineRunId)
            return value.sources?.some(source => sourceMatches(source.data, git, true))
                ? this.flowSnapshot(conn, value, flowRunLink(conn, value.webUrl)?.url ?? null, item.pipelineName)
                : null
        })
        return matches.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
    }

    private async flowDetail(conn: PipelineCredentials, pipelineId: string, id: string): Promise<z.infer<typeof flowDetail>> {
        if (!/^\d{1,24}$/.test(pipelineId) || !/^\d{1,24}$/.test(id)) throw new PipelineProviderError('unavailable')
        const raw = await this.get(conn, flowPath(conn, 'flow') + '/pipelines/' + pipelineId + '/runs/' + id)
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

async function lookupFlowBatch<T, R>(items: T[], lookup: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
    const results: PromiseSettledResult<R>[] = []
    for (let offset = 0; offset < items.length; offset += FLOW_LOOKUP_CONCURRENCY) {
        results.push(...await Promise.allSettled(items.slice(offset, offset + FLOW_LOOKUP_CONCURRENCY).map(lookup)))
    }
    return results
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

function summarizeJobs(raw: unknown): PipelineRun['stages'] {
    const jobs = z.array(z.object({
        id: idField.optional(), stage: z.string(), name: z.string(), status: z.string(), allow_failure: z.boolean().optional(),
        started_at: z.string().nullish(), finished_at: z.string().nullish(), duration: z.number().nullish()
    })).safeParse(raw)
    if (!jobs.success) return []
    // GitLab returns jobs newest first. Preserve stage order when IDs are absent.
    if (jobs.data.every(job => job.id)) jobs.data.sort((a, b) => Number(a.id) - Number(b.id))
    const stages = new Map<string, { status: PipelineStatus; priority: number; jobs: PipelineStep[] }>()
    const order: PipelineStatus[] = ['unknown', 'skipped', 'success', 'canceled', 'queued', 'waiting', 'running', 'failed']
    for (const job of jobs.data) {
        const state = status(job.status)
        const stage = stages.get(job.stage) ?? { status: 'unknown', priority: -1, jobs: [] }
        // An optional failure or manual action must not mask a sibling that is still running.
        const priority = job.allow_failure && (state === 'failed' || state === 'waiting')
            ? order.indexOf('success') - 0.5 : order.indexOf(state)
        if (priority > stage.priority) {
            stage.status = state
            stage.priority = priority
        }
        stage.jobs.push(step(job.name, state, date(job.started_at), date(job.finished_at), job.duration))
        stages.set(job.stage, stage)
    }
    return Array.from(stages, ([name, stage]) => stageSummary(name, stage.status, stage.jobs))
}
