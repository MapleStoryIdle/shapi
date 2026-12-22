const usd = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 5
})

const subMinimum = (nano: number) => nano > 0 && nano < 10_000

export function formatNanoUsd(nano: number): string {
    return subMinimum(nano) ? '< $0.00001' : usd.format(nano / 1e9)
}

export function formatEstimate(nano: number): string {
    return (subMinimum(nano) ? '' : '≈ ') + formatNanoUsd(nano)
}

export function costSuffix(nano?: number): string {
    return nano == null ? '' : ' · ' + formatEstimate(nano)
}
