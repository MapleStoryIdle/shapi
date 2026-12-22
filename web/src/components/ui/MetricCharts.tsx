import type { ReactNode } from 'react'

export type MetricRow<Value extends number | null = number> = readonly [label: string, value: Value, color: string]

/** A comparison against a shared maximum. Callers supply the visible label and value. */
export function MetricBar({ value, max, color }: { value: number; max: number; color: string }) {
    return <span aria-hidden className="block h-2 overflow-hidden rounded-full bg-[var(--app-divider)]">
        <span className={'block h-full rounded-full ' + color}
            style={{ width: (max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0) + '%' }} />
    </span>
}

export function CountBars({ rows, className = 'p-4 text-sm', format }: {
    rows: readonly MetricRow<number | null>[]
    className?: string
    format?: (value: number) => string
}) {
    const peak = rows.reduce((max, [, n]) => Math.max(max, n ?? 0), 0)
    if (!rows.length) return null
    return <dl className={'grid grid-cols-[fit-content(42%)_1fr_auto] items-center gap-x-3 gap-y-2.5 tabular-nums ' + className}>
        {rows.map(([label, value, color]) => <div key={label} className="contents">
            <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
            <dd className="col-span-2 grid grid-cols-subgrid items-center">
                {value === null ? <span /> : <MetricBar value={value} max={peak} color={color} />}
                <span className="text-right font-semibold">{value === null ? '—' : format ? format(value) : value.toLocaleString()}</span>
            </dd>
        </div>)}
    </dl>
}

/** Only for mutually exclusive parts of the same total. */
export function Distribution({ rows, label, format, legend }: {
    legend?: ReactNode
    rows: readonly MetricRow[]
    label: string
    format?: (value: number) => string | number
}) {
    const total = rows.reduce((sum, [, n]) => sum + n, 0)
    return <div role="group" aria-label={label} className="grid min-w-0 gap-2">
        {total > 0 && <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full">
            {rows.map(([name, value, color]) => value > 0 && <span key={name} className={color} style={{ width: value / total * 100 + '%' }} />)}
        </div>}
        {legend || <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs tabular-nums">
            {rows.map(([name, value, color]) => <span key={name} className="inline-flex items-center gap-1.5">
                <span aria-hidden className={'size-2 shrink-0 rounded-full ' + color} />{name} {format ? format(value) : value.toLocaleString()}
            </span>)}
        </div>}
    </div>
}

export function StatusDistribution<T extends string>({ statuses, colors, name, label, legend }: {
    legend?: ReactNode
    statuses: T[]
    colors: Record<T, string>
    name: (status: T) => string
    label: string
}) {
    if (statuses.length < 2) return null
    const counts = new Map<T, number>()
    for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1)
    return <Distribution label={label} legend={legend} rows={Array.from(counts, ([status, count]) => [name(status), count, colors[status]])} />
}

export function RatioRing({ percent, label, digits = 0, warning }: {
    percent: number | null
    label: string
    digits?: number
    warning?: boolean
}) {
    return <div className="relative grid size-28 shrink-0 place-items-center">
        <svg viewBox="0 0 112 112" className="absolute inset-0 -rotate-90" aria-hidden>
            <circle cx="56" cy="56" r="50" fill="none" stroke="var(--app-divider)" strokeWidth="10" />
            {!!percent && <circle cx="56" cy="56" r="50" fill="none" stroke="currentColor" strokeWidth="10"
                className={warning ? 'text-amber-500' : 'text-teal-600 dark:text-teal-400'} pathLength="100" strokeDasharray={percent + ' 100'} />}
        </svg>
        <div className="text-center">
            <strong className="block text-2xl font-semibold tracking-tight">{percent === null ? '—' : percent.toFixed(digits) + '%'}</strong>
            <span className="text-xs text-[var(--app-hint)]">{label}</span>
        </div>
    </div>
}
