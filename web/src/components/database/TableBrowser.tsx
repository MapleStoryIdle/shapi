import { useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Search, Table2 } from 'lucide-react'
import type { DatabaseResult, DatabaseWebRequest } from '@hapi/protocol/schemas'
import { safeCopyToClipboard } from '@/lib/clipboard'
import type { Label } from './DatabaseQuery'

type Browse = Extract<DatabaseWebRequest, { action: 'browse' }>
type Detail = { table: string; ddl: DatabaseResult }
export type BrowserState = { page: DatabaseResult; request: Browse; previous: (string | undefined)[]; detail?: Detail }
type Start = (request: DatabaseWebRequest, receive: (result: DatabaseResult) => void) => void
export const firstPage: Browse = { action: 'browse', maxRows: 40 }

const action = 'inline-flex min-h-11 shrink-0 items-center justify-center gap-1 px-2 text-sm text-[var(--app-link)] disabled:opacity-40'
const hint = 'text-xs text-[var(--app-hint)]'
const list = 'max-h-[44dvh] divide-y divide-[var(--app-divider)] overflow-y-auto overscroll-contain'
function value(result: DatabaseResult, row: number, column: string) {
    return String(result.rows[row]?.[result.columns.indexOf(column)] ?? '')
}

function Ddl({ detail, back, l }: { detail: Detail; back: () => void; l: Label }) {
    const result = detail.ddl
    const [copied, setCopied] = useState<boolean>()
    const sql = value(result, 0, 'ddl')
    const code = useMemo(() => {
        if (sql.length > 16_384) return sql
        return sql.split(/(\b(?:CREATE TABLE|CREATE INDEX|PRIMARY KEY|FOREIGN KEY|UNIQUE KEY|KEY|REFERENCES|CONSTRAINT|NOT NULL|DEFAULT|AUTO_INCREMENT|ENGINE|COLLATE)\b)/g)
            .map((part, i) => i % 2 ? <span key={i} className="font-medium text-[var(--app-link)]">{part}</span> : part)
    }, [sql])
    const note = value(result, 0, 'preview') === 'true' ? l('结构预览 · 非完整建表语句', 'Schema preview · partial DDL')
        : value(result, 0, 'redacted') === 'true' ? l('已隐藏连接信息', 'Connection details hidden') : null
    return <div>
        <div className="flex items-center gap-1">
            <button type="button" className={action + ' -ml-2 min-w-11'} aria-label={l('返回表列表', 'Back to tables')}
                onClick={back}><ChevronLeft size={19} /></button>
            <strong className="min-w-0 flex-1 break-all font-mono text-sm">{detail.table}</strong>
            <button type="button" className={action} onClick={() => {
                void safeCopyToClipboard(sql).then(() => setCopied(true), () => setCopied(false))
            }}><Copy size={14} />{copied === undefined ? l('复制', 'Copy') : copied ? l('已复制', 'Copied') : l('复制失败', 'Copy failed')}</button>
        </div>
        {note && <p className={hint + ' mb-2 px-1'}>{note}</p>}
        <pre className="max-h-[44dvh] select-text overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-lg bg-[var(--app-secondary-bg)] p-3 font-mono text-xs leading-5">{code}</pre>
    </div>
}

export function TableBrowser({ state, update, start, busy, l }: {
    state?: BrowserState; update: (next: BrowserState) => void; start: Start; busy: boolean; l: Label
}) {
    const [term, setTerm] = useState('')
    const [by, setBy] = useState<'table' | 'column'>('table')
    const scroll = useRef<HTMLDivElement>(null)
    const detail = state?.detail
    const page = state?.page
    const last = page && value(page, page.rows.length - 1, 'table_name')
    function browse(request: Browse, previous: BrowserState['previous'] = []) {
        start(request, result => {
            update({ page: result, request, previous })
            if (scroll.current) scroll.current.scrollTop = 0
        })
    }
    function inspect(table: string) {
        if (!state) return
        start({ action: 'ddl', table }, ddl => update({ ...state, detail: { table, ddl } }))
    }
    const changed = term.trim() !== (state?.request.search ?? '') || !!term.trim() && by !== state?.request.by
    return <>
        <div hidden={!!detail}>
            <form className="flex min-w-0 items-center rounded-xl bg-[var(--app-secondary-bg)] px-1"
                onSubmit={e => {
                    e.preventDefault()
                    if (!busy) browse(term.trim() ? { ...firstPage, by, search: term.trim() } : firstPage)
                }}>
                <select disabled={busy} aria-label={l('检索范围', 'Search by')} className="min-h-11 max-w-[34%] bg-transparent pl-1 text-sm"
                    value={by} onChange={e => setBy(e.target.value === 'column' ? 'column' : 'table')}>
                    <option value="table">{l('表名', 'Table')}</option>
                    <option value="column">{l('字段', 'Column')}</option>
                </select>
                <input type="search" className="min-h-11 min-w-0 flex-1 bg-transparent px-2 text-base sm:text-sm"
                    maxLength={128} value={term} disabled={busy} autoCapitalize="none" autoComplete="off" spellCheck={false}
                    aria-label={l('搜索表和字段', 'Search tables and columns')} placeholder={by === 'table' ? l('搜索表名', 'Search tables') : l('按字段名找表', 'Find by column')}
                    onChange={e => setTerm(e.target.value)} onKeyDown={e => e.stopPropagation()} />
                <button type="submit" className={action + ' min-w-11'} disabled={busy} aria-label={l('搜索', 'Search')}>
                    {changed ? term.trim() ? l('搜索', 'Search') : l('全部', 'All') : <Search size={18} />}
                </button>
            </form>
            <div ref={scroll} className={list + ' mt-1'}>
                {page?.rows.map((_, i) => {
                    const table = value(page, i, 'table_name')
                    return <button key={table} type="button" disabled={busy} onClick={() => inspect(table)}
                        className="flex min-h-11 w-full items-center gap-2.5 px-1 py-2 text-left hover:bg-[var(--app-secondary-bg)]">
                        <Table2 size={15} className="shrink-0 text-[var(--app-hint)]" />
                        <span className="min-w-0 flex-1 break-all font-mono text-[13px]">{table}</span>
                        <ChevronRight size={15} className="shrink-0 text-[var(--app-hint)]" />
                    </button>
                })}
                {page && !page.rows.length && <p className={hint + ' py-6 text-center'}>{l('没有匹配的表', 'No tables found')}</p>}
            </div>
            {state && (state.previous.length > 0 || state.page.truncated) && <div className="flex items-center justify-between border-t border-[var(--app-divider)]">
                <button type="button" className={action} disabled={busy || changed || !state.previous.length}
                    onClick={() => browse({ ...state.request, after: state.previous.at(-1) }, state.previous.slice(0, -1))}>
                    <ChevronLeft size={14} />{l('上一页', 'Previous')}</button>
                <span className={hint}>{l('第 ', 'Page ')}{state.previous.length + 1}{l(' 页', '')}</span>
                <button type="button" className={action} disabled={busy || changed || !state.page.truncated || !last}
                    onClick={() => browse({ ...state.request, after: last }, [...state.previous, state.request.after])}>
                    {l('下一页', 'Next')}<ChevronRight size={14} /></button>
            </div>}
        </div>
        {state && detail && <Ddl detail={detail} l={l} back={() => update({ ...state, detail: undefined })} />}
    </>
}
