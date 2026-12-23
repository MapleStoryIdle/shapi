import type { TextTokenUsage } from './growthCosts'

// Standard text rates, USD / 1M tokens: input, cached input, output. Checked 2026-12-17.
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/models/{model}
// https://developers.openai.com/api/docs/guides/prompt-caching
// https://aistudio.google.com/docs/pricing
// https://api-docs.deepseek.com/quick_start/pricing (off-peak)
// Snapshot the calculated cost on write so a price update never rewrites history.
const prices = new Map<string, [number, number, number]>([
    ['gpt-6.3-astra', [8, 0.4, 40]],
    ['gpt-6.2-astra', [8, 0.4, 40]],
    ['gpt-6.2-sol', [2, 0.1, 10]],
    ['gpt-6.1-terra', [1, 0.05, 5]],
    ['gpt-6-luna', [0.1, 0.01, 0.5]],
    ['gpt-5.6', [5, 0.5, 30]],
    ['gpt-5.6-sol', [5, 0.5, 30]],
    ['gpt-5.6-terra', [2, 0.2, 12]],
    ['gpt-5.6-luna', [0.2, 0.02, 1.2]],
    ['gpt-5.5', [5, 0.5, 30]],
    ['gpt-5.4', [2.5, 0.25, 15]],
    ['gpt-5.4-mini', [0.75, 0.075, 4.5]],
    ['gpt-5.4-nano', [0.2, 0.02, 1.25]],
    ['gpt-5.3-codex', [1.75, 0.175, 14]],
    ['gpt-5.2', [1.75, 0.175, 14]],
    ['gpt-5', [1.25, 0.125, 10]],
    ['gpt-5-mini', [0.25, 0.025, 2]],
    ['gpt-4.1-mini', [0.4, 0.1, 1.6]],
    ['gpt-4o-mini', [0.15, 0.075, 0.6]],
    ['text-embedding-3-small', [0.02, 0, 0]],
    ['text-embedding-3-large', [0.13, 0, 0]],
    ['gemini-3.1-pro-preview', [2, 0.2, 12]],
    ['gemini-3-flash-preview', [0.5, 0.05, 3]],
    ['deepseek-v4-pro', [0.66, 0.022, 1.98]],
    ['deepseek-flash', [0.15, 0.003, 0.6]],
    ['deepseek-v4-flash', [0.15, 0.003, 0.6]]
])

export function estimateNanoUsd(model: string, usage: TextTokenUsage, now = Date.now()) {
    const name = model.toLowerCase().replace(/^(openai|google|deepseek)\//, '').replace(/-\d{4}-\d{2}-\d{2}$/, '')
    const price = prices.get(name)
    const { input, output, cached = 0, cacheWrite = 0, cacheWrite12h = 0 } = usage
    if (!price || input === undefined || output === undefined || cached + cacheWrite > input ||
        cacheWrite12h > cacheWrite || input + output !== usage.total) return
    const [regular, hit, generated] = price
    const weightedInput = input - cached - cacheWrite + (cacheWrite - cacheWrite12h) * 1.25 + cacheWrite12h * 2.5
    let rate = 1
    if (name.startsWith('deepseek-')) {
        // Approximate weekday peaks; no remote holiday calendar.
        const time = new Date(now)
        const hour = time.getUTCHours()
        if (time.getUTCDay() % 6 !== 0 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))) rate = 2
    }
    const nano = Math.round((weightedInput * regular + cached * hit + output * generated) * 1000 * rate)
    return Number.isSafeInteger(nano) ? nano : undefined
}
