import type { CodexTokenUsage } from '@hapi/protocol/codexUsage'
import { estimateNanoUsd } from '@hapi/protocol/modelPricing'
import type { UsageData } from '@/chat/types'

type Counters = Pick<CodexTokenUsage, 'input' | 'output' | 'cachedInput'>

export function estimateCodexCost(model: string | null | undefined, counts: Counters, at: number) {
    const { input, output, cachedInput } = counts
    if (!model || input == null || output == null || cachedInput == null || input + output <= 0) return
    return estimateNanoUsd(model, { input, output, cached: cachedInput, total: input + output }, at)
}

/** A partial model breakdown must not look like a price for the entire session. */
export function estimateSessionCost(usage: CodexTokenUsage, model?: string | null) {
    if (!usage.breakdown?.length) return estimateCodexCost(model, usage, usage.updatedAt)
    let nano = 0, input = 0, output = 0, cached = 0
    for (const row of usage.breakdown) {
        if (row.input === 0 && row.output === 0) continue
        const price = estimateCodexCost(row.model, row, usage.updatedAt)
        if (price == null || row.input == null || row.output == null || row.cachedInput == null) return
        nano += price
        input += row.input
        output += row.output
        cached += row.cachedInput
    }
    if (input !== usage.input || output !== usage.output || input + output === 0) return
    if (usage.cachedInput != null && cached !== usage.cachedInput) return
    return Number.isSafeInteger(nano) ? nano : undefined
}

export function estimateTurnCost(model: string | null | undefined, usage: UsageData, at?: number | null) {
    if (!model || usage.cache_creation_input_tokens) return
    if (usage.service_tier && usage.service_tier.toLowerCase() !== 'standard') return
    return estimateCodexCost(model, {
        input: usage.input_tokens, output: usage.output_tokens, cachedInput: usage.cache_read_input_tokens ?? null
    }, at ?? Date.now())
}
