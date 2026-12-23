import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { randomUUID } from 'node:crypto'
import {
    ProjectRoleSchema, projectPmId, WorkWorkerSchema, type Project, type ProjectBoard, type ProjectCommand, type ProjectCreate, type ProjectRepository, type ProjectRole, type ProjectTicket, type Session, type WorkTask
} from '@hapi/protocol/schemas'
import type { Store } from '../store'
import type { PushService } from '../push/pushService'
import { ProjectError } from '../store/projects'
import type { SyncEngine } from '../sync/syncEngine'
import type { WorkAssistant } from '../workbench/assistant'
import { managed, type WorkTasks } from '../workbench/tasks'
import { advance, block, owner, prompt, writable } from './workflow'

function eligible(session: Session | undefined, p: Pick<Project, 'machineId' | 'path'>, write: boolean) {
    return managed(session) && !session.metadata?.monitorSession && session.active
        && session.agentState?.controlledByUser === false && session.metadata?.machineId === p.machineId
        && session.metadata.path === p.path && session.permissionMode === (write ? 'default' : 'read-only')
}

function scopeChanged(t: ProjectTicket, repos?: ProjectRepository[]) {
    return t.tasks.some(task => {
        const before = t.repositories?.find(r => r.dir === task.repo)
        const now = repos?.find(r => r.dir === task.repo)
        return task.repo ? !before || !now || JSON.stringify(before) !== JSON.stringify(now) : !!repos?.length
    })
}

export class ProjectService {
    private readonly creating = new Set<string>()
    private readonly scans = new Map<string, Promise<ProjectRepository[]>>()
    private readonly active = new Set<string>()
    private generation = 0
    private get db() { return this.store.projects }

    constructor(
        private readonly store: Store,
        private readonly engine: Pick<SyncEngine, 'getSessionByNamespace' | 'probePipelineGit'> & Partial<Pick<SyncEngine, 'listCodexModelsForMachine'>>,
        private readonly tasks: WorkTasks,
        private readonly assistant: Pick<WorkAssistant, 'spawnWorker'>,
        private readonly push?: Pick<PushService, 'sendToNamespace'>
    ) {}

    start() {
        this.tasks.projectDispatch = (ns, task, session) => this.dispatch(ns, task, session)
        this.store.workTasks.onTerminal = id => {
            if (this.active.has(id)) queueMicrotask(() => this.reconcile(id))
        }
        for (const link of this.db.running()) {
            this.active.add(link.task)
            this.reconcile(link.task)
        }
    }

    stop() {
        this.generation++
        this.active.clear()
        this.store.workTasks.onTerminal = undefined
        this.tasks.projectDispatch = undefined
    }

    list(ns: string) { return this.db.list(ns) }

    needsWebSession(ns: string, id: string, input: ProjectCommand) {
        if ('ticket' in input) return !!this.db.ticket(ns, id, input.ticket).source
        if (input.op !== 'input') return false
        if (input.input.kind === 'testcase') return !!this.db.ticket(ns, id, input.input.target).source
        return !!input.input.source
    }

    // Only check the affected role and the PM, from the in-memory session registry.
    // This never probes Git, starts a worker, or replays a task.
    private recovery(ns: string, p: Project, t: ProjectTicket): NonNullable<ProjectBoard['recovery']> {
        const role = owner(t)
        const source = this.engine.getSessionByNamespace(p.sourceSessionId, ns)
        function capacity(session: Session | undefined, write: boolean) {
            if (!eligible(session, p, write)) return 'member'
            return session?.thinking || session?.backgroundTaskCount ? 'busy' : undefined
        }
        const check = (key: ProjectRole) => {
            const member = p.members[key]
            if (!member) return eligible(source, p, true) ? undefined : 'source'
            return capacity(this.engine.getSessionByNamespace(member, ns), writable(key))
        }
        const stop = t.history.length >= 120 || t.blocker?.kind === 'limit' ? 'limit' :
            this.db.hasZenLock(ns, p.machineId, p.path) ? 'locked' : undefined
        const unavailable = stop ?? check(role)
        return { role, unavailable, pmUnavailable: !!stop || !!(role === 'pm' ? unavailable : check('pm')) }
    }

    board(ns: string, id: string, ticket?: string, progress = false) {
        const board = this.db.board(ns, id, ticket, progress)
        if (board.selected?.state === 'blocked') board.recovery = this.recovery(ns, board.project, board.selected)
        if (!progress) return board
        // The live lane always follows the active item, even while inspecting an older one.
        const active = this.db.active(ns, id)
        if (!active) return board
        const t = board.selected?.id === active ? board.selected : this.db.ticket(ns, id, active)
        const task = t.taskId ? this.store.workTasks.byId(ns, t.taskId) : undefined
        const from = t.question?.from ?? (t.stage === 'analysis' || t.stage === 'develop' && !t.reworks ? 'pm' : undefined)
        board.live = {
            ticket: t.id, title: t.title, stage: t.stage, state: t.state, role: owner(t), review: !!t.pmReview,
            report: t.source ? true : undefined,
            from: t.pmReview || t.state !== 'running' ? undefined : from,
            task: t.taskId, phase: task?.state, at: task?.updatedAt ?? t.updated,
            note: t.question?.text ?? t.reason ?? (t.stage === 'develop' && !t.pmReview ? t.tasks[t.cursor]?.task : undefined)
        }
        return board
    }

    private verifyPm(ns: string, p: Project, sessionId: string) {
        if (projectPmId(p) !== sessionId || !eligible(this.engine.getSessionByNamespace(sessionId, ns), p, !!p.boundPm)) {
            throw new ProjectError('PM 会话已更换、离线或权限发生变化，请刷新')
        }
    }

    private inventory(ns: string, p: Project) {
        const key = JSON.stringify([ns, p.machineId, p.path])
        const pending = this.scans.get(key)
        if (pending) return pending
        if (this.scans.size >= AGENT_REQUEST_LIMIT) return Promise.reject(new ProjectError('正在同步其他项目，请稍后再试'))
        const request = this.engine.probePipelineGit(ns, p.machineId, { cwd: p.path, inventory: true })
            .then(({ repositories }) => {
                if (!repositories || new Set(repositories.map(r => r.dir)).size !== repositories.length) {
                    throw new ProjectError('未能完整识别仓库，请检查目录权限和 Runner 版本后重试')
                }
                return repositories
            }, () => { throw new ProjectError('无法连接 Runner 同步仓库') })
            .finally(() => this.scans.delete(key))
        this.scans.set(key, request)
        return request
    }

    // Do not hold a database transaction across Runner I/O. Recheck source and ticket version on return.
    async execute(ns: string, id: string, input: ProjectCommand, pm?: string) {
        if (pm !== undefined) this.verifyPm(ns, this.db.get(ns, id), pm)
        if (input.op !== 'pm' && input.op !== 'start' && input.op !== 'syncRepositories' &&
            input.op !== 'enablePipeline' && input.op !== 'approve' && input.op !== 'resume') return this.command(ns, id, input)
        const p = this.db.get(ns, id)
        const repos = await this.inventory(ns, p)
        if (pm !== undefined) this.verifyPm(ns, this.db.get(ns, id), pm)
        if (this.db.get(ns, id).sourceSessionId !== p.sourceSessionId) throw new ProjectError('来源会话已更换，请刷新')
        return this.command(ns, id, input, repos)
    }

    async create(ns: string, input: ProjectCreate) {
        const sourceSessionId = 'pmSessionId' in input ? input.pmSessionId : input.sourceSessionId
        const source = this.engine.getSessionByNamespace(sourceSessionId, ns)
        const { machineId, path } = source?.metadata ?? {}
        if (!machineId || !path || !eligible(source, { machineId, path }, true)) {
            throw new ProjectError('请选择在线、默认写权限的托管 Codex 会话')
        }
        const key = JSON.stringify([ns, machineId, path])
        const existing = this.db.checkout(ns, machineId, path)
        if (existing && 'pmSessionId' in input) {
            const p = this.db.get(ns, existing)
            if (p.sourceSessionId !== sourceSessionId) throw new ProjectError('该目录已关联项目，请在项目设置中更换绑定')
            if (!p.boundPm) {
                p.boundPm = true
                delete p.delegationId
                p.automation = 'manual'
                this.db.save(ns, p)
            }
            return p
        }
        if (this.creating.has(key) || existing) {
            throw new ProjectError('该目录已有项目或正在创建')
        }
        this.creating.add(key)
        try {
            let p: Project
            if ('pmSessionId' in input) {
                // Keep the bound conversation free of internal JSON dispatches. Spawn its
                // read-only planning worker lazily, just like the other project roles.
                const available = await this.engine.listCodexModelsForMachine?.(machineId).catch(() => undefined)
                const options = available?.models?.filter(m => !m.supportedReasoningEfforts?.length || m.supportedReasoningEfforts.includes('high')) ?? []
                const model = options.find(m => m.id === source?.model)?.id ?? options.find(m => m.isDefault)?.id ??
                    options[0]?.id ?? (!available?.models?.length ? source?.model : undefined)
                const parsed = WorkWorkerSchema.shape.model.safeParse(model)
                if (!parsed.success) throw new ProjectError('未检测到支持 high 的模型，请在会话中选择模型后重试')
                const name = path.split(/[\\/]/).filter(Boolean).at(-1)?.trim().slice(0, 80) || 'Project'
                p = { id: randomUUID(), name, machineId, path, sourceSessionId, boundPm: true, model: parsed.data, members: {} }
            } else {
                const pm = await this.assistant.spawnWorker(ns, sourceSessionId, { model: input.model, readOnly: true, effort: 'high' })
                p = { ...input, id: randomUUID(), machineId, path, members: { pm } }
                if (!eligible(this.engine.getSessionByNamespace(pm, ns), p, false)) throw new ProjectError('PM 会话核验失败')
            }
            p.repositories = await this.inventory(ns, p).catch(() => undefined)
            if (!eligible(this.engine.getSessionByNamespace(sourceSessionId, ns), p, true)) throw new ProjectError('来源会话已变化')
            this.db.add(ns, p)
            return p
        } finally { this.creating.delete(key) }
    }

    command(ns: string, id: string, input: ProjectCommand, repos?: ProjectRepository[]) {
        return this.db.atomic(() => {
            const p = this.db.get(ns, id)
            if (repos && JSON.stringify(p.repositories) !== JSON.stringify(repos)) {
                p.repositories = repos
                this.db.save(ns, p)
            }
            if (input.op === 'syncRepositories') return {}
            if (input.op === 'automation') {
                if ((p.automation ?? 'manual') !== input.previous) throw new ProjectError('自动级别已变化，请刷新')
                if (input.level === 'delegated' && !input.confirmEdits) throw new ProjectError('需明确授权常规代码修改')
                p.automation = input.level
                p.delegationId = input.level === 'manual' ? undefined : randomUUID()
                this.db.save(ns, p)
                return {}
            }
            if (input.op === 'pm') {
                if (input.pmSessionId) this.verifyPm(ns, p, input.pmSessionId)
                const title = input.text.replace(/\s+/g, ' ').slice(0, 80)
                const ticket = this.db.ingest(ns, id, { kind: 'requirement', title, content: input.text,
                    tests: '', eventId: input.eventId }, false, t => {
                    if (!this.db.active(ns, id)) {
                        t.state = 'running'
                        t.repositories = p.repositories
                        t.history.push({ from: 'owner', to: 'pm', at: Date.now(), stage: 'intake', text: 'start', milestone: 'start' })
                    }
                    this.next(ns, p, t, 0)
                })
                return { ticket }
            }
            if (input.op === 'update') {
                const active = this.db.active(ns, id)
                if (p.sourceSessionId !== input.previousSource || active && this.db.ticket(ns, id, active).taskId) {
                    throw new ProjectError('会话已变化或任务正在执行，请稍后再试')
                }
                const source = this.engine.getSessionByNamespace(input.sourceSessionId, ns)
                if (!eligible(source, p, true) || Object.values(p.members).includes(input.sourceSessionId)) {
                    throw new ProjectError('需选择同一机器、同目录、非项目成员的默认写权限会话')
                }
                if (input.sourceSessionId !== p.sourceSessionId || (input.boundPm !== undefined && !!p.boundPm !== input.boundPm)) {
                    if (input.sourceSessionId !== p.sourceSessionId) delete p.pipelines
                    delete p.delegationId
                    p.automation = 'manual'
                    p.sourceSessionId = input.sourceSessionId
                }
                if (input.replaceOffline) {
                    for (const role of ProjectRoleSchema.options) {
                        const member = p.members[role]
                        if (member && !this.engine.getSessionByNamespace(member, ns)?.active) delete p.members[role]
                    }
                }
                p.name = input.name
                if (input.boundPm !== undefined) p.boundPm = input.boundPm
                this.db.save(ns, p)
                return {}
            }
            if (input.op === 'input') {
                if ('source' in input.input && input.input.source && input.sourceSessionId !== p.sourceSessionId) {
                    throw new ProjectError('来源会话已更换，请重新录入 / Project source changed; reopen intake')
                }
                return { ticket: this.db.ingest(ns, id, input.input, false) }
            }
            if (input.op === 'rotate' || input.op === 'revoke') return { token: this.db.hook(ns, id, input.op === 'rotate') }
            if (input.op === 'enablePipeline' || input.op === 'disablePipeline') {
                if (input.op === 'disablePipeline') p.pipelines = p.pipelines?.filter(x => x.approval !== input.approval)
                else {
                    const { repo, host, project } = input.target
                    const origin = p.repositories?.find(r => r.dir === repo)?.origin
                    if (!origin || origin.host !== host || origin.project !== project) throw new ProjectError('仓库来源不匹配，请重新同步')
                    if (p.pipelines?.some(x => x.repo === repo)) throw new ProjectError('请先关闭此仓库原有的授权')
                    const conn = this.store.pipelines.credentials(ns, input.target.provider)
                    if (!conn || !this.store.pipelines.triggerEnabled(conn)
                        || (conn.provider === 'gitlab' && new URL(conn.baseUrl).host !== input.target.host)) {
                        throw new ProjectError('请先在流水线设置中配置匹配仓库的连接')
                    }
                    p.pipelines = [...p.pipelines ?? [], { ...input.target, connectionId: conn.id, approval: randomUUID() }]
                }
                this.db.save(ns, p)
                return {}
            }
            if (!('ticket' in input)) throw new ProjectError('无效操作')
            const t = this.db.ticket(ns, id, input.ticket)
            if (t.version !== input.version) throw new ProjectError('进度已更新，请刷新')
            if (input.op === 'approve' || input.op === 'resume') {
                if (scopeChanged(t, p.repositories)) {
                    throw new ProjectError('仓库或分支与已审方案不一致，请恢复原工作区或重新建单')
                }
                if (!t.tasks.length) t.repositories = p.repositories
            }
            if (input.op !== 'cancel' && t.history.length >= 120) throw new ProjectError('协作记录已满，请拆分需求')
            if (input.op === 'consult' && input.note &&
                (t.state === 'approval' || t.state === 'blocked' || t.state === 'acceptance')) {
                t.question = { from: 'owner', to: 'pm', text: input.note, returnTo: t.state }
                t.state = 'running'
            } else if (input.op === 'cancel' && !['completed', 'cancelled'].includes(t.state)) {
                if (t.taskId && !this.tasks.cancel(ns, t.taskId)) throw new ProjectError('请先在成员会话中停止正在执行的任务')
                delete t.taskId
                delete t.pmReview
                delete t.question
                t.state = 'cancelled'
            } else if (input.op === 'accept' && t.state === 'acceptance') {
                t.state = 'completed'
            } else if (input.op === 'start' && t.state === 'inbox') {
                if (this.db.active(ns, id)) throw new ProjectError('同目录一次只执行一个需求，请先完成或取消当前需求')
                t.repositories = p.repositories
                t.state = 'running'
            } else if (input.op === 'approve' && t.state === 'approval') {
                t.state = 'running'
            } else if (input.op === 'resume' && t.state === 'blocked' && input.note) {
                const { unavailable } = this.recovery(ns, p, t)
                if (unavailable) throw new ProjectError('恢复条件尚未满足，请按提示处理后刷新。原任务没有重试。')
                delete t.reason
                delete t.blocker
                t.state = 'running'
            } else throw new ProjectError('当前阶段不允许此操作')
            const start = t.history.length
            t.history.push({ at: Date.now(), stage: t.stage, from: 'owner', to: 'pm', text: input.note || input.op,
                milestone: input.op === 'consult' ? undefined : input.op })
            this.next(ns, p, t, start)
            return { ticket: t.id }
        })
    }

    // This is a single-writer queue. A new delivery is linked to the ticket in the same transaction.
    private next(ns: string, p: Project, t: ProjectTicket, historyStart: number) {
        // Only newly reached checkpoints can be delegated. Never auto-retry an escalation
        // or treat a consultation, incoming webhook or a blocked turn as approval.
        if ((t.state === 'approval' || t.state === 'acceptance') && !t.external && !t.source && p.delegationId &&
            t.history.at(-1)?.milestone === 'done' && (p.automation === 'delegated' ||
                (p.automation === 'assisted' && t.stage === 'design'))) {
            t.pmReview = { gate: t.state, delegationId: p.delegationId }
            t.state = 'running'
        }
        if (t.state === 'running') {
            const role = owner(t)
            const sessionId = p.members[role]
            const source = this.engine.getSessionByNamespace(p.sourceSessionId, ns)
            const session = sessionId ? this.engine.getSessionByNamespace(sessionId, ns) : undefined
            const text = prompt(p, t)
            if (text.length > 8000) block(t, '任务资料超出上下文限制，请拆分需求。', 'limit')
            else if (sessionId && !eligible(session, p, writable(role))) {
                block(t, role + ' 会话不可用，请恢复对应会话并核对权限。', 'session')
            } else if (!sessionId && !eligible(source, p, true)) {
                block(t, '创建成员需要原托管会话在线且权限未变。', 'session')
            } else if (this.db.hasZenLock(ns, p.machineId, p.path)) {
                block(t, '该目录存在禅道交付任务，完成后再继续。', 'lock')
            } else {
                const [task] = this.tasks.create(ns, { requestId: randomUUID(), batchTitle: p.name + ' · ' + t.title.slice(0, 70),
                    nodes: [{ key: 'project:' + role, prompt: text, dependsOn: [], sessionId: sessionId ?? p.sourceSessionId,
                        worker: sessionId ? undefined : { model: p.model, effort: 'high', readOnly: !writable(role) } }] })
                t.taskId = task.id
                this.active.add(task.id)
            }
        }
        this.db.put(ns, p.id, t, historyStart)
    }

    private valid(ns: string, p: Project, task: WorkTask, role: ProjectRole, session?: Session) {
        return task.key === 'project:' + role && session?.id === task.sessionId && eligible(session, p, writable(role))
            && (p.members[role] === session.id || (!p.members[role] && task.sourceSessionId === p.sourceSessionId
                && !Object.values(p.members).includes(session.id)
                && eligible(this.engine.getSessionByNamespace(p.sourceSessionId, ns), p, true)))
    }

    private dispatch(ns: string, task: WorkTask, session: Session) {
        const link = this.db.link(task.id)
        if (!link || ns !== link.ns) return false
        const p = this.db.get(ns, link.project)
        const t = this.db.ticket(ns, p.id, link.id)
        const role = owner(t)
        if (t.state !== 'running' || !this.valid(ns, p, task, role, session)) return false
        if (!p.members[role]) {
            p.members[role] = session.id
            this.db.save(ns, p)
        }
        try {
            const fresh = !session.metadata?.codexTokenUsage && (!!task.worker || !this.store.messages.getLatestMessageCursor(session.id))
            this.db.costs.begin(ns, p.id, t.id, role, task.id, session, fresh)
        } catch { /* Missing telemetry must not cause a repeated dispatch. */ }
        return true
    }

    private async reconcile(id: string) {
        if (!this.active.has(id)) return
        const link = this.db.link(id)
        if (!link) { this.active.delete(id); return }
        const { ns, project } = link
        const task = this.store.workTasks.byId(ns, id)
        if (task && ['running', 'dispatching', 'waiting', 'approval'].includes(task.state)) return
        this.active.delete(id)
        const session = task && this.engine.getSessionByNamespace(task.sessionId, ns)
        try {
            this.db.costs.finish(ns, id, task?.state === 'uncertain' ? undefined : session)
        } catch { /* A meter failure must never retry a billable task. */ }
        const generation = this.generation
        try {
            let repos: ProjectRepository[] | undefined
            if (task?.key === 'project:pm') {
                const gate = this.db.ticket(ns, project, link.id)
                if (gate.pmReview && gate.stage === 'develop') {
                    repos = await this.inventory(ns, this.db.get(ns, project)).catch(() => undefined)
                    if (this.generation !== generation) return
                }
            }
            const result = this.db.atomic(() => {
                const t = this.db.ticket(ns, project, link.id)
                if (t.taskId !== id) return
                const p = this.db.get(ns, project)
                const consultation = !!t.question?.returnTo
                const start = t.history.length
                delete t.taskId
                if (!task || task.state !== 'completed' ||
                    !this.valid(ns, p, task, owner(t), this.engine.getSessionByNamespace(task.sessionId, ns))) {
                    block(t, task?.error || '成员执行状态未确认，请核对会话后人工处理。', 'uncertain')
                } else if (t.pmReview && (t.pmReview.delegationId !== p.delegationId ||
                    (p.automation !== 'delegated' && !(p.automation === 'assisted' && t.stage === 'design')))) {
                    block(t, '自动级别已变化，请负责人确认。')
                } else if (t.pmReview && t.stage === 'develop' &&
                    (!repos?.length || scopeChanged(t, repos) || t.tasks.some(x => !x.repo || !repos.find(r => r.dir === x.repo)?.branch))) {
                    block(t, '无法确认任务仓库与分支，已转交负责人。')
                } else advance(t, task.result, id)
                this.next(ns, p, t, start)
                return t.pmRequest && !consultation ? t : undefined
            })
            if (result && ['approval', 'acceptance', 'blocked', 'completed'].includes(result.state)) {
                const body = result.state === 'completed' ? 'PM 已验收，发布计划已就绪' : result.state === 'blocked' ? '事项受阻，等待你的决定' :
                    result.state === 'acceptance' ? '发布计划已就绪，请验收' : '项目方案或需求待确认'
                void this.push?.sendToNamespace(ns, { title: 'SHAPI · PM', body, tag: 'project:' + result.id,
                    data: { type: 'project', url: '/projects?project=' + project + '&ticket=' + result.id } }).catch(() => {})
            }
        } catch {
            const t = this.db.ticket(ns, project, link.id)
            if (t.taskId !== id) return
            delete t.taskId
            block(t, '无法派发下一阶段，请核对会话。', 'uncertain')
            this.db.atomic(() => this.db.put(ns, project, t, t.history.length - 1))
        }
    }
}
