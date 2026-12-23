import type { SymbolEntry } from './navigation'

// Lightweight, conservative outline-based folds. Ignore braces in strings
// and comments. Never omit lines from the underlying source or search index.
export function findFolds(lines: string[], symbols: SymbolEntry[], python: boolean) {
    const ranges = new Map<number, number>()
    if (python) {
        const stack: { line: number; indent: number }[] = []
        let last = 0
        for (const [i, row] of lines.entries()) {
            const indent = row.search(/\S/)
            if (indent < 0) continue
            while (stack.length && stack[stack.length - 1].indent >= indent) {
                const start = stack.pop()!.line
                if (last > start) ranges.set(start, last)
            }
            if (/^\s*(?:async\s+)?(?:def|class)\s+\w+.*:\s*(?:#.*)?$/.test(row)) stack.push({ line: i + 1, indent })
            last = i + 1
        }
        for (const { line } of stack) if (last > line) ranges.set(line, last)
        return ranges
    }
    const heads = new Set(symbols.filter(s => s.kind !== 'F').map(s => s.line))
    const stack: number[] = []
    let quote = ''
    for (const [i, row] of lines.entries()) {
        let start = heads.has(i + 1) ? i + 1 : heads.has(i) && /^\s*\{/.test(row) ? i : 0
        for (let j = 0; j < row.length; j++) {
            const c = row[j], next = row[j + 1]
            if (quote === '/*') {
                if (c === '*' && next === '/') { quote = ''; j++ }
            } else if (quote) {
                if (c === '\\') j++
                else if (c === quote) quote = ''
            } else if (c === '/' && next === '/') break
            else if (c === '/' && next === '*') { quote = '/*'; j++ }
            else if (c === '"' || c === "'" || c === '`') quote = c
            else if (c === '{') { stack.push(start); start = 0 }
            else if (c === '}') {
                const first = stack.pop()
                if (first && first < i + 1) ranges.set(first, i + 1)
                if (heads.has(i + 1)) start = i + 1
            }
        }
        if (quote === '"' || quote === "'") quote = ''
    }
    return ranges
}
