import type { ApiClient } from '@/api/client'
import type { WorkTask } from '@hapi/protocol/schemas'
import type { CSSProperties } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { useWorkTasks } from '@/hooks/queries/useWorkbench'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useTranslation } from '@/lib/use-translation'
import { SessionJump, WorkError, WorkSection, hintClass } from './WorkbenchUI'

type Group = 'active' | 'waiting' | 'failed' | 'completed'
const groups: Group[] = ['active', 'waiting', 'failed', 'completed']
export function inboxTaskGroup(state: WorkTask['state']): Group {
    if (state === 'waiting') return 'waiting'
    if (state === 'failed') return 'failed'
    if (state === 'completed') return 'completed'
    return 'active'
}

export function InboxTasks({ api, scope, titles, projects, visible }: { api: ApiClient; scope: string; titles: ReadonlyMap<string, string>; projects?: ReadonlyMap<string, string>; visible: boolean }) {
    const { t } = useTranslation()
    const query = useWorkTasks(api, scope, visible)
    const { action } = useWorkbenchTasks(api, scope)
    const grouped = new Map<Group, WorkTask[]>(groups.map(group => [group, []]))
    for (const task of query.data?.tasks ?? []) grouped.get(inboxTaskGroup(task.state))?.push(task)
    const stateLabel = (group: Group) => t(`workbench.inbox.${group}`)
    return <WorkSection title={t('workbench.inbox.title')}>
        {query.error ? <div className="p-4"><WorkError operation="tasks" onRetry={() => void query.refetch()} retrying={query.isFetching} /></div> : null}
        {query.isPending && !query.data ? <p className={`p-4 ${hintClass}`}>{t('workbench.loading')}</p> : null}
        {!query.isPending && !query.error && (query.data?.tasks.length ?? 0) === 0 ? <p className={`p-4 ${hintClass}`}>{t('workbench.inbox.empty')}</p> : null}
        <div className="grid gap-4 p-3 sm:p-4">
            {groups.map(group => {
                const tasks = grouped.get(group) ?? []
                if (!tasks.length) return null
                return <section key={group} aria-labelledby={`inbox-${group}`} className="inbox-group-enter" data-inbox-group={group}>
                    <h3 id={`inbox-${group}`} className="mb-2 text-sm font-semibold">{stateLabel(group)} ({tasks.length})</h3>
                    <ul className="divide-y divide-[var(--app-border)] rounded-xl border border-[var(--app-border)]">
                        {tasks.sort((a, b) => b.updatedAt - a.updatedAt).map((task, index) => {
                            const source = task.sourceSessionId ?? task.sessionId
                            return <li key={task.id} className="inbox-task-enter grid gap-1.5 p-3 text-sm" data-inbox-state={task.state}
                                style={{ '--inbox-delay': `${Math.min(index, 8) * 35}ms` } as CSSProperties & { '--inbox-delay': string }}>
                                <div className="flex items-center justify-between gap-2"><strong className="flex items-center gap-2"><span className="inbox-state-dot" aria-hidden />{task.key}</strong><span className={hintClass}>{task.state}</span></div>
                                <div className={`flex flex-wrap gap-x-3 gap-y-1 text-xs ${hintClass}`}>
                                    <span>{t('workbench.inbox.session')}: {titles.get(task.sessionId) ?? task.sessionId}</span>
                                    <span>{t('workbench.inbox.project')}: {projects?.get(source) ?? '—'}</span>
                                    <span>{t('workbench.inbox.source')}: {titles.get(source) ?? source}</span>
                                </div>
                                {task.error ? <p className="text-[var(--app-badge-error-text)]">{t('workbench.inbox.failure')}: {task.error}</p> : null}
                                <div className="flex flex-wrap items-center gap-3">
                                    <SessionJump id={task.sessionId} className="inline-flex items-center gap-1 text-xs"><ExternalLink size={13} aria-hidden />{t('workbench.inbox.open')}</SessionJump>
                                    {task.state === 'approval' ? <button type="button" className="text-xs font-medium text-[var(--app-link)] disabled:opacity-50"
                                        disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'approve' })}>{t('workbench.inbox.approve')}</button> : null}
                                    {task.state === 'failed' || task.state === 'uncertain' ? <button type="button" className="text-xs font-medium text-[var(--app-link)] disabled:opacity-50"
                                        disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'retry' })}>{t('workbench.inbox.retry')}</button> : null}
                                    {task.state === 'waiting' || task.state === 'dispatching' || task.state === 'running' ? <button type="button" className="text-xs font-medium text-[var(--app-hint)] disabled:opacity-50"
                                        disabled={action.isPending} onClick={() => action.mutate({ id: task.id, operation: 'cancel' })}>{t('workbench.inbox.cancel')}</button> : null}
                                </div>
                            </li>
                        })}
                    </ul>
                </section>
            })}
        </div>
        {query.data && query.isFetching ? <RefreshCw className="mx-4 mb-3 animate-spin" size={14} aria-label={t('workbench.loading')} /> : null}
    </WorkSection>
}
