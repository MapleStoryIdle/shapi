// A bounded lexical pass, not a compiler. Positions use the same UTF-16 columns as the DOM.
export type Token = { word: string; line: number; column: number; scope: number; pair: number }
export type Unit = { path: string; version: string; tokens: Token[]; incomplete: boolean }
export type Point = { unit: Unit; at: number }

const ident = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u
export const isName = (word: string | undefined): word is string => !!word && ident.test(word)

export function tokenize(path: string, content: string, version: string): Unit {
    const tokens: Token[] = []
    const stack: number[] = []
    const pattern = /\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\\n])*(?:"|$)|'(?:\\[\s\S]|[^'\\\n])*(?:'|$)|\x60(?:\\[\s\S]|[^\x60\\])*(?:\x60|$)|[\p{ID_Start}_$][\p{ID_Continue}$]*|\d+[lL]?|=>|./gu
    let line = 1
    let row = 0
    let scope = -1
    let incomplete = false
    for (const match of content.matchAll(pattern)) {
        if (tokens.length >= 30000 || stack.length > 256) {
            incomplete = true
            break
        }
        const text = match[0]
        if (!/^\s|^\/[/\*]/.test(text)) {
            // Never use string bodies as identifiers or return them in a signature.
            const word = /^['"\x60]/.test(text) ? text.slice(0, 512) : text
            const at = tokens.length
            const token = { word, line, column: match.index - row, scope, pair: -1 }
            if (['{', '(', '['].includes(word)) {
                stack.push(at)
                if (word === '{') scope = at
            } else if (['}', ')', ']'].includes(word)) {
                const start = stack.pop()
                if (start === undefined || '({['.indexOf(tokens[start].word) !== ')}]'.indexOf(word)) incomplete = true
                else {
                    tokens[start].pair = at
                    token.pair = start
                    if (word === '}') scope = tokens[start].scope
                }
            }
            tokens.push(token)
        }
        for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
            row = match.index + i + 1
            line++
        }
    }
    return { path, version, tokens, incomplete: incomplete || stack.length > 0 }
}

// Split at outer commas only. Unknown or incomplete arguments must not resolve an overload.
export function parameters(t: Token[], open: number): string[][] | undefined {
    const end = t[open]?.pair
    if (!end || end < open || end - open > 512) return
    if (end === open + 1) return []
    const params: string[][] = [[]]
    let depth = 0
    for (let i = open + 1; i < end; i++) {
        const word = t[i].word
        if (word === '<') depth++
        if (word === '>') depth--
        if (word === ',' && !depth) params.push([])
        else params[params.length - 1].push(word)
        if (t[i].pair > i) i = t[i].pair
    }
    return depth ? undefined : params
}

export function enclosing(t: Token[], at: number) {
    const scopes = new Set<number>([-1])
    for (let s = t[at].scope; s >= 0; s = t[s].scope) scopes.add(s)
    return scopes
}

// Only direct bindings in the visible scope, never another method's local.
export function localBinding(t: Token[], at: number): number | undefined {
    const scopes = enclosing(t, at)
    for (let i = at - 1; i > 0; i--) {
        if (!scopes.has(t[i].scope) || t[i].word !== t[at].word) continue
        if (['let', 'const', 'var', 'function', 'class', 'type', 'interface', 'enum'].includes(t[i - 1].word)) return i
    }
    return undefined
}
