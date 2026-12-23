import { DraftLearningPanel } from './DraftLearningPanel'
import { costSuffix, formatEstimate } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { Distribution, CountBars } from '@/components/ui/MetricCharts'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ChevronRight, CircleHelp, RefreshCw, Trash2 } from 'lucide-react'
import { PredictionModeSchema, PredictionStyleSchema, PromptOptimizeModeSchema, type LearningUsage, type PredictionDay } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { forgetPredictionSignals, learnedPreferences, usePredictionPreferences } from '@/lib/prompt-prediction'
import { closingHabit } from '@/lib/closing-prediction'
import { getWorkbenchScope } from '@/lib/workbench'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { PromptLibrary } from '@/components/AssistantChat/PromptLibrary'

function projectName(key: string): string {
    try {
        const value: unknown = JSON.parse(key)
        if (Array.isArray(value) && typeof value[1] === 'string') return value[1]
    } catch { /* Ignore malformed local keys. */ }
    return ''
}

const row = 'flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--app-subtle-bg)]'
const select = 'min-h-10 max-w-[60%] bg-transparent text-right text-sm text-[var(--app-link)]'
const toggle = 'h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-[var(--app-hint)]/40 p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-[var(--app-link)] checked:before:translate-x-4'

const ruleDot = <span aria-hidden className="size-2.5 rounded-full bg-emerald-500" />
const unreported = <CircleHelp aria-hidden className="size-3.5 text-amber-600 dark:text-amber-400" />

function NightlyChart({ days }: { days: LearningUsage[] }) {
    const { t } = useTranslation()
    const [selectedDate, selectDate] = useState<string>()
    const selected = days.find(day => day.date === selectedDate) ?? days[0]
    const peak = Math.max(1, ...days.map(day => day.usage?.total ?? 0))
    // The Hub buckets learning by Beijing calendar day, regardless of device timezone.
    const today = Date.now() + 8 * 3_600_000
    const week = Array.from({ length: 7 }, (_, i) => new Date(today - (6 - i) * 86_400_000).toISOString().slice(0, 10))
    const label = (date: string) => date.slice(5).replace('-', '/')
    const amount = (day: LearningUsage) => day.model
        ? day.usage ? formatCompactTokenCount(day.usage.total) + ' tokens' : t('prediction.unknownTokens')
        : t(day.samples ? 'prediction.rulesOnly' : 'prediction.noSamples') + ' · 0 tokens'

    return <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 max-[360px]:gap-x-2">
            <span className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-2.5 rounded-sm bg-[var(--app-link)]" />{t('prediction.modelCall')}</span>
            <span className="flex items-center gap-1.5">{ruleDot}{t('prediction.rulesOnly')}</span>
            <span className="flex items-center gap-1">{unreported}{t('prediction.unreported')}</span>
        </div>
        <div role="group" aria-label={t('prediction.nightlyUsage')} className="grid grid-cols-7">
            {week.map(date => {
                const day = days.find(item => item.date === date)
                const tokens = day?.model ? day.usage?.total : undefined
                return <button key={date} type="button" disabled={!day}
                    aria-pressed={date === selected.date}
                    aria-label={[label(date), day?.model && t('prediction.modelCall'), day ? amount(day) : t('prediction.nightlyEmpty')].filter(Boolean).join(' · ')}
                    onClick={() => selectDate(date)}
                    className="min-w-0 rounded-lg py-1 text-[11px] leading-4 enabled:cursor-pointer enabled:hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-[var(--app-link)]/10 aria-pressed:font-semibold aria-pressed:text-[var(--app-link)]">
                    <span aria-hidden className="flex h-14 flex-col items-center justify-end border-b border-[var(--app-divider)]">
                        {tokens !== undefined ? <>
                            <span className="text-[10px] text-[var(--app-link)]">{formatCompactTokenCount(tokens)}</span>
                            <span className="w-2/5 max-w-5 rounded-t bg-[var(--app-link)]"
                                style={{ height: Math.max(2, 40 * tokens / peak) }} />
                        </> : <span className="mb-1 flex h-4 items-center">
                            {day?.model ? unreported : day?.samples ? ruleDot : '–'}
                        </span>}
                    </span>
                    <time className="mt-1 block" dateTime={date}>
                        <span className="max-[375px]:hidden">{date.slice(5, 7)}/</span>{date.slice(8)}
                    </time>
                </button>
            })}
        </div>
        <div aria-live="polite" className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="font-medium text-[var(--app-text)]">{label(selected.date)} · {amount(selected)}</span>
            {selected.usage?.input !== undefined && selected.usage.output !== undefined &&
                <span>{t('prediction.breakdown', {
                    input: formatCompactTokenCount(selected.usage.input), output: formatCompactTokenCount(selected.usage.output)
                })}</span>}
        </div>
    </div>
}

function NightlyUsage({ days }: { days: LearningUsage[] }) {
    const { t } = useTranslation()
    const header = 'flex min-h-11 flex-wrap items-center justify-between gap-x-2 text-sm font-medium max-[360px]:text-xs'
    if (!days.length) return <div className={header + ' border-t border-[var(--app-divider)]'}>
        {t('prediction.nightlyUsage')}<span className="text-[var(--app-hint)]">{t('prediction.nightlyEmpty')}</span>
    </div>
    const calls = days.filter(day => day.model)
    const missing = calls.filter(day => !day.usage).length
    const total = calls.reduce((sum, day) => sum + (day.usage?.total ?? 0), 0)
    const samples = days.reduce((sum, day) => sum + day.samples, 0)
    const detailed = calls.filter(day => day.usage?.input !== undefined && day.usage.output !== undefined)
    const sum = (key: 'input' | 'output') => formatCompactTokenCount(detailed.reduce((n, day) => n + (day.usage?.[key] ?? 0), 0))
    const value = missing && missing === calls.length ? t('prediction.unknownTokens')
        : (missing ? '≥ ' : '') + formatCompactTokenCount(total) + ' tokens'
    return <details className="group/usage border-t border-[var(--app-divider)]">
        <summary className={header + ' cursor-pointer list-none [&::-webkit-details-marker]:hidden'}>
            {t('prediction.nightlyUsage')}
            <span className="ml-auto flex items-center gap-1"><span>{value}</span>
                <ChevronRight className="size-4 text-[var(--app-hint)] group-open/usage:rotate-90" aria-hidden />
            </span>
        </summary>
        <div className="space-y-2 text-xs text-[var(--app-hint)]">
            <div className="flex flex-wrap justify-between gap-x-2">
                <span>{t('prediction.nightlyCounts', { samples, calls: calls.length })}</span>
                {missing > 0 && <span>{t('prediction.nightlyMissing', { count: missing })}</span>}
            </div>
            {detailed.length > 0 && detailed.length === calls.length &&
                <p>{t('prediction.breakdown', { input: sum('input'), output: sum('output') })} tokens</p>}
            <NightlyChart days={days} />
        </div>
    </details>
}

function DraftHistory({ days }: { days: PredictionDay[] }) {
    const { t } = useTranslation()
    const [picked, pick] = useState('')
    const dates = [...new Set(days.map(row => row.date))].sort().reverse()
    if (!dates.length) return null
    const date = dates.includes(picked) ? picked : dates[0]
    const rows = days.filter(day => day.date === date)
    const sum = (key: Exclude<keyof PredictionDay, 'date' | 'source'>) => rows.reduce((n, row) => n + (row[key] ?? 0), 0)
    return <details className="border-t border-[var(--app-divider)] text-xs">
        <summary className="cursor-pointer py-2">{t('prediction.historyTitle')}</summary>
        <div className="flex flex-wrap items-center justify-between gap-x-2 font-medium">
            <select className="min-h-10 max-w-full bg-transparent text-[var(--app-link)]"
                aria-label={t('prediction.historyTitle')} value={date} onChange={event => pick(event.target.value)}>
                {dates.map(key => <option key={key} value={key}>{key}</option>)}
            </select>
            <span>{sum('calls') && !sum('reported') ? t('prediction.unknownTokens')
                : formatCompactTokenCount(sum('tokens')) + ' tokens'}
                {sum('priced') > 0 && sum('priced') === sum('reported') && costSuffix(sum('nanoUsd'))}
            </span>
        </div>
        <CountBars className="py-2" rows={[
            [t('prediction.chart.shown'), sum('shown'), 'bg-sky-500'],
            [t('prediction.chart.sent'), sum('sent'), 'bg-teal-500'],
            [t('prediction.chart.edited'), sum('edited'), 'bg-indigo-400']
        ]} />
        <p className="text-[var(--app-hint)]">{t('prediction.dailySources', {
            local: rows.find(row => row.source === 'local')?.viewed ?? 0,
            prefetch: rows.find(row => row.source === 'prefetch')?.calls ?? 0,
            demand: rows.find(row => row.source === 'demand')?.calls ?? 0, cache: sum('cache')
        })}</p>
        {sum('reported') < sum('calls') && <p>{t('prediction.missingUsage', { count: sum('calls') - sum('reported') })}</p>}
    </details>
}

export function PredictionUsage({ scope, learning, nightly }: { scope: string; learning: boolean; nightly: boolean }) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const { data, isError, isFetching, refetch } = useQuery({
        queryKey: ['predictionUsage', scope],
        queryFn: ({ signal }) => api.getPredictionUsage(signal),
        staleTime: 0, retry: false
    })
    if (isError) return <button type="button" className={row} onClick={() => void refetch()}>
        {t('prediction.usageUnavailable')}<span className="text-[var(--app-link)]">{t('promptLibrary.retry')}</span>
    </button>
    if (!data) return <div className={row}>{t('loading')}</div>
    const missing = data.attempts - data.reported
    return (
        <section className="mx-4 my-2 space-y-2 rounded-xl bg-[var(--app-subtle-bg)] p-3 tabular-nums">
            <DraftLearningPanel data={data} />
            <div className="flex items-center justify-between gap-2 font-medium max-[360px]:gap-1 max-[360px]:text-xs">
                <h3>{t('prediction.attempts', { count: data.attempts })}</h3>
                <span className="ml-auto">{data.reported || !data.attempts ? formatCompactTokenCount(data.tokens) + ' tokens' : t('prediction.unknownTokens')}</span>
                <button type="button" className="-my-2 -mr-2 grid size-10 shrink-0 place-items-center text-[var(--app-hint)]"
                    aria-label={t('prediction.refreshUsage')} disabled={isFetching} onClick={() => void refetch()}>
                    <RefreshCw className={isFetching ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
                </button>
            </div>
            <div className="space-y-1 text-xs leading-relaxed text-[var(--app-hint)]">
                <Distribution label={t('prediction.chart.result')} rows={[
                    [t('prediction.chart.success'), data.success, 'bg-teal-500'],
                    [t('prediction.chart.empty'), data.empty, 'bg-slate-400'],
                    [t('prediction.chart.failed'), data.failed, 'bg-rose-500'],
                    [t('prediction.chart.cancelled'), data.cancelled, 'bg-amber-500']
                ]} />
                <div className="flex flex-wrap justify-between gap-x-2 pt-1">
                    <span>{t('prediction.sources', { prefetch: data.prefetch, foreground: data.attempts - data.prefetch })}</span>
                    {!!data.priced && data.nanoUsd != null && <span className="whitespace-nowrap">
                        {data.priced < data.reported && t('growth.cost.priced', { n: data.priced, count: data.reported }) + ' · '}
                        {formatEstimate(data.nanoUsd)}
                    </span>}
                </div>
                {data.detailed > 0 && data.detailed === data.reported &&
                    <p>{t('prediction.breakdown', { input: formatCompactTokenCount(data.input), output: formatCompactTokenCount(data.output) })} tokens</p>}
                {missing > 0 && <p>{t('prediction.missingUsage', { count: missing })}</p>}
                {data.lastFailure && <p className="text-[var(--app-danger)]">
                    {t('prediction.lastFailure', { time: new Date(data.lastFailure.at).toLocaleString() })}
                    {' · '}{t('prediction.failure.' + data.lastFailure.reason)}
                </p>}
            </div>
            {data.days && <DraftHistory days={data.days} />}
            {data.nightly || nightly ? <NightlyUsage days={data.nightly ?? []} />
                : learning ? <p className="border-t border-[var(--app-divider)] pt-2 text-xs text-[var(--app-hint)]">
                    {t('prediction.rulesOnly')} · 0 tokens
                </p> : null}
        </section>
    )
}

export function PredictionSettingsRows({ visible, initialPanel }: { initialPanel?: 'library' | 'prediction'; visible: { prediction: boolean; library: boolean; optimize: boolean } }) {
    const { t } = useTranslation()
    const { api, token, baseUrl } = useAppContext()
    const { settings, update, key, memory } = usePredictionPreferences()
    const [open, setOpen] = useState<'prediction' | 'library' | null>(initialPanel ?? null)
    const preferenceKey = 'shapi:prompt-mode:' + getWorkbenchScope(baseUrl, token)
    const [optimizer, setOptimizer] = useState(() => {
        try { return PromptOptimizeModeSchema.safeParse(localStorage.getItem(preferenceKey)).data ?? 'smart' }
        catch { return 'smart' }
    })
    const history = Object.entries(settings.history)
    const control = (name: 'enabled' | 'projects' | 'prefetch' | 'useMemories' | 'learn') => (
        <label className={row}>{t('prediction.' + name)}
            <input type="checkbox" role="switch" className={toggle} checked={!!settings[name]} disabled={!key}
                onChange={event => update({ [name]: event.target.checked })} />
        </label>
    )
    return <>
        <button hidden={!visible.prediction} type="button" className={row} onClick={() => setOpen('prediction')}>
            {t('prediction.title')}
            <span className="flex items-center gap-1 text-sm text-[var(--app-hint)]">
                {t('prediction.' + (settings.enabled ? settings.mode : 'off'))}<ChevronRight size={16} />
            </span>
        </button>
        <label hidden={!visible.optimize} className={row}>{t('textApi.optimize')}
            <select className={select} value={optimizer} onChange={event => {
                const value = PromptOptimizeModeSchema.parse(event.target.value)
                setOptimizer(value)
                try { localStorage.setItem(preferenceKey, value) } catch { /* Storage may be disabled. */ }
            }}>
                {PromptOptimizeModeSchema.options.map(mode => <option key={mode} value={mode}>{t('promptAssist.mode.' + mode)}</option>)}
            </select>
        </label>
        <button hidden={!visible.library} type="button" className={row} onClick={() => setOpen('library')}>
            {t('promptLibrary.title')}<ChevronRight size={16} className="text-[var(--app-hint)]" />
        </button>
        {open === 'library' && <PromptLibrary api={api} initial="list" onClose={() => setOpen(null)} />}
        {open === 'prediction' && <BottomDrawer open desktopDialog desktopClassName="max-w-md" title={t('prediction.title')}
            onOpenChange={value => { if (!value) setOpen(null) }}>
            <div className="pb-4 text-sm">
                {control('enabled')}
                <p className="px-4 pb-3 text-xs leading-relaxed text-[var(--app-hint)]">
                    {t(key ? 'prediction.consent' : 'prediction.signIn')}
                </p>
                {settings.enabled && <>
                    {control('learn')}
                    <p className="px-4 pb-3 text-xs leading-relaxed text-[var(--app-hint)]">{t('prediction.learnPrivacy')}</p>
                    {control('useMemories')}
                    <p className="px-4 pb-3 text-xs leading-relaxed text-[var(--app-hint)]">{t('prediction.memoryPrivacy')}</p>
                </>}
                {key && <PredictionUsage scope={key} learning={settings.enabled && settings.learn}
                    nightly={!!(settings.enabled && settings.learn && settings.nightly)} />}
                {settings.enabled && <>
                    <label className={row}>{t('prediction.mode')}
                        <select className={select} value={settings.mode}
                            onChange={event => update({ mode: PredictionModeSchema.parse(event.target.value) })}>
                            {PredictionModeSchema.options.map(mode => <option key={mode} value={mode}>{t('prediction.' + mode)}</option>)}
                        </select>
                    </label>
                    <label className={row}>{t('prediction.style')}
                        <select className={select} value={settings.style}
                            onChange={event => update({ style: PredictionStyleSchema.parse(event.target.value) })}>
                            {PredictionStyleSchema.options.map(style => <option key={style} value={style}>{t('prediction.' + style)}</option>)}
                        </select>
                    </label>
                    {control('prefetch')}
                    <p className="px-4 pb-2 text-xs text-[var(--app-hint)]">{t('prediction.prefetchPrivacy')}</p>
                    {control('projects')}
                    <p className="px-4 pb-2 text-xs text-[var(--app-hint)]">{t('prediction.hintPrivacy')}</p>
                </>}
                {history.length > 0 && <div className="mt-2 border-t border-[var(--app-divider)] px-4 pt-3">
                    <h3 className="font-medium">{t('prediction.history')}</h3>
                    {history.map(([project, stats]) => {
                        const name = projectName(project) || t('prediction.general')
                        const { intents: _intents, closing, ...numbers } = stats
                        const finishing = closingHabit(closing)
                        const count = stats.likely + stats.rigorous + stats.explore
                        const { habit } = learnedPreferences({ ...settings, learn: true, history: { [project]: stats } }, project)
                        return <div key={project} className="flex items-center gap-2 py-2">
                            <div className="min-w-0 flex-1">
                                <p className="truncate" title={name}>{name}{finishing ? ' · ' + t('prediction.close.' + finishing)
                                    : habit ? ' · ' + t('prediction.' + habit) : ''}</p>
                                <details className="mt-1 text-xs">
                                    <summary className="cursor-pointer py-1 text-[var(--app-hint)]">
                                        {t('prediction.stats', { ...numbers, count, average: count ? Math.round(stats.characters / count) : 0 })}
                                    </summary>
                                    <Distribution label={name} rows={[
                                        [t('prediction.chart.likely'), stats.likely, 'bg-sky-500'],
                                        [t('prediction.chart.rigorous'), stats.rigorous, 'bg-teal-500'],
                                        [t('prediction.chart.explore'), stats.explore, 'bg-indigo-400']
                                    ]} />
                                    <p className="mt-2 text-[var(--app-hint)]">{t('prediction.chart.other', numbers)}</p>
                                </details>
                            </div>
                            <button type="button" aria-label={t('prediction.forget') + ' ' + name} className="p-3"
                                onClick={() => {
                                    const next = { ...settings.history }
                                    delete next[project]
                                    memory.hints.delete(project)
                                    void forgetPredictionSignals(api, project).catch(() => {})
                                    update({ history: next })
                                }}><Trash2 size={16} /></button>
                        </div>
                    })}
                </div>}
                {(history.length > 0 || memory.hints.size > 0) && <button type="button" className={row + ' text-[var(--app-danger)]'}
                    onClick={() => {
                        void forgetPredictionSignals(api).catch(() => {})
                        memory.hints.clear()
                        update({ history: {} })
                    }}>{t('prediction.clear')}</button>}
            </div>
        </BottomDrawer>}
    </>
}
