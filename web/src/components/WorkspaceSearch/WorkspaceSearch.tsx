import * as Dialog from '@radix-ui/react-dialog'
import { CaseSensitive, ChevronRight, Clock3, FileCode2, History, LoaderCircle, Search, WholeWord, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CodeSearchHit } from '@hapi/protocol/apiTypes'
import { useTranslation } from '@/lib/use-translation'
import { basename } from '@/utils/path'
import { SearchResultPreview, type WorkspaceProject } from '../ChatPreviewContext'
import { historyItems, historyKey, saveHistory } from './history'
import { Highlight } from './Match'
import { searchWorkspace, type Mode, type SearchResults } from './search'
import './search.css'

export default function WorkspaceSearch({ project, close }: { project: WorkspaceProject; close: () => void }) {
    const { locale, t } = useTranslation()
    const zh = locale === 'zh-CN'
    const titles = { all: zh ? '全部' : 'All', file: zh ? '文件' : 'Files', text: zh ? '文本' : 'Text', recent: zh ? '最近' : 'Recent' }
    const key = historyKey(project)
    const { api, source } = project
    const { sessionId } = source
    const machine = source.type === 'native-codex' ? source.machineId : undefined
    const [mode, setMode] = useState<Mode>('all')
    const [value, setValue] = useState('')
    const [composing, setComposing] = useState(false)
    const [matchCase, setCase] = useState(false)
    const [word, setWord] = useState(false)
    const [retry, setRetry] = useState(0)
    const [queries, setQueries] = useState(() => historyItems(key, 'queries'))
    const [recent, setRecent] = useState(() => historyItems(key, 'files'))
    const [results, setResults] = useState<SearchResults>()
    const [collapsed, setCollapsed] = useState(new Set<string>())
    const [selection, setSelection] = useState(0)
    const [preview, setPreview] = useState<CodeSearchHit>()
    const input = useRef<HTMLInputElement>(null)
    const list = useRef<HTMLDivElement>(null)
    const position = useRef(0)
    const query = value.trim()
    const local = mode === 'recent' || !query
    const fileMatch = { query, matchCase, word: false }
    const textMatch = { query, matchCase, word }

    useEffect(() => {
        setResults(undefined)
        setCollapsed(new Set())
        setSelection(0)
        position.current = 0
        if (list.current) list.current.scrollTop = 0
        if (composing || !query || mode === 'recent') return
        const controller = new AbortController()
        const timer = setTimeout(() => {
            void searchWorkspace((request, signal) => machine
                ? api.browseCodexSessionFiles(sessionId, machine, request, signal)
                : api.browseSessionFiles(sessionId, request, signal),
            mode, query, matchCase, word, controller.signal).then(data => {
                if (!controller.signal.aborted) setResults(data)
            }, () => { /* Superseded search. */ })
        }, 300)
        return () => { controller.abort(); clearTimeout(timer) }
    }, [api, sessionId, machine, query, mode, matchCase, word, composing, retry])

    const files = useMemo(() => local
        ? recent.filter(path => matchCase ? path.includes(query) : path.toLowerCase().includes(query.toLowerCase())).map(path => ({ path }))
        : results?.files ?? [], [local, recent, query, matchCase, results])
    const groups = Array.from(results?.groups ?? [])
    const textCount = groups.reduce((count, [, hits]) => count + hits.length, 0)
    const visible = [...files, ...groups.flatMap(([path, hits]) => collapsed.has(path) ? [] : hits)]
    const selected = Math.min(selection, visible.length - 1)
    const open = (hit: CodeSearchHit) => {
        position.current = list.current?.scrollTop ?? 0
        setSelection(visible.indexOf(hit))
        if (query && mode !== 'recent') setQueries(saveHistory(key, 'queries', [query, ...queries]))
        setPreview(hit)
    }
    // A Radix portal can attach after the parent layout effect. Restore
    // on the actual scroll element, without issuing another search.
    const attachList = useCallback((node: HTMLDivElement | null) => {
        list.current = node
        if (node) node.scrollTop = position.current
    }, [])
    if (preview) return <SearchResultPreview preview={{
        type: 'file', ...project, path: preview.path, line: preview.line,
        searchMatch: preview.line ? textMatch : undefined
    }} close={() => {
        if (!query) setRecent(historyItems(key, 'files'))
        setPreview(undefined)
    }} />

    function move(delta: number) {
        const index = (selected + delta + visible.length) % visible.length
        setSelection(index)
        list.current?.querySelectorAll<HTMLElement>('[data-hit]')[index]?.scrollIntoView?.({ block: 'nearest' })
    }

    const loading = !local && !results
    const showHistory = !query && mode !== 'recent' && queries.length > 0
    const hint = zh ? '搜索文件、代码、方法名…' : 'Search files, code, methods…'
    const caseLabel = zh ? '区分大小写' : 'Match case'
    const wordLabel = zh ? '全字匹配' : 'Whole word'
    return <Dialog.Root open onOpenChange={next => { if (!next) close() }}>
        <Dialog.Portal>
            <Dialog.Overlay className="ws-shade" />
            <Dialog.Content className="ws-search" aria-describedby={undefined} data-testid="workspace-search"
                onOpenAutoFocus={event => {
                    event.preventDefault()
                    if (position.current && window.matchMedia('(pointer: coarse)').matches) {
                        list.current?.focus({ preventScroll: true })
                    } else input.current?.focus({ preventScroll: true })
                }}>
                <Dialog.Title className="sr-only">{t('session.action.globalSearch')}</Dialog.Title>
                <div className="ws-field">
                    {loading ? <LoaderCircle size={19} className="motion-safe:animate-spin" /> : <Search size={19} />}
                    <input ref={input} value={value} aria-label={t('session.action.globalSearch')} placeholder={hint}
                        autoCapitalize="off" autoComplete="off" spellCheck={false} maxLength={160}
                        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
                        onChange={event => setValue(event.target.value)}
                        onKeyDown={event => {
                            if (event.nativeEvent.isComposing || composing || !visible.length) return
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault()
                                move(event.key === 'ArrowDown' ? 1 : -1)
                            } else if (event.key === 'Enter') {
                                event.preventDefault()
                                open(visible[selected])
                            }
                        }} />
                    {value && <button aria-label={t('sessions.search.clear')} onClick={() => { setValue(''); input.current?.focus() }}><X size={15} /></button>}
                    <Dialog.Close>{t('button.close')}</Dialog.Close>
                </div>
                <div className="ws-tabs">
                    {(['all', 'file', 'text', 'recent'] as const).map(m =>
                        <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{titles[m]}</button>)}
                    <span className="flex-1" />
                    <button title={caseLabel} aria-label={caseLabel} aria-pressed={matchCase} onClick={() => setCase(!matchCase)}><CaseSensitive /></button>
                    {(mode === 'all' || mode === 'text') && <button title={wordLabel} aria-label={wordLabel} aria-pressed={word} onClick={() => setWord(!word)}><WholeWord /></button>}
                </div>
                <div className="ws-list" ref={attachList} tabIndex={-1} aria-busy={loading}>
                    {showHistory && <>
                        <div className="ws-section"><span>{zh ? '最近搜索' : 'Recent searches'}</span>
                            <button onClick={() => setQueries(saveHistory(key, 'queries', []))}>{zh ? '清空' : 'Clear'}</button>
                        </div>
                        {queries.map(item => <div className="ws-history" key={item}>
                            <button onClick={() => { setValue(item); input.current?.focus() }}><History size={15} /><span>{item}</span></button>
                            <button aria-label={(zh ? '移除 ' : 'Remove ') + item} onClick={() =>
                                setQueries(saveHistory(key, 'queries', queries.filter(q => q !== item)))}><X size={15} /></button>
                        </div>)}
                    </>}
                    {files.length > 0 && <div className="ws-section"><span>{local ? (zh ? '最近打开' : 'Recently opened') : titles.file}</span>{files.length}</div>}
                    {files.map(hit => {
                        const name = basename(hit.path)
                        return <button className="ws-file" key={hit.path} data-hit aria-current={visible[selected] === hit} onClick={() => open(hit)}>
                            {local ? <Clock3 size={16} /> : <FileCode2 size={17} />}
                            <span><b><Highlight text={name} match={fileMatch} /></b>
                                <small><Highlight text={hit.path.slice(0, -name.length) || './'} match={fileMatch} /></small></span>
                        </button>
                    })}
                    {textCount > 0 && <div className="ws-section"><span>{zh ? '代码匹配' : 'Code matches'}</span>{textCount}</div>}
                    {groups.map(([path, hits]) => <div key={path}>
                        <button className="ws-group" aria-expanded={!collapsed.has(path)} onClick={() => {
                            const next = new Set(collapsed)
                            if (!next.delete(path)) next.add(path)
                            setCollapsed(next)
                            setSelection(0)
                        }}>
                            <ChevronRight size={15} className={collapsed.has(path) ? '' : 'rotate-90'} />
                            <b>{basename(path)}</b><small>{path.slice(0, -basename(path).length)}</small><span>{hits.length}</span>
                        </button>
                        {!collapsed.has(path) && hits.map(hit =>
                            <button key={hit.line} className="ws-line" data-hit aria-current={visible[selected] === hit}
                                onClick={() => open(hit)}>
                                <span>{hit.line}</span><code><Highlight text={hit.text ?? ''} match={textMatch} /></code>
                            </button>)}
                    </div>)}
                    {results?.failed ? <button className="ws-note" onClick={() => setRetry(retry + 1)}>
                        {zh ? '搜索未完成，点击重试' : 'Search incomplete. Retry'}
                    </button> : results?.truncated ? <div className="ws-note">{zh ? '仅显示部分结果，请缩小搜索范围' : 'Partial results. Narrow your search.'}</div>
                        : !loading && !showHistory && !visible.length && !textCount && <div className="ws-note">
                            {query ? (zh ? '没有匹配项' : 'No matches') : (zh ? '暂无搜索记录' : 'No recent activity')}
                        </div>}
                </div>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
}
