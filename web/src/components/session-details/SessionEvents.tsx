import { useMemo, useState } from 'react'
import { isObject } from '@hapi/protocol'
import { AlertCircle, ArrowUpRight, Bot, Check, ChevronDown, ChevronRight, FileDiff, History, LoaderCircle, MessageCircle, MessagesSquare, Terminal } from 'lucide-react'
import { ViewerButton } from '@/components/CodeViewer/Entry'
import { FilePatch } from './FilePatch'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { getSubagentEvents } from '@/components/AssistantChat/SubagentDock'
import { SubagentDetailView } from '@/components/ToolCard/SubagentDetailView'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { truncateOutlineLabel } from '@/chat/outline'
import type { VisibleChatBlock } from '@/chat/toolGroups'
import type { ChatBlock } from '@/chat/types'
import type { CodexSubagentState } from '@/types/api'
import { deriveSessionEvents, type SessionAgent, type SessionChangedFile, type SessionTimelineEvent } from './sessionEventData'
import type { JumpTarget, SessionDetailSource } from './types'

export function useSessionEvents(
    source: SessionDetailSource,
    blocks: readonly ChatBlock[],
    subagents: readonly CodexSubagentState[],
    hasOlder: boolean,
    visibleBlocks?: readonly VisibleChatBlock[]
) {
    return useMemo(() => deriveSessionEvents(blocks, source.messages, subagents, hasOlder, source.path, visibleBlocks),
        [blocks, source.messages, source.path, subagents, hasOlder, visibleBlocks])
}

type Page = 'files' | 'timeline' | 'agents'
type Events = ReturnType<typeof useSessionEvents>
type OnJump = (target: JumpTarget) => void
const timeClass = 'whitespace-nowrap text-[11px] tabular-nums text-[var(--app-hint)]'
const rowClass = 'flex min-h-11 w-full min-w-0 items-center gap-3 px-2 py-2 text-left'
const interactiveClass = 'cursor-pointer transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]'
const icons = {
    request: MessageCircle,
    response: MessagesSquare,
    files: FileDiff,
    testPassed: Check,
    testFailed: Terminal,
    error: AlertCircle,
    agentStarted: Bot,
    agentFinished: Bot
}

function EventTime({ at, date = false }: { at: number; date?: boolean }) {
    const { locale } = useTranslation()
    const timestamp = new Date(at)
    return <time className={timeClass} dateTime={timestamp.toISOString()} title={timestamp.toLocaleString(locale)}>
        {date
            ? timestamp.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
            : timestamp.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}
    </time>
}

function JumpButton({ target, onJump }: { target?: JumpTarget; onJump: OnJump }) {
    const { t } = useTranslation()
    if (!target) return null
    return (
        <button type="button" aria-label={t('detailEvents.jump')} title={t('detailEvents.jump')}
            className={cn('flex size-11 shrink-0 items-center justify-center rounded-lg text-[var(--app-hint)]', interactiveClass)}
            onClick={() => onJump(target)}>
            <ArrowUpRight className="size-4" aria-hidden="true" />
        </button>
    )
}

function Timeline({ events, onJump }: { events: SessionTimelineEvent[]; onJump: OnJump }) {
    const { t } = useTranslation()
    return <ol className="min-w-0">
        {events.map((event, index) => {
            const Icon = icons[event.kind]
            const tone = event.kind === 'testPassed' ? 'text-[var(--app-diff-added-text)]'
                : event.kind === 'error' || event.kind === 'testFailed' ? 'text-[var(--app-diff-removed-text)]'
                    : 'text-[var(--app-hint)]'
            const row = <>
                <span className={cn(tone, 'relative z-10 flex size-7 shrink-0 items-center justify-center self-start rounded-full border border-[var(--app-border)] bg-[var(--app-dialog-bg)]')}>
                    <Icon className="size-3.5" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{t(`detailEvents.event.${event.kind}`, { count: event.count ?? 0 })}</span>
                    {event.text ? <span className="mt-0.5 line-clamp-2 text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{event.text}</span> : null}
                </span>
                <EventTime at={event.at} date />
                {event.jump ? <ArrowUpRight className="size-3.5 shrink-0 text-[var(--app-hint)]" aria-hidden="true" /> : null}
            </>
            return <li key={event.id} className="relative">
                {index < events.length - 1 ? <span className="pointer-events-none absolute left-[21px] top-5 h-full w-px bg-[var(--app-divider)]" aria-hidden="true" /> : null}
                {event.jump
                    ? <button type="button" onClick={() => onJump(event.jump!)} className={cn(rowClass, interactiveClass, 'rounded-xl')}>{row}</button>
                    : <div className={rowClass}>{row}</div>}
            </li>
        })}
    </ol>
}

function FileRow({ file, onJump }: { file: SessionChangedFile; onJump: OnJump }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const slash = file.path.lastIndexOf('/')
    const name = file.path.slice(slash + 1)
    const folder = slash >= 0 ? file.path.slice(0, slash + 1) : null
    const last = file.changes.at(-1)
    return (
        <li className="min-w-0">
            <button type="button" aria-expanded={open} className={cn(rowClass, interactiveClass)} onClick={() => setOpen(value => !value)}>
                <FileDiff className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                <span className="min-w-0 flex-1" title={file.path}>
                    <span className="block truncate font-mono text-sm font-medium">{name}</span>
                    {folder ? <span className="block truncate text-xs text-[var(--app-hint)]">{folder}</span> : null}
                </span>
                {last?.kind ? <span className="text-xs text-[var(--app-hint)]">{t(`detailEvents.file.${last.kind}`)}</span> : null}
                <ChevronDown className={cn('size-4 shrink-0 text-[var(--app-hint)] transition-transform', open && 'rotate-180')} aria-hidden="true" />
            </button>
            {open ? <div className="min-w-0 space-y-3 px-2 pb-3">
                {file.changes.slice().reverse().map(change => <div key={change.id} className="min-w-0 space-y-1">
                    <div className="flex min-h-8 items-center gap-2">
                        <EventTime at={change.at} date />
                        {change.from ? <span className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--app-hint)]" title={change.from}>{change.from}</span> : <span className="flex-1" />}
                        {last?.kind !== 'deleted' && <ViewerButton path={file.path} />}
                        <JumpButton target={change.jump} onJump={onJump} />
                    </div>
                    {change.diffs.length
                        ? change.diffs.map((diff, index) => <FilePatch key={index} diff={diff} />)
                        : <p className="pb-1 text-xs text-[var(--app-hint)]">{t('detailEvents.noDiff')}</p>}
                </div>)}
            </div> : null}
        </li>
    )
}

function agentStateLabel(status: string): string {
    if (['starting', 'pending', 'queued'].includes(status)) return 'subagents.state.pending'
    if (['running', 'inProgress', 'in_progress'].includes(status)) return 'subagents.state.running'
    if (['completed', 'succeeded'].includes(status)) return 'subagents.state.completed'
    if (['error', 'failed'].includes(status)) return 'subagents.state.error'
    if (['canceled', 'cancelled', 'interrupted'].includes(status)) return 'detailEvents.agent.canceled'
    if (status === 'spawned') return 'detailEvents.agent.spawned'
    return ''
}

function AgentRow({ agent, source, onJump }: { agent: SessionAgent; source: SessionDetailSource; onJump: OnJump }) {
    const [open, setOpen] = useState(false)
    const { t } = useTranslation()
    const title = agent.title ?? (agent.prompt ? truncateOutlineLabel(agent.prompt, 75) : t('detailEvents.agent.fallback'))
    const config = [agent.model, agent.reasoning].filter(Boolean).join(' · ')
    const stateKey = agentStateLabel(agent.status)
    const state = stateKey ? t(stateKey) : agent.status
    const events = open && !agent.block && agent.state ? getSubagentEvents(source.messages, agent.state) : []
    const detail = agent.block
    const detailInput = detail && isObject(detail.tool.input) ? detail.tool.input : {}
    return (
        <li className="min-w-0">
            <ChatDetailDialog open={open} onOpenChange={setOpen} title={title} fixedHeight
                trigger={<button type="button" className={cn(rowClass, interactiveClass)}>
                    <Bot className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={title}>{title}</span>
                        {config ? <span className="mt-0.5 block truncate text-xs text-[var(--app-hint)]">{config}</span> : null}
                    </span>
                    <span className={cn('max-w-[37%] truncate rounded-full bg-[var(--app-subtle-bg)] px-2 py-1 text-[11px] font-medium text-[var(--app-hint)]',
                        stateKey === 'subagents.state.running' && 'text-[var(--app-markdown-link)]',
                        stateKey === 'subagents.state.error' && 'text-[var(--app-diff-removed-text)]')}>{state}</span>
                    <ChevronRight className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                </button>}
                bodyClassName="px-4"
                footer={agent.jump ? <button type="button" className={cn('flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm', interactiveClass)}
                    onClick={() => { setOpen(false); onJump(agent.jump!) }}>
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                    {t('detailEvents.jump')}
                </button> : undefined}>
                {detail ? <SubagentDetailView key={agent.id} block={{
                    ...detail, model: agent.model,
                    tool: { ...detail.tool, input: {
                        ...detailInput,
                        ...(agent.model ? { model: agent.model } : {}),
                        ...(agent.reasoning ? { reasoning_effort: agent.reasoning } : {})
                    } }
                }} metadata={null} /> :
                    <div className="space-y-3 py-3">
                        {agent.prompt ? <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{agent.prompt}</p> : null}
                        {config ? <p className="text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{config}</p> : null}
                        {events.length ? <ul className="divide-y divide-[var(--app-divider)]">
                            {events.map(event => <li key={event.id} className="py-2 text-sm [overflow-wrap:anywhere]">
                                <EventTime at={event.createdAt} date />
                                <p className="mt-1 whitespace-pre-wrap">{event.text ?? event.status}</p>
                            </li>)}
                        </ul> : <p className="text-sm text-[var(--app-hint)]">{t('subagents.noLoadedEvents')}</p>}
                    </div>}
            </ChatDetailDialog>
        </li>
    )
}

export function SessionEvents({ page, data, source, onJump, onLoadOlder, hasNewer }: {
    page: Page
    data: Events
    source: SessionDetailSource
    onJump: OnJump
    onLoadOlder?: () => Promise<void>
    hasNewer?: boolean
}) {
    const { t } = useTranslation()
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState(false)
    const empty = data[page].length === 0
    const EmptyIcon = page === 'files' ? FileDiff : page === 'agents' ? Bot : History
    async function load() {
        if (!onLoadOlder || loading) return
        setLoading(true)
        setError(false)
        try { await onLoadOlder() }
        catch { setError(true) }
        finally { setLoading(false) }
    }
    return (
        <div className="min-w-0">
            {data.hasOlder || hasNewer ? <div className="mb-2 flex min-h-11 flex-wrap items-center justify-between gap-x-3 rounded-xl bg-[var(--app-subtle-bg)] px-3">
                <span className="py-2 text-xs text-[var(--app-hint)]">{t('detailEvents.loaded')}</span>
                {data.hasOlder && onLoadOlder ? <button type="button" disabled={loading} onClick={() => void load()}
                    className="flex min-h-11 items-center gap-1.5 text-xs font-semibold text-[var(--app-markdown-link)] hover:underline disabled:opacity-60">
                    {loading ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
                    {t(loading ? 'session.history.loadingOlder' : 'session.outline.loadOlder')}
                </button> : null}
                {error ? <span role="alert" className="basis-full pb-2 text-xs text-[var(--app-diff-removed-text)]">{t('detailEvents.loadFailed')}</span> : null}
            </div> : null}
            {empty ? <div className="flex min-h-40 flex-col items-center justify-center gap-3 px-4 text-center text-sm text-[var(--app-hint)]">
                <EmptyIcon className="size-5" aria-hidden="true" />
                {t(`detailEvents.empty.${page}`)}
            </div> : page === 'timeline' ? <Timeline events={data.timeline} onJump={onJump} />
                : <ul className="divide-y divide-[var(--app-divider)]">
                    {page === 'files'
                        ? data.files.map(file => <FileRow key={file.path} file={file} onJump={onJump} />)
                        : data.agents.map(agent => <AgentRow key={agent.id} agent={agent} source={source} onJump={onJump} />)}
                </ul>}
        </div>
    )
}
