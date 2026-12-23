import { useMemo, useState } from 'react'
import { ChevronRight, Copy } from 'lucide-react'
import { cellText, isRow } from '@hapi/protocol/dataView'
import { bar, btn, field, nested, panel, useWords, type Actions } from './common'

type Node = { name: string; path: string; value: unknown; parent?: unknown }
const branch = (value: unknown): value is Record<string, unknown> | unknown[] => Array.isArray(value) || isRow(value)
const childPath = (path: string, key: string, array: boolean) => path + (array ? '[' + key + ']' : /^[a-zA-Z_$][\w$]*$/.test(key) ? '.' + key : '[' + JSON.stringify(key) + ']')

function children(node: Node, limit: number): Node[] {
    const value = nested(node.value)
    if (!branch(value)) return []
    const array = Array.isArray(value)
    return Object.keys(value).slice(0, limit).map(name => ({
        name, value: (value as Record<string, unknown>)[name], path: childPath(node.path, name, array), parent: value
    }))
}

function searchTree(root: Node, term: string) {
    const matches: Node[] = []
    const query = term.toLowerCase()
    function visit(node: Node, depth: number) {
        if (depth > 64 || matches.length >= 200) return
        const value = nested(node.value)
        if (node.name.toLowerCase().includes(query) || (!branch(value) && cellText(value).toLowerCase().includes(query))) matches.push(node)
        if (!branch(value)) return
        for (const key of Object.keys(value)) {
            if (matches.length >= 200) break
            visit({ path: childPath(node.path, key, Array.isArray(value)), name: key, value: (value as Record<string, unknown>)[key], parent: value }, depth + 1)
        }
    }
    visit(root, 0)
    return matches
}

function TreeNode({ node, actions, select, level = 0, match = false }: {
    node: Node; actions: Actions; select: (n: Node) => void; level?: number; match?: boolean
}) {
    const [open, toggle] = useState(!level && !match)
    const [limit, more] = useState(60)
    const w = useWords()
    const value = useMemo(() => nested(node.value), [node.value])
    const keys = useMemo(() => branch(value) ? Object.keys(value).length : -1, [value])
    const tone = typeof value === 'number' ? 'text-teal-600' : typeof value === 'string' ? 'text-[var(--app-fg)]' : 'text-purple-500'
    return <div className={level && level < 10 ? 'ml-3 border-l border-[var(--app-divider)] pl-1' : ''}>
        <div className="flex min-h-10 items-center gap-1 font-mono text-[13px]">
            <button className="flex min-h-10 min-w-0 flex-1 items-center gap-1 text-left" type="button"
                onClick={() => keys < 0 ? select(node) : toggle(!open)}>
                {keys >= 0 && <ChevronRight className={'size-4 shrink-0 ' + (open ? 'rotate-90' : '')} />}
                <span className="min-w-0 truncate text-[var(--app-link)]">{match ? node.path : node.name}</span>
                <span className="text-[var(--app-hint)]">:</span>
                {keys >= 0 ? <span>{Array.isArray(value) ? '[' + keys + ']' : '{' + keys + '}'}</span>
                    : <span className={'max-w-[60%] truncate ' + tone}>{JSON.stringify(value)}</span>}
            </button>
            {Array.isArray(value) && !!value.length && <button className={btn} onClick={() => actions.table?.(value)}>{w('表格', 'Table')}</button>}
            <button type="button" className="grid size-10 shrink-0 place-items-center text-[var(--app-hint)]" aria-label={w('字段操作 ', 'Field actions ') + node.path} onClick={() => select(node)}><Copy className="size-4" /></button>
        </div>
        {open && keys > 0 && level < 64 && <>
            {children(node, limit).map(child => <TreeNode key={child.path} node={child} actions={actions} select={select} level={level + 1} />)}
            {keys > limit && <button className={btn} onClick={() => more(limit + 100)}>+ {Math.min(100, keys - limit)}</button>}
        </>}
    </div>
}

export function JsonTree({ value, actions, path = '$' }: { value: unknown; actions: Actions; path?: string }) {
    const w = useWords()
    const [term, search] = useState('')
    const [selected, select] = useState<Node>()
    const root = useMemo(() => ({ name: path, value, path }), [path, value])
    const matches = useMemo(() => term ? searchTree(root, term) : [root], [root, term])
    return <div className="min-w-0 space-y-2">
        <input className={field + ' w-full'} type="search" placeholder={w('搜索字段或值', 'Find key or value')} value={term}
            onChange={e => { search(e.target.value); select(undefined) }} />
        {selected && <div className={panel + ' sticky top-0 z-10 p-2 shadow-sm'}>
            <button className="w-full truncate text-left text-xs text-[var(--app-link)]" onClick={() => select(undefined)}>×　{selected.path}</button>
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all text-xs">{cellText(selected.value)}</pre>
            <div className={bar + ' flex-wrap'}>
                <button className={btn} onClick={() => actions.copy(cellText(selected.value))}>{w('复制值', 'Value')}</button>
                <button className={btn} onClick={() => actions.copy(selected.name)}>{w('字段', 'Key')}</button>
                <button className={btn} onClick={() => actions.copy(selected.path)}>{w('路径', 'Path')}</button>
                {selected.parent !== undefined && <button className={btn} onClick={() => actions.copy(JSON.stringify(selected.parent))}>{w('所在对象', 'Parent')}</button>}
                {actions.ask && <button className={btn} onClick={() => actions.ask?.(selected.value, selected.path)}>{w('问 AI', 'Ask AI')}</button>}
            </div>
        </div>}
        {matches.map(node => <TreeNode key={String(!!term) + node.path} node={node} actions={actions} select={select} match={!!term} />)}
        {term && <p className="text-center text-xs text-[var(--app-hint)]">{matches.length}{matches.length === 200 && '+'} {w('条匹配', 'matches')}</p>}
    </div>
}

export function difference(a: unknown, b: unknown) {
    const out: { path: string; a: unknown; b: unknown }[] = []
    function compare(x: unknown, y: unknown, path: string) {
        if (out.length >= 1000) return
        if (branch(x) && branch(y) && Array.isArray(x) === Array.isArray(y)) {
            const keys = new Set([...Object.keys(x), ...Object.keys(y)])
            const get = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key) ? (o as Record<string, unknown>)[key] : undefined
            for (const key of keys) compare(get(x, key), get(y, key), childPath(path, key, Array.isArray(x)))
        } else if (x !== y) out.push({ path, a: x, b: y })
    }
    compare(a, b, '$')
    return out
}

export function Diff({ a, b }: { a: unknown; b: unknown }) {
    const w = useWords()
    const rows = useMemo(() => difference(a, b), [a, b])
    if (!rows.length) return <p className="p-6 text-center">{w('内容一致', 'No differences')}</p>
    return <div className={panel + ' divide-y divide-[var(--app-divider)] text-sm'}>
        {rows.map(row => <div key={row.path} className="space-y-2 p-3">
            <p className="break-all font-mono text-xs">{row.path}</p>
            <div className="grid grid-cols-2 gap-2 break-all font-mono">
                <span className="rounded-lg bg-red-500/10 p-2">{row.a === undefined ? '—' : '− ' + JSON.stringify(row.a)}</span>
                <span className="rounded-lg bg-emerald-500/10 p-2">{row.b === undefined ? '—' : '+ ' + JSON.stringify(row.b)}</span>
            </div>
        </div>)}
        {rows.length >= 1000 && <p>{w('仅列前 1,000 处', 'First 1,000 differences')}</p>}
    </div>
}
