import { useToolView } from '@/hooks/useToolView'
import type { ApiClient } from '@/api/client'
import { isWorkTaskDelivered, workTaskReviewStage, type WorkTask } from '@hapi/protocol/schemas'
import { useEffect, useRef, type CSSProperties } from 'react'
import { button, linkButton } from '@/components/ui/FormControls'
import { EmptyState, ListSkeleton } from '@/components/ui/Feedback'
import { MetricBar } from '@/components/ui/MetricCharts'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { useStatusFilter } from '@/components/ui/useStatusFilter'
import { Columns3, ExternalLink, List, RefreshCw } from 'lucide-react'
import { useWorkTasks } from '@/hooks/queries/useWorkbench'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useTranslation } from '@/lib/use-translation'
import { SessionJump, WorkError, WorkSection, panelClass } from './WorkbenchUI'
import { TaskEvidence, evidenceCopy } from './TeamEvidence'

type Group = 'active' | 'waiting' | 'failed' | 'completed' | 'cancelled'
type InboxState = WorkTask['state'] | 'pending' | 'accepted' | 'rework'
const groups: Group[] = ['active', 'waiting', 'failed', 'completed', 'cancelled']
export function inboxTaskGroup(state: InboxState): Group {
    if (state === 'waiting' || state === 'pending') return 'waiting'
    if (state === 'failed' || state === 'blocked' || state === 'uncertain' || state === 'rework') return 'failed'
    if (state === 'cancelled') return 'cancelled'
    if (state === 'completed' || state === 'accepted') return 'completed'
    return 'active'
}

const tones = {
    approval: 'warning', running: 'active', dispatching: 'active', waiting: 'muted', blocked: 'warning',
    uncertain: 'warning', failed: 'error', completed: 'default', cancelled: 'muted',
    pending: 'warning', accepted: 'default', rework: 'warning'
} as const

export function InboxTasks({ api, scope, titles, projects, visible, focusTaskId }: {
    api: ApiClient
    scope: string
    titles: ReadonlyMap<string, string>
    projects?: ReadonlyMap<string, string>
    visible: boolean
    focusTaskId?: string
}) {
    const { t, locale } = useTranslation()
    const query = useWorkTasks(api, scope, visible)
    const { action } = useWorkbenchTasks(api, scope)
    const view = useToolView()
    const board = view.value?.board
    const target = useRef<HTMLLIElement>(null)
    const lastFocus = useRef<string | undefined>(undefined)
    useEffect(() => {
        if (!visible || !focusTaskId || !target.current || lastFocus.current === focusTaskId) return
        lastFocus.current = focusTaskId
        target.current.focus({ preventScroll: true })
        target.current.scrollIntoView?.({ block: 'nearest' })
    }, [visible, focusTaskId, query.data])

    const all = query.data?.tasks ?? []
    const stateLabel = (state: InboxState) => state === 'pending' || state === 'accepted' || state === 'rework' ? evidenceCopy(locale)[state]
        : t(state === 'approval' ? 'workbench.team.state.approval' : 'workbench.tasks.state.' + state)
    const filter = useStatusFilter(all.map(task => workTaskReviewStage(task) ?? task.state), stateLabel, { view })
    const grouped = new Map<Group, WorkTask[]>(groups.map(group => [group, []]))
    let done = 0
    for (const task of all) {
        const state = workTaskReviewStage(task) ?? task.state
        if (isWorkTaskDelivered(task)) done++
        if (!filter.selected || filter.selected === state) grouped.get(inboxTaskGroup(state))?.push(task)
    }
    const groupLabel = (group: Group) => t(group === 'failed' ? 'statusFilter.attention'
        : group === 'cancelled' ? 'workbench.tasks.state.cancelled' : 'workbench.inbox.' + group)
    return <WorkSection title={t('workbench.inbox.title')} action={all.length > 0 && <div className="flex items-center gap-2">
        {query.isFetching && <RefreshCw className="animate-spin motion-reduce:animate-none" size={14} aria-label={t('workbench.loading')} />}
        <button type="button" className={button} aria-label={t(board ? 'workbench.inbox.list' : 'workbench.inbox.board')}
            onClick={() => view.update({ board: !board })}>{board ? <List size={18} /> : <Columns3 size={18} />}</button>
    </div>}>
        {query.error && <div className="p-4"><WorkError operation="tasks" onRetry={() => void query.refetch()} retrying={query.isFetching} /></div>}
        {query.isPending && <ListSkeleton label={t('workbench.loading')} />}
        {query.isSuccess && !all.length && <EmptyState>{t('workbench.inbox.empty')}</EmptyState>}
        {!!all.length && <div className="grid min-w-0 gap-3 p-3 sm:p-4">
            <div className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-3 text-xs tabular-nums"
                role="progressbar" aria-label={t('workbench.inbox.progress')} aria-valuenow={done} aria-valuemax={all.length}>
                <MetricBar value={done} max={all.length} color="bg-[var(--app-link)]" />
                {t('workbench.inbox.count', { done, total: all.length })}
            </div>
            {filter.controls}
            <div className={board
                ? 'grid min-w-0 items-start gap-3 max-sm:snap-x max-sm:snap-mandatory max-sm:grid-flow-col max-sm:auto-cols-[min(92%,21rem)] max-sm:overflow-x-auto sm:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))]'
                : 'grid min-w-0 gap-4'}>
                {groups.map(group => {
                    const tasks = grouped.get(group) ?? []
                    if (!tasks.length) return null
                    return <section key={group} aria-labelledby={filter.selected ? undefined : 'inbox-' + group}
                        className={'inbox-group-enter min-w-0' + (board ? ' snap-start rounded-2xl bg-[var(--app-subtle-bg)] p-2' : '')} data-inbox-group={group}>
                        {!filter.selected && <h3 id={'inbox-' + group} className="mb-2 px-1 text-sm font-semibold">
                            {groupLabel(group)} <span className="text-xs font-normal tabular-nums text-[var(--app-hint)]">{tasks.length}</span>
                        </h3>}
                        <ul className={board ? 'grid gap-2' : 'divide-y divide-[var(--app-divider)] rounded-xl border border-[var(--app-border)]'}>
                            {tasks.sort((a, b) => b.updatedAt - a.updatedAt).map((task, index) => {
                                const source = task.sourceSessionId ?? task.sessionId
                                const focused = focusTaskId === task.id
                                const state = workTaskReviewStage(task) ?? task.state
                                return <li key={task.id} ref={focused ? target : undefined} tabIndex={focused ? -1 : undefined}
                                    className={'inbox-task-enter grid min-w-0 gap-2 p-3 text-sm [overflow-wrap:anywhere] '
                                        + (board ? panelClass : '') + (focused ? ' rounded-xl ring-2 ring-inset ring-[var(--app-link)]' : '')}
                                    data-inbox-state={state} style={{ '--inbox-delay': Math.min(index, 8) * 35 + 'ms' } as CSSProperties}>
                                    <div className="flex items-start justify-between gap-2">
                                        <strong className="min-w-0 font-semibold">{task.key}</strong>
                                        <StatusLabel tone={tones[state]}>{stateLabel(state)}</StatusLabel>
                                    </div>
                                    <div className="grid gap-1 text-xs text-[var(--app-hint)]">
                                        {task.batchTitle && <span>{task.batchTitle}</span>}
                                        <span>{t('workbench.inbox.session')}: {titles.get(task.sessionId) ?? task.sessionId}</span>
                                        {projects?.has(source) && <span>{t('workbench.inbox.project')}: {projects.get(source)}</span>}
                                        {source !== task.sessionId && <span>{t('workbench.inbox.source')}: {titles.get(source) ?? source}</span>}
                                        {task.dependsOn.length > 0 && <span>{t('workbench.tasks.after', { names: task.dependsOn.join(', ') })}</span>}
                                    </div>
                                    {task.error && <WorkError operation="step" error={task.error} />}
                                    {task.state === 'uncertain' && <p className="text-xs text-[var(--app-badge-warning-text)]">{t('workbench.team.uncertain')}</p>}
                                    <TaskEvidence task={task} busy={action.isPending}
                                        error={action.isError && action.variables.id === task.id && action.variables.operation === 'review'}
                                        onReview={review => action.mutate({ id: task.id, operation: 'review', review })} />
                                    {action.isError && action.variables.id === task.id && action.variables.operation !== 'review'
                                        && <WorkError operation={action.variables.operation} error={action.error} />}
                                    <div className="-mx-2 -mb-2 flex flex-wrap items-center justify-between gap-x-1">
                                        <SessionJump id={task.sessionId} className={linkButton + ' px-2'}><ExternalLink size={14} aria-hidden />{t('workbench.inbox.open')}</SessionJump>
                                        {task.state === 'approval' && <button type="button" className={linkButton}
                                            disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'approve' })}>{t('workbench.inbox.approve')}</button>}
                                        {!task.acceptance && (task.state === 'failed' || task.state === 'uncertain') && <button type="button" className={linkButton}
                                            disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'retry' })}>{t('workbench.inbox.retry')}</button>}
                                        {(['waiting', 'dispatching', 'running'].includes(task.state)) && <button type="button" className={button + ' text-[var(--app-hint)]'}
                                            disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'cancel' })}>{t('workbench.inbox.cancel')}</button>}
                                    </div>
                                </li>
                            })}
                        </ul>
                    </section>
                })}
            </div>
        </div>}
    </WorkSection>
}
