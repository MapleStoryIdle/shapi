import { useState } from 'react'
import type { DataCard, DataPage, DataQuery } from '@hapi/protocol/schemas'
import { bar, colors, field, panel, tab, useWords } from './common'

export function Chart({ card, page, setQuery, drill }: {
    card: DataCard; page: DataPage; setQuery: (patch: DataQuery) => void; drill: (label: string) => void
}) {
    const w = useWords()
    const { group, series, measures } = page
    const [mode, setMode] = useState(/日|月|时间|time|date|month/i.test(group ?? '') ? 'line'
        : measures.some(key => /percent|比例|占比/i.test(key)) ? 'ring' : 'bar')
    const labels = measures.length ? measures : [w('数量', 'Count')]
    const values = series.flatMap(item => item.values)
    const low = Math.min(0, ...values)
    const high = Math.max(0, ...values)
    const range = high - low || 1
    const total = series.reduce((sum, item) => sum + item.values[0], 0)
    const ring = low >= 0 && total > 0 && measures.length <= 1
    const key = mode === 'ring' && !ring ? 'bar' : mode
    const x = (index: number) => 12 + 476 * index / Math.max(1, series.length - 1)
    const y = (value: number) => 164 - (value - low) / range * 150
    const shade = (i: number) => 'hsl(' + (215 + i * 137.5) % 360 + ' 70% 53%)'
    let acc = 0
    return <section className="space-y-3">
        <div className={bar}>
            {[['bar', w('柱状', 'Bars')], ['line', w('折线', 'Lines')], ['ring', w('占比', 'Donut')]].map(([type, title]) =>
                <button key={type} className={tab} disabled={type === 'ring' && !ring} aria-pressed={key === type} onClick={() => setMode(type)}>{title}</button>)}
        </div>
        <div className="flex flex-wrap gap-2">
            <select className={field + ' flex-1'} aria-label={w('分组', 'Group')} value={group ?? ''} onChange={e => setQuery({ group: e.target.value })}>
                {card.columns.map(k => <option key={k}>{k}</option>)}
            </select>
            <select className={field + ' flex-1'} aria-label={w('统计', 'Measure')} value="" onChange={e => {
                const k = e.target.value
                setQuery({ measures: k === '' ? [] : measures.includes(k) ? measures.filter(m => m !== k) : [...measures, k].slice(-4) })
            }}>
                <option value="">{w('添加指标', 'Add metric')}</option>
                {card.columns.filter(k => k !== group).map(k => <option value={k} key={k}>{measures.includes(k) ? '✓ ' : ''}{k}</option>)}
            </select>
        </div>
        <div className={bar + ' flex-wrap'}>
            <button className={tab} aria-pressed={!measures.length} onClick={() => setQuery({ measures: [] })}>{w('计数', 'Count')}</button>
            {measures.map((m, j) => <button key={m} className="min-h-10 max-w-48 truncate px-2 text-sm" style={{ color: colors[j] }}
                onClick={() => setQuery({ measures: measures.filter(v => v !== m) })}>∑ {m} ×</button>)}
        </div>
        {page.moreGroups && <p className="text-xs text-amber-600">{w('仅显示前 100 组，超长标签已略过', 'First 100 groups; oversized labels omitted')}</p>}
        <div className={panel + ' p-3'}>
            {key === 'line' && <svg viewBox="0 0 500 180" className="mx-auto w-full max-w-2xl">
                {[0, .25, .5, .75, 1].map(n => <path key={n} d={'M10 ' + (14 + n * 150) + 'h480'} stroke="var(--app-divider)" />)}
                {labels.map((name, j) => <g key={name} fill={colors[j]}>
                    <polyline points={series.map((p, i) => x(i) + ',' + y(p.values[j])).join(' ')} fill="none" stroke={colors[j]} strokeWidth={2.5} />
                    {series.map((p, i) => <circle key={p.label} cx={x(i)} cy={y(p.values[j])} r={4} className="cursor-pointer" onClick={() => drill(p.label)}><title>{p.label + ' · ' + name + ': ' + p.values[j]}</title></circle>)}
                </g>)}
            </svg>}
            {key === 'ring' && <svg viewBox="0 0 120 120" className="mx-auto size-44 -rotate-90">
                {series.map((s, i) => {
                    const pct = s.values[0] / total
                    const offset = acc
                    acc += pct
                    return <circle key={s.label} cx={60} cy={60} r={48} pathLength={1} fill="none" stroke={shade(i)} strokeWidth={18}
                        strokeDasharray={pct + ' ' + (1 - pct)} strokeDashoffset={-offset} className="cursor-pointer" onClick={() => drill(s.label)} />
                })}
            </svg>}
            {series.map((s, i) => <button type="button" key={s.label} onClick={() => drill(s.label)}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-1 py-1 text-left text-sm hover:bg-[var(--app-subtle-bg)]">
                {key === 'ring' && <span className="size-2.5 shrink-0 rounded-full" style={{ background: shade(i) }} />}
                <span className="w-[32%] truncate">{s.label || '—'}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">{s.values.map((v, j) => <span key={j} className="flex items-center gap-2">
                    <span className="relative h-2 flex-1">
                        {key === 'bar' && <span className="absolute h-2 rounded-full" style={{ background: colors[j], left: (Math.min(v, 0) - low) * 100 / range + '%', width: Math.abs(v) * 100 / range + '%' }} />}
                    </span>
                    <span className="truncate tabular-nums" style={{ color: colors[j] }}>{v.toLocaleString()}{key === 'ring' && ' · ' + (v / total * 100).toFixed(1) + '%'}</span>
                </span>)}</span>
            </button>)}
        </div>
    </section>
}
