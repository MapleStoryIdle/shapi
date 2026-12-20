import { Link } from '@tanstack/react-router'
import { Activity, BookOpen, CheckCircle2, ChevronRight, Clock3, MessagesSquare, Plus } from 'lucide-react'
import { recentMemories, type GrowthView, type MemoryLibraryCounts } from '@hapi/protocol/schemas'
import { panelClass, hintClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { ScopeBadge } from './MemoryScope'

const link = 'inline-flex min-h-11 items-center gap-1 text-sm font-medium text-[var(--app-link)]'

export function GrowthOverview({ data, counts, browse, report }: {
    data: GrowthView
    counts: MemoryLibraryCounts
    browse: (state: keyof MemoryLibraryCounts, add?: boolean) => void
    report: () => void
}) {
    const { t, locale } = useTranslation()
    const empty = !counts.active && !counts.pending && !counts.ignored
    const needsReview = data.enabled && !counts.active && counts.pending > 0
    const recent = recentMemories(data.items, Date.now())
    const quality = data.searchEnabled ? data.quality : undefined
    const days = quality?.daily.slice(-7) ?? []
    const max = Math.max(1, ...days.map(day => day.delivered))

    return <>
        {data.mcpEligible && <Link to="/growth/memory-runtime" className={panelClass + ' flex min-h-14 items-center gap-2 px-4 text-[15px] font-semibold'}>
            <Activity size={17} aria-hidden className="text-[var(--app-link)]" />{t('growth.runtime')}
            <ChevronRight size={16} aria-hidden className="ml-auto text-[var(--app-hint)]" />
        </Link>}
        <section className={panelClass + ' px-4 pb-4'}>
            <div className="flex min-h-14 items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                    <BookOpen size={17} aria-hidden className="text-[var(--app-link)]" />
                    {t('growth.myMemories')}
                </h2>
                {!empty && data.enabled && <button type="button" className={link} onClick={() => browse('active', true)}>
                    <Plus size={16} aria-hidden />{t('growth.add')}
                </button>}
            </div>
            {empty ? <div className="grid justify-items-center gap-3 rounded-xl bg-[var(--app-subtle-bg)] px-3 py-5 text-center">
                <p className="text-sm font-medium">{t('growth.firstMemory')}</p>
                <p className={hintClass}>{t('growth.example')}</p>
                {data.enabled ? <button type="button" className={link + ' rounded-xl bg-[var(--app-bg)] px-4'}
                    onClick={() => browse('active', true)}>
                    <Plus size={16} aria-hidden />{t('growth.add')}
                </button> : <p className={hintClass}>{t('growth.learningOff')}</p>}
            </div> : <>
                <div className="grid grid-cols-2 gap-2.5">
                    {([
                        ['active', counts.active, CheckCircle2, 'bg-teal-500/10 text-teal-700 dark:text-teal-300'],
                        ['pending', counts.pending, Clock3, 'bg-amber-500/10 text-amber-700 dark:text-amber-300']
                    ] as const).map(([state, count, Icon, color]) => (
                        <button key={state} type="button" className={`rounded-xl p-3 text-left active:opacity-70 ${color}`}
                            onClick={() => browse(state)}>
                            <span className="flex items-center gap-1.5 text-[13px] font-medium">
                                <Icon size={15} aria-hidden />{t('growth.' + state)}<ChevronRight size={15} className="ml-auto" aria-hidden />
                            </span>
                            <strong className="mt-1 block text-2xl font-semibold tabular-nums">{count.toLocaleString()}</strong>
                        </button>
                    ))}
                </div>
                <div className="mt-2 flex min-h-12 items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{t('growth.recent')}</h3>
                    <button type="button" className={link} onClick={() => browse(needsReview ? 'pending' : 'active')}>
                        {needsReview ? (locale === 'zh-CN' ? '去审核' : 'Review pending') : t('growth.viewAll')}<ChevronRight size={15} aria-hidden />
                    </button>
                </div>
                {recent.length ? <ul className="divide-y divide-[var(--app-divider)]">
                    {recent.map(item => <li key={item.id} className="grid min-w-0 gap-1 py-2.5 first:pt-1 last:pb-0">
                        <p dir="auto" className="line-clamp-2 text-sm leading-6 [overflow-wrap:anywhere]">{item.text}</p>
                        <div className="flex items-center gap-2 text-xs text-[var(--app-hint)]">
                            {item.candidate && <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">{t('growth.candidate')}</span>}
                            <ScopeBadge item={item} />
                            {item.scope !== 'global' && <span dir="auto" className="truncate">{item.binding ?? item.project.path}</span>}
                        </div>
                    </li>)}
                </ul> : <p className={hintClass + ' py-3 text-center'}>{needsReview
                    ? (locale === 'zh-CN' ? '还没有生效的记忆，审核通过后才能检索。' : 'No active memories. Approve a note to make it searchable.')
                    : t('growth.noRecent')}</p>}
            </>}
        </section>
        <section className={panelClass + ' px-4 pb-4'}>
            <div className="flex min-h-14 flex-wrap items-center justify-between gap-1">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold">
                    <MessagesSquare size={17} aria-hidden className="text-[var(--app-link)]" />{t('growth.weekly')}
                </h2>
                <button type="button" className={link} onClick={report}>{t('growth.fullReport')}<ChevronRight size={15} aria-hidden /></button>
            </div>
            {quality ? <>
                <div className="flex flex-wrap items-baseline gap-2">
                    <strong className="text-2xl font-semibold tabular-nums">{quality.delivered.toLocaleString()}</strong>
                    <span className={hintClass}>{t('growth.withMemory')}</span>
                </div>
                {!!days.length && quality.delivered > 0 && <ul className="mt-3 flex gap-1 tabular-nums">
                    {days.map(day => <li key={day.date} className="flex min-w-0 flex-1 flex-col items-center gap-1 text-[11px]">
                        <span className="font-medium">{day.delivered}</span>
                        <div aria-hidden className="flex h-14 w-full max-w-10 items-end rounded-md bg-[var(--app-subtle-bg)]">
                            <span className="w-full rounded-md bg-teal-500" style={{ height: day.delivered ? Math.max(5, day.delivered / max * 100) + '%' : 0 }} />
                        </div>
                        <time dateTime={day.date} className="text-[var(--app-hint)]">{day.date.slice(5).replace('-', '/')}</time>
                    </li>)}
                </ul>}
            </> : <p className={hintClass}>{t(data.searchEnabled ? 'growth.quality.empty' : 'growth.quality.paused')}</p>}
        </section>
    </>
}
