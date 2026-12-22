import type { WorkDay } from '@hapi/protocol/schemas'

const metrics = ['queueMs', 'firstReplyMs', 'totalMs'] as const
type Metric = typeof metrics[number]
type Mean = { sum: number; count: number }

export function summarizeWorkSpeed(samples: readonly WorkDay['samples'][number][]) {
    type Group = { count: number; completed: number; metrics: Record<Metric, Mean> }
    const groups = new Map<string | null, Group>()
    for (const sample of samples) {
        if (!sample.outcome) continue
        const key = sample.configuredModel?.trim() || null
        const group = groups.get(key) ?? {
            count: 0, completed: 0,
            metrics: { queueMs: { sum: 0, count: 0 }, firstReplyMs: { sum: 0, count: 0 }, totalMs: { sum: 0, count: 0 } }
        }
        group.count++
        if (sample.outcome === 'completed') group.completed++
        for (const metric of metrics) {
            const value = sample[metric]
            if (value !== null && Number.isFinite(value) && value >= 0) {
                group.metrics[metric].sum += value
                group.metrics[metric].count++
            }
        }
        groups.set(key, group)
    }
    function average({ sum, count }: Mean) {
        return count ? sum / count : null
    }
    return [...groups]
        .sort(([a, left], [b, right]) => Number(a === null) - Number(b === null)
            || right.count - left.count || (a ?? '').localeCompare(b ?? ''))
        .map(([model, group]) => ({
            model, count: group.count, completed: group.completed,
            queueMs: average(group.metrics.queueMs),
            firstReplyMs: average(group.metrics.firstReplyMs),
            totalMs: average(group.metrics.totalMs)
        }))
}

export function formatSpeedDuration(locale: string, durationMs: number | null) {
    if (durationMs === null) return '—'
    const unit = durationMs >= 60_000 ? 'minute' : durationMs >= 1000 || durationMs === 0 ? 'second' : 'millisecond'
    return new Intl.NumberFormat(locale, {
        style: 'unit', unit, unitDisplay: 'narrow',
        maximumFractionDigits: 1
    }).format(durationMs / (unit === 'minute' ? 60_000 : unit === 'second' ? 1000 : 1))
}
