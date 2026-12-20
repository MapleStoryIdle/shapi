const units = ['', 'K', 'M', 'B'] as const

/** Decimal units in every locale. Round only after aggregating the raw counters. */
export function formatTokenCount(value: number): string {
    if (value < 1_000) return String(value)

    const unit = value >= 1e9 ? 3 : value >= 1e6 ? 2 : 1
    const scale = 1_000 ** unit
    const precision = value < 10 * scale ? 100 : 10
    const rounded = Math.round(value / (scale / precision)) / precision
    if (rounded === 1_000 && unit < 3) return '1' + units[unit + 1]
    return rounded + units[unit]
}
