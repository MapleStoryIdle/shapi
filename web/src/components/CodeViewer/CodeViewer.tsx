import { rememberFile } from '../WorkspaceSearch/history'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ArrowLeft, ArrowRight, CaseSensitive, Check, ChevronDown, ChevronRight, ChevronUp, ChevronsDownUp,
    Crosshair, Ellipsis, Eye, Folder, GitBranch, ListTree, LockKeyhole, RefreshCw, Search as Lens, Star, X } from 'lucide-react'
import type { ChatFilePreview } from '../ChatPreviewContext'
import { DiffDisplay } from '../DiffDisplay'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { buildGitStatusFiles, parseStatusSummaryV2 } from '@/lib/gitParsers'
import { type Browse, type Location, filename, outline, parents, relativeFile } from './navigation'
import { ProjectTree, hiddenDirectory } from './ProjectTree'
import { Search, type SearchStart } from './Search'
import { FileHistory } from './FileHistory'
import { useSourceSelection } from './selection'
import { quoteCode } from './codeQuote'
import { Source } from './Source'
import { Glyph, Tool, useLabel } from './ui'
import { clickedWord } from './sourceLayout'
import { useReader } from './useReader'
import './viewer.css'

type Props = { preview: ChatFilePreview; fromSearch?: boolean; close: () => void; onQuoted?: () => void }
type Panel = 'project' | 'structure' | 'favorites' | 'git'
type Menu = { type: 'options' } | { type: 'tab'; path: string } | { type: 'symbol'; name: string; line: number; column: number; x: number; y: number }

export default function CodeViewer({ preview, close, onQuoted, fromSearch }: Props) {
    const { source, workspacePath } = preview
    const scope = JSON.stringify([source.type, source.type === 'native-codex' ? source.machineId : '', source.sessionId, workspacePath])
    return <Workspace key={scope} storageKey={'shapi-code:' + scope} preview={preview} close={close} onQuoted={onQuoted} fromSearch={fromSearch} />
}

function Workspace({ preview, close, storageKey, onQuoted, fromSearch }: Props & { storageKey: string }) {
    const { api, source, workspacePath = '' } = preview
    const label = useLabel()
    const { copy, copied } = useCopyToClipboard()
    const root = filename(workspacePath || '') || 'Project'
    const sessionId = source.sessionId
    const machineId = source.type === 'native-codex' ? source.machineId : undefined
    const browse = useMemo<Browse>(() => async (request, signal) => {
        const result = machineId
            ? await api.browseCodexSessionFiles(sessionId, machineId, request, signal)
            : await api.browseSessionFiles(sessionId, request, signal)
        if (!result.success) throw new Error(result.error || 'Unavailable')
        return result
    }, [api, sessionId, machineId])
    const reader = useReader(storageKey, browse, preview.path ? {
        path: relativeFile(preview.path, workspacePath ?? ''), line: preview.line, lineEnd: preview.lineEnd
    } : undefined)
    const { file, text, lines, large, symbols, current, line, history, reading, viewport } = reader
    const { path, diff, commit } = current
    useEffect(() => {
        if (file?.success && !commit && !diff) rememberFile(preview, path)
    }, [file, path, preview, commit, diff])
    const { selected, select, clear } = useSourceSelection(viewport, lines)
    const [gitInfo, setGitInfo] = useState<{ line?: number }>()
    const [askError, setAskError] = useState(false)
    const [reviewed, setReviewed] = useState(new Set<string>())
    const { page, segments } = reader
    const [panel, setPanel] = useState<Panel | null>(() => path && window.innerWidth <= 760 ? null : 'project')
    const structure = useMemo(() => panel === 'structure' && large && lines.length <= 10000
        ? outline(lines) : symbols, [panel, large, lines, symbols])
    const [expanded, setExpanded] = useState(() => new Set(parents(path)))
    const [showAll, setAll] = useState(() => parents(path).some(p => hiddenDirectory.test(filename(p))))
    const [width, setWidth] = useState(266)
    const [font, setFont] = useState(14)
    const [wrap, setWrap] = useState(false)
    const [filter, setFilter] = useState('')
    const [menu, setMenu] = useState<Menu>()
    const [search, setSearch] = useState<SearchStart>()
    const [find, setFind] = useState<'find' | 'line'>()
    const [value, setValue] = useState('')
    const [exact, setExact] = useState(false)
    const [term, setTerm] = useState('')
    const [git, setGit] = useState<ReturnType<typeof buildGitStatusFiles> | null>()
    const lastShift = useRef(0)
    const tabs = useRef<HTMLDivElement>(null)
    const titles = {
        project: label('项目', 'Project'), structure: label('结构', 'Structure'),
        favorites: label('收藏', 'Favorites'), git: label('变更', 'Changes')
    }
    const tools = { project: Folder, structure: ListTree, favorites: Star, git: GitBranch }
    const changes = useMemo(() => [...git?.stagedFiles ?? [], ...git?.unstagedFiles ?? []], [git])
    const changed = useMemo(() => new Map(changes.map(item => [item.fullPath, item.status])), [changes])
    useEffect(() => {
        if (find !== 'find' || !value) {
            setTerm('')
            return
        }
        const timer = setTimeout(() => setTerm(value), 180)
        return () => clearTimeout(timer)
    }, [find, value])
    function matchingLines(query: string) {
        if (!query) return []
        const word = exact ? query : query.toLowerCase()
        const found: number[] = []
        lines.forEach((row, i) => {
            if ((exact ? row : row.toLowerCase()).includes(word)) found.push(i + 1)
        })
        return found
    }
    const matches = useMemo(() => matchingLines(term), [term, exact, lines])
    useEffect(() => {
        if (panel !== 'git' || git !== undefined) return
        let live = true
        browse({ action: 'changes', path: '' }).then(result => {
            if (live) setGit(result.isGitRepository ? buildGitStatusFiles(parseStatusSummaryV2(result.status ?? ''), result.unstaged ?? '', result.staged ?? '') : null)
        }, () => { if (live) setGit(null) })
        return () => { live = false }
    }, [browse, reader.revision, panel, git])
    useEffect(() => {
        tabs.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
        setFind(undefined)
    }, [path])
    useEffect(() => {
        const area = viewport.current
        const row = area?.querySelector('[data-line="' + line + '"]')
        row?.classList.add('cv-current')
        return () => row?.classList.remove('cv-current')
    }, [file, line, viewport])

    function open(item: Location, travel?: 'back' | 'next') {
        clear()
        setGitInfo(undefined)
        setSearch(undefined)
        setMenu(undefined)
        if (window.innerWidth <= 760) setPanel(null)
        reader.open(item, travel)
    }
    function turnPage(index: number) {
        const segment = segments[index]
        reader.open({ path, commit, line: segment.start, column: segment.offset, top: 0 })
    }
    function move(to: 'back' | 'next') {
        const item = history[to].at(-1)
        if (item) open(item, to)
    }
    function expand(dir: string) {
        const next = new Set(expanded)
        if (!next.delete(dir)) next.add(dir)
        setExpanded(next)
    }
    function reveal(dir?: string) {
        const folders = parents(path)
        setExpanded(new Set([...expanded, ...folders, ...(dir ? [dir] : [])]))
        if (folders.some(p => hiddenDirectory.test(filename(p)))) setAll(true)
        setPanel('project')
        requestAnimationFrame(() => document.querySelector('.cv-list [aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' }))
    }
    function startFind(mode: 'find' | 'line') {
        setMenu(undefined)
        setFind(mode)
        setValue('')
    }
    function locate(reverse = false) {
        const found = find === 'line' || term === value ? matches : matchingLines(value)
        const n = find === 'line' ? Number(value) : reverse
            ? found.filter(n => n < line).at(-1) ?? found.at(-1)
            : found.find(n => n > line) ?? found[0]
        if (n && Number.isInteger(n) && n <= lines.length && n > 0) {
            const row = lines[n - 1]
            const column = find === 'line' ? 0 : exact ? row.indexOf(value) : row.toLowerCase().indexOf(value.toLowerCase())
            open({ path, line: n, column, commit })
            if (find === 'line') setFind(undefined)
        }
    }
    function symbol(event: MouseEvent, context = false) {
        if (window.getSelection()?.toString()) return
        if (selected) clear()
        const element = event.target
        if (!(element instanceof Element)) return
        const n = Number(element.closest<HTMLElement>('[data-line]')?.dataset.line)
        const code = element.closest<HTMLElement>('code')
        if (n) reader.setLine(n)
        if (!code || !n || diff || !lines[n - 1]) return
        const word = clickedWord(code, lines[n - 1], event.clientX, event.clientY)
        if (!word) return
        const { name, column } = word
        if (event.metaKey || event.ctrlKey) {
            setSearch({ mode: event.altKey ? 'implementation' : 'definition', query: name, line: n, column })
        } else if (context || window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 760) {
            if (window.getSelection()?.toString()) return
            event.preventDefault()
            setMenu({ type: 'symbol', name, line: n, column, x: event.clientX, y: event.clientY })
        }
    }
    function dismiss() {
        if (gitInfo) setGitInfo(undefined)
        else if (search) setSearch(undefined)
        else if (menu) setMenu(undefined)
        else if (selected) clear()
        else if (find) setFind(undefined)
        else close()
    }
    const jumpModes = commit ? ['definition'] as const : path.endsWith('.java') && file?.version
        ? ['definition', 'implementation', 'super', 'references'] as const
        : ['definition', 'implementation', 'references'] as const
    const closeText = label('关闭', 'Close')
    const viewer = label('代码浏览器', 'Code Viewer')
    const openSearch = () => setSearch({ mode: 'file' })
    const menuPath = menu?.type === 'tab' ? menu.path : path
    const active = reading.favorites.includes(path)
    const changeKey = (item: typeof changes[number]) => JSON.stringify([item.fullPath, item.isStaged])
    const review = (item: typeof changes[number]) => {
        const key = changeKey(item)
        const next = new Set(reviewed)
        if (!next.delete(key)) next.add(key)
        setReviewed(next)
    }
    const showChange = (item: typeof changes[number]) => open({
        path: item.fullPath, diff: item.status !== 'untracked', staged: item.isStaged
    })
    const nextChange = changes.find(item => !reviewed.has(changeKey(item)) && (item.fullPath !== path || item.isStaged !== current.staged))
    const blame = (n: number) => { setMenu(undefined); setGitInfo({ line: n }) }
    useEffect(() => setAskError(false), [selected])
    function ask() {
        if (!selected || !quoteCode(source, path, selected.start, selected.end, selected.text, commit)) {
            setAskError(true)
            return
        }
        clear()
        ;(onQuoted ?? close)()
    }

    return <Dialog.Root open onOpenChange={next => { if (!next) close() }}><Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="cv" data-testid="code-viewer"
            onEscapeKeyDown={event => { event.preventDefault(); dismiss() }}
            onKeyDown={event => {
                if (gitInfo || search || event.nativeEvent.isComposing) return
                const mod = event.ctrlKey || event.metaKey
                if (event.key === 'Shift' && !event.repeat) {
                    if (Date.now() - lastShift.current < 350) openSearch()
                    lastShift.current = Date.now()
                } else lastShift.current = 0
                if (mod && event.key.toLowerCase() !== 'p' && (!path || diff)) return
                if (mod && ['f', 'g', 'p'].includes(event.key.toLowerCase())) {
                    event.preventDefault()
                    if (event.key.toLowerCase() === 'p') openSearch()
                    else startFind(event.key.toLowerCase() === 'g' ? 'line' : 'find')
                }
                if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                    event.preventDefault()
                    move(event.key === 'ArrowLeft' ? 'back' : 'next')
                }
            }}>
            <Dialog.Title className="sr-only">{viewer}</Dialog.Title>
            <header className="cv-header">
                {fromSearch && <Tool title={label('返回搜索结果', 'Back to search results')} onClick={close}><ArrowLeft /></Tool>}
                <b className="cv-badge">{root.slice(0, 2).toUpperCase()}</b>
                <strong title={workspacePath ?? ''}>{root}</strong>
                {git?.branch && <span className="cv-branch"><GitBranch />{git.branch}</span>}
                <div className="cv-space" />
                <Tool title={label('后退', 'Back')} disabled={!history.back.length} onClick={() => move('back')}><ArrowLeft /></Tool>
                <Tool title={label('前进', 'Forward')} disabled={!history.next.length} onClick={() => move('next')}><ArrowRight /></Tool>
                <Tool title={label('全局搜索', 'Search everywhere')} onClick={openSearch}><Lens /></Tool>
                <Tool title={label('刷新', 'Refresh')} onClick={() => { clear(); setReviewed(new Set()); setGit(undefined); reader.refresh() }}><RefreshCw /></Tool>
                <Tool title={label('更多', 'More')} onClick={() => setMenu({ type: 'options' })}><Ellipsis /></Tool>
                <Tool title={closeText} onClick={close}><X /></Tool>
            </header>
            <div className="cv-body">
                <nav className="cv-tools">
                    {(Object.keys(tools) as Panel[]).map(id => {
                        const Icon = tools[id]
                        return <Tool key={id} title={titles[id]} aria-pressed={panel === id} onClick={() => setPanel(panel === id ? null : id)}>
                            <Icon /><span>{titles[id]}</span>
                        </Tool>
                    })}
                </nav>
                {panel && <>
                    <div className="cv-curtain" onClick={() => setPanel(null)} />
                    <aside style={{ width }}>
                        <header><strong>{titles[panel]}</strong><div className="cv-space" />
                            {panel === 'git' && !!changes.length && <>
                                <small>{reviewed.size}/{changes.length}</small>
                                <Tool title={label('下一个未查看', 'Next unreviewed')} disabled={!nextChange}
                                    onClick={() => nextChange && showChange(nextChange)}><ArrowRight /></Tool>
                            </>}
                            {panel === 'project' && <>
                                <Tool title={label('显示构建目录', 'Show build directories')} aria-pressed={showAll} onClick={() => setAll(!showAll)}><Eye /></Tool>
                                <Tool title={label('定位当前文件', 'Locate file')} onClick={() => reveal()}><Crosshair /></Tool>
                                <Tool title={label('折叠全部', 'Collapse all')} onClick={() => setExpanded(new Set())}><ChevronsDownUp /></Tool>
                            </>}
                            <Tool title={label('隐藏面板', 'Hide panel')} onClick={() => setPanel(null)}><X /></Tool>
                        </header>
                        {panel === 'structure' && <div className="cv-input"><Lens /><input placeholder={label('筛选', 'Filter')} value={filter} onChange={e => setFilter(e.target.value)} /></div>}
                        <div className="cv-list">
                            {panel === 'project' && <ProjectTree key={reader.revision} active={path} expanded={expanded} toggle={expand}
                                open={path => open({ path })} browse={browse} showAll={showAll} changes={changed} />}
                            {panel === 'structure' && (structure.length ? structure.filter(s => s.name.toLowerCase().includes(filter.toLowerCase())).map(s =>
                                <button key={s.line} className="cv-row" onClick={() => open({ path, line: s.line, commit })}>
                                    <b className={'cv-glyph ' + s.kind}>{s.kind}</b><span>{s.name}{s.kind === 'M' && '()'}</span><small>{s.line}</small>
                                </button>) : <div className="cv-note">{label('暂无结构', 'No symbols')}</div>)}
                            {panel === 'favorites' && (reading.favorites.length ? reading.favorites.map(p =>
                                <button key={p} className="cv-row" title={p} onClick={() => open({ path: p })}><Glyph path={p} /><span>{p}</span></button>
                            ) : <div className="cv-note">{label('暂无收藏', 'No favorites')}</div>)}
                            {panel === 'git' && (changes.length ? changes.map(item =>
                                <div key={changeKey(item)} className="cv-review">
                                    <Tool title={label('已查看 ', 'Reviewed ') + item.fullPath + (item.isStaged ? ' · Index' : '')}
                                        aria-pressed={reviewed.has(changeKey(item))} onClick={() => review(item)}>
                                        <span>{reviewed.has(changeKey(item)) && <Check />}</span>
                                    </Tool>
                                    <button className="cv-row" title={item.fullPath} onClick={() => showChange(item)}>
                                        <Glyph path={item.fullPath} /><span data-change={item.status}>{item.fileName}</span>
                                        {item.isStaged && <Check />}<small>+{item.linesAdded} −{item.linesRemoved}</small>
                                    </button>
                                </div>
                            ) : <div className="cv-note">{git === undefined ? '…' : git ? label('没有变更', 'No changes') : label('Git 不可用', 'Git unavailable')}</div>)}
                        </div>
                        <div className="cv-resize" onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
                            onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(Math.max(190, Math.min(window.innerWidth / 2, e.clientX - 42))) }} />
                    </aside>
                </>}
                <main>
                    <div className="cv-tabs" ref={tabs}>
                        {reading.tabs.map(p => <div key={p} aria-current={p === path ? 'page' : undefined}
                            onDoubleClick={() => setPanel(panel ? null : 'project')}
                            onContextMenu={e => { e.preventDefault(); setMenu({ type: 'tab', path: p }) }}>
                            <button title={p} onClick={() => open({ path: p })}><Glyph path={p} /><span data-change={changed.get(p)}>{filename(p)}</span></button>
                            <Tool title={closeText + ' ' + filename(p)} onClick={() => reader.close([p])}><X /></Tool>
                        </div>)}
                    </div>
                    {find && <div className="cv-input">
                        <Lens /><input autoFocus key={find} value={value} inputMode={find === 'line' ? 'numeric' : 'text'} maxLength={160}
                            placeholder={find === 'line' ? label('行号', 'Line') : label('在文件中查找', 'Find in file')}
                            onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') locate(e.shiftKey) }} />
                        {find === 'find' && <><small>{matches.length}</small>
                            <Tool title={label('区分大小写', 'Match case')} aria-pressed={exact} onClick={() => setExact(!exact)}><CaseSensitive /></Tool>
                            <Tool title={label('上一个', 'Previous')} onClick={() => locate(true)}><ChevronUp /></Tool></>}
                        <Tool title={label('下一个', 'Next')} onClick={() => locate()}><ChevronDown /></Tool>
                        <Tool title={closeText} onClick={() => setFind(undefined)}><X /></Tool>
                    </div>}
                    {commit && <button className="cv-diff" onClick={() => open({ path })}>{commit.slice(0, 10)} · {label('返回工作区', 'Working tree')}</button>}
                    {selected && !diff && <div className="cv-selection" onMouseDown={e => e.preventDefault()}>
                        <span>L{selected.start}{selected.end !== selected.start && '–' + selected.end}</span>
                        <button onClick={() => void copy(selected.text)}>{label('复制', 'Copy')}</button>
                        <button onClick={ask}>{label('引用提问', 'Ask')}</button>
                        {git !== null && <button onClick={() => blame(selected.start)}>Blame</button>}
                        <Tool title={label('取消选择', 'Clear selection')} onClick={clear}><X /></Tool>
                    </div>}
                    {askError && selected && <div role="alert" className="cv-note">{selected.text.length > 12000
                        ? label('请选择不超过 12000 个字符', 'Select up to 12,000 characters')
                        : label('当前会话不可输入，请复制代码', 'Composer unavailable. Copy the code instead.')}</div>}
                    {diff && <button className="cv-diff" onClick={() => open({ path })}>Diff · {label('查看源码', 'View source')}</button>}
                    {!diff && segments.length > 1 && <div className="cv-selection">
                        <button disabled={!page} onClick={() => turnPage(page - 1)}>{label('上一段', 'Previous section')}</button>
                        <span>{page + 1} / {segments.length}</span>
                        <button disabled={page + 1 === segments.length} onClick={() => turnPage(page + 1)}>{label('下一段', 'Next section')}</button>
                    </div>}
                    <div ref={viewport} className={'cv-source' + (wrap ? ' wrap' : '')} style={{ fontSize: font }}
                        onContextMenu={e => symbol(e, true)} onClick={e => symbol(e)}>
                        {!path ? <button className="cv-welcome" onClick={openSearch}><Lens />{label('搜索文件', 'Search files')}<kbd>⇧ ⇧</kbd></button>
                            : !file ? <div className="cv-note">…</div>
                            : !file.success ? <div role="alert" className="cv-note">{file.error}</div>
                            : diff ? (file.stdout?.length ?? 0) > 500_000 || (file.stdout?.split('\n', 10001).length ?? 0) > 10000
                                ? <pre>{file.stdout}</pre> : <DiffDisplay diffContent={file.stdout || label('没有变更', 'No changes')} />
                            : <Source key={path + (commit ?? '')} current={current}
                                searchMatch={!find && !commit && current.line === preview.line && path === preview.path ? preview.searchMatch : undefined} selected={selected} onSelect={select} symbols={symbols} path={path} lines={lines} large={large} segment={segments[page]} exact={exact} mark={find === 'find' ? term : ''} />}
                    </div>
                </main>
            </div>
            <footer>
                <button className={parents(path).length ? 'cv-ancestor' : ''} onClick={() => setPanel('project')}>{root}</button>
                {parents(path).map((dir, i, list) => <button className={i < list.length - 1 ? 'cv-ancestor' : ''} key={dir} onClick={() => reveal(dir)}><ChevronRight />{filename(dir)}</button>)}
                {path && <><button className="cv-leaf" onClick={() => reveal()}><ChevronRight /><span>{filename(path)}</span></button>
                    <div className="cv-space" /><Tool title={titles.favorites} aria-pressed={active} onClick={reader.favorite}><Star fill={active ? 'currentColor' : 'none'} /></Tool>
                    {!diff && <button onClick={() => startFind('line')}>{line} / {lines.length}</button>}</>}
                {copied && <Check />}<LockKeyhole />
            </footer>
            {gitInfo && <FileHistory browse={browse} path={path} line={gitInfo.line} commit={commit}
                open={hash => open({ path, commit: hash })} close={() => setGitInfo(undefined)} />}
            {search && <Search start={search} close={() => setSearch(undefined)} open={open} browse={browse} recent={reading.recent}
                path={path} version={file?.version} commit={commit} lines={lines} symbols={symbols} />}
            {menu && <div className="cv-shade menu" onClick={() => setMenu(undefined)}>
                <div className="cv-menu" style={menu.type === 'symbol' ? { top: Math.max(8, Math.min(menu.y, window.innerHeight - 300)), left: Math.max(8, Math.min(menu.x, window.innerWidth - 218)) } : undefined}>
                    {menu.type === 'symbol' ? <>
                        <strong>{menu.name}</strong>
                        {jumpModes.map(mode =>
                            <button key={mode} onClick={() => setSearch({ mode, query: menu.name, line: menu.line, column: menu.column })}>
                                {mode === 'definition' ? label('跳转到定义', 'Go to definition') : mode === 'implementation' ? label('查找实现', 'Find implementations') : mode === 'super' ? label('父类声明', 'Super declaration') : label('查找引用', 'Find references')}
                            </button>)}
                        {git !== null && <button onClick={() => blame(menu.line)}>Git Blame · {menu.line}</button>}
                        <button onClick={() => void copy(menu.name)}>{label('复制名称', 'Copy name')}</button>
                    </> : <>
                        {menu.type === 'options' && <>
                            <button disabled={!path || diff} onClick={() => startFind('find')}>{label('在文件中查找', 'Find in file')} <kbd>⌘ F</kbd></button>
                            <button disabled={!path || diff} onClick={() => startFind('line')}>{label('跳转到行', 'Go to line')} <kbd>⌘ G</kbd></button>
                            {git !== null && path && <button onClick={() => setGitInfo({})}>{label('文件历史', 'File history')}</button>}
                            {git !== null && path && !diff && <button onClick={() => blame(line)}>Git Blame · {line}</button>}
                            <button aria-pressed={wrap} onClick={() => setWrap(!wrap)}>{label('自动换行', 'Soft wrap')}{wrap && <Check />}</button>
                            <div onClick={e => e.stopPropagation()}><button disabled={font <= 10} onClick={() => setFont(font - 1)}>A−</button>{font}px<button disabled={font >= 26} onClick={() => setFont(font + 1)}>A+</button></div>
                            <button disabled={!text} onClick={() => void copy(text)}>{label('复制整个文件', 'Copy file')}</button>
                        </>}
                        <button disabled={!menuPath} onClick={() => void copy(menuPath)}>{label('复制相对路径', 'Copy relative path')}</button>
                        <hr />
                        <button disabled={reading.tabs.length < 2} onClick={() => reader.close(reading.tabs.filter(p => p !== menuPath))}>{label('关闭其他标签', 'Close others')}</button>
                        <button disabled={!path} onClick={() => reader.close(reading.tabs)}>{label('关闭所有标签', 'Close all tabs')}</button>
                        <button disabled={!reader.closed.length} onClick={reader.reopen}>{label('重新打开关闭的标签', 'Reopen closed tab')}</button>
                    </>}
                </div>
            </div>}
        </Dialog.Content>
    </Dialog.Portal></Dialog.Root>
}
