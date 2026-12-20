import { costSuffix } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { lazy, Suspense, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Ellipsis, Plus, RefreshCw, Sprout, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react'
import { isProjectOrigin, mergeMemoryText, type MemoryLifetime, type GrowthSaveResult, GrowthTextSchema, type GrowthAction, type GrowthItem, type GrowthView, MemoryBackendSchema, type RefinementUsage } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { fieldClass, hintClass, SectionPanel, panelClass, panelLinkClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { GrowthOverview } from './GrowthOverview'
import { useGrowth } from './useGrowth'
import { useMemoryLibrary } from './useMemoryLibrary'
import { PluginSwitch } from '@/components/PluginSwitch'
import { LifetimePicker, MemoryEditor, ScopePicker } from './MemoryEditor'
import { displayScope, ScopeBadge, ScopeFilters, type ScopeFilter } from './MemoryScope'

const LearningTools = lazy(() => import('./LearningTools'))
const MemoryCatalog = lazy(() => import('./MemoryCatalog'))
const GrowthReport = lazy(() => import('./GrowthReport'))
const GrowthUsage = lazy(() => import('./LearningTools').then(module => ({ default: module.GrowthUsage })))
const Costs = lazy(() => import('./Costs'))
const sections = ['overview', 'memories', 'report', 'tools', 'costs'] as const

const states = ['active', 'pending', 'ignored'] as const

function MemoryUsage({ records }: { records: RefinementUsage[] }) {
    const { t } = useTranslation()
    const status = (record: RefinementUsage) => !record.model ? t('prediction.rulesOnly')
        : record.usage ? t('growth.modelTokens', { n: formatCompactTokenCount(record.usage.total) }) + costSuffix(record.nanoUsd)
        : t('prediction.unknownTokens')
    return <details className="border-t border-[var(--app-divider)] px-4 py-1 text-xs tabular-nums">
        <summary className="cursor-pointer py-3 font-medium">
            {t('growth.modelHistory')} · {status(records[0])}
        </summary>
        {records.map(record => <div className="flex flex-wrap items-center justify-between gap-2 pb-2" key={record.date}>
            <time dateTime={record.date}>{record.date.slice(5)}</time>
            <span className="text-[var(--app-hint)]">{t('growth.processed', { n: record.samples, edits: record.updated })}</span>
            <span>{status(record)}</span>
        </div>)}
    </details>
}

export function Experience({ item, onAction, busy, searchable }: {
    item: GrowthItem; searchable: boolean; onAction: (action: GrowthAction) => void; busy: boolean
}) {
    const { t } = useTranslation()
    const [editing, edit] = useState(false)
    const [more, showMore] = useState(false)
    const [text, change] = useState(item.text)
    const [scope, setScope] = useState(displayScope(item))
    const initialLife = item.lifetime ?? (item.state !== 'pending' ? 'permanent' : item.kind === 'preference' ? 'week' : 'rolling')
    const [lifetime, setLifetime] = useState<MemoryLifetime>(initialLife)
    const [topic, setTopic] = useState(item.topic ?? '')
    const [share, setShare] = useState(false)
    const localProject = item.state === 'active' && item.scope === 'project' && scope === 'project' &&
        !!item.binding && !isProjectOrigin(item.binding)
    const target = { id: item.id, revision: item.revision }
    const valid = GrowthTextSchema.safeParse(text).success
    const origin = item.source === 'native' ? 'Codex' : 'SHAPI'
    const title = item.scope === 'global' ? '' : item.binding ?? item.project.path
    const changeMode = () => { showMore(false); setShare(false); change(item.text); setScope(displayScope(item)); setLifetime(initialLife); setTopic(item.topic ?? ''); edit(!editing) }
    const propose = (action: 'edit' | 'approve') => onAction({
        action, ...target, text, scope, ...(localProject && share && { shareProject: true as const }),
        ...(lifetime !== initialLife && { lifetime }), ...(topic !== (item.topic ?? '') && { topic })
    })
    return <li className="grid min-w-0 gap-2 p-4">
        <header className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-[var(--app-hint)]">
            <strong className="shrink-0 font-medium text-[var(--app-link)]">{item.profile ? t('growth.category.' + item.profile.category) : t('growth.' + item.kind)}</strong>
            {item.candidate && <span className="shrink-0 rounded-md bg-amber-500/10 px-1.5 py-1 font-medium text-amber-700 dark:text-amber-300">
                {t('growth.candidate')}
            </span>}
            <ScopeBadge item={item} />
            <span dir="auto" title={title} className="min-w-0 flex-1 truncate">{title}</span>
            {item.source === 'mcp' && item.sessionId && item.sessionId !== 'mcp'
                ? <Link to="/sessions/$sessionId" params={{ sessionId: item.sessionId }} className={panelLinkClass}>MCP ↗</Link>
                : item.source === 'manual' || item.source === 'mcp' ? <span>{t('growth.source.' + item.source)}</span> : item.source === 'native'
                ? <Link to="/sessions/codex/$codexSessionId" params={{ codexSessionId: item.sessionId }}
                    search={{ machineId: item.project.machineId }} className={panelLinkClass}>{origin} ↗</Link>
                : <Link to="/sessions/$sessionId" params={{ sessionId: item.sessionId }} className={panelLinkClass}>{origin} ↗</Link>}
        </header>
        {editing ? <>
            <ScopePicker value={scope} change={setScope} session={!!item.sessionId && item.sessionId !== 'mcp'} globalOnly={item.project.machineId === '-'} />
            {localProject && <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={share} onChange={e => setShare(e.target.checked)} />
                {t('growth.shareProject')}
            </label>}
            <LifetimePicker value={lifetime} change={setLifetime} topic={topic} setTopic={setTopic} />
            <textarea aria-label={t('growth.edit')} rows={3} maxLength={200} className={fieldClass}
                value={text} onChange={e => change(e.currentTarget.value)} />
            {!valid && <p role="alert" className={hintClass}>{t('growth.invalid')}</p>}
        </> : <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">{item.text}</p>}
        <details className="break-words text-xs leading-relaxed text-[var(--app-hint)]">
            <summary className="cursor-pointer py-1">
                {item.topic && item.topic + ' · '}{item.expiresAt && item.expiresAt <= Date.now() ? t('growth.expired')
                    : item.expiresAt ? t('growth.until', { date: new Date(item.expiresAt).toLocaleString() }) : t('growth.life.' + initialLife)}
            </summary>
            <time>{new Date(item.lastSeen).toLocaleString()}</time> · {t('growth.evidence', { n: item.seen, count: item.quotes })}
            {!!item.recalls && ' · ' + t('growth.recalls', { n: item.recalls })}
            {!!item.offered && <p>{t('growth.decisions', {
                offered: item.offered, used: item.adopted ?? 0, irrelevant: item.irrelevant ?? 0, corrected: item.corrections ?? 0
            })}</p>}
        </details>
        <div className="flex flex-wrap items-center gap-2">
            {item.state === 'pending' ? <>
                <Button disabled={busy || !valid} onClick={() => propose('approve')}>
                    {t(scope === 'global' ? 'growth.approveGlobal' : 'growth.approve')}
                </Button>
                <Button variant="secondary" disabled={busy} onClick={changeMode}>
                    {t(editing ? 'growth.cancel' : 'growth.edit')}
                </Button>
                <button type="button" className={hintClass + ' min-h-10 px-1'} disabled={busy}
                    onClick={() => onAction({ action: 'ignore', ...target })}>{t('growth.ignore')}</button>
            </> : item.state === 'active' && <>
                {searchable && !editing && [true, false].map(useful => {
                    const Icon = useful ? ThumbsUp : ThumbsDown
                    return <button key={String(useful)} type="button" disabled={busy} aria-pressed={item.useful === useful}
                        aria-label={t(useful ? 'growth.useful' : 'growth.suppress')} title={t(useful ? 'growth.useful' : 'growth.suppress')}
                        className="grid size-10 place-items-center rounded-lg text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-link)]"
                        onClick={() => onAction({ action: 'feedback', ...target, useful })}><Icon size={16} /></button>
                })}
                {editing && <Button disabled={!valid || busy} onClick={() => propose('edit')}>
                    {t(scope === 'global' && item.scope !== 'global' ? 'growth.approveGlobal' : 'button.save')}
                </Button>}
                <Button variant="secondary" className="ml-auto" disabled={busy} onClick={changeMode}>
                    {t(editing ? 'button.cancel' : 'growth.edit')}
                </Button>
                {!editing && <button type="button" className="grid size-10 place-items-center rounded-lg text-[var(--app-hint)] aria-expanded:bg-[var(--app-secondary-bg)]"
                    aria-expanded={more} aria-label={t('growth.actions')} onClick={() => showMore(!more)}>
                    <Ellipsis size={18} />
                </button>}
            </>}
            {!editing && (item.state !== 'active' || more) && <div className={item.state === 'active'
                ? 'flex w-full flex-wrap items-center gap-2 border-t border-[var(--app-divider)] pt-2' : 'contents'}>
                {item.state === 'active' && (item.scope === 'project' || item.scope === 'repository' || !item.scope) &&
                    <Button variant="outline" className="px-2" disabled={busy} onClick={() => { setScope('global'); edit(true); showMore(false) }}>
                        {t('growth.makeGlobal')}
                    </Button>}
                {item.state !== 'pending' && <Button variant="outline" className="px-2" disabled={busy} onClick={() => onAction({
                    action: item.state === 'active' ? 'revoke' : 'restore', ...target
                })}>{t(item.state === 'active' ? 'growth.revoke' : 'growth.restore')}</Button>}
                <button type="button" aria-label={t('growth.delete')} className="ml-auto grid size-10 place-items-center text-[var(--app-hint)]"
                    disabled={busy} onClick={() => onAction({ action: 'delete', ...target })}><Trash2 size={16} /></button>
            </div>}
        </div>
    </li>
}

function RetrievalSettings({ settings, busy, save }: {
    settings: NonNullable<GrowthView['retrieval']>; busy: boolean; save: (action: GrowthAction) => void
}) {
    const { t } = useTranslation()
    const [backend, setBackend] = useState(settings.backend)
    const [auto, setAuto] = useState(settings.auto)
    const changed = backend !== settings.backend || auto !== settings.auto
    return <details className={panelClass + ' px-4 text-sm'}>
        <summary className="cursor-pointer py-3 font-medium">
            {t('growth.retrieval')} · {t('growth.backend.' + settings.backend)}
            {settings.backend !== 'local' && ' · ' + t('growth.index.' + settings.status)}
        </summary>
        <div className="grid gap-3 pb-3">
            <select className={fieldClass} aria-label={t('growth.retrieval')} value={backend} disabled={busy}
                onChange={event => setBackend(MemoryBackendSchema.parse(event.currentTarget.value))}>
                {MemoryBackendSchema.options.map(key => <option key={key} value={key} disabled={key === 'qdrant' && !settings.qdrant}>
                    {t('growth.backend.' + key)}
                </option>)}
            </select>
            {backend !== 'local' && <p className={hintClass}>{t(backend === 'adaptive' ? 'growth.adaptivePrivacy' : 'growth.semanticPrivacy')}</p>}
            <div className="flex items-center justify-between gap-2">
                <span>{t('growth.auto')}</span>
                <PluginSwitch label={t('growth.auto')} checked={auto} disabled={busy} onChange={setAuto} />
            </div>
            {auto && <p className={hintClass}>{t('growth.autoPrivacy')}</p>}
            {changed && <Button disabled={busy || (backend === 'qdrant' && !settings.qdrant)}
                onClick={() => save({ action: 'retrieval', backend, auto, budget: settings.budget })}>{t('button.save')}</Button>}
        </div>
    </details>
}

export function GrowthCenter() {
    const { t, locale } = useTranslation()
    const { query, action, stats, refreshReport } = useGrowth(false)
    const [review, setReview] = useState<{
        input: Extract<GrowthAction, { text: string }>
        existing: Extract<GrowthSaveResult, { ok: false }>['review']
    }>()
    const [page, setPage] = useState<typeof sections[number]>('overview')
    const [usageOpen, setUsageOpen] = useState(false)
    const [catalog, showCatalog] = useState(false)
    const [adding, setAdding] = useState(false)
    const [search, setSearch] = useState('')
    const [tab, setTab] = useState<GrowthItem['state']>('active')
    const [filter, setFilter] = useState('')
    const [level, setLevel] = useState<ScopeFilter>('all')
    const [confirm, setConfirm] = useState<GrowthAction>()
    const data = query.data
    const busy = action.isPending
    const library = useMemoryLibrary(data, query.dataUpdatedAt, page === 'memories', {
        term: search, state: tab, project: filter, level
    })
    const { summary, projects, project, items: visible, filtered } = library
    if (query.isError && (!data || page !== 'memories')) return <Button variant="outline" onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
    if (!data) return <p role="status" className={hintClass}>{t('growth.loading')}</p>
    const hasNotes = data.more || !!data.items.length
    const emptyKey = filtered ? 'growth.noMatch' : tab === 'pending' ? 'growth.noPending'
        : data.enabled || data.searchEnabled ? 'growth.empty' : 'growth.paused'
    function openFromOverview(next: 'report' | 'memories') {
        setPage(next)
        const target = document.getElementById('growth-page-tab-' + next)
        target?.focus({ preventScroll: true })
        target?.scrollIntoView?.({ block: 'nearest' })
    }
    function resetFilters() {
        setLevel('all')
        setFilter('')
        setSearch('')
    }
    function browse(state: GrowthItem['state'], add = false) {
        resetFilters()
        showCatalog(false)
        setAdding(add)
        setTab(state)
        openFromOverview('memories')
    }
    const save = (input: GrowthAction) => action.mutate(input, { onSuccess: result => {
        if (!result.ok && 'text' in input) setReview({ input, existing: result.review })
        else if (input.action === 'remember') {
            browse('active')
        }
    } })
    const merged = review && !review.existing.conflict && mergeMemoryText(review.existing.text, review.input.text)
    const remove = confirm?.action === 'delete'
    const label = t(remove ? 'growth.delete' : 'growth.clear')
    return <>
        <section id="growth-nightly" className={panelClass}>
            {!data.enabled && <div className="flex min-h-12 items-center justify-between gap-2 border-b border-[var(--app-divider)] px-4 text-sm">
                <span className="font-medium">{t('growth.searchEnabled')}</span>
                <PluginSwitch label={t('growth.searchEnabled')} checked={data.searchEnabled} disabled={busy}
                    onChange={enabled => action.mutate({ action: 'enable', feature: 'search', enabled })} />
            </div>}
            <div className="flex min-h-12 items-center justify-between gap-2 px-4 text-sm">
                <span className="inline-flex items-center gap-2 font-medium"><Sprout size={17} />{t('growth.nightly')}</span>
                <PluginSwitch label={t('growth.nightly')} checked={data.enabled && data.searchEnabled} disabled={busy}
                    onChange={enabled => action.mutate({ action: 'enable', feature: 'nightly', enabled },
                        { onSuccess: () => { if (!enabled) setAdding(false) } })} />
            </div>
        </section>
        {action.isError && <p className={hintClass} role="alert">{t('growth.failed')}</p>}
        <div className={locale === 'en' ? 'min-w-0 max-[460px]:[&_.chat-segment]:px-0! max-[460px]:[&_.chat-segment]:text-xs! max-[360px]:-mx-2 max-[360px]:[&_.chat-segment]:text-[11px]!' : 'min-w-0'}>
            <ChatDetailTabs label={t('growth.title')} value={page} onChange={setPage} idPrefix="growth-page"
                tabs={sections.map(value => ({ value, label: t('growth.' + value) }))} />
        </div>
        <div className="grid min-w-0 gap-4" role="tabpanel" id={'growth-page-panel-' + page} aria-labelledby={'growth-page-tab-' + page}>
            {page === 'overview' ? <GrowthOverview data={data} counts={summary.counts}
                browse={browse} report={() => openFromOverview('report')} />
            : page === 'costs' ? <Suspense fallback={<p className={hintClass}>{t('growth.loading')}</p>}>
                <Costs />
            </Suspense> : page === 'tools' ? <Suspense fallback={<p className={hintClass}>{t('growth.loading')}</p>}>
                <LearningTools />
            </Suspense> : page === 'report' ? <>
                {data.mcpEligible && data.searchEnabled && data.retrieval && <RetrievalSettings
                    key={data.retrieval.backend + ':' + data.retrieval.auto} settings={data.retrieval} busy={busy} save={save} />}
                {data.enabled && data.mcpEligible && <SectionPanel title={t('growth.model')} action={
                    <PluginSwitch checked={!!data.modelEnabled} label={t('growth.model')} disabled={busy}
                        onChange={enabled => save({ action: 'model', enabled })} />
                }>
                    <p className={hintClass + ' px-4 pb-3'}>{t('growth.modelPrivacy')}</p>
                </SectionPanel>}
                <Suspense fallback={<p className={hintClass}>{t('growth.loading')}</p>}>
                    <GrowthReport data={data} refreshing={query.isFetching} refresh={refreshReport}
                        undo={(id, revision) => action.mutateAsync({ action: 'revoke', id, revision })}
                        open={() => document.getElementById('growth-nightly')?.scrollIntoView?.({ block: 'center' })} />
                </Suspense>
                <details className={panelClass + ' px-4 text-sm'} open={usageOpen}
                    onToggle={event => setUsageOpen(event.currentTarget.open)}>
                    <summary className="cursor-pointer py-4 font-semibold">
                        <span>{t('growth.otherStats')}</span>
                        <span className="ml-2 text-xs font-medium text-[var(--app-link)]">{t('prediction.board.title')}</span>
                    </summary>
                    {usageOpen && <div className="grid gap-3 pb-4">
                        {!!stats?.shown && <p className={hintClass}>{t('growth.adoption', {
                            n: stats.accepted, total: stats.shown, percent: Math.round(100 * stats.accepted / stats.shown)
                        })}</p>}
                        {!!summary.ratings.total && <p className={hintClass}>{t('growth.rated', {
                            n: summary.ratings.unhelpful, total: summary.ratings.total
                        })}</p>}
                        {!!data.refinementUsage?.length && <MemoryUsage records={data.refinementUsage} />}
                        <Suspense fallback={null}><GrowthUsage /></Suspense>
                    </div>}
                </details>
                <Link className={panelLinkClass + ' py-2 text-center text-sm'} to="/daily">{t('growth.brief')} ↗</Link>
            </> : <>
                {data.searchEnabled && <section className={panelClass}>
                    <button type="button" className="flex min-h-12 w-full items-center justify-between px-4 text-sm font-medium"
                        aria-expanded={catalog} onClick={() => showCatalog(!catalog)}>
                        {t('growth.catalog')}<span aria-hidden className="text-[var(--app-hint)]">{catalog ? '−' : '+'}</span>
                    </button>
                    {catalog && <Suspense fallback={<p className={hintClass}>{t('growth.loading')}</p>}>
                        <MemoryCatalog owner={!!data.mcpEligible} />
                    </Suspense>}
                </section>}
                <SectionPanel title={t('growth.items')} action={<div className="flex items-center gap-1">
                    {filtered && <button type="button" className={panelLinkClass + ' min-h-10 px-1 text-sm'}
                        onClick={resetFilters}>{t('growth.resetFilters')}</button>}
                    {data.enabled && <button type="button" className="grid size-10 place-items-center text-[var(--app-link)]"
                        aria-label={t('growth.add')} onClick={() => setAdding(!adding)}><Plus size={18} /></button>}
                    <button type="button" aria-label={t('growth.refresh')} disabled={query.isFetching || library.fetching}
                        className="grid size-10 place-items-center" onClick={refreshReport}>
                        <RefreshCw size={16} className={query.isFetching ? 'motion-safe:animate-spin' : undefined} />
                    </button></div>}>
                    {adding && data.enabled && <MemoryEditor project={projects.get(project)} busy={busy}
                        close={() => setAdding(false)} save={save} />}
                    <div className="grid min-w-0 gap-2 p-3 max-[420px]:[&_.chat-segment]:px-1! max-[420px]:[&_.chat-segment]:text-xs!">
                        {(hasNotes || filtered) && <ScopeFilters value={level} change={value => {
                            setLevel(value)
                            if (value === 'global') setFilter('')
                        }} />}
                        {data.searchEnabled && (hasNotes || !!search) && <input type="search" className={fieldClass} value={search} maxLength={200}
                            aria-label={t('growth.search')} placeholder={t('growth.search')} onChange={event => setSearch(event.target.value)} />}
                        {(projects.size > 1 || !!project) && level !== 'global' && <select aria-label={t('growth.project')} className={fieldClass + ' truncate'}
                            value={project} onChange={e => setFilter(e.currentTarget.value)}>
                            <option value="">{t('growth.project')}</option>
                            {[...projects].map(([key, p]) => <option key={key} value={key}>{key.startsWith('git:') ? key.slice(4) : p.path + ' · ' + p.machineId.slice(0, 8)}</option>)}
                        </select>}
                        <ChatDetailTabs value={tab} onChange={setTab} idPrefix="growth" label={t('growth.items')}
                            tabs={states.map(value => ({ value, label: t('growth.' + value) + ' ' + (library.counts?.[value] ?? '…') }))} />
                    </div>
                    <div id={'growth-panel-' + tab} role="tabpanel" aria-labelledby={'growth-tab-' + tab}>
                        {library.loading ? <p role="status" className={hintClass + ' p-5 text-center'}>{t('growth.loading')}</p>
                        : visible.length ? <ul className="divide-y divide-[var(--app-divider)]">
                            {visible.map(item => <Experience key={item.id + ':' + item.revision} item={item} busy={busy} searchable={data.searchEnabled}
                                onAction={input => input.action === 'delete' ? setConfirm(input) : save(input)} />)}
                        </ul> : !library.failed && <p role="status" className={hintClass + ' p-5 text-center'}>{t(emptyKey)}</p>}
                    </div>
                    {library.failed || query.isError ? <Button variant="outline" className="w-full"
                        onClick={query.isError ? refreshReport : library.retry}>{t('growth.retry')}</Button>
                    : library.more && <Button variant="outline" disabled={library.fetching} className="w-full"
                        onClick={library.loadMore}>{t(library.fetching ? 'growth.loading' : 'growth.more')}</Button>}
                </SectionPanel>
                {(hasNotes || data.days.length) ? <button type="button" className="mx-auto min-h-11 text-sm text-red-500"
                    onClick={() => setConfirm({ action: 'clear' })}>{t('growth.clear')}</button> : null}
            </>}
        </div>
        {review && <ConfirmDialog isOpen title={t(review.existing.conflict ? 'growth.conflict' : 'growth.similar')}
            confirmLabel={t('growth.replace')} confirmingLabel={t('growth.replace')}
            description={<div className="grid gap-3 break-words">
                <p>{t('growth.existing')} · {review.existing.text}</p>
                <p>{t('growth.proposed')} · {review.input.text}</p>
                {merged && <div className="grid gap-2 rounded-lg bg-[var(--app-bg)] p-2">
                    <p>{merged}</p>
                    <Button disabled={busy} onClick={() => {
                        save({ ...review.input, decision: { id: review.existing.id, revision: review.existing.revision, mode: 'merge' } })
                        setReview(undefined)
                    }}>{t('growth.merge')}</Button>
                </div>}
                {!review.existing.conflict && <Button variant="outline" disabled={busy} onClick={() => {
                    save({ ...review.input, decision: { id: review.existing.id, revision: review.existing.revision, mode: 'keep' } })
                    setReview(undefined)
                }}>{t('growth.keepBoth')}</Button>}
            </div>}
            isPending={busy} onClose={() => setReview(undefined)} onConfirm={async () => {
                const result = await action.mutateAsync({ ...review.input,
                    decision: { id: review.existing.id, revision: review.existing.revision, mode: 'replace' } })
                if (result.ok && review.input.action === 'remember') {
                    browse('active')
                }
            }} />}
        <ConfirmDialog isOpen={!!confirm} title={label} confirmLabel={label} confirmingLabel={label} destructive
            description={t(remove ? 'growth.deleteBody' : 'growth.clearBody')} onClose={() => setConfirm(undefined)}
            isPending={busy} onConfirm={async () => { if (confirm) await action.mutateAsync(confirm) }} />
    </>
}
