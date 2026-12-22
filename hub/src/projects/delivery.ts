import { DEFAULT_TEST_BRANCH, type ZenJob } from '@hapi/protocol/schemas'
import type { PipelineClient } from '../pipelines/provider'
import type { Store } from '../store'
import type { SyncEngine } from '../sync/syncEngine'
import { authorized } from '../zentao/workflow'
import { managed } from '../workbench/tasks'

type Client = Pick<PipelineClient, 'listGitlabRuns' | 'flowDefinition' | 'listFlowRuns' | 'triggerRun'>

// Only the verified ZenTao resolve transition can call this. No incoming webhook can supply a git ref.
export class ProjectDelivery {
    constructor(
        private readonly store: Store,
        private readonly engine: Pick<SyncEngine, 'probePipelineGit' | 'getSessionByNamespace'>,
        private readonly client: Client
    ) {}

    async resolved(ns: string, job: ZenJob) {
        const { sessionId, proof, flow, bug } = job
        if (!sessionId || !proof?.test || !proof.commit || !proof.diff || job.stage !== 'resolve'
            || job.manual || flow?.mode !== 'auto') return
        const db = this.store.projects
        const p = db.bySource(ns, sessionId)
        const binding = p?.pipelines?.find(item => item.repo === flow.repo)
        if (!p || !binding || p.path !== job.cwd) return
        const branch = flow.testBranch ?? DEFAULT_TEST_BRANCH
        if (binding.testBranch !== branch || proof.testBranch !== branch) return
        const sha = proof.test
        const current = () => {
            const cfg = this.store.zentao.config(ns)
            const saved = this.store.zentao.get(ns, bug.id)
            const s = this.engine.getSessionByNamespace(sessionId, ns)
            return cfg?.machineId === p.machineId && authorized(cfg, job)
                && saved?.state === 'completed' && saved.sessionId === sessionId && saved.proof?.test === sha && saved.proof.testBranch === branch
                && saved.bug.status === 'resolved' && saved.bug.resolution === 'fixed'
                && managed(s) && s.active && s.permissionMode === 'default' && s.metadata?.machineId === p.machineId
                && s.metadata.path === p.path && db.get(ns, p.id).pipelines?.some(item => item.approval === binding.approval)
        }
        if (!current() || !db.reserve(ns, p.id, bug.id, branch, sha, binding.repo)) return
        const finish = (status: string, run?: string) => db.delivery(ns, p.id, branch, sha, binding.repo, status, run)
        let submitted = false
        try {
            const { provider, host, project, pipelineId } = binding
            const conn = this.store.pipelines.credentials(ns, provider)
            if (!conn || conn.id !== binding.connectionId || provider === 'gitlab' && new URL(conn.baseUrl).host !== host) {
                return finish('blocked')
            }
            const { targets } = await this.engine.probePipelineGit(ns, p.machineId, { cwd: p.path })
            const target = targets.find(t => t.cwd === proof.root && t.host === host && t.project === project && t.remote === 'origin')
            if (!target) return finish('blocked')
            const git = { host, project, branch, sha }
            const definition = pipelineId ? await this.client.flowDefinition(conn, git, pipelineId) : undefined
            if (provider === 'yunxiao' && !definition?.canTrigger) return finish('blocked')
            const recent = definition ? await this.client.listFlowRuns(conn, git, [definition], false)
                : { runs: await this.client.listGitlabRuns(conn, git), partial: false }
            if (!current() || recent.partial) return finish('blocked')
            const existing = recent.runs.find(run => run.sha === sha)
            if (existing) {
                this.store.pipelines.recordDisplayedRun(ns, sessionId, git, existing)
                return finish('existing', existing.id)
            }
            const probe = await this.engine.probePipelineGit(ns, p.machineId, { cwd: p.path, target, verifyBranch: branch })
            const token = this.store.pipelines.triggerToken(conn)
            if (!token || probe.remoteSha !== sha || !current()) return finish('blocked')
            submitted = true
            const result = await this.client.triggerRun(conn, token, git, definition ?? undefined)
            if (result.git.sha !== sha || result.git.branch !== branch) return finish('uncertain', result.run.id)
            this.store.pipelines.recordTriggeredRun(ns, sessionId, result.git, result.run)
            finish('submitted', result.run.id)
        } catch {
            // A lost receipt must not replay a potentially successful write.
            finish(submitted ? 'uncertain' : 'blocked')
        }
    }
}
