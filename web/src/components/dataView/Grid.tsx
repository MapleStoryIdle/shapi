import { useEffect, useRef, useState } from 'react'
import { Columns3, Filter, Search } from 'lucide-react'
import { cell, cellText, type DataRow } from '@hapi/protocol/dataView'
import type { DataPage, DataQuery } from '@hapi/protocol/schemas'
import { bar, btn, field, formatCell, panel, tab, useWords } from './common'

export function Grid({ columns, page, query, change, selected, toggle, detail, copy }: {
    columns: string[]; page: DataPage; query: DataQuery; change: (patch: DataQuery) => void
    selected: Map<number, DataRow>; toggle: (id: number, row: DataRow) => void
    detail: (position: number) => void; copy: (s: string) => void
}) {
    const w = useWords()
    const [menu, setMenu] = useState('')
    const [visible, show] = useState(() => columns.slice(0, window.innerWidth < 640 ? 3 : 24))
    const [key, setKey] = useState(columns[0] ?? '')
    const [value, setValue] = useState('')
    const [start, scroll] = useState(0)
    const [freeze, setFreeze] = useState(true)
    const timer = useRef<number>(0)
    const held = useRef(false)
    useEffect(() => {
        scroll(0)
        held.current = false
        return () => clearTimeout(timer.current)
    }, [query])

    const filters = query.filters ?? []
    const pos = (query.offset ?? 0)
    const end = Math.min(page.rows.length, start + 32)
    const width = visible.length <= 3 ? Math.max(80, Math.min(112, Math.floor((window.innerWidth - 68) / visible.length))) : 148
    const sticky = 'sticky left-0 z-10 bg-[var(--app-bg)] '
    const track = '40px repeat(' + visible.length + ', minmax(' + width + 'px,1fr))'
    const style = { gridTemplateColumns: track, minWidth: 40 + visible.length * width }
    const rowStyle = 'grid h-12 w-full items-center border-b border-[var(--app-divider)] text-sm'
    const columnClass = (i: number) => 'flex h-full min-w-0 items-center px-2 text-left ' +
        (freeze && !i ? 'sticky left-10 z-[1] bg-[var(--app-bg)] ' : '')
    return <div className="flex h-full min-h-0 flex-col gap-2">
        <div className={bar}>
            <label className={field + ' flex flex-1 items-center gap-2'}>
                <Search className="size-4 shrink-0 text-[var(--app-hint)]" />
                <input type="search" maxLength={256} value={query.search ?? ''} placeholder={w('搜索数据', 'Search')}
                    className="min-w-0 flex-1 bg-transparent outline-none" onChange={e => change({ search: e.target.value })} />
            </label>
            {([[Filter, 'filter', w('筛选', 'Filter')], [Columns3, 'columns', w('列', 'Columns')]] as const).map(([Icon, name, title]) =>
                <button key={name} type="button" aria-label={title} title={title}
                    className={tab} aria-pressed={menu === name} onClick={() => setMenu(menu === name ? '' : name)}><Icon className="size-4" /></button>)}
        </div>
        {menu === 'columns' && <div className={panel + ' max-h-40 shrink-0 overflow-auto p-2'}>
            <button className={tab} aria-pressed={freeze} onClick={() => setFreeze(!freeze)}>{w('冻结首列', 'Freeze first')}</button>
            {columns.map(k => <label className="inline-flex min-h-10 max-w-full items-center gap-2 px-2 text-sm" key={k}>
                <input type="checkbox" disabled={visible.length === 1 && visible.includes(k)} checked={visible.includes(k)}
                    onChange={() => show(visible.includes(k) ? visible.filter(c => c !== k) : [...visible, k])} /><span className="truncate">{k}</span>
            </label>)}
        </div>}
        {menu === 'filter' && <form className={bar} onSubmit={e => {
            e.preventDefault()
            if (key && value && filters.length < 12) {
                change({ filters: [...filters, { key, value, exact: false }] })
                setValue('')
                setMenu('')
            }
        }}>
            <select className={field + ' w-[32%]'} value={key} onChange={e => setKey(e.target.value)}>{columns.map(k => <option key={k}>{k}</option>)}</select>
            <input className={field + ' flex-1'} maxLength={512} placeholder={w('包含', 'Contains')} value={value} onChange={e => setValue(e.target.value)} />
            <button className={btn} disabled={!value || filters.length >= 12}>{w('添加', 'Add')}</button>
        </form>}
        {filters.length > 0 && <div className={bar}>{filters.map((f, i) => <button key={i} className={btn + ' bg-[var(--app-subtle-bg)]'} onClick={() => change({ filters: filters.filter((_, j) => j !== i) })}>
            <span className="max-w-52 truncate">{f.key}{f.exact ? ' = ' : ' ~ '}{f.value}</span> ×</button>)}</div>}
        <div className={panel + ' min-h-0 flex-1 overflow-auto overscroll-contain'} key={JSON.stringify(query)}
            onScroll={e => scroll(Math.max(0, Math.floor(e.currentTarget.scrollTop / 48) - 6))}>
            <div className={rowStyle + ' sticky top-0 z-20 bg-[var(--app-bg)] font-semibold'} style={style}>
                <span className={sticky + ' grid h-full place-items-center text-xs'}>#</span>
                {visible.map((k, i) => <button className={columnClass(i)} key={k} onClick={() => change({ sort: k, desc: query.sort === k && !query.desc })}>
                    <span className="truncate">{k}</span>{query.sort === k ? query.desc ? ' ↓' : ' ↑' : null}
                </button>)}
            </div>
            <div style={{ height: page.rows.length * 48, paddingTop: start * 48 }}>
                {page.rows.slice(start, end).map(({ row, index }, j) => <div key={index} className={rowStyle + ' hover:bg-[var(--app-subtle-bg)]'} style={style}>
                    <label className={sticky + ' grid h-full place-items-center'}>
                        <input type="checkbox" className="size-4" aria-label={w('选择 ', 'Select ') + (index + 1)} checked={selected.has(index)} onChange={() => toggle(index, row)} />
                    </label>
                    {visible.map((k, i) => <button key={k} className={columnClass(i) + ' select-none [touch-action:pan-x_pan-y] [-webkit-touch-callout:none]'}
                        onPointerDown={() => {
                            held.current = false
                            timer.current = window.setTimeout(() => { held.current = true; copy(cellText(cell(row, k))) }, 550)
                        }}
                        onPointerUp={() => clearTimeout(timer.current)} onPointerLeave={() => clearTimeout(timer.current)}
                        onPointerCancel={() => clearTimeout(timer.current)}
                        onContextMenu={e => { e.preventDefault(); clearTimeout(timer.current); held.current = true; copy(cellText(cell(row, k))) }}
                        onClick={() => { if (!held.current) detail(pos + start + j); held.current = false }}>
                        <span className="truncate">{formatCell(row, k)}</span>
                    </button>)}
                </div>)}
            </div>
            {!page.count && <div className="p-6 text-center text-sm">{w('没有匹配的数据', 'No matching rows')}</div>}
        </div>
    </div>
}
