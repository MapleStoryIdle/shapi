import { cn } from '@/lib/utils'

// In wrapped mode compress only the indent shared by an entire hunk. Keep
// the actual whitespace in the DOM for selection and preserve relative depth.
function commonIndent(lines: string[], start: number): string {
    let indent = Infinity
    for (let i = start; i < lines.length && !lines[i].startsWith('@@'); i++) {
        const line = lines[i]
        const match = /^[ +-]( *)[^ ]/.exec(line)
        if (!match) continue
        indent = Math.min(indent, match[1].length)
        if (indent < 8) return ''
    }
    return Number.isFinite(indent) ? ' '.repeat(indent) : ''
}

export function FilePatch({ diff, wrap }: { diff: string; wrap?: boolean }) {
    const lines = diff.split('\n')
    if (!lines.at(-1)) lines.pop()
    const detail = wrap !== undefined
    let indent = ''
    return (
        <pre tabIndex={0} className={cn('min-w-0 max-w-full font-mono text-xs leading-5',
            detail ? 'rounded-xl border border-[var(--app-divider)] bg-[var(--app-bg)] [tab-size:4]'
                : 'max-h-[36dvh] rounded-lg border border-[var(--app-border)] bg-[var(--app-code-bg)] py-1',
            wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'overflow-auto')}>
            <code className={wrap ? 'block' : 'block w-max min-w-full'}>
                {lines.map((line, index) => {
                    const hunk = line.startsWith('@@')
                    if (wrap && (hunk || index === 0)) indent = commonIndent(lines, hunk ? index + 1 : index)
                    const compact = indent && !hunk && line.startsWith(indent, 1)
                    return <span key={index}
                        className={cn('block min-h-5 px-2',
                            detail && 'first:rounded-t-[11px] last:rounded-b-[11px]',
                            wrap && !hunk && 'pl-[calc(0.5rem+2ch)] -indent-[2ch]',
                            line.startsWith('+') && !line.startsWith('+++ ') && 'bg-[var(--app-diff-added-bg)] text-[var(--app-diff-added-text)]',
                            line.startsWith('-') && !line.startsWith('--- ') && 'bg-[var(--app-diff-removed-bg)] text-[var(--app-diff-removed-text)]',
                            hunk && 'text-[var(--app-hint)]',
                            hunk && detail && 'bg-[color-mix(in_srgb,var(--app-link)_6%,var(--app-bg))] py-1 text-[11px]')}>
                        {compact ? <>
                            {line[0]}<span className="inline-block w-[2ch] overflow-hidden whitespace-pre align-top indent-0">{indent}</span>{line.slice(indent.length + 1)}
                        </> : line}
                    </span>
                })}
            </code>
        </pre>
    )
}

