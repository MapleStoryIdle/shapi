const warning = "Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set."
const traceHint = '(Use `node --trace-warnings ...` to show where the warning was created)'
const bunFrame = /^ +at (?:emitWarning|warnOnDeactivatedColors|getColorDepth|shouldColorize|refresh|internal:util\/colors|anonymous|internal:assert\/assertion_error|loadAssertionError) \((?:unknown|internal:tty|internal:util\/colors|internal:assert\/assertion_error|node:assert):\d+:\d+\)$/

// Only normalize SGR for comparison. Never rewrite the retained lines or consume
// arbitrary stack frames, even if an unrelated error follows the warning.
function plain(line: string): string {
    return line.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r?\n$/, '')
}

export function compactColorWarnings(value: string | null) {
    if (!value) return null
    const first = value.indexOf('NO_COLOR')
    if (first < 0 || !value.includes('NO_COLOR', first + 8)) return null
    const lines = value.split(/(?<=\n)/)
    const seen = new Set<string>()
    let count = 0
    const kept: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (!line.includes('NO_COLOR')) {
            kept.push(line)
            continue
        }
        const header = plain(line)
        const node = header.match(/^\(node:\d+\) (.*)$/)?.[1] === warning
        const bun = header === warning && /^ +at emitWarning \(unknown:\d+:\d+\)$/.test(plain(lines[i + 1] ?? ''))
            && /^ +at warnOnDeactivatedColors \(internal:tty:\d+:\d+\)$/.test(plain(lines[i + 2] ?? ''))
        const kind = node ? 'node' : bun ? 'bun' : null
        if (!kind || !seen.has(kind)) {
            if (kind) seen.add(kind)
            kept.push(line)
            continue
        }
        count++
        if (node && plain(lines[i + 1] ?? '') === traceHint) i++
        if (bun) {
            while (i + 1 < lines.length && bunFrame.test(plain(lines[i + 1]))) i++
        }
    }
    return count ? { text: kept.join(''), count } : null
}
