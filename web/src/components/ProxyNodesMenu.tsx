import { useEffect, useRef, useState } from 'react'
import { ArrowDownWideNarrow, Check, LoaderCircle, RefreshCw, Search, Zap } from 'lucide-react'
import { useProxyNodes } from '@/hooks/queries/useProxyNodes'
import { formatRate, useMihomoStatus } from '@/lib/mihomo-status-realtime'
import { useTranslation } from '@/lib/use-translation'
import type { SystemVpnTarget } from './SystemVpnMenu'

function LiveTraffic({ machineId }: { machineId: string }) {
    const traffic = useMihomoStatus(machineId)?.traffic
    if (!traffic) return null
    return <div className="flex justify-between px-2 pb-1 text-xs tabular-nums text-[var(--app-hint)]">
        <span>↑ {formatRate(traffic.uploadBps)}</span>
        <span>↓ {formatRate(traffic.downloadBps)}</span>
    </div>
}

function Delay({ value }: { value?: number | null }) {
    const { t } = useTranslation()
    const color = value === undefined ? 'text-[var(--app-hint)]'
        : value === null || value > 200 ? 'text-red-600 dark:text-red-400'
        : value > 100 ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
    return <span className={'shrink-0 text-xs tabular-nums ' + color}>
        {value === undefined ? '—' : value === null ? t('proxy.timeout') : value + ' ms'}
    </span>
}

const tool = 'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl hover:bg-[var(--app-bg)] disabled:opacity-45'
const pageSize = 60

export default function ProxyNodesMenu({ api, machineId }: SystemVpnTarget) {
    const { t } = useTranslation()
    const state = useProxyNodes(api, machineId)
    const { list, busy, progress, switching } = state
    const [search, setSearch] = useState('')
    const [sort, setSort] = useState(false)
    const [candidate, setCandidate] = useState<string>()
    const [limit, setLimit] = useState(pageSize)
    const panel = useRef<HTMLDivElement>(null)
    const rows = useRef<HTMLDivElement>(null)
    const current = list?.nodes.find(node => node.name === list.selected)
    const needle = search.trim().toLowerCase()
    const visible = list?.nodes.filter(node => node.name.toLowerCase().includes(needle)) ?? []
    if (sort) visible.sort((a, b) => (a.delayMs ?? Infinity) - (b.delayMs ?? Infinity))
    const selectedIndex = current ? visible.indexOf(current) : -1
    if (selectedIndex > 0) visible.unshift(...visible.splice(selectedIndex, 1))
    const targets = list?.nodes.filter(node => node.testable).map(node => node.name) ?? []
    useEffect(() => {
        if (rows.current) rows.current.scrollTop = 0
        setLimit(pageSize)
        setCandidate(undefined)
    }, [search, sort, list?.group, list?.selected])
    useEffect(() => {
        panel.current?.scrollIntoView?.({ block: 'nearest' })
    }, [list?.group])

    return <div data-proxy-panel ref={panel} role="group" aria-label={t('proxy.title')}
        className="mt-1 rounded-xl bg-[var(--app-subtle-bg)] p-1.5 text-sm">
        <div className="flex items-center gap-1">
            {list?.group ? <select aria-label={t('proxy.group')} value={list.group} disabled={busy}
                className="h-11 min-w-0 flex-1 truncate bg-transparent px-1 text-base font-medium"
                onChange={event => { setSearch(''); state.load(event.target.value) }}>
                {list.groups.map(group => <option key={group} value={group}>{group}</option>)}
            </select> : <span className="flex-1 pl-2 text-[var(--app-hint)]">{state.loading && t('proxy.loading')}</span>}
            {list?.group && !list.selectable && <span className="shrink-0 text-xs text-[var(--app-hint)]">{t('proxy.readOnly')}</span>}
            {progress ? <button type="button" className={tool + ' gap-1 px-1 text-[var(--app-link)]'} onClick={state.stop}>
                {t('proxy.stop')} {progress.done}/{progress.total}
            </button> : targets.length > 0 && <button type="button" className={tool + ' text-[var(--app-link)]'} disabled={busy}
                onClick={() => { setCandidate(undefined); void state.test(targets) }}>{t('proxy.test')}</button>}
            <button type="button" aria-label={t('proxy.refresh')} className={tool} disabled={busy}
                onClick={() => { setCandidate(undefined); state.refresh() }}>
                <RefreshCw size={16} className={state.loading ? 'animate-spin' : ''} />
            </button>
        </div>
        {state.error && <div role="alert" className="px-2 py-1 text-red-600 dark:text-red-400">{t('proxy.' + state.error)}</div>}
        {list?.selected && selectedIndex === -1 && <div role="status" className="flex items-center gap-2 px-2 pb-1">
            <Check size={16} className="shrink-0 text-[var(--app-link)]" />
            <span className="min-w-0 flex-1 truncate font-medium" title={list.selected}>{list.selected}</span>
            <Delay value={current?.delayMs} />
        </div>}
        <LiveTraffic machineId={machineId} />
        {!!list?.nodes.length && <div className="flex items-center gap-2 pl-2 text-[var(--app-hint)]">
            <Search size={15} />
            <input type="search" className="h-10 min-w-0 flex-1 bg-transparent text-base text-[var(--app-fg)]"
                placeholder={t('proxy.search')} aria-label={t('proxy.search')} value={search} onChange={event => setSearch(event.target.value)} />
            <button type="button" className={tool + ' aria-pressed:text-[var(--app-link)]'} aria-pressed={sort}
                aria-label={t('proxy.sort')} title={t('proxy.sort')} onClick={() => setSort(!sort)}><ArrowDownWideNarrow size={18} /></button>
        </div>}
        <div ref={rows} className="max-h-[min(35dvh,18rem)] overflow-y-auto overscroll-contain">
            {list && visible.length === 0 && <div className="p-2 text-[var(--app-hint)]">{t('proxy.empty')}</div>}
            {visible.slice(0, limit).map(({ name, delayMs, testable }) => {
                const selected = name === list?.selected
                return <div key={name} className={'flex min-h-11 items-center rounded-xl ' + (selected ? 'bg-[var(--app-bg)]' : '')}>
                    <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-2 text-left"
                        disabled={busy || selected || !list?.selectable} aria-current={selected || undefined}
                        aria-expanded={candidate === name} onClick={() => setCandidate(candidate === name ? undefined : name)}>
                        {selected && <Check size={15} className="shrink-0 text-[var(--app-link)]" />}
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
                        <Delay value={delayMs} />
                    </button>
                    {candidate === name || switching === name ?
                        <button type="button" disabled={busy} className={tool + ' px-2 font-medium text-[var(--app-link)]'}
                            aria-label={t('proxy.confirm', { name })} onClick={() => { setCandidate(undefined); void state.select(name) }}>
                            {switching ? <LoaderCircle size={16} className="animate-spin" /> : t('proxy.switch')}
                        </button> : testable ? <button type="button" className={tool} aria-label={t('proxy.testNode', { name })}
                            disabled={busy} onClick={() => { setCandidate(undefined); void state.test([name]) }}>
                            {progress?.names.includes(name) ? <LoaderCircle size={16} className="animate-spin" /> : <Zap size={16} />}
                        </button> : <span className="w-11" />}
                </div>
            })}
            {visible.length > limit && <button type="button" className={tool + ' w-full text-[var(--app-link)]'}
                onClick={() => setLimit(limit + pageSize)}>{t('proxy.more')}</button>}
        </div>
    </div>
}
