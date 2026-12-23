import { useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { WorkDay } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { shiftWorkDay, workDayRange } from '@/lib/workbench'
import { useTranslation } from '@/lib/use-translation'
import { useWorkDay } from '@/hooks/queries/useWorkbench'
import { WorkError, fieldClass, hintClass, panelClass, type WorkSession } from './WorkbenchUI'
import { WorkReport } from './WorkReport'
import { WorkSpeed } from './WorkSpeed'

type QueryScope = { api: ApiClient; scope: string; visible: boolean; titles: ReadonlyMap<string, string> }

function WorkbenchDayOverview({ report }: { report: WorkDay }) {
    const { t, locale } = useTranslation()
    const [selected, setSelected] = useState<number | null>(null)
    const [hovered, setHovered] = useState<number | null>(null)
    const buttons = useRef<Array<HTMLButtonElement | null>>([])
    const counts = useMemo(() => {
        const hours = Array<number>(24).fill(0)
        for (const sample of report.samples) {
            const hour = new Date(sample.at).getHours()
            if (Number.isFinite(hour)) hours[hour] += 1
        }
        return hours
    }, [report.samples])
    const peak = Math.max(...counts)
    const number = useMemo(() => new Intl.NumberFormat(locale), [locale])
    const label = (hour: number) => t('workbench.day.hourSamples', {
        hour: `${String(hour).padStart(2, '0')}:00`,
        n: number.format(counts[hour])
    })
    const totals = report.sessions.reduce((acc, session) => ({
        requests: acc.requests + session.requests,
        completed: acc.completed + session.completed,
        failed: acc.failed + session.failed
    }), { requests: 0, completed: 0, failed: 0 })
    const hour = hovered ?? selected

    return (
        <section aria-label={t('workbench.day.overview')} className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] p-3 sm:p-4">
            <dl className="grid grid-cols-4 gap-2">
                {([
                    ['sessionCount', report.sessions.length],
                    ['requestCount', totals.requests],
                    ['completedCount', totals.completed],
                    ['failedCount', totals.failed]
                ] as const).map(([name, count]) => (
                    <div className="flex flex-col gap-0.5" key={name}>
                        <dt className="text-xs text-[var(--app-hint)]">{t(`workbench.day.${name}`)}</dt>
                        <dd className={`text-xl font-semibold tabular-nums ${name === 'failedCount' && count ? 'text-rose-700 dark:text-rose-300' : ''}`}>{number.format(count)}</dd>
                    </div>
                ))}
            </dl>
            {peak ? (
                <div className="mt-3 border-t border-[var(--app-border)] pt-2.5">
                    <div className="flex flex-wrap justify-between gap-1 text-xs text-[var(--app-hint)]">
                        <span>{t('workbench.day.timeline')}</span>
                        {hour !== null ? <span className="tabular-nums">{label(hour)}</span> : null}
                    </div>
                    <div className="mt-1.5 grid grid-cols-[repeat(24,minmax(0,1fr))] gap-0.5 sm:gap-1" role="group" aria-label={t('workbench.day.timeline')}>
                        {counts.map((count, index) => (
                            <button key={index} type="button" aria-label={label(index)} aria-pressed={selected === index}
                                ref={(element) => { buttons.current[index] = element }}
                                tabIndex={index === (selected ?? 0) ? 0 : -1}
                                onPointerEnter={() => setHovered(index)} onPointerLeave={() => setHovered(null)}
                                onClick={() => setSelected(index)}
                                onKeyDown={(event) => {
                                    const next = event.key === 'ArrowLeft' ? (index + 23) % 24
                                        : event.key === 'ArrowRight' ? (index + 1) % 24
                                        : event.key === 'Home' ? 0 : event.key === 'End' ? 23 : null
                                    if (next === null) return
                                    event.preventDefault()
                                    setSelected(next)
                                    buttons.current[next]?.focus()
                                }}
                                className="group flex h-10 min-w-0 items-end rounded focus-visible:outline-2 focus-visible:outline-[var(--app-link)]">
                                <span className={`block min-h-[2px] w-full rounded-sm ${count ? 'bg-[var(--app-link)] opacity-60' : 'bg-[var(--app-border)]'} ${hour === index ? 'opacity-100 ring-1 ring-[var(--app-link)]' : ''}`}
                                    style={{ height: `${count / peak * 100}%` }} aria-hidden="true" />
                            </button>
                        ))}
                    </div>
                    <div className="mt-1 flex justify-between text-[10px] text-[var(--app-hint)]" aria-hidden="true"><span>00:00</span><span>12:00</span><span>23:00</span></div>
                </div>
            ) : null}
            {report.truncated ? <p className="mt-2 text-xs text-[var(--app-badge-warning-text)]">{t('workbench.day.truncated')}</p> : null}
        </section>
    )
}

const dayButtonClass = 'grid size-11 shrink-0 place-items-center rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[var(--app-link)]'

function WorkbenchDateControl({ day, today, onChange, onRefresh, refreshing }: {
    day: string
    today: string
    onChange: (date: string) => void
    onRefresh?: () => void
    refreshing: boolean
}) {
    const { t } = useTranslation()
    return (
        <div className="flex min-w-0 items-center gap-2">
            <button type="button" className={dayButtonClass} aria-label={t('workbench.day.previous')} onClick={() => onChange(shiftWorkDay(day, -1))} disabled={day <= '1970-01-02'}>
                <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <input type="date" className={`${fieldClass} max-w-46`} min="1970-01-02" max={today} value={day}
                aria-label={t('workbench.day.date')} onChange={(event) => {
                    const value = event.currentTarget.value
                    if (workDayRange(value) && value >= '1970-01-02' && value <= today) onChange(value)
                }} />
            <button type="button" className={dayButtonClass} aria-label={t('workbench.day.next')} onClick={() => onChange(shiftWorkDay(day, 1))} disabled={day >= today}>
                <ChevronRight size={17} aria-hidden="true" />
            </button>
            {day !== today ? <button type="button" className={`${dayButtonClass} w-auto px-2.5 text-xs font-medium`} onClick={() => onChange(today)}>{t('workbench.day.today')}</button> : null}
            {onRefresh ? (
                <button type="button" className={`${dayButtonClass} ml-auto`} aria-label={t('workbench.day.refresh')} title={t('workbench.day.refresh')}
                    onClick={onRefresh} disabled={refreshing}>
                    <RefreshCw size={16} className={refreshing ? 'motion-safe:animate-spin' : undefined} aria-hidden="true" />
                </button>
            ) : null}
        </div>
    )
}

export function WorkbenchDaily({ api, scope, visible, titles, range, day, today, onDateChange, options }: QueryScope & {
    range: { from: number; to: number }
    day: string
    today: string
    onDateChange: (date: string) => void
    options: WorkSession[]
}) {
    const { t } = useTranslation()
    const query = useWorkDay(api, scope, range.from, range.to, visible)
    const report = query.data

    return (
        <>
            <WorkbenchDateControl day={day} today={today} onChange={onDateChange} onRefresh={query.isError ? undefined : () => void query.refetch()} refreshing={query.isFetching} />
            {query.error ? <WorkError operation="day" onRetry={() => void query.refetch()} retrying={query.isFetching} /> : null}
            {report ? (
                <WorkReport api={api} report={report} day={day} options={options} titles={titles} />
            ) : !query.error ? <p role="status" className={`p-4 ${hintClass}`}>{t('workbench.loading')}</p> : null}
            {report ? (
                <details className={panelClass}>
                    <summary className="min-h-11 cursor-pointer rounded-2xl px-4 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[var(--app-link)]">
                        {t('workbench.report.details')}
                    </summary>
                    <div className="grid gap-3 border-t border-[var(--app-border)] p-3">
                        <WorkbenchDayOverview key={day} report={report} />
                        <WorkSpeed samples={report.samples} />
                    </div>
                </details>
            ) : null}
        </>
    )
}
