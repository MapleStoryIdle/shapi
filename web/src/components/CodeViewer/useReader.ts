import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { type Browse, type Location, outline } from './navigation'
import { segmentIndex, sourceLayout } from './sourceLayout'
import { useLabel } from './ui'
import { loadReading, saveReading } from './storage'

export function useReader(key: string, browse: Browse, initial?: Location) {
    const label = useLabel()
    const viewport = useRef<HTMLDivElement>(null)
    const [reading, setReading] = useState(() => {
        const saved = loadReading(key)
        if (initial) {
            saved.tabs = [...new Set([...saved.tabs, initial.path])].slice(-12)
            saved.recent = [initial.path, ...saved.recent.filter(p => p !== initial.path)].slice(0, 30)
        }
        return saved
    })
    const [current, setCurrent] = useState<Location>(() => {
        const path = reading.recent.find(p => reading.tabs.includes(p)) ?? reading.tabs[0] ?? ''
        return initial ?? { path, ...reading.positions[path] }
    })
    const [revision, setRevision] = useState(0)
    const [file, setFile] = useState<SessionFileBrowserResponse>()
    const [line, setLine] = useState(current.line ?? 1)
    const [history, setHistory] = useState<{ back: Location[]; next: Location[] }>({ back: [], next: [] })
    const [closed, setClosed] = useState<string[]>([])
    const { path, diff, staged, commit, version } = current
    const text = file?.content ?? ''
    const lines = useMemo(() => text.split(/\r?\n/), [text])
    const layout = useMemo(() => sourceLayout(lines, new Blob([text]).size), [lines, text])
    const large = !layout.styled
    const { segments } = layout
    const page = segmentIndex(segments, current.line, current.column)
    const symbols = useMemo(() => large ? [] : outline(lines), [lines, large])
    const snapshot = () => ({ ...current, line, top: viewport.current?.scrollTop ?? 0, left: viewport.current?.scrollLeft ?? 0 })

    useEffect(() => {
        if (!path) return
        const controller = new AbortController()
        browse(commit ? { action: 'revision', path, commit } : diff ? { action: 'diff', path, staged } : { action: 'read', path }, controller.signal).then(result => {
            if (controller.signal.aborted) return
            if (version && version !== result.version) {
                setFile({ success: false, error: label('目标文件已变化，请刷新后重新定位', 'Target changed. Refresh and locate again.') })
            } else setFile(result)
        }, err => { if (!controller.signal.aborted) setFile({ success: false, error: String(err) }) })
        return () => controller.abort()
    }, [path, diff, staged, commit, revision, browse])

    useLayoutEffect(() => {
        const area = viewport.current
        if (!area || !file) return
        area.scrollTop = current.top ?? 0
        area.scrollLeft = current.left ?? 0
        if (current.line && current.top === undefined) {
            area.querySelector('[data-line="' + current.line + '"]')?.scrollIntoView?.({ block: 'center' })
        }
    }, [file, current])

    useLayoutEffect(() => {
        const area = viewport.current
        const save = () => saveReading(key, reading, path ? {
            ...current, line, top: area?.scrollTop ?? 0, left: area?.scrollLeft ?? 0
        } : undefined)
        window.addEventListener('pagehide', save)
        return () => {
            window.removeEventListener('pagehide', save)
            save()
        }
    }, [reading, current, key, path, line])

    function open(target: Location, travel?: 'back' | 'next' | 'close', tabs = reading.tabs) {
        const previous = snapshot()
        const positions = { ...reading.positions }
        if (path && !diff && !commit) positions[path] = { line, column: current.column, top: previous.top, left: previous.left }
        if (target.path === path && target.version && file?.version !== target.version) return
        const next = target.path && !target.line && !target.diff && !target.commit && target.top === undefined
            ? { ...positions[target.path], ...target } : target
        if (travel !== 'close' && path) {
            setHistory({
                back: travel === 'back' ? history.back.slice(0, -1) : [...history.back, previous].slice(-100),
                next: travel === 'back' ? [...history.next, previous] : travel === 'next' ? history.next.slice(0, -1) : []
            })
        }
        if (target.path !== path || target.diff !== diff || target.staged !== staged || target.commit !== commit) setFile(undefined)
        setCurrent(next)
        setLine(next.line ?? 1)
        setReading({
            ...reading, positions,
            tabs: target.path ? [...new Set([...tabs, target.path])].slice(-12) : tabs,
            recent: target.path ? [target.path, ...reading.recent.filter(p => p !== target.path)].slice(0, 30) : reading.recent
        })
    }

    function close(remove: string[]) {
        const tabs = reading.tabs.filter(p => !remove.includes(p))
        setClosed([...closed, ...remove].slice(-12))
        if (remove.includes(path)) open({ path: reading.recent.find(p => tabs.includes(p)) ?? '' }, 'close', tabs)
        else setReading({ ...reading, tabs })
    }

    function reopen() {
        const path = closed.at(-1)
        if (path) {
            setClosed(closed.slice(0, -1))
            open({ path })
        }
    }

    function refresh() {
        setCurrent({ ...snapshot(), version: undefined })
        setFile(undefined)
        setRevision(n => n + 1)
    }

    function favorite() {
        const items = reading.favorites
        setReading({ ...reading, favorites: items.includes(path) ? items.filter(p => p !== path) : [path, ...items].slice(0, 100) })
    }
    return { segments, page, viewport, history, reading, current, file, text, lines, large, symbols, line, setLine, open, close, reopen, closed, refresh, revision, favorite }
}
