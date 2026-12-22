import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import type { EventRule, EventRuleConfig, Session } from '@hapi/protocol/schemas'
import type { PushService } from '../push/pushService'
import type { PipelineStore } from '../store/pipelines'
import { analysisInput, cleanReport, type RuleJob } from './ruleAnalysis'
import { RulePipelines } from './rulePipelines'
import { type EventRuleStore, projectKey, RuleError } from '../store/eventRules'
import type { SyncEngine } from '../sync/syncEngine'

type Engine = Pick<SyncEngine, 'getSessionsByNamespace' | 'getSessionByNamespace'> & Partial<Pick<SyncEngine, 'generateText'>>
type Notify = PushService['sendRuleNotification']

export function automationSource(session?: Session) {
    const meta = session?.metadata
    if (!session || !meta?.machineId || !meta.path || meta.flavor !== 'codex' || meta.monitorSession ||
        meta.controlOwner === 'external' || meta.lifecycleState === 'archived' || meta.lifecycleState === 'imported'
        || !(meta.controlOwner === 'shapi' || meta.startedFromRunner || meta.startedBy === 'runner'
            || session.agentState?.controlledByUser === false)) return
    return { id: session.id, title: meta.name || meta.summary?.text?.slice(0, 100) || meta.path.split(/[\\/]/).at(-1) || session.id,
        machineId: meta.machineId, path: meta.path, model: session.model ?? null }
}

const messages = {
    'pipeline.failed': ['流水线失败。', 'Pipeline failed.'],
    'task.completed': ['工作台任务已完成。', 'Workbench task completed.'],
    'task.failed': ['工作台任务失败，请检查。', 'Workbench task failed.'],
    'task.uncertain': ['工作台任务结果不确定，请检查。', 'Check this task: outcome uncertain.']
}

export class EventRules {
    private running = false
    private scheduled = false
    private inFlight = 0
    private cleanup?: ReturnType<typeof setTimeout>

    private readonly tracker?: RulePipelines
    private analysis?: { id: string; abort: AbortController }

    constructor(private readonly store: EventRuleStore, private readonly engine: Engine, private readonly notify?: Notify,
        private readonly pipelines?: PipelineStore,
        private readonly learn?: (job: RuleJob, success: boolean) => void) {
        if (pipelines) this.tracker = new RulePipelines(pipelines, store, (ns, session) => this.project(ns, session))
    }

    private project(ns: string, id: string) {
        const source = automationSource(this.engine.getSessionByNamespace(id, ns))
        return source && projectKey(source.machineId, source.path)
    }

    private cancelAnalysis(id?: string) {
        if (this.analysis && (!id || this.analysis.id === id)) this.analysis.abort.abort()
    }

    index(ns: string) {
        const rules = this.store.list(ns)
        return { rules, latest: rules.length ? this.store.latest(ns) : [] }
    }

    // Only enumerate cached sessions when opening the editor, never on a task transition.
    options(ns: string, sessionId?: string) {
        if (sessionId !== undefined) {
            const source = automationSource(this.engine.getSessionByNamespace(sessionId, ns))
            return source ? { sources: [source], samples: this.store.samples(ns, sessionId) } : { sources: [], samples: [] }
        }
        const sources = this.engine.getSessionsByNamespace(ns).flatMap(session => {
            const source = automationSource(session)
            return source ? [source] : []
        })
        return { sources, samples: this.store.samples(ns) }
    }

    private draft(ns: string, config: EventRuleConfig, id?: string): EventRule {
        const source = automationSource(this.engine.getSessionByNamespace(config.scope.sourceSessionId, ns))
        if (!source) throw new RuleError('source')
        const { machineId, title, path } = source
        return { id: id ?? crypto.randomUUID(), version: id ? this.store.get(ns, id).version + 1 : 1, machineId, title, path, config }
    }

    preview(ns: string, config: EventRuleConfig, taskId?: string, id?: string) {
        return this.store.preview(ns, this.draft(ns, config, id), taskId)
    }

    save(ns: string, config: EventRuleConfig, id?: string) {
        this.store.save(ns, this.draft(ns, config, id))
        if (id) this.cancelAnalysis(id)
    }

    toggle(ns: string, id: string, enabled: boolean) {
        const rule = this.store.get(ns, id)
        if (rule.config.enabled === enabled) return
        this.store.save(ns, { ...rule, version: rule.version + 1, config: { ...rule.config, enabled } })
        this.cancelAnalysis(id)
    }

    remove(ns: string, id: string) {
        this.store.remove(ns, id)
        this.cancelAnalysis(id)
    }

    history(ns: string, id: string, before?: number) {
        this.store.get(ns, id)
        return this.store.history(ns, id, before)
    }

    start() {
        if (this.running) return
        this.running = true
        this.store.recover()
        this.tracker?.start()
        this.store.onQueued = () => this.wake()
        this.wake()
    }

    stop() {
        if (!this.running) return
        this.running = false
        this.cancelAnalysis()
        this.tracker?.stop()
        this.store.onQueued = undefined
        clearTimeout(this.cleanup)
        this.cleanup = undefined
    }

    private wake() {
        if (!this.running || this.scheduled || this.inFlight >= AGENT_REQUEST_LIMIT) return
        this.scheduled = true
        setImmediate(() => {
            this.scheduled = false
            if (!this.running) return
            try {
                if (!this.cleanup) this.expire()
                for (let i = 0; i < 20 && this.inFlight < AGENT_REQUEST_LIMIT; i++) {
                    const job = this.store.claim(Date.now(), !this.analysis)
                    if (job === undefined) return
                    if (job === null) continue
                    this.inFlight++
                    void this.deliver(job)
                }
                this.wake()
            } catch {
                console.warn('[EventRules] Queue unavailable')
            }
        })
    }

    private async deliver(job: RuleJob) {
        let status: Parameters<EventRuleStore['settle']>[1] = 'failed'
        let output: string | undefined
        try {
            if (job.sessionId) {
                const rule = this.store.get(job.ns, job.ruleId)
                const abort = new AbortController()
                this.analysis = { id: rule.id, abort }
                const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(95_000)])
                const project = projectKey(rule.machineId, rule.path)
                const current = () => this.running && !abort.signal.aborted && this.store.current(job.ns, rule.id, job.version)
                    && this.project(job.ns, job.sessionId!) === project
                const evidence = current() && await analysisInput(rule, job, this.store, this.pipelines,
                    id => this.project(job.ns, id), signal)
                if (!current()) status = 'skipped'
                else if (!evidence) status = 'empty'
                else if (this.engine.generateText && !signal.aborted) {
                    const result = await this.engine.generateText(rule.machineId, job.ns, evidence, signal)
                    if (!current()) status = 'skipped'
                    else if ('text' in result) {
                        output = cleanReport(result.text)
                        status = output ? 'done' : 'empty'
                    }
                }
            } else status = await this.notify?.(job.ns, {
                title: 'SHAPI', body: messages[job.event][job.locale === 'zh-CN' ? 0 : 1], tag: 'rule:' + job.ruleId,
                data: { type: 'automation', url: '/tasks?task=' + encodeURIComponent(job.taskId) }
            }) ?? 'unconfigured'
        } catch {
            // At most once: a timeout does not prove a push failed to reach the device.
        } finally {
            if (job.sessionId) {
                if (this.analysis?.abort.signal.aborted) status = 'skipped'
                this.analysis = undefined
            }
            if (this.running) {
                try {
                    this.store.settle(job.id, status, output)
                    if (job.sessionId && (status === 'done' || status === 'failed')) this.learn?.(job, status === 'done')
                    if (status === 'done') {
                        const zh = job.locale === 'zh-CN'
                        const review = job.event === 'task.completed'
                        await this.notify?.(job.ns, {
                            title: 'SHAPI', tag: 'rule:' + job.ruleId,
                            body: review ? (zh ? '代码审查已完成。' : 'Code review ready.') : (zh ? '流水线排查已完成。' : 'Pipeline analysis ready.'),
                            data: { type: 'automation', url: '/event-rules' }
                        }).catch(() => {})
                    }
                } catch { console.warn('[EventRules] Could not record delivery') }
            }
            this.inFlight--
            this.wake()
        }
    }

    private expire() {
        const now = Date.now()
        const oldest = this.store.prune(now)
        if (oldest === undefined) return
        this.cleanup = setTimeout(() => {
            this.cleanup = undefined
            this.wake()
        }, Math.max(1000, Math.min(7 * 86400_000, oldest - now)))
        this.cleanup.unref()
    }
}
