export type Match = { query: string; matchCase: boolean; word: boolean }

export function Highlight({ text, match }: { text: string; match: Match }) {
    if (!match.query) return text
    const escaped = match.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(match.word ? '(?<![\\p{L}\\p{N}_])(' + escaped + ')(?![\\p{L}\\p{N}_])'
        : '(' + escaped + ')', match.matchCase ? 'u' : 'iu')
    const parts = text.split(pattern, 41)
    // Keep a one-character search from creating thousands of DOM nodes.
    return parts.map((part, i) => i === 40 ? text.slice(parts.slice(0, i).join('').length)
        : i % 2 ? <mark key={i} className="rounded-sm bg-amber-300/55 text-inherit">{part}</mark> : part)
}

export function LocatedCode({ text, line, match }: { text: string; line: number; match: Match }) {
    let start = 0
    for (let n = 1; n < line; n++) start = text.indexOf('\n', start) + 1
    const end = text.indexOf('\n', start)
    return <>{text.slice(0, start)}<Highlight text={text.slice(start, end < 0 ? undefined : end)} match={match} />
        {end >= 0 && text.slice(end)}</>
}
