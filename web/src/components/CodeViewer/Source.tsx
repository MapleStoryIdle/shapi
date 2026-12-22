import { Highlight, type Match } from '../WorkspaceSearch/Match'
import { memo, useEffect, useMemo, useState } from 'react'
import type { Segment } from './sourceLayout'
import { useLabel } from './ui'
import { findFolds } from './folds'
import { filename, type Location, type SymbolEntry } from './navigation'

type Part = { content: string; color?: string }
const colors: Record<string, string> = {
    '#F97583': '#cf8e6d', '#B392F0': '#56a8f5', '#9ECBFF': '#6aab73',
    '#79B8FF': '#2aacb8', '#FFAB70': '#c77dbb', '#6A737D': '#7a7e85',
    '#E1E4E8': '#bcbec4'
}

function markedText(text: string, pattern: RegExp, limit: number) {
    // A common one-character query must not create tens of thousands of marks.
    return text.split(pattern, limit + 1).map((part, i, parts) => i === limit
        ? text.slice(parts.slice(0, i).join('').length) : i % 2 ? <mark key={i}>{part}</mark> : part)
}

export const Source = memo(function Source({ path, lines, large, segment, searchMatch, mark, exact, symbols, current, selected, onSelect }: {
    symbols: SymbolEntry[]; current: Location; selected?: { start: number; end: number }; onSelect: (line: number) => void
    searchMatch?: Match
    path: string; lines: string[]; large: boolean; mark: string; segment: Segment; exact: boolean
}) {
    const label = useLabel()
    const folds = useMemo(() => large ? new Map<number, number>() : findFolds(lines, symbols, path.endsWith('.py')), [lines, symbols, large, path])
    const [closed, setClosed] = useState(new Set<number>())
    const [location, setLocation] = useState(current)
    if (location !== current) {
        setLocation(current)
        if (current.line && closed.size) setClosed(new Set([...closed].filter(n => current.line! <= n || current.line! > folds.get(n)!)))
    }
    let hiddenThrough = 0
    const pattern = mark ? new RegExp('(' + mark.replace(/[.*+?^$}{()|[\]\\]/g, '\\$&') + ')', exact ? '' : 'i') : undefined
    const [highlight, setHighlight] = useState<{ lines: string[]; tokens: Part[][] }>()
    useEffect(() => {
        if (large) return
        let live = true
        void import('@/lib/shiki').then(async ({ getHighlighter, resolveLanguage }) => {
            if (!live) return
            const lang = resolveLanguage(filename(path).split('.').pop())
            const highlighter = await getHighlighter(lang)
            if (!live || !highlighter.getLoadedLanguages().includes(lang)) return
            const { tokens } = highlighter.codeToTokens(lines.join('\n'), { lang, theme: 'github-dark' })
            if (tokens.reduce((n, row) => n + row.length, 0) <= 6500) setHighlight({ lines, tokens })
        }).catch(() => { /* Fall back to plain selectable text. */ })
        return () => { live = false }
    }, [large, lines, path])
    const tokens = highlight?.lines === lines ? highlight.tokens : undefined
    return <div className="cv-lines">
        {lines.slice(segment.start - 1, segment.end).map((row, i) => {
            const text = row.slice(segment.offset, segment.limit)
            const n = segment.start + i
            if (n <= hiddenThrough) return null
            const end = folds.get(n)
            const folded = !!end && closed.has(n)
            if (folded) hiddenThrough = end
            const marked = selected ? n >= selected.start && n <= selected.end
                : current.line && current.lineEnd && n >= current.line && n <= current.lineEnd
            const indent = large ? 0 : text.match(/^\s+/)?.[0].replaceAll('\t', '    ').length ?? 0
            return <div key={i} data-line={n} data-marked={marked || undefined}>
                <button type="button" className="cv-number" data-number={n} tabIndex={-1} aria-label={label('选择行 ', 'Select line ') + n}
                    onClick={event => { event.stopPropagation(); onSelect(n) }} />
                {end && <button type="button" className="cv-fold" aria-expanded={!folded}
                    aria-label={(folded ? label('展开行 ', 'Expand line ') : label('折叠行 ', 'Fold line ')) + n}
                    onClick={event => {
                        event.stopPropagation()
                        const next = new Set(closed)
                        if (!next.delete(n)) next.add(n)
                        setClosed(next)
                    }} />}
                <code data-offset={segment.offset || undefined} data-folded={folded || undefined} style={indent >= 4 ? { backgroundSize: indent + 'ch 100%' } : undefined}>
                    {searchMatch && n === current.line ? <Highlight text={text} match={searchMatch} />
                        : pattern && pattern.test(text) ? markedText(text, pattern, large ? 2 : 20) : tokens?.[n - 1]?.map((part, j) =>
                        <span key={j} style={{ color: colors[part.color?.toUpperCase() ?? ''] ?? part.color }}>{part.content}</span>
                    ) ?? text}{'\n'}
                </code>
            </div>
        })}
    </div>
})
