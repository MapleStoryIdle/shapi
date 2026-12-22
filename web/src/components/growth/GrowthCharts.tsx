import { RatioRing } from '@/components/ui/MetricCharts'
import { useId } from 'react'
import type { MemoryFigures, MemoryNight, MemoryQuality } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'

export function metrics({ outcomes }: MemoryFigures) {
    const hits = outcomes.hit ?? 0
    const misses = outcomes.miss ?? 0
    const total = hits + misses
    const errors = (outcomes.timeout ?? 0) + (outcomes.context ?? 0) + (outcomes.interrupted ?? 0) + (outcomes.failure ?? 0)
    return { hits, misses, total, errors, rate: total ? Math.round(100 * hits / total) : null }
}

export function RecallChart({ summary, week, focus, select }: {
    summary: ReturnType<typeof metrics>
    week: MemoryQuality['daily']
    focus?: string
    select: (date: string) => void
}) {
    const { t } = useTranslation()
    const gradient = useId()
    const { rate, hits, misses, errors } = summary
    const days = week.map(day => ({ date: day.date, ...metrics(day) }))
    const x = (i: number) => 100 * (i + 0.5) / days.length
    return <div className="flex flex-col items-center gap-4 py-4 min-[700px]:flex-row min-[700px]:gap-7">
        <div className="flex w-full items-center justify-center gap-6 min-[700px]:w-auto" aria-live="polite">
            <RatioRing percent={rate} label={t('growth.quality.rate')} />
            <dl className="grid gap-2 text-sm">
                {([['hit', hits, 'bg-teal-600 dark:bg-teal-400'], ['miss', misses, 'bg-slate-400'], ['errors', errors, 'bg-amber-500']] as const)
                    .map(([key, value, color]) => <div key={key} className="flex items-center justify-between gap-4">
                        <dt className="flex items-center gap-2"><span className={'size-2 rounded-full ' + color} />{t('growth.quality.' + key)}</dt>
                        <dd className="font-semibold">{value.toLocaleString()}</dd>
                    </div>)}
            </dl>
        </div>
        {!!days.length && <div className="relative flex w-full min-w-0 min-[700px]:flex-1" role="group" aria-label={t('growth.quality.trend')}>
            <svg aria-hidden className="pointer-events-none absolute top-7 h-20 w-full text-teal-600 dark:text-teal-400">
                <defs><linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100">
                    <stop stopColor="currentColor" stopOpacity=".18" />
                    <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
                </linearGradient></defs>
                {[0, 50, 100].map(y => <line key={y} x2="100%" y1={y + '%'} y2={y + '%'} stroke="var(--app-divider)" strokeDasharray="3 3" />)}
                {/* A day without a search is a gap, not a zero. */}
                <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                    {days.map((day, i) => {
                        const previous = days[i - 1]
                        if (previous?.rate == null || day.rate === null) return null
                        const line = 'M' + x(i - 1) + ',' + (100 - previous.rate) + ' L' + x(i) + ',' + (100 - day.rate)
                        return <g key={day.date}>
                            <path d={line + ' V100 H' + x(i - 1) + ' Z'} fill={'url(#' + gradient + ')'} />
                            <path d={line} stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                        </g>
                    })}
                </svg>
            </svg>
            {days.map((day, index) => {
                const label = day.rate === null ? '—' : day.rate + '%'
                const selected = day.date === focus
                return <button type="button" key={day.date} aria-pressed={selected}
                    aria-label={t('growth.quality.select', { date: day.date, rate: label, total: day.total, errors: day.errors })}
                    onClick={() => select(selected ? '' : day.date)}
                    className="group relative min-w-0 flex-1 rounded-lg pt-7 text-[11px] hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-teal-500/10 sm:text-xs">
                    <span className="relative block h-20">
                        <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2" style={{ top: 100 - (day.rate ?? 0) + '%' }}>
                            <span className="absolute bottom-2 left-1/2 -translate-x-1/2 font-medium">{label}</span>
                            <span className={'block size-2.5 rounded-full border-2 border-[var(--app-bg)] ' +
                                (day.rate === null ? 'invisible' : 'bg-teal-600 group-aria-pressed:ring-2 group-aria-pressed:ring-teal-500/40 dark:bg-teal-400')} />
                        </span>
                    </span>
                    <span className={'mt-2 block py-1 ' + (day.errors ? 'text-amber-700 dark:text-amber-400' : 'text-[var(--app-hint)]')}>
                        {index === days.length - 1 ? t('growth.quality.today') : day.date.slice(5).replace('-', '/')}
                    </span>
                </button>
            })}
        </div>}
    </div>
}

export function FeedbackChart({ stats, date }: { stats: NonNullable<MemoryNight['evolution']>['stats']; date: string }) {
    const { t } = useTranslation()
    const rows = stats.filter(row => row.domain !== 'habit' && row.positive + row.negative > 0)
    if (!rows.length) return null
    const peak = Math.max(...rows.map(row => row.positive + row.negative))
    return <div className="grid gap-3 py-4 text-sm tabular-nums">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{t('growth.evolution')} · <time dateTime={date}>{date.slice(5).replace('-', '/')}</time></h3>
            <span className="flex items-center gap-1.5 text-xs">
                <span className="size-2 rounded-full bg-teal-500" />{t('growth.positive')}
                <span className="ml-2 size-2 rounded-full bg-amber-500" />{t('growth.negative')}
            </span>
        </div>
        <div className="grid grid-cols-[minmax(0,auto)_1fr_auto] items-center gap-x-3 gap-y-3">
            {rows.map(row => <div key={row.domain} className="contents">
                <span>{t('growth.area.' + row.domain)}</span>
                <span className="flex h-2 overflow-hidden rounded-full bg-[var(--app-subtle-bg)]" aria-hidden>
                    <span className="bg-teal-500" style={{ width: 100 * row.positive / peak + '%' }} />
                    <span className="bg-amber-500" style={{ width: 100 * row.negative / peak + '%' }} />
                </span>
                <span className="text-right">
                    <span className="sr-only">{t('growth.signals', { good: row.positive, bad: row.negative })}</span>
                    <span aria-hidden className="text-teal-700 dark:text-teal-300">+{row.positive}</span>
                    <span aria-hidden className="ml-2 text-amber-700 dark:text-amber-400">−{row.negative}</span>
                </span>
            </div>)}
        </div>
    </div>
}
