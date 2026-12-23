import { useCallback, useEffect, useState, type RefObject } from 'react'

type Selection = { start: number; end: number; text: string }

export function useSourceSelection(viewport: RefObject<HTMLDivElement | null>, lines: string[]) {
    const [selected, set] = useState<Selection>()
    useEffect(() => {
        set(undefined)
        function update() {
            const selection = window.getSelection()
            const area = viewport.current
            if (!selection?.rangeCount || selection.isCollapsed || !area) return
            const range = selection.getRangeAt(0)
            if (!area.contains(range.commonAncestorContainer)) return
            const row = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-line]')
            const start = Number(row(range.startContainer)?.dataset.line)
            const end = Number(row(range.endContainer)?.dataset.line)
            if (!start || !end) return
            const text = selection.toString()
            if (text.trim()) set({ start, end, text })
        }
        document.addEventListener('selectionchange', update)
        return () => document.removeEventListener('selectionchange', update)
    }, [viewport, lines])
    const select = useCallback((line: number) => {
        window.getSelection()?.removeAllRanges()
        if (selected && selected.start === line && selected.end === line) return set(undefined)
        const start = Math.min(selected?.start ?? line, line)
        const end = Math.max(selected?.start ?? line, line)
        set({ start, end, text: lines.slice(start - 1, end).join('\n') })
    }, [selected, lines])
    function clear() {
        set(undefined)
        window.getSelection()?.removeAllRanges()
    }
    return { selected, select, clear }
}
