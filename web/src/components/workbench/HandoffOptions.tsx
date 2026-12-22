import { useEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { getFlavorLabel } from '@hapi/protocol'
import type { HandoffTarget, HandoffTurn, HandoffTurnsInput } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'
import { fieldClass, hintClass } from './WorkbenchUI'

type Options = { api: ApiClient; scope: string; sourceId: string; active: boolean }
type Range = 'recent' | 'custom' | 'all'

function Segments<T extends string>({ options, value, change }: {
    options: readonly T[]; value: T; change: (value: T) => void
}) {
    const { t } = useTranslation()
    return <div className="flex rounded-xl bg-[var(--app-subtle-bg)] p-1">
        {options.map(option => <button key={option} type="button" aria-pressed={value === option}
            onClick={() => change(option)}
            className="min-h-10 min-w-0 flex-1 rounded-lg px-1 text-sm font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm">
            {t('handoff.' + option)}
        </button>)}
    </div>
}

function TurnRow({ turn, checked, toggle }: { turn: HandoffTurn; checked: boolean; toggle?: () => void }) {
    const { locale, t } = useTranslation()
    const [open, setOpen] = useState(false)
    return <div className="min-w-0">
        <div className="flex items-center">
            {toggle && <label className="grid min-h-12 w-10 shrink-0 cursor-pointer place-items-center">
                <input type="checkbox" checked={checked} onChange={toggle} aria-label={turn.request.slice(0, 120)}
                    className="size-4 accent-[var(--app-link)]" />
            </label>}
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left">
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{turn.request}</span>
                    <span className="text-xs text-[var(--app-hint)]">{new Date(turn.at).toLocaleString(locale, {
                        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                    })}</span>
                </span>
                <ChevronDown size={16} className={open ? 'rotate-180' : ''} />
            </button>
        </div>
        {open && <div className="grid gap-2 px-3 pb-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
            <p className="rounded-xl bg-[var(--app-subtle-bg)] p-2">{turn.request}</p>
            {turn.reply && <p>{turn.reply}</p>}
            {turn.files.length > 0 && <p className="font-mono text-xs">{turn.files.join('\n')}</p>}
            {turn.partial && <p className={hintClass}>{t('handoff.partial')}</p>}
        </div>}
    </div>
}

export function useHandoffRange({ api, scope, sourceId, active, replyId, busy }: Options & { replyId?: string; busy: boolean }) {
    const { t } = useTranslation()
    const [mode, setMode] = useState<Range>(replyId ? 'custom' : 'recent')
    const [selection, select] = useState<string[]>()
    const client = useQueryClient()
    const wasBusy = useRef(busy)
    useEffect(() => {
        // The user may have opened the picker before the last reply arrived.
        if (active && wasBusy.current && !busy) {
            void client.invalidateQueries({ queryKey: ['workbench', scope, 'handoff-turns', sourceId] })
        }
        wasBusy.current = busy
    }, [active, busy, client, scope, sourceId])
    const queryKey = ['workbench', scope, 'handoff-turns', sourceId]
    const custom = mode === 'custom'
    const history = useInfiniteQuery({
        queryKey: [...queryKey, custom ? 'pages' : 'latest'],
        initialPageParam: undefined as HandoffTurnsInput['before'],
        queryFn: ({ signal, pageParam }) => api.workHandoffTurns({ sourceSessionId: sourceId, before: pageParam, latestOnly: !custom }, signal),
        getNextPageParam: last => last.next,
        enabled: active,
        staleTime: 0,
        refetchOnWindowFocus: false
    })
    const anchor = useQuery({
        queryKey: [...queryKey, 'anchor', replyId],
        queryFn: ({ signal }) => api.workHandoffTurns({ sourceSessionId: sourceId, replyId }, signal),
        enabled: active && !!replyId && custom,
        staleTime: 0,
        refetchOnWindowFocus: false
    })
    const pinned = anchor.data?.turns[0]
    const turns = active ? history.data?.pages.flatMap(page => page.turns) ?? [] : []
    const rows = !custom ? turns.slice(0, 1)
        : pinned ? [pinned, ...turns.filter(turn => turn.id !== pinned.id)] : turns
    const ids = custom ? selection ?? (pinned ? [pinned.id] : []) : rows.map(turn => turn.id)
    const range: 'all' | string[] = mode === 'all' ? 'all' : ids
    const resolving = custom && !!replyId && anchor.isPending
    const missing = custom && !!replyId && !pinned && !anchor.isPending
    const loading = history.isPending || resolving || (!custom && history.isFetching)
    const valid = !loading && (custom || !history.isError) && ids.length > 0 && ids.length <= 100
        && ids.every(id => rows.some(row => row.id === id))
    const selector = active && <div className="grid min-w-0 gap-2">
        <Segments<Range> options={['recent', 'custom', 'all']} value={mode} change={setMode} />
        {history.isError || (custom && anchor.isError) ? <button type="button" className={hintClass}
            onClick={() => { void history.refetch(); if (custom && replyId) void anchor.refetch() }}>{t('workbench.retry')}</button>
            : loading ? <p className={hintClass}>{t('workbench.loading')}</p>
            : missing || !rows.length ? <p role="alert" className={hintClass}>{t('workbench.error.noMessages')}</p> : null}
        {mode === 'all' ? <p className={hintClass}>{t('handoff.allHint')}</p> : <>
            {!resolving && rows.length > 0 && <div className="max-h-[min(32dvh,18rem)] min-w-0 divide-y divide-[var(--app-divider)] overflow-y-auto overscroll-contain rounded-xl border border-[var(--app-border)]">
                {rows.map(turn => <TurnRow key={turn.id} turn={turn} checked={ids.includes(turn.id)}
                    toggle={custom ? () => select(ids.includes(turn.id) ? ids.filter(id => id !== turn.id) : [...ids, turn.id]) : undefined} />)}
                {custom && history.hasNextPage && <button type="button" className="min-h-11 w-full text-sm text-[var(--app-link)]"
                    disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t('session.outline.loadOlder')}</button>}
            </div>}
            {custom && <p className={hintClass}>{t(ids.length > 100 ? 'handoff.limit' : 'handoff.count', { count: ids.length })}</p>}
        </>}
    </div>
    const key = mode === 'all' ? ['all', turns[0]?.id] : [...ids].sort()
    return { range, key, valid, loading, selector }
}

export function useHandoffTarget({ api, scope, sourceId, active }: Options) {
    const { t } = useTranslation()
    const [mode, setMode] = useState<'new' | 'existing'>('new')
    const [search, setSearch] = useState('')
    const [selected, select] = useState<HandoffTarget>()
    const [confirmed, confirm] = useState(false)
    const existing = mode === 'existing'
    const targets = useQuery({
        queryKey: ['workbench', scope, 'handoff-targets', sourceId],
        queryFn: ({ signal }) => api.workHandoffTargets(sourceId, signal),
        enabled: active && existing,
        staleTime: 0
    })
    const current = targets.data?.find(item => item.id === selected?.id && item.machineId === selected.machineId
        && item.path === selected.path && item.flavor === selected.flavor && item.sameProject === selected.sameProject)
    const matches = active && existing && !selected ? targets.data?.filter(item => [item.title, item.flavor, item.path, item.machineId, item.id].join(' ').toLowerCase()
        .includes(search.trim().toLowerCase())) ?? [] : []
    const valid = !existing || (!!current && !targets.isFetching && !targets.isError && (current.sameProject || confirmed))
    const destination = existing && current ? {
        id: current.id, flavor: current.flavor, machineId: current.machineId, path: current.path, confirmCrossProject: confirmed
    } : undefined
    const selector = active && <div className="grid min-w-0 gap-2">
        <Segments options={['new', 'existing'] as const} value={mode} change={value => { setMode(value); confirm(false) }} />
        {existing && <>
            {selected ? <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--app-border)] px-3 py-2">
                <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{current?.title ?? selected.title}</div>
                    <div className="break-all text-xs text-[var(--app-hint)]">{getFlavorLabel(selected.flavor)} · {selected.path} · {selected.machineId}</div>
                    {!current && <p role="alert" className={hintClass}>{t('workbench.sessionUnavailable')}</p>}
                    {current?.busy && <p className={hintClass}>{t('handoff.queue')}</p>}
                </div>
                <button type="button" className="min-h-11 shrink-0 text-sm text-[var(--app-link)]"
                    onClick={() => { select(undefined); confirm(false) }}>{t('handoff.change')}</button>
            </div> : <>
                <input type="search" value={search} onChange={e => setSearch(e.target.value)}
                    className={fieldClass} placeholder={t('handoff.search')} aria-label={t('handoff.search')} />
                <div className="max-h-[min(30dvh,16rem)] min-w-0 overflow-y-auto overscroll-contain">
                    {[true, false].map(same => {
                        const group = matches.filter(item => item.sameProject === same)
                        return group.length ? <div key={String(same)}>
                            <h3 className="px-2 py-1 text-xs font-medium text-[var(--app-hint)]">{t(same ? 'handoff.same' : 'handoff.other')}</h3>
                            {group.map(item => <button key={item.id} type="button" onClick={() => { select(item); confirm(false) }}
                                className="flex min-h-12 w-full items-center gap-2 rounded-xl px-2 py-1 text-left hover:bg-[var(--app-subtle-bg)]">
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm">{item.title}</span>
                                    <span className="block truncate text-xs text-[var(--app-hint)]">{getFlavorLabel(item.flavor)} · {item.id.slice(0, 6)} · {item.path}</span>
                                </span>
                                <span className="shrink-0 text-xs text-[var(--app-hint)]">{t(item.busy ? 'handoff.busy' : 'handoff.idle')}</span>
                            </button>)}
                        </div> : null
                    })}
                    {!matches.length && !targets.isError && <p className={hintClass}>{t(targets.isPending ? 'workbench.loading' : 'handoff.noMatch')}</p>}
                </div>
            </>}
            {targets.isError && <button type="button" onClick={() => void targets.refetch()}>{t('workbench.retry')}</button>}
            {current && !current.sameProject && <label className="flex min-h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={confirmed} onChange={e => confirm(e.target.checked)} className="size-4 shrink-0" />
                {t('handoff.confirm')}
            </label>}
        </>}
    </div>
    return { destination, valid, selector }
}
