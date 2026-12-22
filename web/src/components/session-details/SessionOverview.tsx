import type { ChatBlock } from '@/chat/types'
import { useState, type ReactNode } from 'react'
import { Activity, Bot, Check, ChevronDown, ChevronRight, Circle, Clock3, FileDiff, Files, Folder, GitBranch, GitFork, ListChecks, ListOrdered, Monitor, Pencil, Pin, Search, SlidersHorizontal, Star } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ChecklistItem } from '@/components/ToolCard/checklist'
import { formatSpeedDuration } from '@/components/workbench/work-speed'
import { useTranslation } from '@/lib/use-translation'
import { isWorkTaskDelivered, workTaskStatus, type WorkTask } from '@hapi/protocol/schemas'
import { evidenceCopy } from '@/components/workbench/TeamEvidence'
import type { LocalServiceSource } from '@hapi/protocol/localServices'
import { useMachines } from '@/hooks/queries/useMachines'
import { useProjectChanges } from '@/hooks/queries/useProjectChanges'
import { LineChanges } from '@/components/SessionFiles/SessionFilesDrawer'
import { InspectorPipeline } from '@/components/SessionPipeline'
import type { healthOf } from './inspectorData'
import type { JumpTarget, SessionDetailSource, SessionIdentity } from './types'

export type InspectorPage = 'overview' | 'tasks' | 'project' | 'search' | 'files' | 'timeline' | 'agents' | 'marks' | 'related' | 'technical' | 'summary'
export type InspectorStatus = 'active' | 'waiting' | 'idle' | 'stopped' | 'unknown'
const focus = 'focus-visible:outline-2 focus-visible:outline-[var(--app-link)] focus-visible:-outline-offset-2'
const statusColor: Record<InspectorStatus, string> = {
    active: 'bg-[var(--app-link)]', idle: 'bg-emerald-500', waiting: 'bg-amber-500',
    stopped: 'bg-[var(--app-hint)]', unknown: 'bg-[var(--app-hint)]'
}

function Row({ icon: Icon, name, count, select, children }: {
    icon: LucideIcon; name: string; count?: number; select: () => void; children?: ReactNode
}) {
    return (
        <button type="button" onClick={select} className={`flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl px-2.5 text-left text-sm font-medium hover:bg-[var(--app-subtle-bg)] active:bg-[var(--app-subtle-bg)] ${focus}`}>
            <Icon size={17} strokeWidth={1.8} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
            {children}
            {count ? <span className="tabular-nums text-[var(--app-hint)]">{count}</span> : null}
            <ChevronRight size={15} aria-hidden className="shrink-0 text-[var(--app-hint)]" />
        </button>
    )
}

export function ProgressTrack({ items }: { items: readonly ChecklistItem[] }) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const completed = items.filter(item => item.status === 'completed').length
    const current = items.find(item => item.status === 'in_progress') ?? items.find(item => item.status === 'pending')
    return (
        <div className="rounded-2xl bg-[var(--app-subtle-bg)]">
            <button type="button" className={`block w-full rounded-2xl p-3.5 text-start ${focus}`} aria-expanded={expanded}
                onClick={() => setExpanded(open => !open)}>
                <span className="mb-2 flex items-center gap-2 text-xs font-medium text-[var(--app-hint)]">
                    <span className="mr-auto">{t('inspector.plan')}</span>
                    <span className="tabular-nums">{completed}/{items.length}</span>
                    <ChevronDown size={14} className={expanded ? 'rotate-180' : ''} aria-hidden />
                </span>
                <span className="flex gap-1 overflow-hidden" aria-hidden>
                    {items.map((item, i) => (
                        <span key={i} className={`h-1.5 min-w-0 flex-1 rounded-full ${item.status === 'completed'
                            ? 'bg-emerald-500' : item.status === 'in_progress' ? 'bg-[var(--app-link)]' : 'bg-[var(--app-border)]'}`} />
                    ))}
                </span>
                {!expanded ? <span className="mt-2.5 line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]">
                    {current?.text ?? t('inspector.stepsDone')}
                </span> : null}
            </button>
            {expanded ? <ol className="grid gap-2.5 px-3.5 pb-4">
                {items.map((item, i) => {
                    const Icon = item.status === 'completed' ? Check : Circle
                    return (
                        <li className="flex items-start gap-2 text-sm [overflow-wrap:anywhere]" key={i}>
                            <Icon aria-label={t('inspector.step.' + item.status)} size={15}
                                className={`mt-0.5 shrink-0 ${item.status === 'completed' ? 'text-emerald-600' : item.status === 'in_progress'
                                    ? 'fill-current text-[var(--app-link)]' : 'text-[var(--app-hint)]'}`} />
                            <span>{item.text}</span>
                        </li>
                    )
                })}
            </ol> : null}
        </div>
    )
}

export function SessionActivity({ health, timeline, hasOlder, select }: {
    health: ReturnType<typeof healthOf>; timeline: number; hasOlder: boolean; select: () => void
}) {
    const { t, locale } = useTranslation()
    const timed = health.recent != null || health.average != null || health.failed > 0
    return <>
        {timeline || hasOlder ? <Row name={t('inspector.timeline')} count={timeline} icon={Clock3} select={select} /> : null}
        {timed ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-xs text-[var(--app-hint)]">
            <Activity size={14} aria-hidden />
            {health.recent != null ? <span>{t('inspector.recent')} {formatSpeedDuration(locale, health.recent)}</span> : null}
            {health.average != null ? <span>{t('inspector.average')} {formatSpeedDuration(locale, health.average)}</span> : null}
            {health.failed ? <span className="text-rose-700 dark:text-rose-300">{t('inspector.failed', { n: health.failed })}</span> : null}
        </div> : null}
    </>
}

type ProjectProps = {
    source: SessionDetailSource
    fileSource: LocalServiceSource | null
    sessionFiles: number
    partial: boolean
    go: (page: InspectorPage) => void
}

function Project({ source, fileSource, sessionFiles, partial, go }: ProjectProps) {
    const { t } = useTranslation()
    function fileCount(n: number, loaded = false) {
        const label = t(n === 1 ? 'inspector.oneFile' : 'inspector.fileCount', { n })
        return loaded ? t('inspector.loadedCount', { label }) : label
    }
    const { machines } = useMachines(source.api, Boolean(source.machineId))
    const machine = machines.find(item => item.id === source.machineId)
    const runner = machine?.metadata?.displayName || machine?.metadata?.host
    const path = source.path ?? ''
    const project = path.replace(/[\/\\]+$/, '').split(/[\/\\]/).pop() || path
    const changes = useProjectChanges(source.api, fileSource, path, machine?.active !== false, true)
    const git = changes.isError || machine?.active === false ? null : changes.data
    const branch = git?.files.branch ?? (git?.tracking.head === '(detached)' ? t('files.branch.detached') : null)
    const tracking = git?.tracking.upstream ? git.tracking : null
    if (!project && !runner && !sessionFiles) return null
    return <div className="min-w-0 rounded-2xl bg-[var(--app-subtle-bg)] p-1">
        {project || runner ? <div className="grid min-w-0 gap-2 px-2.5 py-2.5 text-xs text-[var(--app-hint)]">
            {project ? <div className="flex min-w-0 items-center gap-2">
                <Folder size={16} className="shrink-0" aria-hidden />
                <span className="min-w-0 truncate text-sm font-medium text-[var(--app-fg)]" title={path}>{project}</span>
            </div> : null}
            {branch ? <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <GitBranch size={15} aria-hidden />
                <span className="min-w-0 flex-1 truncate" title={branch}>{branch}</span>
                {tracking?.ahead ? <span title={tracking.upstream} className="text-[var(--app-fg)]">{t('inspector.ahead', { n: tracking.ahead })}</span> : null}
                {tracking?.behind ? <span title={tracking.upstream}>{t('inspector.behind', { n: tracking.behind })}</span> : null}
            </div> : null}
            {runner ? <div className="flex min-w-0 items-center gap-2">
                <Monitor size={15} className="shrink-0" aria-hidden />
                <span className="truncate" title={runner}>Runner · {runner}</span>
                {machine?.active === false ? <span className="shrink-0 text-amber-700 dark:text-amber-400">{t('misc.offline')}</span> : null}
            </div> : null}
        </div> : null}
        {sessionFiles ? <Row name={t('inspector.files')} icon={FileDiff} select={() => go('files')}>
            <span className="text-xs tabular-nums text-[var(--app-hint)]">
                {fileCount(sessionFiles, partial)}
            </span>
        </Row> : null}
        {git?.count ? <Row name={t('inspector.project')} icon={Files} select={() => go('project')}>
            <span className="flex min-w-0 flex-wrap justify-end gap-x-2 text-xs tabular-nums text-[var(--app-hint)]">
                <span>{fileCount(git.count)}</span>
                {git.added || git.removed ? <LineChanges added={git.added} removed={git.removed} /> : null}
            </span>
        </Row> : null}
    </div>
}

function TeamProgress({ tasks, select }: { tasks: readonly WorkTask[]; select: () => void }) {
    const { t, locale } = useTranslation()
    const statuses = new Set(tasks.map(workTaskStatus))
    const approval = statuses.has('approval')
    const acceptance = statuses.has('awaiting-acceptance')
    const rework = statuses.has('rework-requested')
    const failed = statuses.has('failed')
    const blocked = statuses.has('blocked')
    const completed = tasks.filter(isWorkTaskDelivered).length
    return <Row name={t('inspector.tasks')} icon={ListChecks} select={select}>
        {approval ? <span className="text-xs text-[var(--app-badge-warning-text)]">{t('workbench.team.state.approval')}</span>
            : acceptance ? <span className="text-xs text-[var(--app-badge-warning-text)]">{evidenceCopy(locale).pending}</span>
            : rework ? <span className="text-xs text-[var(--app-badge-warning-text)]">{evidenceCopy(locale).rework}</span>
            : failed ? <span className="text-xs text-[var(--app-badge-error-text)]">{t('workbench.tasks.state.failed')}</span>
            : blocked ? <span className="text-xs text-[var(--app-badge-warning-text)]">{t('workbench.tasks.state.blocked')}</span> : null}
        <span className="text-xs tabular-nums text-[var(--app-hint)]"
            aria-label={t('workbench.team.progress', { n: completed, total: tasks.length })}>{completed}/{tasks.length}</span>
    </Row>
}

export function SessionOverview(props: {
    blocks: readonly ChatBlock[]
    tasks: readonly WorkTask[]
    identity: SessionIdentity; status: InspectorStatus; elapsed?: string; steps: readonly ChecklistItem[]
    pinned: JumpTarget[]; source: SessionDetailSource; fileSource: LocalServiceSource | null; model?: string | null; percentage?: number; estimated?: boolean
    count: Record<'files' | 'agents' | 'related' | 'marks' | 'queue', number>
    go: (page: InspectorPage) => void; onQueue: () => void; onJump: (target: JumpTarget) => void
    rename?: () => void; actions?: ReactNode; partial: boolean
}) {
    const { t } = useTranslation()
    const { identity, status, steps, pinned, percentage, count, go, source } = props
    return (
        <div className="grid min-w-0 gap-3">
            <div className="flex min-w-0 items-start gap-1">
                <div className="min-w-0 flex-1">
                    <h2 className="line-clamp-3 text-[19px] font-semibold leading-6 tracking-tight [overflow-wrap:anywhere]">{identity.title}</h2>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--app-hint)]">
                        <span className={`size-2 rounded-full ${statusColor[status]}`} aria-hidden />
                        <span className="text-[var(--app-fg)]">{t('inspector.state.' + status)}</span>
                        {props.elapsed ? <span className="tabular-nums">{props.elapsed}</span> : null}
                        {props.model ? <span className="truncate">{props.model}</span> : null}
                    </div>
                </div>
                {props.rename ? <button type="button" className={`grid size-11 shrink-0 place-items-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] ${focus}`}
                    onClick={props.rename} aria-label={t('session.action.rename')}><Pencil size={16} /></button> : null}
            </div>
            {pinned.length ? (
                <button type="button" onClick={() => props.onJump(pinned[0])}
                    className={`flex min-h-11 min-w-0 items-center gap-2 text-sm text-[var(--app-link)] ${focus}`}>
                    <Pin size={15} className="shrink-0" aria-label={t('inspector.pinned')} />
                    <span className="truncate text-left">{pinned[0].text}</span>
                </button>
            ) : null}
            {steps.length ? <ProgressTrack items={steps} /> : null}
            {props.tasks.length ? <TeamProgress tasks={props.tasks} select={() => go('tasks')} /> : null}
            {count.queue ? <Row name={t('inspector.queue')} count={count.queue} icon={ListOrdered} select={props.onQueue} /> : null}
            <Project source={source} fileSource={props.fileSource} sessionFiles={count.files} partial={props.partial} go={go} />
            {source.kind === 'managed' ? <InspectorPipeline blocks={props.blocks} api={source.api} sessionId={source.sessionId} /> : null}
            {percentage != null ? (
                <div className="flex items-center gap-3 px-2.5 py-1 text-xs tabular-nums">
                    <span>{t('inspector.context')}</span>
                    <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--app-border)]"
                        role="progressbar" aria-label={t('inspector.context')} aria-valuenow={percentage} aria-valuemin={0} aria-valuemax={100}>
                        <div className={percentage >= 80 ? 'h-full rounded-full bg-amber-500' : 'h-full rounded-full bg-[var(--app-link)]'}
                            style={{ width: String(percentage) + '%' }} />
                    </div>
                    <span>{props.estimated ? '≈' : ''}{percentage}%</span>
                </div>
            ) : null}
            <div>
                <Row name={t('inspector.search')} icon={Search} select={() => go('search')} />
                {count.agents ? <Row name={t('inspector.agents')} count={count.agents} icon={Bot} select={() => go('agents')} /> : null}
                {count.marks ? <Row name={t('inspector.marks')} count={count.marks} icon={Star} select={() => go('marks')} /> : null}
                {count.related ? <Row name={t('inspector.related')} count={count.related} icon={GitFork} select={() => go('related')} /> : null}
            </div>
            {props.actions}
            <Row name={t('inspector.technical')} icon={SlidersHorizontal} select={() => go('technical')} />
        </div>
    )
}
