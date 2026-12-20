import { estimateNanoUsd } from '@hapi/protocol/modelPricing'
import { EventRules, automationSource as sourceOf } from './eventRules'
import { scheduledOwner } from '../store/growthCosts'
import type { ZenReports } from '../zentao/reports'
import type { Automation, AutomationAction, AutomationConfig, AutomationIndex, AutomationRun, PromptTemplateInput, WorkTask } from '@hapi/protocol/schemas'
import { nextMonitorRun } from '../monitoring/schedule'
import type { PushService } from '../push/pushService'
import type { Store } from '../store'
import { activeRun } from '../store/automations'
import type { SyncEngine } from '../sync/syncEngine'
import { automationEvidence, evidenceWindows, proposals } from './automationEvidence'
import { refineGrowth, reviewMemories, reviewCapabilities } from './growthLearning'
import type { WorkMetrics } from './metrics'
import type { WorkTasks } from './tasks'

type Engine = Pick<SyncEngine, 'getSessionsByNamespace' | 'getSessionByNamespace' | 'getOnlineMachinesByNamespace' | 'generateText'>
export class AutomationError extends Error {}

function next(config: AutomationConfig, now: number) {
    try { return nextMonitorRun(config.schedule, now) }
    catch { throw new AutomationError('schedule') }
}

function normalize(value: string) {
    return value.normalize('NFKC').toLowerCase().replace(/\{\{[^}]*\}\}/g, '{}').replace(/[\s\p{P}]/gu, '')
}

export class Automations {
    readonly rules: EventRules
    private nextMemorySweep = 0
    private reviewing = false
    private capabilityReviewing = false
    private timer?: ReturnType<typeof setInterval>
    private readonly inFlight = new Set<string>()
    private readonly shutdown = new AbortController()

    constructor(private readonly store: Store, private readonly engine: Engine, private readonly metrics: Pick<WorkMetrics, 'day'>,
        private readonly tasks: Pick<WorkTasks, 'create' | 'approve' | 'cancel'>,
        private readonly push?: Pick<PushService, 'sendToNamespace'> & Partial<Pick<PushService, 'sendRuleNotification'>>, private readonly zen?: ZenReports) {
        this.rules = new EventRules(store.eventRules, engine, push?.sendRuleNotification?.bind(push), store.pipelines,
            (job, positive) => {
                const workspace = store.workspaces?.getByDataNamespace(job.ns)
                if (workspace) store.growth.feedbackSignal({ namespace: job.ns, workspaceId: workspace.id, userId: 1 },
                    { domain: 'automation', id: 'rule:' + job.id, at: Date.now(), positive,
                        slot: 'event', choice: job.event === 'task.completed' ? 'review' : 'pipeline.failed' })
            })
    }

    index(ns: string, sessionId?: string): AutomationIndex {
        const online = new Set(this.engine.getOnlineMachinesByNamespace(ns).map(m => m.id))
        const sessions = sessionId === undefined
            ? this.engine.getSessionsByNamespace(ns)
            : [this.engine.getSessionByNamespace(sessionId, ns)]
        const sources = sessions.flatMap(session => {
            const source = sourceOf(session)
            return source ? [{ ...source, online: online.has(source.machineId) }] : []
        })
        const items = sessionId === undefined
            ? this.store.automations.list(ns)
            : this.store.automations.listForSession(ns, sessionId)
        return { items, sources }
    }

    get(ns: string, id: string) {
        const job = this.store.automations.get(ns, id)
        if (!job) throw new AutomationError('missing')
        return job
    }

    private validate(ns: string, config: AutomationConfig) {
        const session = this.engine.getSessionByNamespace(config.sourceSessionId, ns)
        const source = sourceOf(session)
        if (!source || source.machineId !== config.machineId || source.path !== config.path) throw new AutomationError('source')
        return session!
    }

    save(ns: string, config: AutomationConfig, id?: string, now = Date.now()) {
        this.validate(ns, config)
        const old = id ? this.get(ns, id) : null
        if (activeRun(old?.runs[0])) throw new AutomationError('busy')
        if (!old && this.store.automations.list(ns).length >= 50) throw new AutomationError('limit')
        const date = next(config, now)
        const job: Automation = { id: id ?? crypto.randomUUID(), config, nextAt: config.enabled ? date : null, runs: old?.runs ?? [] }
        this.store.automations.write(ns, job, now)
        return job
    }

    remove(ns: string, id: string) {
        if (activeRun(this.get(ns, id).runs[0])) throw new AutomationError('busy')
        this.store.automations.remove(ns, id)
    }

    private collect(ns: string, item: PromptTemplateInput) {
        const exists = this.store.promptTemplates.list(ns).some(saved =>
            (saved.projectPath === null || item.projectPath === saved.projectPath) && normalize(saved.content) === normalize(item.content))
        if (!exists) this.store.promptTemplates.create(ns, item)
        return !exists
    }

    action(ns: string, id: string, action: AutomationAction, now = Date.now()) {
        const job = this.get(ns, id)
        const current = activeRun(job.runs[0])
        if (action.action === 'run') {
            if (current) throw new AutomationError('busy')
            this.begin(ns, job, true, now)
            return this.get(ns, id)
        }
        if (action.action === 'toggle') {
            if (action.enabled) this.validate(ns, job.config)
            job.config.enabled = action.enabled
            job.nextAt = action.enabled ? next(job.config, now) : null
            if (!action.enabled && current?.status === 'retry') {
                current.status = 'cancelled'
                delete current.retryAt
            }
        } else if (action.action === 'collect') {
            const run = job.runs.find(r => r.id === action.runId)
            // A second client may already have removed a proposal. Never
            // approve whatever has shifted into its old position.
            const item = run?.proposals.find(p => p.content === action.content)
            if (!run || !item) throw new AutomationError('missing')
            return this.store.automations.atomic(() => {
                if (this.collect(ns, item)) run.saved++
                run.proposals = run.proposals.filter(p => p !== item)
                this.store.automations.write(ns, job, now)
                return job
            })
        } else {
            if (!current || current.id !== action.runId || !current.taskId) throw new AutomationError('missing')
            if (action.action === 'approve') {
                this.validate(ns, job.config)
                if (!this.tasks.approve(ns, current.taskId)) throw new AutomationError('busy')
                current.status = 'waiting'
            } else {
                if (!this.tasks.cancel(ns, current.taskId)) throw new AutomationError('busy')
                current.status = 'cancelled'
            }
        }
        this.store.automations.write(ns, job, now)
        return job
    }

    start() {
        if (this.timer) return
        this.rules.start()
        this.timer = setInterval(() => this.tick(), 5000)
        this.timer.unref()
    }

    stop() {
        this.rules.stop()
        clearInterval(this.timer)
        this.shutdown.abort()
    }

    tick(now = Date.now()) {
        if (this.shutdown.signal.aborted) return
        if (now >= this.nextMemorySweep) {
            this.nextMemorySweep = now + 60_000
            try { this.store.growth.purgeMemories(now) }
            catch { console.warn('[Growth] Could not clean up old memories') }
            void this.store.growth.vectors.purge(now)
            if (!this.reviewing) {
                this.reviewing = true
                // Aggregate findings in the private report; never push review chores to the workspace.
                void reviewMemories(this.store.growth, this.engine, now, this.shutdown.signal)
                    .catch(() => console.warn('[Growth] Could not review project memories'))
                    .finally(() => { this.reviewing = false })
            }
            if (!this.capabilityReviewing) {
                this.capabilityReviewing = true
                void reviewCapabilities(this.store.growth, this.engine, this.shutdown.signal)
                    .catch(() => console.warn('[Growth] Could not review capability policy'))
                    .finally(() => { this.capabilityReviewing = false })
            }
        }
        void refineGrowth(this.store.growth, this.engine, now, this.shutdown.signal)
            .catch(() => console.warn('[Growth] Could not refine candidates'))
        for (const { namespace: ns, id } of this.store.automations.due(now)) {
            if (this.inFlight.has(id)) continue
            try {
                const job = this.get(ns, id)
                const run = activeRun(job.runs[0])
                if (!run) {
                    if (job.nextAt && job.nextAt <= now) this.begin(ns, job, false, now)
                } else if (run.status === 'retry') {
                    if (run.retryAt && run.retryAt <= now) this.execute(ns, job, run, now)
                } else {
                    const task = this.store.workTasks.byRequest(ns, run.id)
                    if (task) this.syncTask(ns, job, run, task, now)
                    else this.fail(ns, job, run, 'interrupted', now)
                }
            } catch { console.warn('[Automations] Could not process scheduled job') }
        }
    }

    private begin(ns: string, job: Automation, manual: boolean, now: number) {
        // Coalesce missed occurrences, never replay a backlog of session prompts.
        if (job.nextAt && job.nextAt <= now) job.nextAt = next(job.config, now)
        const run: AutomationRun = { id: crypto.randomUUID(), at: now, manual, attempt: 0, status: 'running',
            text: '', proposals: [], saved: 0 }
        job.runs = [run, ...job.runs.slice(0, 19)]
        this.execute(ns, job, run, now)
    }

    private execute(ns: string, job: Automation, run: AutomationRun, now: number) {
        const c = job.config
        run.status = 'running'
        run.attempt++
        delete run.retryAt
        delete run.error
        this.store.automations.write(ns, job, now)
        try {
            const session = this.validate(ns, c)
            if (!this.engine.getOnlineMachinesByNamespace(ns).some(m => m.id === c.machineId)) throw new AutomationError('offline')
            if (c.kind === 'session') {
                if (!session.active || session.agentState?.controlledByUser !== false) throw new AutomationError('offline')
                const [task] = this.tasks.create(ns, {
                    requestId: run.id, batchTitle: c.name,
                    nodes: [{ sessionId: session.id, key: 'automation', prompt: c.prompt, dependsOn: [], approvalRequired: !c.autoSend,
                        worker: c.newSession && c.model ? { model: c.model, effort: 'medium', readOnly: true } : undefined }]
                })
                this.syncTask(ns, job, run, task, now)
                return
            }
            const input = automationEvidence(this.store, this.metrics, ns, c, run.at)
            const daily = c.kind === 'yesterday' && !c.projectOnly && this.zen?.source(ns)
            if (!input && !daily) {
                run.status = 'empty'
                this.finish(ns, job, run, now)
                return
            }
            this.inFlight.add(job.id)
            const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(95_000)])
            const generate = async () => {
                let evidence = input
                if (daily) {
                    const [range] = evidenceWindows(c, run.at)
                    const zen = await this.zen?.evidence(ns, range.from, range.to)
                    if (signal.aborted || this.get(ns, job.id).runs[0]?.status !== 'running') return
                    if (zen) evidence = automationEvidence(this.store, this.metrics, ns, c, run.at, zen)
                }
                const charge = c.kind === 'prompts' || c.kind === 'growth'
                    ? { owner: scheduledOwner(ns), feature: c.kind } : undefined
                return evidence ? this.engine.generateText(c.machineId, ns, evidence, signal, charge) : undefined
            }
            void generate().then(result => {
                if (this.shutdown.signal.aborted) return
                // A pause while the model is running must not be overwritten.
                const fresh = this.get(ns, job.id)
                const latest = fresh.runs[0]
                if (latest.id !== run.id || latest.status !== 'running') return
                if (!result) {
                    latest.status = 'empty'
                    this.finish(ns, fresh, latest, Date.now())
                    return
                }
                if ('usage' in result && result.usage) {
                    // A retry with an unknown rate cannot yield a complete run estimate.
                    const price = result.nanoUsd ?? (result.meter && estimateNanoUsd(result.meter.model, result.usage))
                    latest.nanoUsd = price != null && (latest.tokens == null || latest.nanoUsd != null)
                        ? (latest.nanoUsd ?? 0) + price : undefined
                    latest.tokens = (latest.tokens ?? 0) + result.usage.total
                } else latest.missingUsage = true
                if ('code' in result) return this.fail(ns, fresh, latest, result.code, Date.now())
                if (c.kind === 'prompts') {
                    try { latest.proposals = proposals(result.text, c) }
                    catch { return this.fail(ns, fresh, latest, 'invalid', Date.now()) }
                    if (c.autoSave) {
                        for (const item of latest.proposals) if (this.collect(ns, item)) latest.saved++
                        latest.proposals = []
                    }
                } else latest.text = result.text.trim()
                latest.status = latest.text || latest.proposals.length || latest.saved ? 'done' : 'empty'
                this.finish(ns, fresh, latest, Date.now())
            }).catch(() => {
                if (!this.shutdown.signal.aborted) {
                    const fresh = this.get(ns, job.id)
                    this.fail(ns, fresh, fresh.runs[0], 'failed', Date.now())
                }
            }).finally(() => this.inFlight.delete(job.id))
        } catch (error) {
            this.inFlight.delete(job.id)
            this.fail(ns, job, run, error instanceof AutomationError ? error.message : 'failed', now)
        }
    }

    private syncTask(ns: string, job: Automation, run: AutomationRun, task: WorkTask, now: number) {
        const previous = run.status
        run.taskId = task.id
        run.text = task.result ?? ''
        switch (task.state) {
            case 'approval': run.status = 'approval'; break
            case 'waiting': case 'dispatching': case 'running': run.status = 'waiting'; break
            case 'completed': run.status = 'done'; break
            case 'cancelled': run.status = 'cancelled'; break
            default:
                run.status = 'failed'
                run.error = 'delivery'
        }
        if (previous === run.status) this.store.automations.snooze(ns, job.id, now)
        else if (run.status === 'waiting') this.store.automations.write(ns, job, now)
        else this.finish(ns, job, run, now)
    }

    private fail(ns: string, job: Automation, run: AutomationRun, error: string, now: number) {
        run.error = error
        // Never automatically replay a task after dispatch, including uncertain delivery.
        if (!run.taskId && error !== 'source' && error !== 'interrupted' && run.attempt <= job.config.retries && (job.config.enabled || run.manual)) {
            run.status = 'retry'
            run.retryAt = now + 60_000 * 2 ** (run.attempt - 1)
            this.store.automations.write(ns, job, now)
            return
        }
        run.status = 'failed'
        this.finish(ns, job, run, now)
    }

    private finish(ns: string, job: Automation, run: AutomationRun, now: number) {
        if (job.nextAt && job.nextAt <= now) job.nextAt = next(job.config, now)
        this.store.automations.write(ns, job, now)
        if (!run.manual && (run.status === 'done' || run.status === 'failed')) {
            const workspace = this.store.workspaces?.getByDataNamespace(ns)
            if (workspace) this.store.growth.feedbackSignal({ namespace: ns, workspaceId: workspace.id, userId: 1 },
                { domain: 'automation', id: run.id, at: now, positive: run.status === 'done',
                    slot: 'schedule', choice: job.config.kind }, now)
        }
        if (!job.config.notify) return
        const zh = job.config.locale === 'zh-CN'
        const body = run.status === 'failed' ? (zh ? '自动化失败，请检查记录。' : 'Automation failed. Check history.')
            : run.status === 'approval' ? (zh ? '会话任务等待确认。' : 'Approval required.')
            : (zh ? '自动化已完成，点此查看结果。' : 'Automation finished. View results.')
        void this.push?.sendToNamespace(ns, { title: 'SHAPI · ' + job.config.name, body, tag: 'automation:' + job.id,
            data: { type: 'automation', url: '/automations' } }).catch(() => {})
    }
}
