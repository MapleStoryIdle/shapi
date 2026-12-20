import { pipelineIsFinal, type PipelinePush, type PipelineRun } from '@hapi/protocol/schemas'
import { approvedPipelineOrigin } from '../pipelines/provider'
import type { PipelineStore } from '../store/pipelines'
import type { EventRuleStore } from '../store/eventRules'

export function pipelineAttempt(push: PipelinePush, run: PipelineRun) {
    return new Bun.CryptoHasher('sha256').update(JSON.stringify([
        push.git.host, push.git.project, run.provider, run.connectionId, run.pipelineId, run.id
    ])).digest('base64url')
}

type Watch = { ns: string; session: string; pushId: string; due: number; checks: number }
const horizon = 30 * 60_000

// Reuse the card's authenticated, deduplicated refresh. No browser or per-card timers.
export class RulePipelines {
    private readonly pending = new Map<string, Watch>()
    private timer?: ReturnType<typeof setTimeout>
    private busy = false
    private stopped = false

    constructor(private readonly pipelines: PipelineStore, private readonly rules: EventRuleStore,
        private readonly project: (ns: string, session: string) => string | undefined) {}

    start() {
        this.stopped = false
        this.pipelines.onConfirmed = (ns, session, push) => {
            try { this.observe(ns, session, push) }
            catch { console.warn('[EventRules] Pipeline observation failed') }
        }
        if (!this.rules.hasPipelineRules()) return
        for (const { namespace, sessionId, id } of this.pipelines.recentConfirmed(Date.now() - horizon)) {
            try {
                const push = this.pipelines.getPush(namespace, sessionId, id)
                if (push) this.pipelines.onConfirmed(namespace, sessionId, push)
            } catch { console.warn('[EventRules] Pipeline receipt unavailable') }
        }
    }

    stop() {
        this.stopped = true
        this.pipelines.onConfirmed = undefined
        this.pending.clear()
        clearTimeout(this.timer)
    }

    private eligible(ns: string, session: string, push: PipelinePush) {
        if (push.origin === 'scan' || push.origin === 'display' || Date.now() - push.pushedAt >= horizon
            || !this.rules.hasPipelineRules(ns)) return
        const project = this.project(ns, session)
        return project && this.rules.watches(ns, session, project, push.pushedAt) ? project : undefined
    }

    private observe(ns: string, session: string, push: PipelinePush) {
        const project = this.eligible(ns, session, push)
        if (!project) return
        let track = false
        for (const run of push.runs) {
            if (push.blockedProviders.includes(run.provider)) continue
            if (run.status === 'failed') {
                this.rules.pipelineFailed(ns, session, project, push.pushedAt, push.id, pipelineAttempt(push, run))
            } else if (!pipelineIsFinal(run.status)) track = true
        }
        if (!track) this.pending.delete(push.id)
        else if (!this.pending.has(push.id) && this.pending.size < 64) {
            this.pending.set(push.id, { ns, session, pushId: push.id, due: Date.now() + 30_000, checks: 0 })
        }
        this.schedule()
    }

    private schedule() {
        if (this.stopped || this.busy) return
        clearTimeout(this.timer)
        let next: Watch | undefined
        for (const entry of this.pending.values()) if (!next || entry.due < next.due) next = entry
        if (!next) return
        const current = next
        this.timer = setTimeout(() => void this.tick(current), Math.max(0, current.due - Date.now()))
        this.timer.unref()
    }

    private async tick(entry: Watch) {
        if (this.stopped) return
        this.busy = true
        const { ns, session, pushId } = entry
        try {
            const push = this.pipelines.getPush(ns, session, pushId)
            if (!push || !this.eligible(ns, session, push)) {
                this.pending.delete(pushId)
                return
            }
            if (!push.checkedAt || Date.now() - push.checkedAt >= 25_000) {
                await this.pipelines.refreshWatched?.(ns, session, pushId, entry.checks)
            }
        } catch {
            // Connection failures are not failed builds.
        } finally {
            entry.checks++
            entry.due = Date.now() + (entry.checks < 4 ? 30_000 : 90_000)
            this.busy = false
            this.schedule()
        }
    }
}

// Only a verified failed GitLab job on the configured direct Hub connection.
// Never bypass a Runner-only connection or follow a URL provided by a build.
export async function failureTrace(pipelines: PipelineStore, ns: string, push: PipelinePush, run: PipelineRun,
    signal: AbortSignal, fetcher: typeof fetch = globalThis.fetch) {
    if (run.provider !== 'gitlab' || run.status !== 'failed') return
    const job = run.stages.flatMap(s => s.jobs ?? []).find(j => j.status === 'failed' && j.failedJobId)
    if (!job?.failedJobId || !/^\d{1,24}$/.test(job.failedJobId)) return
    const conn = pipelines.credentials(ns, 'gitlab')
    if (!conn || conn.runnerId || conn.id !== run.connectionId) return
    const origin = approvedPipelineOrigin(conn.baseUrl, 'gitlab')
    if (!origin || new URL(origin).host !== push.git.host || push.git.project.split('/').some(p => !p || p === '.' || p === '..')) return
    const path = '/api/v4/projects/' + encodeURIComponent(push.git.project) + '/jobs/' + job.failedJobId + '/trace'
    const response = await fetcher(origin + path, {
        headers: { 'PRIVATE-TOKEN': conn.token, Range: 'bytes=-32768' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    })
    const reader = response.body?.getReader()
    if (!reader) return
    try {
        if (!response.ok) return
        const decoder = new TextDecoder()
        let tail = ''
        let size = 0
        for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            size += chunk.value.byteLength
            if (size > 262144) return
            tail = (tail + decoder.decode(chunk.value, { stream: true })).slice(-12_000)
        }
        return (tail + decoder.decode()).replaceAll(conn.token, '[redacted]')
    } finally {
        await reader.cancel().catch(() => {})
    }
}
