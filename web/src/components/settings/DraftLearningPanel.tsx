import { useEffect, useState } from 'react'
import { learningDay, type PredictionDay, type PredictionUsage } from '@hapi/protocol/schemas'
import { learningProject, usePredictionPreferences } from '@/lib/prompt-prediction'
import { useTranslation } from '@/lib/use-translation'

const dateOf = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10)
const rate = (used: number, shown: number) => shown && used <= shown ? Math.round(100 * used / shown) : null
const percent = (value: number | null) => value == null ? '—' : value + '%'

export function draftWeek(rows: PredictionDay[], now: number) {
    const today = learningDay(now)
    const dates = Array.from({ length: 7 }, (_, i) => dateOf(today - 6 + i))
    const last = dateOf(today - 13)
    const week = rows.filter(row => row.date >= dates[0] && row.date <= dates[6])
    const prior = rows.filter(row => row.date >= last && row.date < dates[0])
    const sum = (field: Exclude<keyof PredictionDay, 'source' | 'date'>, items = week) =>
        items.reduce((total, item) => total + (item[field] ?? 0), 0)
    const adoption = (items: PredictionDay[]) => rate(sum('sent', items) + sum('edited', items), sum('shown', items))
    const current = adoption(week)
    const previous = adoption(prior)
    return {
        shown: sum('shown'), adopted: current, edited: rate(sum('edited'), sum('shown')),
        ignored: week.some(d => d.ignored != null) ? rate(sum('ignored'), sum('shown')) : null,
        change: current != null && previous != null ? current - previous : null,
        trend: dates.map(date => ({ date, value: adoption(week.filter(d => d.date === date)) })),
        comparisons: (['baseline', 'guided', 'memory'] as const).map(key => {
            const shown = sum(`${key}Shown`)
            const used = sum(`${key}Used`)
            return { key, shown, used, value: rate(used, shown) }
        })
    }
}

function DraftHabits({ profiles }: Pick<PredictionUsage, 'profiles'>) {
    const { settings, policy } = usePredictionPreferences()
    const { t } = useTranslation()
    const [names, setNames] = useState<Map<string, string>>()
    const style = policy.rules.find(rule => rule.domain === 'draft' && rule.slot === 'style')?.choice
    useEffect(() => {
        if (!profiles?.length || !settings.learn) return
        let stale = false
        // Resolve the opaque IDs locally. Never submit paths to the reporting endpoint.
        const resolve = async () => {
            const labels = new Map<string, string>()
            for (const key of Object.keys(settings.history).slice(-50)) {
                if (stale) return
                try {
                    const [, path] = JSON.parse(key) as unknown[]
                    if (typeof path !== 'string' || !path) continue
                    const id = await learningProject(key)
                    if (id) labels.set(id, path)
                } catch { /* Unknown project on this device. */ }
            }
            if (!stale) setNames(labels)
        }
        void resolve()
        return () => { stale = true }
    }, [profiles, settings.learn, settings.history])
    if (!settings.learn) return <p className="text-[var(--app-hint)]">{t('prediction.board.paused')}</p>
    const direction = style === 'likely' || style === 'rigorous' || style === 'explore' ? t('prediction.chart.' + style) : undefined
    return <div className="divide-y divide-[var(--app-divider)]">
        <div className="flex justify-between gap-2 py-2">
            <span>{t('prediction.board.personal')}</span>
            <span className="text-[var(--app-hint)]">{direction ?? t('prediction.board.pending')}</span>
        </div>
        {!profiles?.length && <div className="flex justify-between gap-2 py-2">
            <span>{t('prediction.board.project')}</span><span className="text-[var(--app-hint)]">{t('prediction.board.pending')}</span>
        </div>}
        {profiles?.map(({ id, profile }) => <div key={id} className="flex items-start justify-between gap-2 py-2">
            <span className="min-w-0 max-w-[50%] truncate" dir="rtl" title={names?.get(id)}>
                <bdi>{names?.get(id) || t('prediction.board.project') + ' · ' + id.slice(0, 6)}</bdi>
            </span>
            <span className="text-right text-[var(--app-link)]">{[
                profile.habit && t('prediction.' + profile.habit),
                profile.closing && t('prediction.close.' + profile.closing)
            ].filter(Boolean).join(' · ')}</span>
        </div>)}
    </div>
}

export function DraftLearningPanel({ data }: { data: PredictionUsage }) {
    const { t } = useTranslation()
    const week = draftWeek(data.days ?? [], Date.now())
    return <section className="space-y-3 border-b border-[var(--app-divider)] pb-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-1">
            <h3 className="text-sm font-semibold">{t('prediction.board.title')}</h3>
            <span className="text-[var(--app-hint)]">{t('prediction.board.shown', { n: week.shown })}</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
            {(['adopted', 'edited', 'ignored'] as const).map(key =>
                <div key={key} className="rounded-lg bg-[var(--app-bg)] p-2">
                    <span className="text-[var(--app-hint)]">{t('prediction.board.' + key)}</span>
                    <strong className="mt-1 block text-lg leading-tight">{percent(week[key])}</strong>
                </div>)}
        </div>
        {week.shown > 0 && <>
            <div className="flex flex-wrap justify-between gap-1 text-[var(--app-hint)]">
                <span>{t('prediction.board.trend')}</span>
                {week.change != null && <span>{t('prediction.board.change', { n: (week.change > 0 ? '+' : '') + week.change })}</span>}
            </div>
            <div className="grid grid-cols-7 gap-1">
                {week.trend.map(({ date, value }) => <div className="grid justify-items-center gap-1 text-[11px]" key={date}>
                    <span>{percent(value)}</span>
                    <div aria-hidden className="flex h-14 w-3 items-end overflow-hidden rounded bg-[var(--app-divider)]">
                        <div className="w-full rounded bg-teal-500" style={{ height: (value ?? 0) + '%' }} />
                    </div>
                    <time dateTime={date} className="text-[var(--app-hint)]">{date.slice(5).replace('-', '/')}</time>
                </div>)}
            </div>
            <div className="space-y-2 border-t border-[var(--app-divider)] pt-3">
                {week.comparisons.map(({ key, used, shown, value }) =>
                    <div key={key} className="flex items-center gap-2">
                        <span className="w-24">{t('prediction.board.' + key)}</span>
                        <div aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--app-divider)]">
                            <div className={'h-full rounded-full ' + (key === 'baseline' ? 'bg-slate-400' : key === 'guided' ? 'bg-teal-500' : 'bg-indigo-500')}
                                style={{ width: (value ?? 0) + '%' }} />
                        </div>
                        <span className="text-[var(--app-hint)]">{used}/{shown}</span>
                        <strong className="w-10 text-right">{percent(value)}</strong>
                    </div>)}
            </div>
        </>}
        <DraftHabits profiles={data.profiles} />
    </section>
}
