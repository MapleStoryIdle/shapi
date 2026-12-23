import { FormSelect, field } from '@/components/ui/FormControls'
import { EmptyState, ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { useRef, useState } from 'react'
import { ArrowDownWideNarrow, ChevronLeft, ChevronRight, Clock3, GitBranch, MessageSquarePlus, RefreshCw, Search, SlidersHorizontal, UserRound } from 'lucide-react'
import { DEFAULT_TEST_BRANCH, zenRulesFor, zenPageSize, type ZenBrowse, type ZenDashboard } from '@hapi/protocol/schemas'
import { pluginPanel } from '@/components/PluginLayout'
import { useZenBrowse } from '@/hooks/queries/useZenTao'
import { action, highlighted, liveJob, muted, type Card, type Job, type Labels } from './AssignBug'

const initial: ZenBrowse = { op: 'browse', page: 1, product: null, status: 'all', mine: false, order: 'desc' }
export function BugStatus({ status, l }: { status: string; l: Labels }) {
    const label = status === 'active' ? l('激活', 'Active') : status === 'closed' ? l('已关闭', 'Closed')
        : status === 'resolved' ? l('已解决', 'Resolved') : status || '—'
    return <StatusLabel tone={status === 'active' ? 'warning' : status === 'resolved' ? 'default' : 'muted'}>{label}</StatusLabel>
}

const date = (at: number, l: Labels) => {
    const minutes = Math.floor((Date.now() - at) / 60000)
    if (minutes < 1) return l('刚刚', 'Now')
    if (minutes < 60) return minutes + l(' 分钟前', 'm ago')
    if (minutes < 1440) return Math.floor(minutes / 60) + l(' 小时前', 'h ago')
    return new Date(at).toLocaleDateString()
}

function progress(job: Job, l: Labels) {
    const stages = { analyze: l('分析中', 'Analyzing'), fix: l('修复与测试', 'Fix & test'), review: l('独立审查', 'Review'),
        deliver: l('推送至 ', 'Pushing to ') + (job.flow?.testBranch ?? DEFAULT_TEST_BRANCH), resolve: l('回写禅道', 'Resolving') }
    const states = {
        queued: job.position ? l('排队第 ' + job.position + ' 位', 'Queue #' + job.position) : l('排队中', 'Queued'),
        running: job.stage ? stages[job.stage] : stages.analyze, approval: l('待审批', 'Approval needed'),
        failed: l('失败', 'Failed'), blocked: l('需处理', 'Blocked'), uncertain: l('待核对', 'Check result'),
        review: l('待确认', 'Pending'), unmatched: l('待分配', 'Unassigned'), ignored: l('已忽略', 'Ignored'),
        cancelled: l('已取消', 'Cancelled'), completed: job.flow ? l('已解决', 'Resolved') : l('分析完成', 'Analyzed')
    }
    return states[job.state]
}

type Props = {
    data: ZenDashboard, l: Labels, open: (id: number, assign?: boolean) => void
}

function BugCard({ data, l, open, bug, job, product }: Props & { bug: Card, job?: Job, product?: string }) {
    const active = bug.status === 'active'
    const owned = data.routes.assignees.includes(bug.assignedTo)
    const busy = job && liveJob(job)
    const canQueue = active && owned && !busy && job?.state !== 'uncertain' && data.enabled
    const session = data.targets.find(t => t.id === job?.sessionId)
    const rule = canQueue && !session && zenRulesFor(data.routes, bug)[0]
    const match = rule ? data.targets.find(t => t.id === rule.sessionId) : null
    const linked = rule && match && !rule.flow && !rule.auto && (match.linkOnly || match.writable)
    const recommended = rule && match && !match.linkOnly && !!match.writable === !!rule.flow
    const label = job && job.state !== 'unmatched' && job.state !== 'ignored'
        ? [session?.title ?? job.rule, progress(job, l)].filter(Boolean).join(' · ')
        : !active ? null : !owned ? l('不在监听范围', 'Outside routing scope')
            : linked ? l('已关联 ', 'Linked: ') + match.title
                : recommended ? l('推荐 ', 'Suggested: ') + match.title : l('未分配会话', 'No session')
    const priority = bug.priority === 1 ? 'bg-red-500/10 text-red-500' : bug.priority === 2
        ? 'bg-amber-500/10 text-amber-600' : 'bg-[var(--app-secondary-bg)] text-[var(--app-hint)]'
    return <article className={pluginPanel + ' flex min-w-0 flex-col px-4 pt-3 pb-1.5'}>
        <button className="flex min-w-0 flex-1 flex-col gap-2 pb-3 text-left" onClick={() => open(bug.id)}>
            <span className={'flex w-full flex-wrap items-center gap-2 ' + muted}>
                <span className="font-mono font-semibold">#{bug.id}</span>
                {!!bug.priority && <span className={'rounded-md px-1.5 py-0.5 text-xs font-semibold ' + priority}>P{bug.priority}</span>}
                <BugStatus status={bug.status} l={l} />
                {bug.opened != null && <time className="ml-auto text-xs" dateTime={new Date(bug.opened).toISOString()}>{date(bug.opened, l)}</time>}
            </span>
            <span className="line-clamp-2 w-full text-base font-semibold leading-6 [overflow-wrap:anywhere]">{bug.title}</span>
            <span className={'mt-auto flex w-full items-center gap-2 ' + muted}>
                <span className="min-w-0 truncate">{product || l('产品', 'Product') + ' #' + bug.product}
                    {!!bug.story && ' · ' + (bug.storyTitle || l('需求', 'Story') + ' #' + bug.story)}</span>
                <span className="ml-auto flex max-w-[42%] items-center gap-1">
                    <UserRound size={14} className="shrink-0" /><span className="truncate">{bug.assignedTo === data.profile?.account ? l('我', 'Me') : bug.assignedTo || '—'}</span>
                </span>
            </span>
        </button>
        <div className="flex items-center justify-between gap-2 border-t border-[var(--app-divider)] pt-1.5">
            <div className={'flex min-w-0 flex-1 items-center gap-1.5 ' + muted}>
                {label && <>
                    {busy ? <Clock3 className="shrink-0" size={15} /> : <GitBranch size={15} className="shrink-0" />}
                    <span className={'truncate ' + (job?.state === 'failed' ? 'text-[var(--app-badge-error-text)]' : '')} title={label}>{label}</span>
                </>}
            </div>
            {canQueue ? <button className={highlighted} onClick={() => open(bug.id, true)}>
                <MessageSquarePlus size={16} />{l('分配会话', 'Assign session')}</button>
                : <button className={action + ' !px-0'} onClick={() => open(bug.id)}>
                    {job?.state === 'approval' ? l('去确认', 'Approve') : busy ? l('查看进度', 'Progress') : l('查看详情', 'Details')}<ChevronRight size={15} />
                </button>}
        </div>
    </article>
}

export function BugList({ data, l, open }: Props) {
    const [tab, select] = useState<'all' | 'mine' | 'queue'>('all')
    const [request, setRequest] = useState(initial)
    const [text, edit] = useState('')
    const [searching, search] = useState(false)
    const [filters, toggle] = useState(false)
    const [account, assign] = useState('')
    const [story, setStory] = useState('')
    const top = useRef<HTMLDivElement>(null)
    const queue = tab === 'queue'
    const { query, refresh } = useZenBrowse(data, request, !queue)
    const result = query.data
    const byId = new Map<number, Job>()
    for (const job of data.jobs) if (!byId.has(job.bug.id)) byId.set(job.bug.id, job)
    const jobs = data.jobs.filter(j => j.state !== 'ignored')
    const count = jobs.filter(liveJob).length
    const total = queue ? jobs.length : result?.total
    const pages = total == null ? null : Math.max(1, Math.ceil(total / zenPageSize))
    const offset = (request.page - 1) * zenPageSize
    const cards: Card[] = queue ? jobs.slice(offset, offset + zenPageSize).map(j => j.bug) : result?.items ?? []
    const products = new Map(result?.products.map(p => [p.id, p.name]))
    const update = (patch: Partial<ZenBrowse>) => {
        setRequest({ ...request, page: 1, ...patch })
        top.current?.closest('main')?.scrollTo?.(0, 0)
    }
    const applied = [request.product, request.status !== 'all', request.assignee, request.story, request.keyword].filter(Boolean).length
    const recent = data.events.some(e => e.action === 'opened' && e.at > query.dataUpdatedAt)
    const reset = () => { search(false); edit(''); assign(''); setStory(''); update({ ...initial, mine: tab === 'mine', assignee: undefined, keyword: undefined, story: undefined }) }
    return <div ref={top} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--app-divider)]">
            <nav className="flex items-center gap-3 text-sm sm:gap-5">
                {(['all', 'mine', 'queue'] as const).map((k, i) => <button key={k} aria-pressed={tab === k}
                    className={'flex min-h-11 items-center gap-1 border-b-2 font-medium ' + (tab === k
                        ? 'border-[var(--app-link)] text-[var(--app-link)]' : 'border-transparent text-[var(--app-hint)]')}
                    onClick={() => {
                        select(k); search(false); edit(''); assign(''); setStory(''); toggle(false)
                        setRequest({ ...initial, mine: k === 'mine' })
                    }}>
                    {[l('全部 Bug', 'All bugs'), l('指派给我', 'Mine'), l('处理队列', 'Queue')][i]}
                    {k === 'queue' && <span className="rounded-md bg-[var(--app-bg)] px-1.5 text-xs">{count}</span>}
                </button>)}
            </nav>
            {!queue && <div className="flex items-center">
                <button type="button" className={action + ' !px-2'} aria-label={l('搜索', 'Search')} aria-expanded={searching}
                    onClick={() => search(!searching)}><Search size={18} /></button>
                <button type="button" className={action + ' !px-2'} aria-label={l('筛选', 'Filter')} aria-expanded={filters}
                    onClick={() => toggle(!filters)}><SlidersHorizontal size={18} />
                    {applied > 0 && <span className="text-xs tabular-nums">{applied}</span>}</button>
                <button type="button" className={action + ' !px-2'} aria-label={l('刷新列表', 'Refresh list')}
                    disabled={query.isFetching} onClick={refresh}><RefreshCw size={17} className={query.isFetching ? 'animate-spin' : ''} /></button>
            </div>}
        </div>
        {!queue && <>
            {searching && <form className="flex min-w-0 items-center gap-1.5" onSubmit={e => {
                e.preventDefault()
                const value = text.trim().replace(/^#/, '')
                if (/^[1-9]\d{0,14}$/.test(value)) open(Number(value))
                else update({ keyword: value || undefined })
            }}>
                <input className={field + ' flex-1'} type="search" maxLength={100} value={text}
                    placeholder={l('Bug 编号或标题', 'Bug ID or title')} onChange={e => {
                        edit(e.target.value)
                        if (!e.target.value && request.keyword) update({ keyword: undefined })
                    }} />
                <button className={highlighted}>{l('查询', 'Look up')}</button>
            </form>}
            {!searching && request.keyword && <button className={highlighted} onClick={() => { edit(''); update({ keyword: undefined }) }}>
                <span className="max-w-48 truncate">{request.keyword}</span> ×</button>}
            <div className="grid min-w-0 grid-cols-2 items-center gap-2 text-[13px] sm:grid-cols-[1fr_1fr_auto]">
                <FormSelect aria-label={l('产品', 'Product')} value={request.product ?? ''}
                    onChange={e => update({ product: Number(e.target.value) || null })}>
                    <option value="">{l('全部产品', 'All products')}</option>
                    {request.product && !products.has(request.product) && <option value={request.product}>#{request.product}</option>}
                    {Array.from(products, ([id, name]) => <option key={id} value={id}>{name}</option>)}
                </FormSelect>
                <FormSelect aria-label={l('状态', 'Status')} value={request.status}
                    onChange={e => update({ status: e.target.value as ZenBrowse['status'] })}>
                    <option value="all">{l('全部状态', 'All statuses')}</option>
                    <option value="active">{l('激活', 'Active')}</option>
                    <option value="resolved">{l('已解决', 'Resolved')}</option>
                    <option value="closed">{l('已关闭', 'Closed')}</option>
                </FormSelect>
                <div className="flex items-center justify-between max-sm:col-span-2">
                    {applied > 0 && <button className={action} onClick={reset}>{l('重置', 'Reset')}</button>}
                    <button className={action + ' ml-auto'} onClick={() => update({ order: request.order === 'desc' ? 'asc' : 'desc' })}>
                        <ArrowDownWideNarrow size={15} />{request.order === 'desc' ? l('最新创建', 'Newest') : l('最早创建', 'Oldest')}
                    </button>
                </div>
            </div>
            {filters && <form className={pluginPanel + ' space-y-2 p-3'} onSubmit={e => {
                e.preventDefault()
                update({ assignee: account.trim() || undefined, story: Number(story) || undefined })
                toggle(false)
            }}>
                <div className="flex gap-2">
                    {!request.mine && <input placeholder={l('指派账号', 'Assignee account')} className={field + ' flex-1'}
                        pattern="[^\s,]+" value={account} maxLength={100} onChange={e => assign(e.target.value)} />}
                    <input className={field + ' flex-1'} placeholder={l('需求 ID', 'Story ID')} value={story}
                        type="number" min={1} max={Number.MAX_SAFE_INTEGER} onChange={e => setStory(e.target.value)} />
                </div>
                <div className="flex justify-end">
                    <button type="button" className={action} onClick={() => { assign(request.assignee ?? ''); setStory(request.story?.toString() ?? ''); toggle(false) }}>{l('取消', 'Cancel')}</button>
                    <button className={highlighted}>{l('应用筛选', 'Apply filters')}</button>
                </div>
            </form>}
            {request.assignee && <button className={highlighted} onClick={() => { assign(''); update({ assignee: undefined }) }}>{request.assignee} ×</button>}
            {request.story && <button className={highlighted} onClick={() => { setStory(''); update({ story: undefined }) }}>
                {l('需求', 'Story')} #{request.story} ×</button>}
            {recent && !query.isFetching && <button className={highlighted} onClick={refresh}>{l('有新 Bug，刷新查看', 'New bugs · Refresh')}</button>}
            {query.isLoading && <ListSkeleton label={l('正在读取禅道…', 'Loading bugs…')} />}
            {query.isError && <ErrorNotice><button className={action} onClick={refresh}>{l('读取失败，点击重试', 'Could not load bugs · Retry')}</button></ErrorNotice>}
            {result?.partial && <div className={muted}>{l('数据不完整，请缩小筛选范围或继续加载。', 'Partial results. Narrow the search or load more.')}
                <button className={action} disabled={query.isFetching} onClick={() => void query.refetch()}>{l('继续加载', 'Load more')}</button>
            </div>}
        </>}
        {cards.length > 0 ? <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {cards.map(bug => <BugCard key={bug.id} data={data} l={l} open={open} bug={bug}
                job={byId.get(bug.id)} product={products.get(bug.product)} />)}
        </div> : (queue || result && !result.partial) && <EmptyState>
            {queue ? l('暂无处理记录', 'No jobs yet') : l('没有符合条件的 Bug', 'No matching bugs')}
            {!queue && <button className={action} onClick={reset}>{l('清除筛选', 'Clear filters')}</button>}
        </EmptyState>}
        {(request.page > 1 || !!cards.length) && <div className={pluginPanel + ' sticky bottom-0 flex items-center justify-between gap-1 px-1 py-1.5 text-sm shadow-sm'}>
            <button className={action + ' !px-1'} disabled={request.page <= 1} onClick={() => update({ page: request.page - 1 })}>
                <ChevronLeft size={16} />{l('上一页', 'Previous')}</button>
            <span className="text-center tabular-nums">{request.page}{pages !== null && ' / ' + pages}
                {total != null && <span className={muted}>{' · ' + total + l(' 条', ' bugs')}</span>}</span>
            <button className={action + ' !px-1'} disabled={queue ? offset + zenPageSize >= jobs.length : !result?.hasMore}
                onClick={() => update({ page: request.page + 1 })}>{l('下一页', 'Next')}<ChevronRight size={16} /></button>
        </div>}
    </div>
}
