import { memoryRules } from '@hapi/protocol/schemas'
import { memoryTerms, normalized } from '@hapi/protocol/memoryRank'

export const recallDepth = memoryRules.depth

// Rank positions are comparable across providers; raw lexical scores and
// cosines are not. Admission (including near-tie rejection) is separate.
export function reciprocalRanks(lexical: string[], semantic: string[]) {
    const fusion = new Map<string, number>()
    for (const list of [lexical, semantic]) {
        list.slice(0, recallDepth).forEach((key, i) => fusion.set(key, (fusion.get(key) ?? 0) + 1 / (memoryRules.fusionK + i + 1)))
    }
    return fusion
}

// Historical instructions cannot supply a live reading. Don't send these
// questions to a paid provider, even when an almost identical note exists.
export function skipSemanticQuery(text: string) {
    if (/怎么查|如何查|在哪(?:里)?看|如何统计|怎么查看|上限|最多|至少|规则/.test(text)) return false
    const period = /当前|目前|现在|实时|截至|今天|今日|昨天|昨日|(?:上|这|本|今|去)(?:个)?(?:周|月|年)|近[一二三四五六七八九十\d]+天/
    return !/下个?月|下周|明年|预计|假如|假设/.test(text) && period.test(text) && /多少|几[笔箱人份条单个次台件张家辆]|百分之几|总额|总量|总数|有多[少高]|剩余|还剩|现状/.test(text)
}

// Matching only the subject of a long question isn't evidence for its
// predicate. E.g. an invoice correction rule doesn't describe currencies.
export function topicOnly(query: string, note: string) {
    const words = new Set(memoryTerms(note))
    const line = normalized(query)
    const parts = line.matchAll(/[a-z][a-z0-9_-]*|[\u3400-\u9fff]+/g)
    let last = 0
    for (const part of parts) {
        const word = part[0]
        if (words.has(word)) last = part.index + word.length
        if (/^[a-z]/.test(word)) continue
        for (let i = 1; i < word.length; i++) {
            if (words.has(word.slice(i - 1, i + 1))) last = part.index + i + 1
        }
    }
    if (last < 3 || memoryTerms(line.slice(0, last)).filter(term => words.has(term)).length < 2) return false
    const rest = line.slice(last)
    if (/(?:之前|前|先|重新).{0,8}(?:确认|核实|验证|检查|核对|给我看|提供|补问)/.test(rest)) return false
    const tail = rest.replace(/(?:第一步|首先|先做|如何操作|怎么办|可以|是否|会不会|能不能|应该|必须|怎么|什么时候|什么|哪里|哪个|如何|多少|多久|为什么|需要|哪些|怎样|何时|[吗呢的了要能该是用在，,。？?\s])/g, '')
    return tail.length >= 4 && last <= line.length * 0.65
}

// Scores are sorted by the scoped local vector index. Weak and tied results
// abstain; the first new note of a partially built index gets no free margin.
export const searchFloor = memoryRules.search.score
export function customSearchGate(rules: typeof memoryRules) {
    return rules.search.score !== memoryRules.search.score || rules.search.margin !== memoryRules.search.margin
}

export function meetsSemanticLead(margin: number, required: number) {
    // Cosines are bounded by one. Avoid rejecting an inclusive decimal
    // boundary solely because subtraction rounded down (0.70 − 0.64).
    return margin + Number.EPSILON >= required
}

export function semanticWinner(scores: Map<string, number>, auto: boolean, rules = memoryRules) {
    const iter = scores.entries()
    const first = iter.next().value
    if (!first) return
    const second = iter.next().value
    const margin = first[1] - (second?.[1] ?? 0.5)
    // Only an explicit lookup can trade a lower cosine for a larger lead
    // AND independent support from the note. Never relax a near tie.
    const { score, margin: lead } = auto ? rules.auto : rules.search
    if (first[1] >= score && meetsSemanticLead(margin, lead)) return { id: first[0], needsOverlap: false }
    if (!auto && !customSearchGate(rules) && first[1] >= rules.corroborated.score &&
        meetsSemanticLead(margin, rules.corroborated.margin)) return { id: first[0], needsOverlap: true }
    return undefined
}
