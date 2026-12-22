import { useEffect, useState } from 'react'
import { CaseSensitive, Search as Lens, WholeWord, X } from 'lucide-react'
import { type Browse, type Results, type Jump, type Location, type SymbolEntry, type Target, filename, resolveJump } from './navigation'
import { Glyph, Tool, useLabel } from './ui'

export type SearchMode = 'file' | 'text' | 'recent' | Jump
export type SearchStart = { mode: SearchMode; query?: string; line?: number; column?: number }

export function Search({ start, close, open, browse, recent, path, lines, symbols, version, commit }: {
    start: SearchStart; close: () => void; open: (item: Location) => void; browse: Browse
    recent: string[]; path: string; version?: string; commit?: string; lines: string[]; symbols: SymbolEntry[]
}) {
    const label = useLabel()
    const titles = {
        file: label('文件', 'Files'), text: label('文本', 'Text'), recent: label('最近', 'Recent'),
        super: label('父类声明', 'Super declaration'), definition: label('跳转到定义', 'Definition'), implementation: label('查找实现', 'Implementation'),
        references: label('查找引用', 'References')
    }
    const [query, setQuery] = useState(start.query ?? '')
    const [mode, setMode] = useState(start.mode)
    const [matchCase, setCase] = useState(false)
    const [word, setWord] = useState(false)
    const [result, setResult] = useState<Results>()
    const [error, setError] = useState(false)
    const [selected, setSelected] = useState(0)
    const jump = mode !== 'file' && mode !== 'text' && mode !== 'recent'
    const pick = (hit: Target) => open({
        path: hit.path, line: hit.line, column: hit.column, version: hit.version,
        commit: jump ? commit : undefined
    })
    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        setResult(undefined)
        setError(false)
        setSelected(0)
        const run = async (): Promise<Results> => {
            if (mode === 'recent' || !query) return { hits: recent.filter(p => p.toLowerCase().includes(query.toLowerCase())).map(path => ({ path })) }
            if (mode !== 'file' && mode !== 'text') return resolveJump(browse, { path, version, commit }, lines, symbols, query, start.line ?? 1, start.column, mode, signal)
            const { hits, truncated } = await browse({ action: 'search', mode, query, word, matchCase }, signal)
            return { hits: hits ?? [], truncated }
        }
        const timer = setTimeout(() => {
            run().then(data => {
                if (signal.aborted) return
                if (data.exact && data.hits.length === 1 && !data.truncated) pick(data.hits[0])
                else setResult(data)
            }, () => { if (!signal.aborted) setError(true) })
        }, jump || !query ? 0 : 300)
        return () => { controller.abort(); clearTimeout(timer) }
    }, [mode, query, matchCase, word, browse, start, lines, path, symbols, recent, version, commit])
    const hits = result?.hits ?? []
    return <div className="cv-shade" onClick={event => { if (event.target === event.currentTarget) close() }}>
        <section className="cv-search" onKeyDown={event => {
            if (event.nativeEvent.isComposing || !hits.length) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                setSelected((selected + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length)
            }
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement && hits[selected]) pick(hits[selected])
        }}>
            <header>
                {jump ? <strong>{titles[mode]}</strong> : (['file', 'text', 'recent'] as const).map(m =>
                    <button key={m} aria-pressed={m === mode} onClick={() => setMode(m)}>{titles[m]}</button>)}
                <Tool title={label('关闭搜索', 'Close search')} onClick={close}><X /></Tool>
            </header>
            <div className="cv-input"><Lens /><input autoFocus={!jump} readOnly={jump} value={query} aria-label={titles[mode]} maxLength={160}
                placeholder={label('搜索', 'Search')} onChange={event => setQuery(event.target.value)} />
                {!jump && mode !== 'recent' && <Tool title={label('区分大小写', 'Match case')} aria-pressed={matchCase} onClick={() => setCase(!matchCase)}><CaseSensitive /></Tool>}
                {mode === 'text' && <Tool title={label('全字匹配', 'Whole word')} aria-pressed={word} onClick={() => setWord(!word)}><WholeWord /></Tool>}
            </div>
            <div className="cv-results">
                {!hits.length && <div className="cv-note">{result?.stale ? label('文件已变化，请刷新', 'File changed. Refresh to retry.') : error ? label('搜索失败', 'Search failed') : !result ? '…' : label('没有匹配项', 'No matches')}</div>}
                {jump && result && !result.stale && !commit && !hits.length && <button className="cv-row" onClick={() => setMode('text')}>
                    {label('搜索同名代码', 'Search as text')}
                </button>}
                {hits.map((hit, i) => <button className="cv-row" key={i} aria-current={i === selected}
                    ref={node => { if (i === selected) node?.scrollIntoView?.({ block: 'nearest' }) }} onClick={() => pick(hit)}>
                    <Glyph path={hit.path} /><span>{filename(hit.path)}{hit.line ? ':' + hit.line : ''} <small>{hit.path}</small>
                    {hit.text && <code>{hit.text}</code>}</span>
                </button>)}
                {result?.truncated && <div className="cv-note">{label('仅显示部分结果', 'Partial results')}</div>}
            </div>
        </section>
    </div>
}
