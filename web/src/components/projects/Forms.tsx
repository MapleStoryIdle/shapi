import { useState } from 'react'
import { Check, Code2, Compass, FileSearch, FlaskConical, GitBranch, LayoutTemplate, LoaderCircle, MessageSquare, Plus, Send, Server, Shapes, type LucideIcon } from 'lucide-react'
import { projectPmId, type Project, type ProjectCommand, type ProjectRole } from '@hapi/protocol/schemas'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { WorkSessionSelect } from '@/components/workbench/WorkbenchUI'
import { useWorkbenchSources } from '@/hooks/queries/useWorkbench'
import { useCodexModels } from '@/hooks/queries/useCodexModels'
import { useAppContext } from '@/lib/app-context'
import type { useProjects } from '@/hooks/queries/useProjects'
import { randomId } from '@/lib/randomId'
import { Automation } from './Automation'
import { useCopy } from './copy'
import { DwsIntake, LogsIntake, type IntakeProps } from './SourceIntake'

type FormProps = { busy: boolean; send: (cmd: ProjectCommand) => void }

export function Repositories({ project: p, busy, send }: FormProps & { project: Project }) {
    const { cn } = useCopy()
    return <section className="grid gap-2">
        <div className="flex items-center justify-between gap-2">
            <strong className="inline-flex items-center gap-2 font-semibold">
                <GitBranch size={17} aria-hidden />{cn ? '关联仓库' : 'Repositories'}
                {p.repositories && <span className="pm-count">{p.repositories.length}</span>}
            </strong>
            <button type="button" className="pm-blue px-2 text-sm font-medium" disabled={busy}
                onClick={() => send({ op: 'syncRepositories' })}>{cn ? '重新识别' : 'Rescan'}</button>
        </div>
        {p.repositories?.length ? <ul className="grid max-h-60 gap-2 overflow-y-auto">
            {p.repositories.map(repo => <li className="pm-code flex flex-wrap items-center gap-2" key={repo.dir}>
                <strong className="font-medium">{repo.dir === '.' ? cn ? '根仓库' : 'Root' : repo.dir}</strong>
                {repo.origin && <span className="pm-muted">{repo.origin.project}</span>}
                <span className="pm-blue ml-auto font-mono">{repo.branch ?? 'HEAD'}</span>
            </li>)}
        </ul> : <p className="pm-muted text-sm">{!p.repositories ? cn ? '未能识别仓库，请检查 Runner。' : 'Check the Runner and rescan.'
            : cn ? '当前目录及直接子目录没有 Git 仓库' : 'No Git repositories in this directory or its direct children'}</p>}
    </section>
}

export function NewTicket({ send, busy, project, occupied }: FormProps & { project: Project; occupied: boolean }) {
    const { cn } = useCopy()
    const [mode, setMode] = useState<'pm' | 'manual' | 'dws' | 'logs'>('pm')
    const [text, setText] = useState('')
    const [eventId] = useState(randomId)
    const sourceKey = JSON.stringify([project.id, project.machineId, project.sourceSessionId])
    const sourceProps: IntakeProps = { project, busy, send }
    return <div className="pm-ui grid gap-4">
        <div role="group" aria-label={cn ? '录入方式' : 'Intake mode'} className="pm-filters flex-wrap">
            {([
                ['pm', cn ? '告诉 PM' : 'Tell PM'], ['manual', cn ? '手动录入' : 'Manual entry'],
                ['dws', cn ? '钉钉文档' : 'DingTalk document'], ['logs', cn ? '日志定位' : 'Log finding']
            ] as const).map(([name, title]) => <button key={name} type="button" aria-pressed={mode === name}
                disabled={busy} onClick={() => setMode(name)}>{title}</button>)}
        </div>
        <div hidden={mode !== 'manual'}><ManualTicket busy={busy} send={send} /></div>
        {mode === 'dws' && <DwsIntake key={sourceKey} {...sourceProps} />}
        {mode === 'logs' && <LogsIntake key={sourceKey} {...sourceProps} />}
        {mode === 'pm' && <form className="pm-form" onSubmit={e => {
            e.preventDefault()
            if (text.trim() && !busy) send({ op: 'pm', text: text.trim(), eventId })
        }}>
            <label>{cn ? '需要团队做什么？' : 'What should the team do?'}
                <textarea className="pm-field" maxLength={2400} rows={5} value={text} disabled={busy}
                    placeholder={cn ? '帮我创建一个优惠券需求，安排前后端开发，测试分支用 release/uat，完成后通知我。'
                        : 'Build coupon support across frontend and API. Use release/uat for testing.'}
                    onChange={e => setText(e.target.value)} />
            </label>
            {project.repositories?.length ? <div className="flex flex-wrap items-center gap-2 text-sm">
                <GitBranch size={15} className="pm-muted" aria-hidden />
                {project.repositories.slice(0, 5).map(r => <span className="pm-role" key={r.dir}>
                    {r.dir === '.' ? cn ? '根仓库' : 'Root' : r.dir}
                </span>)}
                {project.repositories.length > 5 && <span>+{project.repositories.length - 5}</span>}
            </div> : null}
            {occupied && <p className="pm-muted text-sm">{cn ? '已有事项在执行，新事项将先进入收件箱。' : 'Another item is active. This request will wait in the inbox.'}</p>}
            <Button className="gap-2" disabled={busy || !text.trim()}>
                {busy ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden /> : <Send size={16} aria-hidden />}
                {occupied ? cn ? '加入收件箱' : 'Add to inbox' : cn ? '交给 PM 分析' : 'Send to PM'}
            </Button>
        </form>}
    </div>
}

function ManualTicket({ send, busy }: FormProps) {
    const { cn } = useCopy()
    const [eventId] = useState(randomId)
    return <form className="pm-ui pm-form" onSubmit={e => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        send({ op: 'input', input: { eventId, kind: data.get('kind') === 'bug' ? 'bug' : 'requirement',
            title: String(data.get('title')).trim(), content: String(data.get('content')).trim(), tests: String(data.get('tests')) } })
    }}>
        <label>{cn ? '类型' : 'Type'}
            <select name="kind" className="pm-field">
                <option value="requirement">{cn ? '需求' : 'Feature'}</option><option value="bug">{cn ? '缺陷' : 'Bug'}</option>
            </select>
        </label>
        <label>{cn ? '标题' : 'Title'}<input className="pm-field" required name="title" maxLength={120} pattern=".*\S.*" /></label>
        <label>{cn ? '描述或复现步骤' : 'Description or steps to reproduce'}
            <textarea required name="content" className="pm-field" rows={4} maxLength={2400}
                onChange={e => e.target.setCustomValidity(e.target.value.trim() ? '' : cn ? '请填写描述' : 'Enter a description')} />
        </label>
        <label>{cn ? '测试用例（选填）' : 'Test cases (optional)'}<textarea name="tests" className="pm-field" rows={2} maxLength={1600} /></label>
        <Button disabled={busy}>{busy && <LoaderCircle className="mr-2 motion-safe:animate-spin" size={16} aria-hidden />}
            {cn ? '加入收件箱' : 'Add to inbox'}</Button>
    </form>
}

export function CreateProject({ create, onCreated }: {
    create: ReturnType<typeof useProjects>['create']; onCreated: (id: string) => void
}) {
    const { cn } = useCopy()
    const { api } = useAppContext()
    const { taskOptions, sessionsLoading, sessionsError } = useWorkbenchSources(api)
    const [source, setSource] = useState('')
    const [bind, setBind] = useState(true)
    const [name, setName] = useState('')
    const [model, setModel] = useState('')
    const machineId = taskOptions.find(s => s.id === source)?.metadata?.machineId
    const { models, isLoading } = useCodexModels({ api, machineId, enabled: !bind && !!source })
    const options = models.filter(m => !m.supportedReasoningEfforts?.length || m.supportedReasoningEfforts.includes('high'))
    const chosen = model || options.find(m => m.isDefault)?.id || options[0]?.id || ''
    return <form className="pm-ui pm-form" onSubmit={e => {
        e.preventDefault()
        create.mutate(bind ? { pmSessionId: source } : { name: name.trim(), sourceSessionId: source, model: chosen },
            { onSuccess: p => onCreated(p.id) })
    }}>
        <div className="pm-filters" role="group" aria-label={cn ? '项目创建方式' : 'Project setup'}>
            <button type="button" disabled={create.isPending} aria-pressed={bind} onClick={() => setBind(true)}>{cn ? '绑定已有 PM' : 'Bind existing PM'}</button>
            <button type="button" disabled={create.isPending} aria-pressed={!bind} onClick={() => setBind(false)}>{cn ? '新建独立 PM' : 'Create separate PM'}</button>
        </div>
        {!bind && <label>{cn ? '项目名称' : 'Project name'}
            <input className="pm-field" required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>}
        <WorkSessionSelect label={bind ? cn ? 'PM 会话' : 'PM session' : cn ? '来源会话' : 'Source session'} options={taskOptions}
            disabled={create.isPending}
            value={source} onChange={s => { setSource(s); setModel('') }} />
        {sessionsError ? <p role="alert" className="pm-danger text-sm">{sessionsError}</p> :
            !sessionsLoading && !taskOptions.length && <p className="pm-muted text-sm">{cn ? '请先启动默认写权限的托管 Codex 会话。' : 'Start a managed Codex session with default permissions.'}</p>}
        {!bind && source && <label>{cn ? '团队模型' : 'Team model'}{options.length ?
            <select className="pm-field" value={chosen} onChange={e => setModel(e.target.value)}>
                {options.map(m => <option key={m.id}>{m.id}</option>)}
            </select> : <input placeholder="Codex model ID" className="pm-field" disabled={isLoading} value={model} onChange={e => setModel(e.target.value)} />}
        </label>}
        {create.error && <p role="alert" className="pm-danger text-sm">{create.error.message}</p>}
        <Button disabled={create.isPending || !machineId || (!bind && (!name.trim() || isLoading || !chosen.trim()))}>
            {create.isPending ? cn ? '正在关联项目…' : 'Connecting…' : bind ? cn ? '绑定 PM 会话' : 'Bind PM session'
                : cn ? '创建项目与 PM 会话' : 'Create project and PM session'}</Button>
    </form>
}

export function ProjectSettings({ project: p, send, busy }: FormProps & { project: Project }) {
    const { api } = useAppContext()
    const { cn } = useCopy()
    const { taskOptions } = useWorkbenchSources(api)
    const [name, setName] = useState(p.name)
    const [source, setSource] = useState(p.sourceSessionId)
    const [replace, setReplace] = useState(false)
    const [boundPm, setBoundPm] = useState(!!p.boundPm)
    const options = taskOptions.filter(s => s.metadata?.machineId === p.machineId && s.metadata.path === p.path
        && !Object.values(p.members).includes(s.id))
    return <div className="pm-ui pm-form">
        <Repositories project={p} send={send} busy={busy} />
        <Automation level={p.automation} send={send} busy={busy} />
        <label>{cn ? '项目名称' : 'Project name'}
            <input className="pm-field" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
        <WorkSessionSelect label={cn ? '来源会话' : 'Source session'} options={options} value={source} onChange={setSource} />
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={boundPm} disabled={busy || !!p.boundPm && !p.members.pm}
            onChange={e => setBoundPm(e.target.checked)} />
            {cn ? '将来源会话绑定为 PM 入口' : 'Use the source session as the PM chat'}</label>
        {source === p.sourceSessionId && !!p.boundPm !== boundPm && p.automation && p.automation !== 'manual' &&
            <p className="pm-danger text-sm">{cn ? '切换 PM 后恢复人工确认。' : 'Changing PM resets approvals to manual.'}</p>}
        {source !== p.sourceSessionId && <p className="pm-danger text-sm">{cn ? '更换来源会撤销托管和流水线授权，禅道规则需重新绑定。' : 'Changing the source revokes delegation and pipeline approval. Rebind ZenTao rules separately.'}</p>}
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} />
            {cn ? '下次派工时重建离线成员会话' : 'Replace offline members on their next assignment'}</label>
        <Button disabled={busy || !name.trim() || !options.some(s => s.id === source)}
            onClick={() => send({ op: 'update', name, sourceSessionId: source, previousSource: p.sourceSessionId, replaceOffline: replace, boundPm })}>
            {busy ? '…' : cn ? '保存' : 'Save'}</Button>
    </div>
}

export function ProjectPicker({ projects, current, select, add }: {
    projects: Project[]; current: string; select: (id: string) => void; add: () => void
}) {
    const { cn } = useCopy()
    return <div className="pm-ui grid gap-3">
        {projects.map(p => <button className="pm-card pm-pick flex items-center gap-3 p-4 text-left" key={p.id}
            aria-current={current === p.id || undefined} onClick={() => select(p.id)}>
            <span className="pm-mark"><Shapes size={20} aria-hidden /></span>
            <span className="min-w-0 flex-1">
                <strong className="block font-semibold">{p.name}</strong>
                <span className="pm-muted text-sm">{p.path}</span>
            </span>
            {current === p.id && <Check className="pm-blue" size={18} aria-hidden />}
        </button>)}
        <Button variant="outline" className="gap-2" onClick={add}><Plus size={16} aria-hidden />{cn ? '新建项目' : 'New project'}</Button>
    </div>
}

export const roles: Record<ProjectRole, LucideIcon> = {
    pm: Compass, analyst: FileSearch, architect: Shapes, frontend: LayoutTemplate,
    backend: Server, developer: Code2, qa: FlaskConical
}
export function Team({ project }: { project: Project }) {
    const { label, cn } = useCopy()
    return <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {(Object.keys(roles) as ProjectRole[]).map(role => {
            const sessionId = role === 'pm' ? projectPmId(project) : project.members[role]
            if (!sessionId) return null
            const Icon = roles[role]
            return <Link key={role} className="pm-card pm-person flex items-center gap-3 p-5" to="/sessions/$sessionId" params={{ sessionId }}>
                <span className="pm-mark" data-role={role}><Icon size={21} aria-hidden /></span>
                <span className="flex-1">
                    <strong className="block font-semibold">{label(role)}</strong>
                    <span className="pm-muted font-mono text-xs">{sessionId.slice(0, 8)}</span>
                </span>
                <MessageSquare size={18} className="pm-blue" aria-hidden />
            </Link>
        })}
        {!project.boundPm && !Object.keys(project.members).length && <p className="pm-muted">{cn ? '下次派工时创建成员。' : 'Members will join on the next assignment.'}</p>}
    </div>
}
