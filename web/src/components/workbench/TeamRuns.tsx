import { useEffect, useMemo, useRef } from 'react'
import { Check, Clock3, ExternalLink, RotateCcw } from 'lucide-react'
import { isWorkTaskDelivered, workTaskReviewStage, type WorkTask } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import type { WorkTaskAction, useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useTranslation } from '@/lib/use-translation'
import { SessionJump, WorkError, WorkSection, hintClass } from './WorkbenchUI'
import { TaskEvidence, evidenceCopy } from './TeamEvidence'

const taskStatusClass: Record<WorkTask['state'], string> = {
    approval: 'bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]',
    waiting: 'bg-[var(--app-secondary-bg)] text-[var(--app-hint)]',
    dispatching: 'bg-sky-500/10 text-sky-800 dark:text-sky-300',
    running: 'bg-sky-500/10 text-sky-800 dark:text-sky-300',
    completed: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
    failed: 'bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]',
    blocked: 'bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]',
    cancelled: 'bg-[var(--app-secondary-bg)] text-[var(--app-hint)]',
    uncertain: 'bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]'
}

export function TeamRuns({ tasks, loading, error, refreshing, onRefresh, action, titles, visible, focusTaskId, inDrawer }: {
    tasks: WorkTask[]
    loading: boolean
    error: unknown
    refreshing: boolean
    onRefresh: () => void
    action: ReturnType<typeof useWorkbenchTasks>['action']
    titles: ReadonlyMap<string, string>
    visible: boolean
    focusTaskId?: string
    inDrawer?: boolean
}) {
    const { t, locale } = useTranslation()
    const acting = useRef(false)
    const focusedTask = useRef<HTMLDetailsElement>(null)
    const lastFocusId = useRef<string | undefined>(undefined)
    const timer = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale])
    const batches = useMemo(() => {
        const sorted = [...tasks].sort((a, b) => b.createdAt - a.createdAt)
        const result = new Map<string, WorkTask[]>()
        for (const task of sorted) {
            const previous = result.get(task.batchId)
            if (previous) previous.push(task)
            else result.set(task.batchId, [task])
        }
        const groups = [...result.values()]
        const focus = groups.find(batch => batch.some(task => task.id === focusTaskId))
        return focus ? [focus] : groups
    }, [tasks, focusTaskId])

    useEffect(() => {
        if (!visible) return
        if (!focusTaskId) {
            lastFocusId.current = undefined
            return
        }
        const details = focusedTask.current
        if (!details || lastFocusId.current === focusTaskId) return
        lastFocusId.current = focusTaskId
        details.open = true
        details.querySelector('summary')?.focus({ preventScroll: true })
        details.closest('li')?.scrollIntoView?.({ block: 'nearest' })
    }, [visible, focusTaskId, batches])

    async function operate(input: WorkTaskAction) {
        if (acting.current) return
        acting.current = true
        try {
            await action.mutateAsync(input)
        } catch {
            // Leave any error beside the affected task.
        } finally {
            acting.current = false
        }
    }

    const content = (
        <>
            {error ? <div className={inDrawer ? 'mb-3' : 'p-4'}><WorkError operation="tasks" onRetry={onRefresh} retrying={refreshing} /></div> : null}
            {batches.length ? (
                <div className={inDrawer ? 'space-y-3' : 'space-y-3 p-3 sm:p-4'}>
                    {batches.map((batch) => {
                        const completed = batch.filter(isWorkTaskDelivered).length
                        const dependencies = new Set(batch.flatMap(task => task.dependsOn))
                        const results = completed === batch.length
                            ? batch.filter(task => !task.acceptance && task.result && !dependencies.has(task.key)) : []
                        const summary = t('workbench.team.progress', { n: completed, total: batch.length })
                        const byKey = new Map(batch.map((task) => [task.key, task]))
                        return (
                            <article key={batch[0].batchId} className="min-w-0 overflow-hidden rounded-xl border border-[var(--app-border)]">
                                <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--app-subtle-bg)] px-3 py-2 text-xs">
                                    <h3 className="min-w-0 basis-full text-sm font-semibold [overflow-wrap:anywhere]">
                                        {batch[0].batchTitle ?? titles.get(batch[0].sourceSessionId ?? batch[0].sessionId) ?? batch[0].key}
                                    </h3>
                                    <span>{summary}</span>
                                    <time className="flex items-center gap-1 text-[var(--app-hint)]" dateTime={new Date(batch[0].createdAt).toISOString()}>
                                        <Clock3 size={13} aria-hidden="true" />{timer.format(batch[0].createdAt)}
                                    </time>
                                </div>
                                <div className="flex h-1 gap-px bg-[var(--app-secondary-bg)]"
                                    role="progressbar" aria-valuemin={0} aria-valuemax={batch.length} aria-valuenow={completed} aria-valuetext={summary} aria-label={summary}>
                                    {batch.map(task => <span key={task.id} aria-hidden="true"
                                        className={`flex-1 ${taskStatusClass[workTaskReviewStage(task) === 'pending' ? 'approval' : workTaskReviewStage(task) === 'rework' ? 'blocked' : task.state]}`} />)}
                                </div>
                                {results.map(task => (
                                    <div key={task.id} className="border-b border-[var(--app-border)] p-3 text-sm">
                                        <h4 className="font-semibold">{results.length === 1 ? t('workbench.team.outcome') : task.key}</h4>
                                        <p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{task.result}</p>
                                    </div>
                                ))}
                                <ul className="divide-y divide-[var(--app-border)]">
                                    {batch.map((task) => {
                                        const awaitingApproval = task.state === 'approval'
                                        const shownSession = task.worker && (!task.sourceSessionId || task.sessionId === task.sourceSessionId) ? null : task.sessionId
                                        const upstream = task.dependsOn.map((key) => byKey.get(key))
                                        const actionPending = action.isPending && action.variables?.id === task.id
                                        const stage = workTaskReviewStage(task)
                                        return (
                                            <li key={task.id} className={`grid gap-2 px-3 py-3 ${awaitingApproval ? 'bg-amber-500/5' : ''}`}>
                                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                                    <h4 className="min-w-0 font-medium [overflow-wrap:anywhere]">{task.key}</h4>
                                                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${taskStatusClass[stage === 'pending' ? 'approval' : stage === 'rework' ? 'blocked' : task.state]}`}>
                                                        {stage ? evidenceCopy(locale)[stage] : t(task.state === 'approval' ? 'workbench.team.state.approval' : `workbench.tasks.state.${task.state}`)}
                                                    </span>
                                                </div>
                                                {shownSession || task.dependsOn.length ? (
                                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm [overflow-wrap:anywhere]">
                                                        {shownSession ? (
                                                            <SessionJump id={shownSession}>
                                                                <span className="inline-flex items-center gap-1">
                                                                    {titles.get(shownSession) ?? t('workbench.openSession')}<ExternalLink size={13} aria-hidden="true" />
                                                                </span>
                                                            </SessionJump>
                                                        ) : null}
                                                        {task.dependsOn.length ? <span className={hintClass}>{t('workbench.tasks.after', { names: task.dependsOn.join(', ') })}</span> : null}
                                                    </div>
                                                ) : null}
                                                <details ref={focusTaskId === task.id ? focusedTask : undefined}>
                                                    <summary className="cursor-pointer text-sm text-[var(--app-hint)]">{t('workbench.tasks.prompt')}</summary>
                                                    <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.prompt}</p>
                                                </details>
                                                {awaitingApproval && upstream.length ? (
                                                    <div className="grid gap-2 rounded-lg border border-amber-600/25 p-2.5">
                                                        <p className="text-sm font-semibold">{t('workbench.team.upstream')}</p>
                                                        {task.dependsOn.map((key, index) => (
                                                            <details key={key} open={index === 0}>
                                                                <summary className="cursor-pointer text-sm font-medium [overflow-wrap:anywhere]">{key}</summary>
                                                                <p className={`mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere] ${upstream[index]?.result ? '' : hintClass}`}>
                                                                    {upstream[index]?.result || t('workbench.team.noResult')}
                                                                </p>
                                                            </details>
                                                        ))}
                                                    </div>
                                                ) : null}
                                                {task.result && !task.acceptance && !results.includes(task) ? (
                                                    <details open={focusTaskId === task.id}>
                                                        <summary className="cursor-pointer text-sm font-medium">{t('workbench.team.result')}</summary>
                                                        <p className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{task.result}</p>
                                                    </details>
                                                ) : null}
                                                <TaskEvidence task={task} busy={action.isPending}
                                                    error={action.isError && action.variables.id === task.id && action.variables.operation === 'review'}
                                                    onReview={review => void operate({ id: task.id, operation: 'review', review })} />
                                                {task.error ? <WorkError operation="step" error={task.error} sessionId={task.sessionId} /> : null}
                                                {task.state === 'uncertain' ? <p className={hintClass}>{t('workbench.team.uncertain')}</p> : null}
                                                {action.isError && action.variables.id === task.id && action.variables.operation !== 'review' ? <WorkError operation={action.variables.operation} error={action.error} /> : null}
                                                {awaitingApproval || task.state === 'waiting' || (task.state === 'failed' && !task.acceptance) ? (
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        {awaitingApproval ? (
                                                            <Button type="button" className="min-h-11 gap-1.5" disabled={action.isPending}
                                                                onClick={() => void operate({ id: task.id, operation: 'approve' })}><Check size={15} aria-hidden="true" />
                                                                {t(actionPending && action.variables?.operation === 'approve' ? 'workbench.team.approving' : 'workbench.team.approve')}
                                                            </Button>
                                                        ) : null}
                                                        {task.state === 'failed' && !task.acceptance ? (
                                                            <Button type="button" variant="outline" className="min-h-11 gap-1.5" disabled={action.isPending}
                                                                onClick={() => void operate({ id: task.id, operation: 'retry' })}><RotateCcw size={15} aria-hidden="true" />
                                                                {t(actionPending ? 'workbench.team.retrying' : 'workbench.team.retry')}
                                                            </Button>
                                                        ) : null}
                                                        {awaitingApproval || task.state === 'waiting' ? (
                                                            <Button type="button" variant="outline" className="min-h-10" disabled={action.isPending}
                                                                onClick={() => void operate({ id: task.id, operation: 'cancel' })}>
                                                                {t(actionPending && action.variables?.operation === 'cancel' ? 'workbench.tasks.cancelling' : 'workbench.tasks.cancel')}
                                                            </Button>
                                                        ) : null}
                                                    </div>
                                                ) : null}
                                            </li>
                                        )
                                    })}
                                </ul>
                            </article>
                        )
                    })}
                </div>
            ) : !error ? <p className={`${inDrawer ? '' : 'p-4'} ${hintClass}`}>{t(loading ? 'workbench.loading' : 'workbench.team.empty')}</p> : null}
        </>
    )
    return inDrawer ? content : <WorkSection title={t('workbench.team.runs')}>{content}</WorkSection>
}
