import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { z } from 'zod'
import {
    GithubActionJobSchema, GithubActionRunSchema, GithubCliReadSchema, PipelineBranchSchema, PipelineGithubAccountSchema,
    type GithubCliRead, type PipelineReadResponse
} from '@hapi/protocol/schemas'

// No user-supplied argv, headers, URL or jq. Only metadata needed by pipeline cards leaves the Runner.
const account = ['api', '--hostname', 'github.com', '--method', 'GET', 'user', '--jq', '{id,login}']
const run = '{id,workflow_id,name,display_title,event,head_sha,head_branch,repository:{full_name:.repository.full_name},html_url,status,conclusion,created_at,run_started_at,updated_at}'
const runs = '{workflow_runs: [.workflow_runs[:20][] | ' + run + ']}'
const jobs = '{jobs: [.jobs[:50][] | {id,name,status,conclusion,started_at,completed_at,steps:[.steps[]? | select(.conclusion=="failure" or .conclusion=="timed_out") | {name,status,conclusion,started_at,completed_at}]}]}'
const lists = z.object({ workflow_runs: z.array(GithubActionRunSchema).max(20) })
const details = z.object({ jobs: z.array(GithubActionJobSchema).max(50) })
const success = z.object({ ok: z.literal(true), data: z.unknown() })
const failure = z.object({ code: z.string().optional(), reason: z.string().optional() })
const denied = { status: 403 }
const busy = { status: 503 }

function command({ path, query, githubAccount }: GithubCliRead) {
    if (path === '/user' && !query) return { argv: account, body: PipelineGithubAccountSchema }
    if (githubAccount === 'current' || !/^\/repos\/[\w-]+\/[\w.-]+\/actions\/runs(?:\/[1-9]\d{0,23}(?:\/jobs)?)?$/.test(path)
        || path.split('/').some(part => part === '.' || part === '..')) return
    if (/\/runs\/\d+$/.test(path)) {
        if (query) return
        return { argv: ['api', '--hostname', 'github.com', '--method', 'GET', path.slice(1), '--jq', run], body: GithubActionRunSchema }
    }
    const detail = path.endsWith('/jobs')
    const params = new URLSearchParams(query)
    const expected = new URLSearchParams()
    if (!detail) {
        const branch = PipelineBranchSchema.safeParse(params.get('branch'))
        if (!branch.success) return
        if (params.has('event')) expected.set('event', 'push')
        expected.set('branch', branch.data)
    }
    expected.set('per_page', detail ? '50' : '20')
    const sha = params.get('head_sha')
    if (!detail && sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) expected.set('head_sha', sha)
    if (query !== expected.toString()) return
    return { argv: ['api', '--hostname', 'github.com', '--method', 'GET', path.slice(1) + '?' + query, '--jq', detail ? jobs : runs],
        body: detail ? details : lists }
}

type Read = {
    request: GithubCliRead
    op: NonNullable<ReturnType<typeof command>>
    until: number
    resolve: (response: PipelineReadResponse) => void
}

// Share identity checks across a bounded batch of validated read-only operations
// for the Hub's parallel detail requests. Never keep an account or a result across batches.
export function githubActions(invoke: (argv: string[]) => Promise<unknown>) {
    const queue: Read[] = []
    let running = false
    async function call(argv: string[]) {
        const reply = await invoke(argv)
        const parsed = success.safeParse(reply)
        if (parsed.success) return parsed.data.data
        const error = failure.safeParse(reply).data
        throw ['AUTH_REQUIRED', 'PERMISSION_DENIED'].includes(error?.reason ?? '') ||
            ['NOT_AVAILABLE', 'PLUGIN_DISABLED', 'APPROVAL_REQUIRED'].includes(error?.code ?? '')
            ? denied : busy
    }
    async function drain() {
        running = true
        while (queue.length) {
            const batch = [queue.shift()!]
            if (Date.now() >= batch[0].until) { batch[0].resolve(busy); continue }
            try {
                const user = PipelineGithubAccountSchema.parse(await call(account).finally(() => {
                    // Coalesce outstanding requests even when login has been revoked.
                    batch.push(...queue.splice(0, AGENT_REQUEST_LIMIT - 1))
                }))
                const answers = await Promise.all(batch.map(async ({ request: { githubAccount: expected }, op, until }): Promise<PipelineReadResponse> => {
                    if (Date.now() >= until) return busy
                    if (expected !== 'current' && (expected.id !== user.id || expected.login !== user.login)) return denied
                    if (op.argv === account) return { status: 200, body: user }
                    try { return { status: 200, body: op.body.parse(await call(op.argv)) } }
                    catch (e) { return e === denied ? denied : busy }
                }))
                if (answers.some(answer => answer.status === 200 && answer.body !== user)) {
                    const after = PipelineGithubAccountSchema.parse(await call(account))
                    if (after.id !== user.id || after.login !== user.login) throw denied
                }
                batch.forEach((item, i) => item.resolve(answers[i]))
            } catch (e) {
                for (const item of batch) item.resolve(e === denied ? denied : busy)
            }
        }
        running = false
    }
    return async (input: unknown): Promise<PipelineReadResponse> => {
        const request = GithubCliReadSchema.safeParse(input).data
        const op = request && command(request)
        if (!request || !op) return denied
        if (queue.length >= AGENT_REQUEST_LIMIT) return busy
        return new Promise(resolve => {
            queue.push({ request, op, resolve, until: Date.now() + 7_000 })
            if (!running) void drain()
        })
    }
}
