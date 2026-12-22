import { memoryHeader } from '@hapi/protocol/memoryReference'
import { memoryBudgets, type MemoryBudget } from '@hapi/protocol/schemas'

const fingerprint = (text: string) => Bun.CryptoHasher.hash('sha256', text, 'hex')

export const header = '\n\n' + memoryHeader + '\n'
export const render = (notes: string[]) => notes.length ? header + notes.map(text => '- ' + text).join('\n') : ''

// Local, versioned approximation. No model or tokenizer loaded on the send path.
export function estimateTokens(text: string) {
    let sum = 0, letters = 0, digits = 0
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
            if (letters++ % 6 === 0) sum++
            digits = 0
            continue
        }
        letters = 0
        if (code >= 48 && code <= 57) {
            if (digits++ % 3 === 0) sum++
            continue
        }
        digits = 0
        if (code === 10 && text.charCodeAt(i - 1) !== 10) sum++
        else if (code > 32) sum += code >= 0x3400 && code <= 0x9fff ? 0.75 : 1
    }
    return Math.round(sum)
}

export type Candidate = { id: string; text: string; scope: string }
export type Recent = { tokens: number; refs: string }
const normalize = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
const plain = (s: string) => normalize(s).replace(/^(?:麻烦你|请帮我|please )/i, '').replace(/[。！!]+$/, '')

// Ignore cosmetic CJK spacing, not identifiers, case, numbers or negation.
const cosmetic = (s: string) => plain(s).replace(/([\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, '$1')
export function fingerprints(note: Candidate) {
    const text = normalize(note.text)
    const base = plain(text)
    const refs = [fingerprint(text)]
    const compact = cosmetic(text)
    if (compact.length >= 4 && compact !== text) refs.push(fingerprint(compact))
    if (base.length >= 20 && base.length >= text.length * 0.9) refs.push(fingerprint(note.scope + '\0' + base))
    return refs
}

export function selectNotes(input: string, notes: Candidate[], budget: MemoryBudget, recent: Recent[], pending: Recent[]) {
    const policy = memoryBudgets[budget]
    // Fixed-length SHA-256 hex keys are comma-separated. Avoid decoding a JSON array per turn.
    let seen = '', spent = 0
    for (const row of pending) {
        seen += ',' + row.refs
        spent += row.tokens
    }
    for (let i = 0; i < recent.length; i++) {
        if (i < policy.repeat) seen += ',' + recent[i].refs
        if (i < 9) spent += recent[i].tokens
    }
    const accepted: string[] = []
    const refs: string[] = []
    const normalizedInput = normalize(input)
    const compactInput = cosmetic(normalizedInput)
    const base = estimateTokens(input)
    const extra = (texts: string[]) => Math.max(0, estimateTokens(input + render(texts)) - base)
    let duplicate = 0, blocked = 0, tokens = 0
    for (const note of notes) {
        const keys = fingerprints(note)
        const compact = cosmetic(note.text)
        if (normalizedInput.includes(normalize(note.text)) || (compact.length >= 4 && compactInput.includes(compact))
            || keys.some(k => seen.includes(k))) {
            duplicate++
            continue
        }
        const next = extra([...accepted, note.text])
        if (accepted.length >= policy.count || Math.ceil(next * 1.15) > policy.single ||
            Math.ceil((next + spent) * 1.15) > policy.rolling) {
            blocked++
            continue
        }
        tokens = next
        seen += ',' + keys.join(',')
        refs.push(...keys)
        accepted.push(note.text)
    }
    return { suffix: render(accepted), refs, tokens, notes: accepted.length, duplicate, blocked,
        avoided: duplicate || blocked ? Math.max(0, extra(notes.map(n => n.text)) - tokens) : 0 }
}
