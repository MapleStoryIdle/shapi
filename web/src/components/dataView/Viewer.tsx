import { DataRemovalDialog, expiresOnUnpin } from './DataRemovalDialog'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Download, Star, X } from 'lucide-react'
import type { DataCard, DataImport, DataPage, DataQuery } from '@hapi/protocol/schemas'
import { cell, cellText, dataCard, matching, PAGE_ROWS, parseData, parseJson, queryData, toCsv, type DataRow, type ParsedData } from '@hapi/protocol/dataView'
import { useOptionalAppContext } from '@/lib/app-context'
import { useOptionalHappyChatContext } from '@/components/AssistantChat/context'
import { attachData, type DataDraft } from '@/lib/data-draft'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { Chart } from './Chart'
import { Grid } from './Grid'
import { Diff, JsonTree } from './Tree'
import { bar, btn, field, muted, nested, panel, saveFile, tab, useWords, type Actions } from './common'

type Source = { input?: DataImport; card?: DataCard; drill?: string; close: () => void; closeAll?: () => void; forward?: (draft: DataDraft) => void; changed?: () => void }
type View = 'table' | 'chart' | 'json' | 'detail' | 'compare'
const empty: DataPage = { rows: [], count: 0, series: [], measures: [], moreGroups: false }

export default function Viewer(props: Source) {
    const w = useWords()
    const { input, card } = props
    const source = useMemo(() => {
        if (card) return { card, local: undefined }
        if (input) {
            try {
                const local = parseData(input)
                return { local, card: dataCard(input, local, '', null) }
            } catch { return null }
        }
        return null
    }, [card, input])
    return <Dialog.Root open onOpenChange={open => { if (!open) props.close() }}>
        <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/40" />
            <Dialog.Content aria-describedby={undefined} onOpenAutoFocus={e => e.preventDefault()} onClick={e => e.stopPropagation()}
                className="fixed inset-0 z-[151] mx-auto my-auto flex h-[100dvh] w-full min-w-0 flex-col overflow-hidden bg-[var(--app-bg)] px-3 pb-[max(8px,var(--app-safe-area-bottom))] pt-[max(8px,var(--app-safe-area-top))] text-[var(--app-fg)] shadow-xl sm:h-[90dvh] sm:w-[95vw] sm:max-w-5xl sm:rounded-3xl sm:p-5">
                {source ? <Explorer {...props} {...source} /> : <>
                    <Dialog.Title>{w('数据无法解析，请检查格式或大小', 'Check the data format or size')}</Dialog.Title>
                    <Dialog.Close className={btn}>{w('关闭', 'Close')}</Dialog.Close>
                </>}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
}

function Explorer({ card, local, input, drill, close, closeAll, forward, changed }: Source & { card: DataCard; local?: ParsedData }) {
    const w = useWords()
    const app = useOptionalAppContext()
    const chat = useOptionalHappyChatContext()
    const api = chat?.api ?? app?.api
    const [removal, setRemoval] = useState<DataCard>()
    const [saved, setSaved] = useState(card)
    const [mode, setMode] = useState<View>(() => drill !== undefined || !card.view || card.view === 'auto' ? 'table' : card.view)
    const [query, setQuery] = useState<DataQuery>(() => drill !== undefined && card.previewGroup
        ? { filters: [{ key: card.previewGroup, value: drill, exact: true }] } : {})
    const [page, setPage] = useState<DataPage>(empty)
    const [loading, setLoading] = useState(true)
    const [failed, setFailed] = useState(false)
    const [selected, select] = useState(new Map<number, DataRow>())
    const [position, at] = useState(0)
    const [raw, setRaw] = useState(false)
    const [original, setOriginal] = useState<{ root: unknown; text: string }>()
    const [extra, setExtra] = useState<DataImport>()
    const [detailKey, expand] = useState('')
    const [exportsOpen, exportsMenu] = useState(false)
    const [notice, notify] = useState('')
    const [pending, wait] = useState(false)
    const [other, paste] = useState('')
    const [compare, setCompare] = useState<unknown>()
    const [retry, refresh] = useState(0)
    const originalNeeded = mode === 'json'
    const offset = query.offset ?? 0
    const pos = position - offset
    const current = page.rows[pos]
    const chosen = [...selected.values()]
    const sample = (card.totalRows ?? 0) > card.count
    const detailBody = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!notice) return
        const id = window.setTimeout(() => notify(''), 2300)
        return () => clearTimeout(id)
    }, [notice])
    useEffect(() => {
        const controller = new AbortController()
        const signal = controller.signal
        setFailed(false)
        setLoading(true)
        const timer = window.setTimeout(async () => {
            try {
                if (originalNeeded) {
                    const text = input?.source ?? await api?.dataViewSource(card.id, undefined, signal)
                    if (text === undefined) throw Error()
                    const root = local?.root ?? parseData({ ...card, source: text }).root
                    if (!signal.aborted) setOriginal({ root, text })
                } else {
                    const next = local ? queryData(local, query, card.groupBy) : await api?.queryDataView(card.id, query, signal)
                    if (!next) throw Error()
                    if (!signal.aborted) setPage(next)
                }
            } catch {
                if (!signal.aborted) setFailed(true)
            } finally {
                if (!signal.aborted) setLoading(false)
            }
        }, query.search ? 180 : 0)
        return () => { controller.abort(); clearTimeout(timer) }
    }, [api, card, input, local, query, originalNeeded, retry])

    function change(patch: DataQuery) {
        setLoading(true)
        setQuery(prev => ({ ...prev, ...patch, offset: patch.offset ?? 0 }))
        at(patch.offset ?? 0)
        expand('')
    }

    function detail(index: number) {
        const next = Math.floor(index / PAGE_ROWS) * PAGE_ROWS
        if (next !== offset) change({ offset: next })
        at(index)
        expand('')
        setMode('detail')
        if (detailBody.current) detailBody.current.scrollTop = 0
    }

    function toggle(index: number, row: DataRow) {
        const next = new Map(selected)
        if (next.has(index)) next.delete(index)
        else next.set(index, row)
        select(next)
    }

    const actions: Actions = {
        copy: value => { void safeCopyToClipboard(value).then(() => notify(w('已复制', 'Copied')), () => notify(w('复制失败', 'Copy failed'))) },
        table: rows => setExtra({ view: 'table', format: 'json', source: JSON.stringify(rows), title: card.title }),
        ask: (chat && !chat.disabled) || forward ? (value, path) => {
            const json = JSON.stringify(value)
            if (json.length > 12000) return notify(w('选中内容过长，请减少行数或选择单个字段', 'Select fewer rows or one field'))
            const label = card.title + ' · ' + (path ?? (Array.isArray(value) ? value.length + w(' 条', ' rows') : 'JSON'))
            if (!chat) return forward?.({ label, json })
            if (!attachData(chat.sessionId, { label, json })) return notify(w('输入框暂不可用或已有数据，请先移除', 'Composer unavailable or already has data'))
            if (closeAll) closeAll()
            else close()
        } : undefined
    }

    async function updateFavorite(target: DataCard) {
        if (!api) return
        const result = await api.favoriteDataView(target.id, !target.favorite)
        changed?.()
        if (result) setSaved(result)
        else close()
    }

    async function pin() {
        if (!api || pending) return
        wait(true)
        try {
            const target = !saved.id && input ? await api.importDataView(input) : saved
            if (expiresOnUnpin(target)) return setRemoval(target)
            await updateFavorite(target)
        } catch { notify(w('收藏失败', 'Could not update favorites')) }
        finally { wait(false) }
    }

    async function download(format: 'csv' | 'json') {
        if (pending) return
        wait(true)
        try {
            let text: string | undefined
            if (mode === 'json' && original && format === card.format) text = original.text
            else if (chosen.length || local) {
                const rows = chosen.length ? chosen : local ? matching(local, query).map(x => x.row) : []
                text = format === 'csv' ? toCsv(rows, card.columns) : JSON.stringify(rows)
            } else text = await api?.dataViewSource(card.id, { format, query })
            if (text === undefined) throw Error()
            saveFile(card.title, format, text)
            exportsMenu(false)
        } catch { notify(w('导出失败', 'Export failed')) }
        finally { wait(false) }
    }

    const tabs = { table: w('表格', 'Table'), chart: w('图表', 'Chart'), json: 'JSON', detail: w('详情', 'Detail'), compare: w('对比', 'Diff') }
    const pair = chosen.length === 2 ? chosen : page.rows.slice(0, 2).map(r => r.row)
    const fromChart = (label: string) => {
        if (!page.group) return
        change({ filters: [...(query.filters ?? []).filter(f => f.key !== page.group), { key: page.group, value: label, exact: true }].slice(-12) })
        setMode('table')
    }
    const countLabel = sample ? card.count + '/' + card.totalRows + w(' 样本', ' sampled') : card.count + w(' 条', ' rows')
    return <>
        {removal && <DataRemovalDialog card={removal} unpin close={() => setRemoval(undefined)}
            confirm={() => updateFavorite(removal)} />}
        <div className={bar + ' min-h-12'}>
            <div className="min-w-0 flex-1">
                <Dialog.Title className="truncate text-[16px] font-semibold">{card.title}</Dialog.Title>
                <div className={'truncate text-xs ' + muted}>{countLabel} · {new Date(card.createdAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
            </div>
            {api && <button className={btn} title={w('收藏至工作区', 'Favorite in workspace')} aria-label={w('收藏', 'Favorite')} aria-pressed={saved.favorite} disabled={pending} onClick={() => void pin()}>
                <Star className="size-4" fill={saved.favorite ? 'currentColor' : 'none'} /></button>}
            <button className={btn} aria-label={w('导出', 'Export')} onClick={() => exportsMenu(!exportsOpen)}><Download className="size-4" /></button>
            <Dialog.Close className={btn} aria-label={w('关闭', 'Close')}><X className="size-5" /></Dialog.Close>
        </div>
        {exportsOpen && <div className={bar + ' justify-end'}>
            <span className={'text-xs ' + muted}>{mode === 'json' ? w('完整原文', 'Original') : chosen.length ? w('已选', 'Selected') + ' ' + chosen.length : w('筛选结果', 'Filtered rows')}</span>
            {(['csv', 'json'] as const).filter(type => mode !== 'json' || type === card.format).map(type =>
                <button className={btn} disabled={pending} key={type} onClick={() => void download(type)}>{type.toUpperCase()}</button>)}
        </div>}
        <div className={bar + ' my-2 border-b border-[var(--app-divider)] pb-2'}>
            {(Object.keys(tabs) as View[]).map(key => <button className={tab} aria-pressed={mode === key} key={key} onClick={() => {
                setMode(key)
                exportsMenu(false)
            }}>{tabs[key]}</button>)}
        </div>
        {failed && <button className={btn} onClick={() => refresh(retry + 1)}>{w('数据已过期或无法加载 · 重试', 'Expired or unavailable · Retry')}</button>}
        <div hidden={mode !== 'table' || failed} aria-busy={loading} className={'min-h-0 flex-1 ' + (loading ? 'opacity-60' : '')}>
            <Grid columns={card.columns} page={page} query={query} change={change} selected={selected} toggle={toggle} detail={detail} copy={actions.copy} />
        </div>
        {mode !== 'table' && !failed && <div ref={detailBody} className="app-scroll-y min-h-0 flex-1 overflow-y-auto">
            {loading ? <p className={muted}>…</p> : <>
                {mode === 'chart' && <Chart card={card} page={page} setQuery={change} drill={fromChart} />}
                {mode === 'detail' && current && <div className="space-y-3">
                    {[false, true].map(nestedGroup => {
                        const keys = card.columns.filter(k => {
                            const value = nested(cell(current.row, k))
                            return (!!value && typeof value === 'object') === nestedGroup
                        })
                        return keys.length ? <div key={String(nestedGroup)} className={panel + ' divide-y divide-[var(--app-divider)] px-3'}>
                            {keys.map(k => {
                                const value = cell(current.row, k)
                                return <div key={k}>
                                    <button className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left text-sm"
                                        onClick={() => nestedGroup ? expand(detailKey === k ? '' : k) : actions.copy(cellText(value))}>
                                        <span className={'max-w-[44%] shrink-0 break-all ' + muted}>{k}</span>
                                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-right">{nestedGroup ? 'JSON' : value === undefined ? '—' : cellText(value)}</span>
                                        {nestedGroup ? <ChevronRight className={'size-4 shrink-0 ' + (detailKey === k ? 'rotate-90' : '')} /> : <Copy className={'size-3.5 shrink-0 ' + muted} />}
                                    </button>
                                    {nestedGroup && detailKey === k && <JsonTree value={nested(value)} actions={actions} path={'$[' + JSON.stringify(k) + ']'} />}
                                </div>
                            })}
                        </div> : null
                    })}
                    <div className={bar}>
                        <button className={btn} onClick={() => actions.copy(JSON.stringify(current.row))}>{w('复制记录', 'Copy record')}</button>
                        {actions.ask && <button className={btn} onClick={() => actions.ask?.(current.row)}>{w('问 AI', 'Ask AI')}</button>}
                    </div>
                </div>}
                {mode === 'json' && original && <>
                    <div className={bar + ' mb-2'}>
                        <button className={tab} aria-pressed={!raw} onClick={() => setRaw(false)}>{w('树状', 'Tree')}</button>
                        <button className={tab} aria-pressed={raw} onClick={() => setRaw(true)}>{w('原文', 'Raw')}</button>
                        <button className={btn} onClick={() => actions.copy(original.text)}>{w('复制原文', 'Copy source')}</button>
                    </div>
                    {raw ? <pre className="whitespace-pre-wrap break-all font-mono text-sm">{original.text}</pre> : <JsonTree value={original.root} actions={actions} />}
                </>}
                {mode === 'compare' && <>
                    <div className={bar + ' mb-3'}>
                        <input className={field + ' flex-1'} placeholder={w('粘贴另一个 JSON', 'Paste second JSON')} value={other} onChange={e => paste(e.target.value)} />
                        <button className={btn} onClick={() => {
                            try { setCompare(other ? parseJson(other) : undefined) } catch { notify(w('JSON 格式错误', 'Invalid JSON')) }
                        }}>{w('对比', 'Compare')}</button>
                    </div>
                    {pair.length && (pair.length === 2 || compare !== undefined) ? <>
                        <p className={'mb-2 text-xs ' + muted}>{compare !== undefined ? w('首条记录与粘贴内容', 'First row vs pasted JSON') : chosen.length === 2 ? w('已选两条 · 仅看差异', 'Selected pair · Changes only') : w('本页前两条 · 仅看差异', 'First two rows · Changes only')}</p>
                        <Diff a={pair[0]} b={compare === undefined ? pair[1] : compare} />
                    </> : <p>{w('选择两条记录，或粘贴另一条 JSON。', 'Select two rows or paste another JSON object.')}</p>}
                </>}
            </>}
        </div>}
        {mode === 'table' && chosen.length > 0 && <div className={bar + ' mt-1 bg-[var(--app-subtle-bg)]'}>
            <button className={btn} onClick={() => select(new Map())}>{chosen.length} ×</button>
            <button className={btn} onClick={() => actions.copy(JSON.stringify(chosen))}>{w('复制', 'Copy')}</button>
            {chosen.length === 2 && <button className={btn} onClick={() => setMode('compare')}>{tabs.compare}</button>}
            {actions.ask && <button className={btn} onClick={() => actions.ask?.(chosen)}>{w('问 AI', 'Ask AI')}</button>}
        </div>}
        {(mode === 'detail' || mode === 'table') && !failed && <div className={bar + ' mt-1 justify-between text-sm'}>
            <button className={btn} aria-label={w('上一项', 'Previous')} disabled={loading || (mode === 'detail' ? !position : offset === 0)} onClick={() => mode === 'detail' ? detail(position - 1) : change({ offset: offset - PAGE_ROWS })}><ChevronLeft className="size-4" /></button>
            <span className={muted + ' tabular-nums'}>{!page.count ? 0 : mode === 'detail' ? position + 1 : (offset + 1) + '–' + (offset + page.rows.length)} / {page.count}</span>
            <button className={btn} aria-label={w('下一项', 'Next')} disabled={loading || (mode === 'detail' ? position + 1 >= page.count : offset + PAGE_ROWS >= page.count)} onClick={() => mode === 'detail' ? detail(position + 1) : change({ offset: offset + PAGE_ROWS })}><ChevronRight className="size-4" /></button>
        </div>}
        {notice && <div role="status" className="absolute bottom-16 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-[var(--app-fg)] px-3 py-2 text-center text-sm text-[var(--app-bg)]">{notice}</div>}
        {extra && <Viewer input={extra} forward={forward} closeAll={closeAll ?? close} close={() => setExtra(undefined)} />}
    </>
}
