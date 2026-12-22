import { formatTokenCount } from '@hapi/protocol/formatTokenCount'

export function formatCompactTokenCount(value: number | null | undefined): string {
    return value == null || !Number.isFinite(value) ? '—' : formatTokenCount(value)
}

/** Preserve exact counters on demand without switching the whole view to long numbers. */
export function formatTokenDetail(value: number, locale: string): string {
    const compact = formatCompactTokenCount(value)
    return value < 1_000 ? compact : compact + ' (' + value.toLocaleString(locale) + ')'
}
