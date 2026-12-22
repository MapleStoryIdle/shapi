import { memoryRules } from '@hapi/protocol/schemas'

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

function uniqueTerms(text: string) {
    const terms = new Set<string>()
    for (const part of segmenter.segment(text.normalize('NFKC').toLowerCase())) {
        if (part.isWordLike) terms.add(part.segment)
    }
    return terms
}

// Measure redundancy on the bounded original texts, independent of rank source.
export function reviewNovelty(items: readonly { id: string; text: string }[]) {
    const terms = new Map(items.map(item => [item.id, uniqueTerms(item.text)] as const))
    return (id: string, selected: string) => {
        const candidate = terms.get(id)!
        const existing = terms.get(selected)!
        let shared = 0
        for (const term of candidate) if (existing.has(term)) shared++
        return 1 - shared / (candidate.size + existing.size - shared || 1)
    }
}

// BM25 over binary terms in the bounded, already-scoped shortlist. Neither
// repetition nor generated profile terms can inflate original-text evidence.
// This is a tie-breaker, not a confidence score or an admission rule.
export function reviewContrast(query: string, notes: readonly { id: string; text: string }[]) {
    const terms = uniqueTerms(query)
    const documentFrequency = new Map<string, number>()
    const documents = notes.map(({ id, text }) => {
        const original = uniqueTerms(text)
        const shared = [...original].filter(term => terms.has(term))
        for (const term of shared) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1)
        return { id, shared, length: original.size }
    })
    const avgLength = documents.reduce((n, document) => n + document.length, 0) / documents.length || 1
    const { lengthNormalization: b, saturation: k } = memoryRules.reviewBm25
    const weight = new Map([...documentFrequency].map(([term, count]) =>
        [term, Math.log1p((documents.length - count + 0.5) / (count + 0.5))] as const))
    return new Map(documents.map(({ id, shared, length }) => {
        const norm = (k + 1) / (1 + k * (1 - b + b * length / avgLength))
        return [id, norm * shared.reduce((score, term) => score + weight.get(term)!, 0)] as const
    }))
}

// Work only on the original, already scoped strings. Measure distinct
// characters and adjacent pairs. Repeating an identical fragment must
// not turn one match into independent evidence.
function symbols(text: string) {
    return Array.from(text.normalize('NFKC').toLowerCase()).filter(symbol => symbol.trim())
}

export function queryCoverage(query: string, rules = memoryRules) {
    const chars = symbols(query)
    const pairs = chars.slice(1).map((ch, index) => chars[index] + ch)
    const unique = new Set(chars).size
    const distinctPairs = new Set(pairs).size
    return (text: string) => {
        const original = symbols(text)
        const singles = new Set(original)
        const adjacent = new Set<string>()
        for (let i = 1; i < original.length; i++) adjacent.add(original[i - 1] + original[i])
        const hits = new Set<string>()
        const edges = new Set<string>()
        const run = new Set<string>()
        let longest = 0
        for (let i = 0; i < chars.length; i++) {
            if (i && adjacent.has(pairs[i - 1])) edges.add(pairs[i - 1])
            else run.clear()
            if (!singles.has(chars[i])) continue
            hits.add(chars[i])
            run.add(chars[i])
            longest = Math.max(longest, run.size)
        }
        const coverage = unique ? hits.size / unique : 0
        const score = distinctPairs ? (coverage + edges.size / distinctPairs) / 2 : coverage
        const anchored = edges.size > 0 && (hits.size > longest || coverage >= rules.confidence.minimum)
        return { score, anchored, edges: edges.size }
    }
}

// Relative concentration, not a calibrated probability of a correct answer.
// Compare the validated vector winner with every competing vote AND a null
// option at the existing corroboration floor. A missing vote can never make
// the remaining pool appear more confident. No singleton or one-path votes.
function concentrated(values: Iterable<number>, top: number, floor: number, scale: number, rules: typeof memoryRules) {
    const relative = (v: number) => Math.exp((v - top) / scale)
    let mass = relative(floor)
    for (const v of values) mass += relative(v)
    return 1 / mass >= rules.confidence.minimum
}

export function reviewConsensus(first: string | undefined, vector?: {
    leader?: { id: string }; scores: ReadonlyMap<string, number>; strongestMissingScore?: number
}, rules = memoryRules) {
    if (!first || vector?.leader?.id !== first || vector.strongestMissingScore !== undefined ||
        vector.scores.size < 2 || vector.scores.keys().next().value !== first) return false
    const top = vector.scores.get(first)!
    const { score, margin } = memoryRules.corroborated
    return concentrated(vector.scores.values(), top, score, margin, rules)
}

// SQLite rank uses document frequencies from the entire FTS table. Never
// interpret its magnitude as support. Recompute from approved originals in
// a complete scoped result; ties, no matches and lone lexical votes abstain.
export function reviewWitness(query: string, items: readonly { id: string; text: string }[],
    vector?: Parameters<typeof reviewConsensus>[1], rules = memoryRules) {
    if (!items.length || (!vector && items.length < 2)) return
    const scores = reviewContrast(query, items)
    let first: string | undefined
    let top = 0
    for (const [id, value] of scores) {
        if (value > top) {
            first = id
            top = value
        } else if (value === top) first = undefined
    }
    if (!first) return
    // A zero BM25 score is the null (no original term in common).
    return (vector ? reviewConsensus(first, vector, rules) : concentrated(scores.values(), top, 0, 1, rules)) ? first : undefined
}

// Use the winner and gap validated on the original (pre-revision) list.
// A one-margin change in cosine changes the relative affinity by a
// factor of e. No comparison of raw BM25 scores with cosine distances.
export function reviewScorer(query: string, vectors?: { scores: ReadonlyMap<string, number>; gap: number },
    fusion?: ReadonlyMap<string, number>, rules = memoryRules) {
    const measure = queryCoverage(query, rules)
    const first = vectors?.scores.values().next().value
    const margin = rules.search.margin
    const weight = vectors ? vectors.gap / (vectors.gap + margin) : 0
    return (item: { id: string; text: string }) => {
        const match = measure(item.text)
        const cosine = vectors?.scores.get(item.id)
        const density = cosine === undefined || first === undefined ? 0 : Math.exp((cosine - first) / margin)
        const reciprocal = fusion ? (fusion.get(item.id) ?? 0) * (memoryRules.fusionK + 1) / 2 : 1
        // Near ties cannot reorder answers by an arbitrary vector position.
        // For related references, rank consensus alone can still break a tie.
        const score = weight ? match.score * reciprocal + weight * density : match.score
        return { ...match, score, reference: fusion ? reciprocal : match.score }
    }
}
