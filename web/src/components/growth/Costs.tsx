import { formatCompactTokenCount as tokens, formatTokenDetail } from '@/lib/format-token-count'
import { formatNanoUsd } from '@/lib/format-cost'
import { Distribution } from '@/components/ui/MetricCharts'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import type { GrowthCostPeriod, GrowthCosts } from '@hapi/protocol/schemas'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { hintClass, panelClass } from '@/components/ui/SectionPanel'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { growthOwnerKey } from './useGrowth'

type Row = GrowthCosts['rows'][number]
type Metric = 'tokens' | 'nanoUsd'
const periods = ['day', 'week', 'month'] as const
const control = 'grid size-11 shrink-0 place-items-center rounded-full text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-30'
const accent = { tokens: 'var(--app-link)', nanoUsd: 'var(--color-teal-600)' }
const integer = (n: number) => n.toLocaleString('en-US')
const empty = () => ({ tokens: 0, nanoUsd: 0, calls: 0, reported: 0, priced: 0, detailed: 0, input: 0, output: 0 })
type Total = ReturnType<typeof empty>

function add(sum: Total, row: Row) {
    sum.calls += row.calls
    sum.reported += row.reported
    sum.priced += row.priced
    sum.detailed += row.detailed
    sum.tokens += row.tokens
    sum.input += row.input
    sum.output += row.output
    sum.nanoUsd += row.nanoUsd
    return sum
}

function display(sum: Total, metric: Metric) {
    if (metric === 'tokens') return sum.calls && !sum.reported ? '—' : tokens(sum.tokens)
    return sum.priced ? formatNanoUsd(sum.nanoUsd) : '—'
}

function PricingCoverage({ sum }: { sum: Total }) {
    const { t, locale } = useTranslation()
    if (!sum.calls) return <p className={hintClass + ' text-center'}>{t('growth.cost.empty')}</p>
    const fraction = sum.priced / sum.calls
    const percentage = fraction > 0 && fraction < 0.001 ? '<0.1%' : fraction < 1 && fraction > 0.999 ? '>99.9%'
        : fraction.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
    const missing = sum.calls - sum.reported
    const unpriced = sum.reported - sum.priced
    return <div className="space-y-1.5 text-xs">
        <div className="flex items-baseline justify-between gap-2">
            <span>{t('growth.cost.priced', { n: integer(sum.priced), count: integer(sum.calls) })}</span>
            <strong>{percentage}</strong>
        </div>
        {sum.priced < sum.calls && <>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--app-divider)]">
                <div className="h-full rounded-full bg-teal-600 dark:bg-teal-400" style={{ width: fraction * 100 + '%' }} />
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-[var(--app-hint)]">
                {missing > 0 && <span>{t('growth.cost.missing', { n: integer(missing) })}</span>}
                {unpriced > 0 && <span>{t('growth.cost.noPrice', { n: integer(unpriced) })}</span>}
            </div>
        </>}
    </div>
}

function Breakdown({ rows, metric, total }: { rows: Row[]; metric: Metric; total: Total }) {
    const { t } = useTranslation()
    const [group, setGroup] = useState<'models' | 'features'>('models')
    if (!total.calls) return null
    const groups = new Map<string, Total>()
    for (const row of rows) {
        const key = group === 'models'
            ? (row.model ?? t('growth.cost.unknownModel')) + ' · ' + t('growth.cost.effort.' + row.effort)
            : t('growth.cost.feature.' + row.feature)
        groups.set(key, add(groups.get(key) ?? empty(), row))
    }
    const sorted = Array.from(groups).sort((a, b) => b[1][metric] - a[1][metric] || b[1].tokens - a[1].tokens)
    return <section className={panelClass + ' @container px-4 pt-3'}>
        <ChatDetailTabs idPrefix="cost-group" value={group} onChange={setGroup} label={t('growth.cost.breakdown')}
            tabs={(['models', 'features'] as const).map(value => ({ value, label: t('growth.cost.' + value) }))} />
        <div role="tabpanel" id={'cost-group-panel-' + group} aria-labelledby={'cost-group-tab-' + group}>
            <ul className="divide-y divide-[var(--app-divider)]">
                {sorted.map(([name, sum]) => {
                    const share = total[metric] ? sum[metric] / total[metric] : 0
                    return <li key={name} className="grid gap-2 py-3 text-sm tabular-nums">
                        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
                            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{name}</span>
                            <span className="flex items-baseline gap-x-2 text-right @max-[18rem]:grid">
                                <span className={metric === 'tokens' ? 'font-semibold' : hintClass}>
                                    {display(sum, 'tokens')}<span className="sr-only @[24rem]:not-sr-only"> tokens</span>
                                </span>
                                {sum.priced > 0 && <span className={metric === 'nanoUsd' ? 'font-semibold' : hintClass}>
                                    {display(sum, 'nanoUsd')}
                                </span>}
                            </span>
                        </div>
                        {sorted.length > 1 && total[metric] > 0 && <div className="h-1.5 overflow-hidden rounded-full bg-[var(--app-subtle-bg)]">
                            <div className="h-full rounded-full" style={{ backgroundColor: accent[metric], width: share * 100 + '%' }} />
                        </div>}
                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--app-hint)]">
                            <span>{t('growth.cost.calls', { n: integer(sum.calls) })}</span>
                            {sum.detailed > 0 && <span>{t('growth.cost.io', { input: tokens(sum.input), output: tokens(sum.output) })}</span>}
                            {sum.calls > sum.priced && <span>{t('growth.cost.unpriced', { n: integer(sum.calls - sum.priced) })}</span>}
                        </div>
                    </li>
                })}
            </ul>
        </div>
    </section>
}

function MemoryUsage({ data, selected }: { data: GrowthCosts; selected?: string }) {
    const { t } = useTranslation()
    const injections = (data.injections ?? []).filter(row => !selected || row.start === selected)
    const injection = injections.reduce((sum, row) => ({
        auto: sum.auto + row.auto, manual: sum.manual + row.manual, messages: sum.messages + row.messages,
        notes: sum.notes + row.notes, duplicate: sum.duplicate + row.duplicate, blocked: sum.blocked + row.blocked,
        avoided: sum.avoided + row.avoided, mcp: sum.mcp + row.mcp, returns: sum.returns + row.returns
    }), { auto: 0, manual: 0, messages: 0, notes: 0, duplicate: 0, blocked: 0, avoided: 0, mcp: 0, returns: 0 })
    const extra = injection.auto + injection.manual
    const bothSources = injection.auto > 0 && injection.manual > 0
    const showSource = Boolean(extra || injection.messages || injection.blocked || injection.duplicate || injection.avoided)
    if (!showSource && !injection.returns) return null
    return <section className={panelClass + ' grid gap-2 p-4 text-sm tabular-nums'}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">{t('growth.injection')}</h2>
            {extra > 0 && <strong className="text-base">+{tokens(extra)} Tokens</strong>}
        </div>
        {bothSources && <Distribution label={t('growth.injection')} format={tokens} rows={[
            [t('growth.injection.auto'), injection.auto, 'bg-teal-500'],
            [t('growth.injection.manual'), injection.manual, 'bg-indigo-400']
        ]} />}
        {showSource && <details className="group text-xs leading-relaxed">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                {t('growth.injection.source', { ...injection, avg: tokens(Math.round(extra / (injection.messages || 1))) })}
                <ChevronDown size={16} aria-hidden className="shrink-0 text-[var(--app-hint)] group-open:rotate-180" />
            </summary>
            {extra > 0 && !bothSources && <p>
                {t(injection.auto ? 'growth.injection.auto' : 'growth.injection.manual')} {tokens(extra)}
            </p>}
            <p>{t('growth.injection.skipped', { ...injection, avoided: tokens(injection.avoided) })}</p>
            <p className="text-[var(--app-hint)]">{t('growth.injection.note')}</p>
        </details>}
        {!!injection.returns && <div className="border-t border-[var(--app-divider)] pt-3 text-xs text-[var(--app-hint)]">
            {t('growth.injection.mcp', { ...injection, mcp: tokens(injection.mcp) })}
        </div>}
    </section>
}

function Charts({ data, period, metric, setMetric, onLatest }: {
    data: GrowthCosts; period: GrowthCostPeriod; metric: Metric; setMetric: (value: Metric) => void; onLatest?: () => void
}) {
    const { t, locale } = useTranslation()
    const [picked, pick] = useState<string>()
    const buckets = new Map(data.starts.map(start => [start, empty()]))
    for (const row of data.rows) {
        const bucket = buckets.get(row.start)
        if (bucket) add(bucket, row)
    }
    const selected = picked && buckets.has(picked) ? picked : undefined
    const rows = selected ? data.rows.filter(row => row.start === selected) : data.rows
    const sum = selected ? buckets.get(selected) ?? empty() : rows.reduce(add, empty())
    const values = Array.from(buckets.values())
    const peak = values.reduce((best, value) => value[metric] > best[metric] ? value : best, empty())
    const label = (start: string) => period === 'month' ? start.slice(5, 7) : start.slice(5).replace('-', '/')
    const selectedIndex = selected ? data.starts.indexOf(selected) : -1
    const next = data.starts[selectedIndex + 1]
    const middle = selectedIndex >= 0 ? selectedIndex : Math.floor(data.starts.length / 2)
    const end = selected && next ? new Date(Date.parse(next) - 86400000).toISOString().slice(0, 10) : data.end
    const start = selected ?? data.starts[0]
    const range = start === end ? start : start + ' – ' + (start.slice(0, 4) === end.slice(0, 4) ? end.slice(5) : end)
    const sparse = values.filter(bucket => bucket.calls > 0).length <= 1
    const hasData = data.rows.length > 0 || !!data.injections?.length
    return <>
        <section className={panelClass + ' @container px-4 pb-4 pt-2 tabular-nums'}>
            <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-2 text-xs text-[var(--app-hint)]">
                <span>{range} · UTC+8</span>
                {(selected || onLatest) && <button type="button" onClick={selected ? () => pick(undefined) : onLatest}
                    className="min-h-10 text-[var(--app-link)]">
                    {t(selected ? 'growth.cost.all' : 'growth.cost.latest')}
                </button>}
            </div>
            {hasData && <>
                {data.rows.length > 0 && <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] gap-2">
                    {(['tokens', 'nanoUsd'] as const).map(key => <button key={key} type="button" aria-pressed={key === metric}
                        className="min-w-0 rounded-t-lg border-b-2 border-[var(--app-divider)] px-2 py-2 text-left hover:bg-[var(--app-subtle-bg)]"
                        style={metric === key ? { borderColor: accent[key], backgroundColor: 'color-mix(in srgb, ' + accent[key] + ' 6%, transparent)' } : undefined}
                        title={key === 'tokens' && sum.tokens >= 1_000 ? formatTokenDetail(sum.tokens, locale) : undefined}
                        onClick={() => setMetric(key)}>
                        <span className="block text-xs text-[var(--app-hint)]">{key === 'tokens' ? 'Tokens' : t('growth.cost.usd')}</span>
                        <strong className="mt-0.5 block text-lg tracking-tight [overflow-wrap:anywhere] @[19rem]:text-xl @[24rem]:text-2xl">
                            {display(sum, key)}
                        </strong>
                    </button>)}
                </div>}
                {!sparse && peak[metric] > 0 && <div className="mt-4 flex flex-wrap justify-between gap-x-2 text-xs text-[var(--app-hint)]">
                    <span>{t('growth.cost.trend')}</span>
                    <span>
                        {t('growth.cost.peak', { value: display(peak, metric) })}
                        {peak.priced > 0 && <span className="hidden @[16rem]:inline">
                            {' · '}{metric === 'tokens' ? display(peak, 'nanoUsd') : tokens(peak.tokens) + ' tokens'}
                        </span>}
                    </span>
                </div>}
                <div role="group" aria-label={t('growth.cost.trend')} className="mb-4 mt-3 flex">
                    {Array.from(buckets, ([start, bucket], index) => {
                        const text = start + ' · ' + display(bucket, 'tokens') + ' tokens · ' + display(bucket, 'nanoUsd')
                        // Thin ticks only on narrow screens; keep every date tappable and the selected date visible.
                        const skipLabel = period !== 'month' && index !== middle &&
                            !(index === 0 && middle > 1) && !(index === data.starts.length - 1 && middle < data.starts.length - 2)
                        const height = bucket[metric] ? Math.max(3, bucket[metric] / peak[metric] * 100) + '%' : 0
                        return <button type="button" key={start} title={text} aria-label={text} aria-pressed={start === selected}
                            onClick={() => pick(start === selected ? undefined : start)}
                            className="min-h-11 min-w-0 flex-1 rounded-md py-1 text-[10px] text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] aria-pressed:bg-[var(--app-link)]/10 aria-pressed:font-semibold aria-pressed:text-[var(--app-link)] @[22rem]:text-xs">
                            <span className={'flex items-end justify-center border-b border-[var(--app-divider)] ' + (!peak[metric] ? 'h-1' : sparse ? 'h-12' :
                                'h-24 bg-[linear-gradient(var(--app-divider)_1px,transparent_1px)] bg-[length:100%_33.333%]')}>
                                <span className="w-3/5 max-w-10 rounded-t" style={{ height, backgroundColor: accent[metric],
                                    opacity: selected && start !== selected ? 0.35 : undefined }} />
                            </span>
                            <span className={'mt-1.5 block whitespace-nowrap ' + (skipLabel ? '@max-[18rem]:invisible' : '')}>
                                {label(start)}
                            </span>
                        </button>
                    })}
                </div>
            </>}
            <div aria-live="polite"><PricingCoverage sum={sum} /></div>
        </section>
        <Breakdown rows={rows} metric={metric} total={sum} />
        <MemoryUsage data={data} selected={selected} />
        <details className="group px-1 text-xs leading-relaxed text-[var(--app-hint)]">
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
                {t('growth.cost.pricing')}<ChevronDown size={14} aria-hidden className="group-open:rotate-180" />
            </summary>
            {t('growth.cost.note')}
        </details>
    </>
}

export default function Costs({ learningOnly = false }: { learningOnly?: boolean }) {
    const { t } = useTranslation()
    const app = useAppContext()
    const [period, setPeriod] = useState<GrowthCostPeriod>('day')
    const [metric, setMetric] = useState<Metric>('tokens')
    const [offset, setOffset] = useState(0)
    const query = useQuery({
        queryKey: ['growth-costs', growthOwnerKey(app), period, offset],
        queryFn: ({ signal }) => app.api.getGrowthCosts(period, offset, signal),
        select: data => learningOnly ? { ...data, rows: data.rows.filter(row => row.feature !== 'brief') } : data,
        staleTime: 30000, gcTime: 120000, retry: false, refetchOnWindowFocus: false
    })
    return <>
        <div className="flex items-center gap-1 max-[380px]:-mx-2 max-[380px]:gap-0">
            <button type="button" className={control} aria-label={t('growth.cost.previous')} disabled={offset >= 520}
                onClick={() => setOffset(offset + 1)}><ChevronLeft size={18} /></button>
            <div className="min-w-0 flex-1 max-[380px]:[&_.chat-segment]:px-0! max-[380px]:[&_.chat-segment]:text-xs!">
                <ChatDetailTabs idPrefix="cost" value={period} label={t('growth.cost.period')}
                    onChange={value => { setPeriod(value); setOffset(0) }}
                    tabs={periods.map(value => ({ value, label: t('growth.cost.' + value) }))} />
            </div>
            <button type="button" className={control} aria-label={t('growth.cost.next')} disabled={!offset}
                onClick={() => setOffset(offset - 1)}><ChevronRight size={18} /></button>
            <button type="button" className={control} aria-label={t('growth.cost.refresh')} disabled={query.isFetching}
                onClick={() => void query.refetch()}><RefreshCw size={16} className={query.isFetching ? 'motion-safe:animate-spin' : undefined} /></button>
        </div>
        <div role="tabpanel" id={'cost-panel-' + period} aria-labelledby={'cost-tab-' + period} className="grid min-w-0 gap-4">
            {query.isError && <div role="status" className="flex flex-wrap items-center justify-center gap-x-2 text-sm">
                {query.data && <span>{t('growth.cost.stale')}</span>}
                <button type="button" disabled={query.isFetching} className="min-h-11 text-[var(--app-link)]"
                    onClick={() => void query.refetch()}>{t('growth.retry')}</button>
            </div>}
            {query.data ? <Charts key={period + offset} period={period} data={query.data} metric={metric}
                setMetric={setMetric} onLatest={offset ? () => setOffset(0) : undefined} />
                : !query.isError && <p className={hintClass} role="status">{t('growth.loading')}</p>}
        </div>
    </>
}
