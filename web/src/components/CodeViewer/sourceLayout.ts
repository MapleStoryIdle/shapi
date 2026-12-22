export type Segment = { start: number; end: number; offset: number; limit?: number }

export function sourceLayout(lines: string[], bytes: number) {
    const styled = lines.length <= 400 && bytes <= 32 * 1024 && !lines.some(row => row.length > 1000)
    const segments: Segment[] = []
    if (lines.length <= 2000 && bytes <= 256 * 1024 && !lines.some(row => row.length > 5000)) {
        return { styled, segments: [{ start: 1, end: lines.length, offset: 0 }] }
    }
    let start = 1
    let size = 0
    function flush(end: number) {
        if (end >= start) segments.push({ start, end, offset: 0 })
        start = end + 1
        size = 0
    }
    for (let i = 0; i < lines.length; i++) {
        const row = lines[i]
        if (i + 1 - start >= 300 || size + row.length > 65536) flush(i)
        if (row.length <= 16384) {
            size += row.length
            continue
        }
        flush(i)
        for (let offset = 0; offset < row.length;) {
            let limit = Math.min(offset + 16384, row.length)
            if (limit < row.length && /[\uDC00-\uDFFF]/.test(row[limit])) limit--
            segments.push({ start: i + 1, end: i + 1, offset, limit })
            offset = limit
        }
        start = i + 2
    }
    flush(lines.length)
    return { styled, segments }
}

export function segmentIndex(segments: Segment[], line = 1, column = 0): number {
    const index = segments.findIndex(s => s.end >= line && (s.limit === undefined || s.start > line || column < s.limit))
    return index === -1 ? segments.length - 1 : index
}

// Use the original UTF-16 offset, even if Shiki or search marks split the word into separate nodes.
export function wordAt(row: string, index: number) {
    if (index < 0 || index >= row.length) return
    const part = /[\p{ID_Continue}$]/u
    let start = index
    let end = index
    while (start > 0 && index - start <= 160 && part.test(row[start - 1])) start--
    while (end < row.length && end - start <= 160 && part.test(row[end])) end++
    const name = row.slice(start, end)
    if (end > index && name.length <= 160 && /^[\p{ID_Start}_$]/u.test(name)) return { name, column: start }
    return undefined
}

export function clickedWord(code: HTMLElement, row: string, x: number, y: number) {
    const doc = code.ownerDocument
    const caret = doc.caretPositionFromPoint?.(x, y)
    const range = caret ? null : doc.caretRangeFromPoint?.(x, y)
    const node = caret?.offsetNode ?? range?.startContainer
    const offset = caret?.offset ?? range?.startOffset
    if (!node || offset === undefined || !code.contains(node)) return
    const before = doc.createRange()
    before.selectNodeContents(code)
    before.setEnd(node, offset)
    const column = before.toString().length + Number(code.dataset.offset ?? 0)
    // Caret APIs snap to the nearest insertion point, including clicks in the empty gutter.
    if (node.nodeType !== Node.TEXT_NODE) return
    for (const i of [offset, offset - 1]) {
        if (i < 0 || i >= (node.textContent?.length ?? 0)) continue
        before.setStart(node, i)
        before.setEnd(node, i + 1)
        const rect = before.getBoundingClientRect()
        if (rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom) {
            return wordAt(row, column + i - offset)
        }
    }
    return undefined
}
