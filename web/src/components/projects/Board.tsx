import { useRef, useState } from 'react'
import {
    ArrowRight, BadgeCheck, Ban, BookMarked, Bug, Check, ChevronDown, Circle, CircleAlert, CircleCheck,
    CircleDashed, CircleX, Clock3, FlaskConical, GitBranch, History, Inbox, ListChecks, LoaderCircle,
    MessageCircle, Search, Send, UserRound, Webhook, X, type LucideIcon
} from 'lucide-react'
import { ProjectStageSchema, type ProjectBoard, type ProjectCommand, type ProjectTicket } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Recovery, type RecoveryActions } from './Recovery'
import { useCopy } from './copy'

type Card = ProjectBoard['tickets'][number]
type State = ProjectTicket['state']
const states: Record<State, LucideIcon> = {
    inbox: Inbox, running: CircleDashed, blocked: CircleAlert, approval: Clock3, acceptance: BadgeCheck,
    completed: CircleCheck, cancelled: CircleX
}
const buckets = { blocked: 0, approval: 0, acceptance: 0, running: 1, inbox: 2, completed: 3, cancelled: 3 }

export function Status({ state }: { state: State }) {
    const { label } = useCopy()
    const Icon = states[state]
    return <span className="pm-status" data-state={state}><Icon size={14} aria-hidden />{label(state)}</span>
}

function Kind({ item }: { item: Card }) {
    const { cn } = useCopy()
    const Icon = item.kind === 'bug' ? Bug : BookMarked
    return <span className="pm-kind" data-kind={item.kind}>
        <Icon size={15} aria-hidden />{item.kind === 'bug' ? cn ? '缺陷' : 'Bug' : cn ? '需求' : 'Feature'}
        {item.external && <span aria-label="Webhook" role="img"><Webhook size={14} aria-hidden /></span>}
    </span>
}

function Stamp({ at }: { at: number }) {
    const { cn } = useCopy()
    const date = new Date(at)
    const today = date.toDateString() === new Date().toDateString()
    return <time className="shrink-0 text-xs tabular-nums" dateTime={date.toISOString()} title={date.toLocaleString()}>
        {date.toLocaleString(cn ? 'zh-CN' : 'en', today
            ? { hour: '2-digit', minute: '2-digit', hour12: false }
            : { month: 'short', day: 'numeric' })}
    </time>
}

export function Backlog({ items, selected, pick, busy }: {
    items: Card[]; selected?: string; pick: (id: string, card: HTMLButtonElement) => void; busy: boolean
}) {
    const { cn, stageLabel } = useCopy()
    const [filter, setFilter] = useState('all')
    const [query, setQuery] = useState('')
    const [search, setSearch] = useState(false)
    const toggle = useRef<HTMLButtonElement>(null)
    const [limit, setLimit] = useState(12)
    const filters = { all: cn ? '全部' : 'All', open: cn ? '未完成' : 'Open', closed: cn ? '已结束' : 'Closed' }
    const keyword = query.trim().toLowerCase()
    const results = items.filter(t => (filter === 'all' || (filter === 'closed') === (buckets[t.state] === 3))
        && t.title.toLowerCase().includes(keyword))
        .sort((a, b) => buckets[a.state] - buckets[b.state] || b.updated - a.updated)
    return <section className="pm-rail" aria-label={cn ? '需求与缺陷' : 'Backlog'}>
        <div className="mb-3 flex min-h-11 items-center gap-2">
            <div className="pm-filters" role="group" aria-label={cn ? '按状态筛选' : 'Filter by state'}>
                {Object.entries(filters).map(([key, title]) => <button key={key} aria-pressed={filter === key}
                    onClick={() => { setFilter(key); setLimit(12) }}>
                    {title}{key === filter && <span className="tabular-nums">{results.length}</span>}
                </button>)}
            </div>
            <button ref={toggle} className="pm-icon ml-auto" aria-expanded={search} aria-label={search ? cn ? '关闭搜索' : 'Close search' : cn ? '搜索' : 'Search'}
                onClick={() => { setQuery(''); setSearch(!search) }}>
                {search ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
            </button>
        </div>
        {search && <label className="relative mb-3 flex items-center">
            <Search size={17} className="absolute left-3" aria-hidden />
            <input autoFocus className="pm-field" type="search" value={query} onChange={e => setQuery(e.target.value)}
                aria-label={cn ? '搜索标题' : 'Search titles'} placeholder={cn ? '搜索标题' : 'Search titles'}
                onKeyDown={e => { if (e.key === 'Escape') { setQuery(''); setSearch(false); toggle.current?.focus() } }} />
        </label>}
        <div className="pm-items grid gap-3">
            {results.slice(0, limit).map(item => <button key={item.id} type="button" disabled={busy}
                aria-current={item.id === selected || undefined}
                className="pm-card pm-item" onClick={event => pick(item.id, event.currentTarget)}>
                <span className="flex flex-wrap items-center justify-between gap-2"><Kind item={item} /><Status state={item.state} /></span>
                <span className="text-base font-semibold leading-snug">{item.title}</span>
                <span className="pm-muted flex items-center justify-between gap-2 text-[13px]">
                    <span className="flex items-center gap-2">
                        <span className="pm-meter" aria-hidden data-state={item.state}>
                            {ProjectStageSchema.options.map((stage, index) => <span key={stage}
                                data-filled={item.state !== 'inbox' && index <= ProjectStageSchema.options.indexOf(item.stage)} />)}
                        </span>
                        {stageLabel(item.stage, item.report)}
                    </span>
                    <Stamp at={item.updated} />
                </span>
            </button>)}
            {results.length > limit && <Button variant="outline" onClick={() => setLimit(n => n + 12)}>{cn ? '显示更多' : 'Show more'}</Button>}
            {!results.length && <p role="status" className="pm-muted p-5 text-center text-sm">{cn ? '没有匹配的事项' : 'No matching items'}</p>}
        </div>
    </section>
}

function Steps({ ticket: t }: { ticket: ProjectTicket }) {
    const { stageLabel, cn } = useCopy()
    const stages = ProjectStageSchema.options
    const active = stages.indexOf(t.stage)
    return <ol className="pm-steps" aria-label={cn ? '交付阶段' : 'Workflow'}>
        {stages.map((stage, i) => {
            const done = i < active || t.state === 'completed' || t.state === 'acceptance'
            const current = i === active && !done && t.state !== 'cancelled'
            return <li key={stage} data-done={done} aria-current={current ? 'step' : undefined}>
                <span aria-hidden>{done ? <Check size={12} strokeWidth={3} /> : i + 1}</span>
                {stageLabel(stage, !!t.source)}
            </li>
        })}
    </ol>
}

type Entry = ProjectTicket['history'][number]
function Update({ entry, report }: { entry: Entry; report?: boolean }) {
    const { label, stageLabel } = useCopy()
    const h = entry
    return <div className="grid gap-2">
        <div className="pm-muted flex flex-wrap items-center gap-2 text-[13px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--app-fg)]">
                {h.from === 'pm' ? <span className="pm-initials">PM</span> : <UserRound aria-hidden size={16} />}
                {label(h.from)}
            </span>
            {h.to && <><ArrowRight aria-hidden size={14} />{label(h.to)}</>}
            <span>·</span>{stageLabel(h.stage, report)}
            <span className="ml-auto"><Stamp at={h.at} /></span>
        </div>
        <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{h.from === 'owner' ? label(h.text) : h.text}</p>
        {h.evidence && <p className="pm-muted whitespace-pre-wrap text-sm">{h.evidence}</p>}
    </div>
}

const action = { inbox: 'start', approval: 'approve', acceptance: 'accept' } as const

export function Ticket({ ticket: t, send, busy, command, error, locked, ...actions }: RecoveryActions & {
    ticket: ProjectTicket; send: (input: ProjectCommand) => void; busy: boolean; error?: string; locked?: boolean
    command?: ProjectCommand
}) {
    const { cn, label } = useCopy()
    const [draft, setDraft] = useState<string>()
    const [confirm, setConfirm] = useState(false)
    const question = command?.op === 'consult' && command.ticket === t.id
    const note = draft ?? (question && error ? command.note : '') ?? ''
    const blocked = t.state === 'blocked'
    const next = t.state === 'inbox' || t.state === 'approval' || t.state === 'acceptance' ? action[t.state] : undefined
    const primary = t.source && next === 'accept' ? cn ? '人工验收' : 'Accept as owner' : t.state !== 'approval' ? next && label(next) : t.stage === 'design'
        ? cn ? '确认需求，开始设计' : 'Approve requirements'
        : cn ? '批准方案与代码修改' : 'Approve plan and edits'
    const last = t.history.at(-1)
    const previous = (blocked ? t.history.slice() : t.history.slice(0, -1)).reverse()
    const consult = () => {
        if (!note.trim() || busy) return
        send({ op: 'consult', ticket: t.id, version: t.version, note })
        setDraft(undefined)
    }
    return <article className="pm-card pm-detail" aria-label={t.title} aria-busy={busy}>
        <div className="flex flex-wrap items-center gap-3">
            <Kind item={t} /><Status state={t.state} />
            {t.source && <span className="pm-muted text-sm">{t.source.kind === 'logs' ? cn ? '日志结论' : 'Log finding'
                : t.source.partial ? cn ? '钉钉摘录（部分预览）' : 'DingTalk excerpt (partial preview)' : cn ? '钉钉摘录' : 'DingTalk excerpt'}</span>}
            {t.pmReview && <span className="pm-blue text-sm">{cn ? 'PM 判断中' : 'PM reviewing'}</span>}
            {t.testBranch && <span className="pm-muted inline-flex items-center gap-1.5 text-[13px]"><GitBranch size={14} aria-hidden />
                {cn ? '测试分支' : 'Test branch'} · {t.testBranch}</span>}
            {buckets[t.state] !== 3 && <button type="button" className="pm-muted -my-2 ml-auto inline-flex items-center gap-1.5 text-[13px]"
                disabled={busy} onClick={() => setConfirm(true)}><Ban aria-hidden size={14} />{label('cancel')}</button>}
        </div>
        <h2 aria-live="polite" className="mt-3 text-xl font-semibold leading-snug tracking-tight sm:text-2xl">{t.title}</h2>
        {blocked && <Recovery key={t.id + ':' + t.version} ticket={t} send={send} busy={busy} error={error} {...actions} />}
        {t.question?.returnTo === 'blocked' && <p className="pm-blue my-3 text-sm" role="status">
            {cn ? 'PM 正在分析阻塞，原任务仍暂停。' : 'PM is reviewing the blocker. The task is still paused.'}
        </p>}
        <Steps ticket={t} />
        <div className="grid min-w-0 gap-3 leading-relaxed">
            <p className="whitespace-pre-wrap break-words">{t.content}</p>
            {t.source?.kind === 'logs' && <p className="whitespace-pre-wrap break-words text-sm">
                <b className="font-medium">{cn ? '复现条件：' : 'Reproduction: '}</b>{t.source.reproduction}
            </p>}
            {t.tests && <div className="pm-muted flex items-start gap-2 text-sm leading-relaxed">
                <FlaskConical size={16} className="mt-1 shrink-0" aria-hidden />
                <p className="min-w-0 whitespace-pre-wrap break-words"><b className="font-medium">
                    {t.source ? cn ? '验收要求：' : 'Acceptance criteria: ' : cn ? '测试用例：' : 'Tests: '}</b>{t.tests}</p>
            </div>}
        </div>
        {t.tasks.length > 0 && <section className="pm-plan">
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <ListChecks size={18} aria-hidden />{cn ? '开发任务' : 'Development tasks'}
                <span className="pm-count">{t.tasks.length}</span>
            </h3>
            <ol>
                {t.tasks.map((task, i) => {
                    const current = t.stage === 'develop' && t.cursor === i && t.state === 'running' && !t.question && !t.pmReview
                    const done = t.state !== 'cancelled' && (t.stage !== 'develop' || i < t.cursor || (t.reworks > 0 && i !== t.cursor))
                    const Icon = done ? CircleCheck : current ? CircleDashed : Circle
                    const branch = t.repositories?.find(r => r.dir === task.repo)?.branch
                    return <li key={i} className="flex items-start gap-2 py-2 text-[15px]">
                        <Icon size={16} className={done ? 'pm-success' : current ? 'pm-blue' : 'pm-muted'} aria-hidden />
                        <span className="pm-task-id">T{i + 1}</span><span className="pm-role">{label(task.role)}</span>
                        <span className="min-w-0">{task.repo && <span className="pm-blue mr-2 font-mono text-[13px]">
                            <GitBranch size={13} className="mr-1 inline" aria-hidden />{task.repo === '.' ? cn ? '根仓库' : 'Root' : task.repo}
                            {branch && ' · ' + branch}
                        </span>}{task.task}</span>
                    </li>
                })}
            </ol>
        </section>}
        {t.issues.map((issue, i) => <p key={i} className={'mt-2 flex items-start gap-2 text-sm ' +
            (issue.closed ? 'pm-muted line-through' : 'pm-danger')}>
            <Bug size={16} className="mt-0.5 shrink-0" aria-hidden />
            {label(issue.stage)} #{i + 1} → T{issue.task} · {issue.text}</p>)}
        {!blocked && last && <section className="pm-update" data-author={last.from}><Update entry={last} report={!!t.source} /></section>}
        {next && next !== 'start' && <div className="pm-ask">
            <MessageCircle aria-hidden size={18} className="pm-muted ml-3 shrink-0" />
            <input value={note} disabled={busy} onChange={e => setDraft(e.target.value)} maxLength={700} aria-label={cn ? '向 PM 提问或填写决定' : 'Question or decision'}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) consult() }}
                placeholder={cn ? '向 PM 提问…' : 'Question for PM…'} />
            <button disabled={busy || !note.trim()} onClick={consult} className="pm-blue inline-flex shrink-0 items-center gap-1.5 px-3 text-sm font-medium">
                {busy && question ? <LoaderCircle size={15} aria-hidden className="motion-safe:animate-spin" /> : <Send size={15} aria-hidden />}{cn ? '问 PM' : 'Ask PM'}
            </button>
        </div>}
        {locked && next === 'start' && <p className="pm-muted mt-4 text-sm">{cn ? '请先完成或取消当前事项。' : 'Finish or cancel the active item first.'}</p>}
        {!blocked && error && <p className="pm-danger mt-3 text-sm" role="alert">{error}</p>}
        <div className="mt-4 flex flex-wrap items-start justify-end gap-3">
            {previous.length > 0 && <details className="pm-history mr-auto">
                <summary className="pm-muted flex cursor-pointer items-center gap-2 text-sm">
                    <History size={16} aria-hidden />{cn ? '协作记录' : 'Activity'} · {previous.length}<ChevronDown size={15} aria-hidden />
                </summary>
                {previous.map((entry, i) => <div key={entry.taskId ?? entry.at + ':' + i} className="border-t border-[var(--app-border)] py-4">
                    <Update entry={entry} report={!!t.source} />
                </div>)}
            </details>}
            {next && <Button className="gap-2" disabled={busy || (next === 'start' ? locked : !!note.trim())}
                onClick={() => send({ op: next, ticket: t.id, version: t.version })}>
                {busy && command?.op === next ? <LoaderCircle size={17} aria-hidden className="motion-safe:animate-spin" /> : <Check size={17} aria-hidden />}{primary}
            </Button>}
        </div>
        {confirm && <ConfirmDialog isOpen destructive onClose={() => setConfirm(false)} title={label('cancel')}
            description={t.title + (cn ? '：取消后不会回滚代码。' : ': Code changes will not be reverted.')}
            confirmLabel={label('cancel')} confirmingLabel="…" isPending={busy}
            onConfirm={async () => send({ op: 'cancel', ticket: t.id, version: t.version })} />}
    </article>
}
