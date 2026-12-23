import { runTone } from './runTone'
import { StatusLabel } from './ui/StatusLabel'
import { useState } from 'react'
import { ConfirmDialog } from './ui/ConfirmDialog'
import { CalendarClock, ChevronRight, Pause, Pencil, Trash2 } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'

const action = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] disabled:opacity-40'

function when(at: number | null, locale: string, zone: string) {
    if (!at) return ''
    return new Date(at).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: zone })
}

export function SessionAutomationCard({ api, sessionId, onOpen, onEdit }: {
    api: ApiClient
    sessionId: string
    onOpen: () => void
    onEdit: (id: string) => void
}) {
    const { t, locale } = useTranslation()
    const [deleteId, setDeleteId] = useState<string>()
    const client = useQueryClient()
    const queryKey = ['automations', 'session-card', sessionId]
    const list = useQuery({
        queryKey,
        queryFn: ({ signal }) => api.getAutomations(sessionId, signal),
        refetchInterval: 15_000
    })
    const mutation = useMutation({
        mutationFn: (job: { id: string; action: 'toggle' | 'delete'; enabled?: boolean }) =>
            job.action === 'delete' ? api.deleteAutomation(job.id) : api.automationAction(job.id, { action: 'toggle', enabled: job.enabled === true }),
        onSuccess: () => void client.invalidateQueries({ queryKey })
    })
    const now = Date.now()
    const jobs = (list.data?.items ?? []).filter(item => item.config.enabled && (!item.config.endAt || item.config.endAt > now))
    const deleting = jobs.find(job => job.id === deleteId)
    if (!jobs.length) return null

    return <section data-testid="session-automation-card" className="mx-auto w-full min-w-0 max-w-[35rem] overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]">
        <button type="button" onClick={onOpen} className="flex min-h-11 w-full items-center gap-2 bg-[var(--app-subtle-bg)] px-3 py-2 text-left">
            <CalendarClock size={16} className="shrink-0 text-[var(--app-link)]" aria-hidden />
            <span className="text-sm font-semibold">{t('session.action.schedules')}</span>
            <span className="ml-auto text-xs text-[var(--app-hint)]">{jobs.length}</span>
            <ChevronRight size={16} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
        </button>
        <div className="divide-y divide-[var(--app-divider)]">
            {jobs.map(job => {
                const zone = job.config.schedule.timeZone
                return <div key={job.id} className="flex min-h-11 items-center gap-0.5 pl-3 pr-1 py-2">
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{job.config.name}</div>
                        <div className="truncate text-xs text-[var(--app-hint)]">
                            {job.nextAt ? `${t('automation.next')} ${when(job.nextAt, locale, zone)} · ${zone}` : t('automation.enabled')}
                        </div>
                        {job.runs[0] ? <StatusLabel tone={runTone(job.runs[0].status)} className="flex font-normal">
                            <span>{t('automation.lastRun', { at: when(job.runs[0].at, locale, zone), status: t('automation.' + job.runs[0].status) })}</span>
                        </StatusLabel> : <div className="text-xs text-[var(--app-hint)]">{t('automation.noRuns')}</div>}
                    </div>
                    <button type="button" className={action} disabled={mutation.isPending}
                        aria-label={t('automation.pause')} title={t('automation.pause')} onClick={() => mutation.mutate({ id: job.id, action: 'toggle', enabled: false })}>
                        <Pause size={15} aria-hidden />
                    </button>
                    <button type="button" className={action} disabled={mutation.isPending}
                        aria-label={t('automation.edit')} title={t('automation.edit')} onClick={() => onEdit(job.id)}>
                        <Pencil size={15} aria-hidden />
                    </button>
                    <button type="button" className={action} disabled={mutation.isPending}
                        aria-label={t('automation.delete')} title={t('automation.delete')} onClick={() => setDeleteId(job.id)}>
                        <Trash2 size={15} aria-hidden />
                    </button>
                </div>
            })}
        </div>
        {deleting && <ConfirmDialog isOpen destructive title={t('automation.confirmDelete')} description={deleting.config.name}
            confirmLabel={t('automation.delete')} confirmingLabel={t('loading')} isPending={mutation.isPending}
            onClose={() => setDeleteId(undefined)}
            onConfirm={async () => { await mutation.mutateAsync({ id: deleting.id, action: 'delete' }) }} />}
    </section>
}
