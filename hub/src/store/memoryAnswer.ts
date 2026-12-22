import { excludedByProfile, memoryEvidence, mismatchedAttribute } from '@hapi/protocol/memoryRank'
import type { GrowthItem } from '@hapi/protocol/schemas'
import { topicOnly } from './adaptiveMemory'
import type { memoryKeywords } from './memoryKeywords'

type Evidence =
    | { kind: 'lexical'; matched?: number; consensus: boolean; allowLead: boolean }
    | { kind: 'pair' }
    | { kind: 'semantic'; corroborate: boolean }

// Reviewed semantic leads may relax prose/action coverage, never a requested
// version fact.  Keep this narrow so implementation requests mentioning
// "版本" incidentally are not blocked.
export function missingVersionEvidence(query: string, note: string) {
    if (!/版本号|哪个版本|什么版本|版本是多少/.test(query)) return false
    return !(/\bv?\d+(?:\.\d+)+\b/i.test(note) ||
        /版本(?:号)?\s*(?:是|为|[:：]|后缀|前缀)/.test(note))
}

// No cosine, rank, or cross-encoder score here. Require evidence in the
// approved original, not just in the index terms or the generated profile.
export function judgeAnswer(query: string, keywords: ReturnType<typeof memoryKeywords>, item: GrowthItem,
    evidence: Evidence): 'supported' | 'lead' | 'rejected' {
    const note = item.text
    if (keywords.conflicts(note)) return 'rejected'
    const bundle = memoryEvidence(query, note, !keywords.action || keywords.action(note))
    // Preserve legacy literal/intent hits that already carry explicit lexical
    // evidence. The facet bundle is a hard gate for semantic/paraphrase-only
    // candidates; Fabric applies it unconditionally before admission.
    const lexicalEvidence = evidence.kind === 'lexical' &&
        (!!evidence.matched || evidence.consensus || keywords.match(note.normalize('NFKC').toLowerCase()) > 0)
    if (bundle.facet && bundle.facet !== 'boolean' && !bundle.answerable && !lexicalEvidence) return 'rejected'
    if (evidence.kind === 'semantic') {
        if ((keywords.action && !keywords.action(note)) || excludedByProfile(query, item.profile) ||
            mismatchedAttribute(query, note) || missingVersionEvidence(query, note) || topicOnly(query, note) ||
            (!keywords.review && !keywords.answers(note)) ||
            (evidence.corroborate && !keywords.corroborates(note, 1))) return 'rejected'
        return 'supported'
    }
    if (evidence.kind === 'pair') return keywords.corroborates(note, 2) ? 'supported' : 'rejected'
    if (keywords.answers(note, evidence.matched)) return 'supported'
    // Ignore a soft label only on independent agreement and a verbatim subject.
    if (evidence.consensus && keywords.subject && note.normalize('NFKC').toLowerCase().includes(keywords.subject)
        && keywords.answers(note, 0)) return 'supported'
    return evidence.allowLead ? 'lead' : 'rejected'
}
