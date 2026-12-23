import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock } from 'lucide-react'
import type { WorkReportStatus, WorkSchedule } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'
import { WorkReportActions } from './WorkReport'
import { type Audience } from './WorkReportData'
import { WorkError, WorkSessionSelect, fieldClass, hintClass, panelClass, type WorkSession } from './WorkbenchUI'

export function WorkReportSchedule({ api, scope, visible, options, preferredSource }: {
    api: ApiClient
    scope: string
    visible: boolean
    options: WorkSession[]
    preferredSource: string
}) {
    const { t, locale } = useTranslation()
    const client = useQueryClient()
    const queryKey = ['workReport', scope]
    const report = useQuery({
        queryKey, queryFn: ({ signal }) => api.getWorkReport(signal), enabled: visible,
        refetchInterval: (query) => query.state.data?.schedule ? 10_000 : false
    })
    const [timeOverride, setTimeOverride] = useState<string>()
    const [sourceOverride, setSourceOverride] = useState<string>()
    const [audienceOverride, setAudienceOverride] = useState<Audience>()
    const [consent, setConsent] = useState(false)
    const save = useMutation({
        mutationFn: (input: WorkSchedule | null) => api.setWorkReport(input),
        retry: false,
        onSuccess: async (status) => {
            await client.cancelQueries({ queryKey })
            client.setQueryData<WorkReportStatus>(queryKey, status)
            setTimeOverride(undefined)
            setSourceOverride(undefined)
            setAudienceOverride(undefined)
            setConsent(false)
        }
    })
    const schedule = report.data?.schedule
    const source = sourceOverride ?? schedule?.sourceSessionId ?? preferredSource
    const time = timeOverride ?? schedule?.time ?? '18:00'
    const timeZone = schedule?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    const audience = audienceOverride ?? schedule?.audience ?? 'report'
    const valid = options.some(({ id }) => id === source) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
    const title = t('workbench.report.schedule')
    const changed = !schedule || schedule.time !== time || schedule.sourceSessionId !== source || schedule.audience !== audience
    const status = report.data?.status

    return (
        <section className={panelClass}>
            <details>
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-2xl px-4 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[var(--app-link)] [&::-webkit-details-marker]:hidden">
                    <span className="flex items-center gap-2"><CalendarClock size={16} aria-hidden="true" />{title}</span>
                    <span className={`text-xs font-medium ${schedule ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)]'}`}>
                        {schedule ? `${schedule.time} · ${schedule.timeZone}` : t(report.isPending ? 'workbench.loading' : report.isError ? 'workbench.report.scheduleUnavailable' : 'workbench.report.scheduleOff')}
                    </span>
                </summary>
                <div className="grid gap-3 border-t border-[var(--app-border)] p-4">
                    {report.error ? <WorkError operation="schedule" onRetry={() => void report.refetch()} retrying={report.isFetching} /> : null}
                    {report.data ? (
                        <form className="grid gap-3" onSubmit={(event) => {
                            event.preventDefault()
                            if (valid && changed && (schedule || consent) && !save.isPending) {
                                save.mutate({ sourceSessionId: source, time, timeZone, audience, locale })
                            }
                        }}>
                            <WorkSessionSelect label={t('workbench.draft.source')} options={options} value={source} onChange={setSourceOverride} disabled={save.isPending} />
                            <div className="grid gap-3 sm:grid-cols-2">
                                <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                    {t('workbench.report.scheduleTime')} <span className="text-xs font-normal text-[var(--app-hint)]">{timeZone}</span>
                                    <input type="time" className={fieldClass} value={time} required disabled={save.isPending}
                                        onChange={(event) => setTimeOverride(event.currentTarget.value)} />
                                </label>
                                <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                    {t('workbench.report.version')}
                                    <select className={fieldClass} value={audience} disabled={save.isPending}
                                        onChange={(event) => setAudienceOverride(event.currentTarget.value === 'personal' ? 'personal' : 'report')}>
                                        <option value="personal">{t('workbench.report.personal')}</option>
                                        <option value="report">{t('workbench.report.report')}</option>
                                    </select>
                                </label>
                            </div>
                            {!schedule ? (
                                <label className="flex min-h-10 items-center gap-2 text-sm">
                                    <input type="checkbox" className="size-4 shrink-0 accent-[var(--app-link)]" checked={consent} disabled={save.isPending}
                                        onChange={(event) => setConsent(event.currentTarget.checked)} />
                                    {t('workbench.report.scheduleConsent')}
                                </label>
                            ) : null}
                            {save.error ? <WorkError operation="saveSchedule" error={save.error} /> : null}
                            <div className="flex flex-wrap gap-2">
                                <Button type="submit" className="min-h-10" disabled={!valid || !changed || (!schedule && !consent) || save.isPending}>
                                    {t(schedule ? 'workbench.report.scheduleSave' : 'workbench.report.scheduleEnable')}
                                </Button>
                                {schedule ? (
                                    <Button type="button" variant="outline" className="min-h-10" disabled={save.isPending} onClick={() => save.mutate(null)}>
                                        {t('workbench.report.scheduleDisable')}
                                    </Button>
                                ) : null}
                            </div>
                        </form>
                    ) : null}
                </div>
            </details>
            {status ? (
                <details className="border-t border-[var(--app-border)] px-4 py-3">
                    <summary className="cursor-pointer text-sm font-medium">
                        {t('workbench.report.scheduleLatest')}
                        {report.data?.day ? ` · ${report.data.day}` : ''}
                        <span className="ms-2 text-xs text-[var(--app-hint)]">{t(`workbench.report.scheduled.${status}`)}</span>
                    </summary>
                    {report.data?.text ? (
                        <div className="mt-3 grid gap-3">
                            <p className="max-h-96 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{report.data.text}</p>
                            <WorkReportActions text={report.data.text} title={t('workbench.report.title')} />
                        </div>
                    ) : null}
                </details>
            ) : null}
        </section>
    )
}
