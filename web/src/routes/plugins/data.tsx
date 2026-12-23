import { EmptyState, ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { DataRemovalDialog, expiresOnUnpin } from '@/components/dataView/DataRemovalDialog'
import { PluginHeader, pluginContent, pluginSurface } from '@/components/PluginLayout'
import { useCallback, useEffect, useState } from 'react'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useNavigate } from '@tanstack/react-router'
import { ChartColumn, FileJson, Plus, Search, Star, Table2, Trash2 } from 'lucide-react'
import { DATA_VIEW_LIMIT, type DataCard } from '@hapi/protocol/schemas'
import { transferData, type DataDraft } from '@/lib/data-draft'
import { getSessionDisplayTitle } from '@/lib/session-title'
import type { SessionSummary } from '@/types/api'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { bar, btn, field, muted, panel, searchField, tab, useWords } from '@/components/dataView/common'
import Viewer from '@/components/dataView/Viewer'

export default function DataPluginPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const w = useWords()
    const goBack = useAppGoBack('/features')
    const navigate = useNavigate()
    const [cards, update] = useState<DataCard[]>()
    const [removal, setRemoval] = useState<{ card: DataCard; unpin: boolean }>()
    const [current, open] = useState<DataCard>()
    const [transfer, setTransfer] = useState<{ draft: DataDraft; sessions: SessionSummary[] }>()
    const [sessionFilter, setSessionFilter] = useState('')
    function forward(draft: DataDraft) {
        const sourceId = current?.sessionId
        open(undefined)
        setSessionFilter('')
        setTransfer({ draft, sessions: [] })
        void api.getSessions().then(({ sessions }) => {
            const sorted = [...sessions].sort((a, b) => Number(b.id === sourceId) - Number(a.id === sourceId) || b.updatedAt - a.updatedAt)
            setTransfer(prev => prev?.draft === draft ? { draft, sessions: sorted } : prev)
        }, () => { setTransfer(undefined); fail(true) })
    }
    const [adding, add] = useState(false)
    const [name, rename] = useState('')
    const [source, edit] = useState('')
    const [busy, wait] = useState(false)
    const [error, fail] = useState(false)
    const [favorite, onlySaved] = useState(false)
    const [search, find] = useState('')
    const [rev, refresh] = useState(0)
    const reload = useCallback(() => refresh(n => n + 1), [])
    useEffect(() => {
        const controller = new AbortController()
        void api.listDataViews(controller.signal).then(items => {
            if (!controller.signal.aborted) { update(items); fail(false) }
        }).catch(() => { if (!controller.signal.aborted) fail(true) })
        window.addEventListener('focus', reload)
        return () => { controller.abort(); window.removeEventListener('focus', reload) }
    }, [api, reload, rev])
    async function create() {
        wait(true)
        try {
            const format = /^\s*[[{]/.test(source) ? 'json' : 'csv'
            const result = await api.importDataView({ source, title: name.trim() || format.toUpperCase(), format })
            add(false)
            edit('')
            rename('')
            fail(false)
            reload()
            open(result)
        } catch { fail(true) }
        finally { wait(false) }
    }
    const term = search.trim().toLowerCase()
    const list = cards?.filter(c => (!favorite || c.favorite) && (!term || c.title.toLowerCase().includes(term)))
    return <div className={pluginSurface}>
        <PluginHeader title={t('dataView.title')} onBack={goBack}
            actions={<button className={btn} aria-label={w('导入', 'Import')} onClick={() => { add(true); fail(false) }}><Plus className="size-5" /></button>} />
        <main className="app-scroll-y min-h-0 flex-1">
            <div className={pluginContent}>
                <div className={bar}>
                    <button className={tab} aria-pressed={!favorite} onClick={() => onlySaved(false)}>{w('最近', 'Recent')}</button>
                    <button className={tab} aria-pressed={favorite} onClick={() => onlySaved(true)}>{w('收藏', 'Saved')}</button>
                    <label className={searchField + ' ml-auto'}>
                        <Search className="size-4 shrink-0" />
                        <input className="min-w-0 flex-1 bg-transparent outline-none" type="search" aria-label={w('搜索数据', 'Search')} placeholder={w('搜索数据', 'Search')} value={search} onChange={e => find(e.target.value)} />
                    </label>
                </div>
                {error && !adding && <ErrorNotice><button className={btn} onClick={reload}>{w('操作失败，重试', 'Retry')}</button></ErrorNotice>}
                {!cards && !error && <ListSkeleton label={t('loading')} />}
                {list && !list.length && (search.trim() || favorite) && <EmptyState>
                    {search.trim() ? w('没有匹配的数据', 'No matching data') : w('暂无收藏', 'No saved snapshots')}
                    <button className={btn} onClick={() => { find(''); onlySaved(false) }}>{w('清除筛选', 'Clear filters')}</button>
                </EmptyState>}
                {list && !list.length && !term && !favorite && <button className={panel + ' flex min-h-32 w-full items-center justify-center gap-2 text-[var(--app-link)]'} onClick={() => add(true)}>
                    <Plus className="size-5" />{w('导入 JSON / CSV', 'Import JSON / CSV')}</button>}
                {!!list?.length && <div className={panel + ' divide-y divide-[var(--app-divider)]'}>
                    {list.map(c => {
                        const Icon = c.view === 'chart' ? ChartColumn : c.view === 'json' ? FileJson : Table2
                        return <div key={c.id} className="flex items-center px-2">
                            <button className="flex min-h-[68px] min-w-0 flex-1 items-center gap-3 px-2 text-left" onClick={() => open(c)}>
                                <Icon className="size-5 shrink-0 text-[var(--app-link)]" />
                                <span className="min-w-0">
                                    <strong className="block truncate text-[15px]">{c.title}</strong>
                                    <span className={muted + ' block truncate text-xs'}>{c.count} {w('条', 'rows')} · {new Date(c.createdAt).toLocaleString()}</span>
                                </span>
                            </button>
                            <button className={btn + ' aria-pressed:text-[var(--app-link)]'} aria-label={w('收藏', 'Favorite')} aria-pressed={c.favorite} onClick={() => {
                                if (expiresOnUnpin(c)) return setRemoval({ card: c, unpin: true })
                                void api.favoriteDataView(c.id, !c.favorite).then(reload, () => fail(true))
                            }}><Star className="size-4" fill={c.favorite ? 'currentColor' : 'none'} /></button>
                            <button className={btn} aria-label={w('删除', 'Delete')} onClick={() => setRemoval({ card: c, unpin: false })}><Trash2 className={'size-4 ' + muted} /></button>
                        </div>
                    })}
                </div>}
                <p className={muted + ' text-center text-xs'}>{w('仅当前工作区可见 · 未收藏的快照保留 24 小时', 'Workspace only · Unsaved snapshots expire after 24 hours')}</p>
            </div>
        </main>
        {removal && <DataRemovalDialog {...removal} close={() => setRemoval(undefined)} confirm={async () => {
            if (removal.unpin) await api.favoriteDataView(removal.card.id, false)
            else await api.deleteDataView(removal.card.id)
            reload()
        }} />}
        {current && <Viewer card={current} forward={forward} close={() => open(undefined)} changed={reload} />}
        {transfer && <BottomDrawer open inputDialog title={w('选择会话', 'Choose session')} subtitle={transfer.draft.label}
            onOpenChange={next => { if (!next) setTransfer(undefined) }}>
            <input className={field + ' mb-2 w-full'} type="search" placeholder={w('搜索会话', 'Search sessions')}
                value={sessionFilter} onChange={e => setSessionFilter(e.target.value)} />
            {transfer.sessions.filter(s => getSessionDisplayTitle(s).toLowerCase().includes(sessionFilter.toLowerCase())).map(s =>
                <button key={s.id} className="block min-h-12 w-full truncate border-b border-[var(--app-divider)] px-2 text-left"
                    onClick={() => {
                        transferData(api, s.id, transfer.draft)
                        setTransfer(undefined)
                        void navigate({ to: '/sessions/$sessionId', params: { sessionId: s.id }, state: { returnToTool: true } })
                    }}>{getSessionDisplayTitle(s)}</button>)}
        </BottomDrawer>}
        {adding && <BottomDrawer open inputDialog busy={busy} onOpenChange={next => {
            if (!busy && !next) { add(false); edit(''); rename(''); fail(false) }
        }} title={w('导入工作区', 'Import to workspace')}>
            <div className="space-y-3">
                <input className={field + ' w-full'} maxLength={120} placeholder={w('名称（可选）', 'Name (optional)')} value={name} onChange={e => rename(e.target.value)} />
                <input className="w-full text-sm" type="file" accept=".json,.csv" disabled={busy} onChange={async e => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    edit('')
                    if (file.size > DATA_VIEW_LIMIT) return fail(true)
                    wait(true)
                    try { edit(await file.text()); rename(file.name.slice(0, 120)); fail(false) }
                    catch { fail(true) } finally { wait(false) }
                }} />
                <textarea className={field + ' min-h-36 w-full py-2 font-mono'} autoComplete="off" spellCheck={false}
                    value={source} onChange={e => edit(e.target.value)} placeholder={w('或粘贴 JSON / CSV · 最大 8 MiB', 'Or paste JSON / CSV · Max 8 MiB')} />
                {error && <ErrorNotice>{w('请检查文件格式、大小及工作区容量。', 'Check format, size and workspace quota.')}</ErrorNotice>}
                <button className={tab + ' w-full'} aria-pressed disabled={busy || !source.trim()} onClick={() => void create()}>{w('导入并查看', 'Import and view')}</button>
            </div>
        </BottomDrawer>}
    </div>
}
