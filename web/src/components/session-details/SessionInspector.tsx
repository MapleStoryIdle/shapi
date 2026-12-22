import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRightLeft, BookmarkMinus, ChevronRight, GitBranch, LoaderCircle, PinOff, Sparkles } from 'lucide-react'
import type { CodexSubagentState, Session } from '@/types/api'
import type { LocalServiceSource } from '@hapi/protocol/localServices'
import type { ChatBlock } from '@/chat/types'
import type { VisibleChatBlock } from '@/chat/toolGroups'
import { getConversationMessageAnchorId } from '@/chat/outline'
import { getContextBudgetTokens } from '@/chat/modelConfig'
import { useOptionalAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { getWorkbenchScope } from '@/lib/workbench'
import { TeamRuns } from '../workbench/TeamRuns'
import { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useWorkTasks } from '@/hooks/queries/useWorkbench'
import { useSessions } from '@/hooks/queries/useSessions'
import type { useWorkbenchDraft } from '@/hooks/mutations/useWorkbenchDraft'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { codexVersionDetail, SessionHeaderDetailRow } from '../SessionHeader'
import { BottomDrawer } from '../ui/BottomDrawer'
import { Button } from '../ui/button'
import { getTurnSpeeds } from '../AssistantChat/turn-speed'
import type { ChecklistItem } from '../ToolCard/checklist'
import { WorkError, fieldClass } from '../workbench/WorkbenchUI'
import { WorkReportActions } from '../workbench/WorkReport'
import { HistoryContext, HistorySearch } from './HistorySearch'
import { useMessageMarks } from './MessageActions'
import { SessionEvents, useSessionEvents } from './SessionEvents'
import { SessionFilesDrawer } from '../SessionFiles/SessionFilesDrawer'
import { SessionActivity, SessionOverview, type InspectorPage, type InspectorStatus } from './SessionOverview'
import { SessionInspectorPanel, useSessionInspectorPanel } from './SessionInspectorPanel'
import { findAnchors, healthOf, sessionRelations } from './inspectorData'
import type { JumpTarget, SessionDetailSource, SessionIdentity } from './types'

export function useInspector(source: Omit<SessionDetailSource, 'scope'>, namespace?: string) {
    const app = useOptionalAppContext()
    const scope = app ? getWorkbenchScope(app.baseUrl, app.token) : namespace ?? 'local'
    const key = JSON.stringify([scope, source.kind, source.machineId, source.sessionId])
    const id = useId()
    const [current, setCurrent] = useState<{ key: string; info: SessionIdentity; trigger: HTMLButtonElement }>()
    const identity = current?.key === key ? current.info : undefined
    return {
        source: { ...source, scope },
        id,
        identity,
        trigger: current?.key === key ? current.trigger : null,
        inspect: useCallback((info: SessionIdentity, trigger: HTMLButtonElement) => {
            if (identity) {
                trigger.focus({ preventScroll: true })
                setCurrent(undefined)
            } else {
                setCurrent({ key, info, trigger })
            }
        }, [identity, key]),
        close: useCallback(() => setCurrent(undefined), [])
    }
}

type Props = {
    source: SessionDetailSource
    id: string
    trigger: HTMLButtonElement | null
    identity: SessionIdentity
    close: () => void
    blocks: readonly ChatBlock[]
    visible: readonly VisibleChatBlock[]
    subagents: readonly CodexSubagentState[]
    hasOlder: boolean
    hasNewer?: boolean
    loadMore: () => Promise<unknown>
    session?: Session
    status: InspectorStatus
    model?: string | null
    startedAt?: number | null
    contextSize?: number | null
    contextWindow?: number | null
    steps?: readonly ChecklistItem[]
    queued: number
    openQueue: RefObject<(() => void) | null>
    handoff?: () => void
    summary?: ReturnType<typeof useWorkbenchDraft>
}

function Technical({ identity, close }: Pick<Props, 'identity' | 'close'>) {
    const [copied, setCopied] = useState<string>()
    const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    useEffect(() => () => clearTimeout(timeout.current), [])
    return <div className="divide-y divide-[var(--app-divider)]">
        {identity.details.map(detail => (
            <SessionHeaderDetailRow key={detail.key} copied={copied === detail.key}
                detail={detail.onSelect ? { ...detail, onSelect: () => { close(); detail.onSelect?.() } } : detail}
                onCopy={async () => {
                    try {
                        await navigator.clipboard.writeText(detail.value)
                        setCopied(detail.key)
                        clearTimeout(timeout.current)
                        timeout.current = setTimeout(() => setCopied(undefined), 1300)
                    } catch { setCopied(undefined) }
                }} />
        ))}
    </div>
}

function Marked({ marks, jump }: { marks: ReturnType<typeof useMessageMarks>; jump: (target: JumpTarget) => void }) {
    const { t, locale } = useTranslation()
    const stamp = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    return (
        <div className="grid gap-4">
            {(['pinned', 'saved'] as const).map(key => {
                const Icon = key === 'pinned' ? PinOff : BookmarkMinus
                return !marks[key].length ? null : (
                    <section key={key}>
                        <h3 className="text-xs font-semibold text-[var(--app-hint)]">{t('inspector.' + key)}</h3>
                        <ul className="divide-y divide-[var(--app-divider)]">
                            {marks[key].map(item => (
                                <li key={item.id} className="flex items-center gap-2">
                                    <button type="button" onClick={() => jump(item)} className="min-w-0 flex-1 py-3 text-left">
                                        <span className="text-xs text-[var(--app-hint)]">
                                            {item.role === 'user' ? t('inspector.you') : 'AI'} · {stamp.format(item.createdAt)}
                                        </span>
                                        <span className="line-clamp-3 text-sm [overflow-wrap:anywhere]">{item.text}</span>
                                    </button>
                                    <button type="button" aria-label={t('inspector.remove.' + key)}
                                        onClick={() => (key === 'pinned' ? marks.togglePinned : marks.toggleSaved)(item)}
                                        className="grid size-11 shrink-0 place-items-center rounded-xl text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]"><Icon size={17} /></button>
                                </li>
                            ))}
                        </ul>
                    </section>
                )
            })}
            {!marks.pinned.length && !marks.saved.length ? <p className="text-sm text-[var(--app-hint)]">{t('inspector.noMarks')}</p> : null}
        </div>
    )
}

function Related({ rows, machineId }: { rows: ReturnType<typeof sessionRelations>; machineId?: string }) {
    const { t } = useTranslation()
    return <ul className="divide-y divide-[var(--app-divider)]">
        {rows.map(row => {
            const entry = <>
                <GitBranch size={16} className="shrink-0 text-[var(--app-hint)]" />
                <div className="min-w-0 flex-1">
                    <div className="text-xs text-[var(--app-hint)]">{t('inspector.relation.' + row.kind)}</div>
                    <div className="truncate text-sm font-medium">{row.name}</div>
                </div>
                <ChevronRight size={16} className="text-[var(--app-hint)]" />
            </>
            const className = 'flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-[var(--app-subtle-bg)]'
            return <li key={String(row.native) + row.id}>{row.native && machineId
                ? <Link to="/sessions/codex/$codexSessionId" params={{ codexSessionId: row.id }} search={{ machineId }} className={className}>{entry}</Link>
                : <Link to="/sessions/$sessionId" params={{ sessionId: row.id }} className={className}>{entry}</Link>}</li>
        })}
    </ul>
}

function useElapsed(start?: number | null) {
    const [now, setNow] = useState(Date.now)
    useEffect(() => {
        if (!start) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [start])
    if (!start || start > now) return undefined
    const seconds = Math.floor((now - start) / 1000)
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

// Only mounted while the details are open. No background history scans.
export function SessionInspector(props: Props) {
    const { source, session, blocks, visible, status, summary, handoff } = props
    const { t, locale } = useTranslation()
    // The title snapshot can outlive a CLI switch while the inspector is open.
    const identity = session?.metadata?.flavor === 'codex' ? {
        ...props.identity,
        details: props.identity.details.map(detail => detail.key === 'codex-cli-version'
            ? codexVersionDetail({
                codexCliVersion: session.metadata?.codexCliVersion,
                codexSwitchState: session.active ? session.metadata?.codexSwitchState : null,
                recordedVersion: !session.active
            }, t) : detail)
    } : props.identity
    const mobile = useMobileSheet()
    const panelHost = useSessionInspectorPanel()
    const [page, setPage] = useState<InspectorPage>('overview')
    const [replace, setReplace] = useState(false)
    const [target, setTarget] = useState<JumpTarget>()
    const [open, setOpen] = useState(true)
    const main = useRef<HTMLDivElement>(null)
    const position = useRef(0)
    const overviewPosition = useRef(0)
    const data = useSessionEvents(source, blocks, props.subagents, props.hasOlder, visible)
    const marks = useMessageMarks(source)
    const { sessions } = useSessions(source.api, { live: false })
    const tasks = useWorkTasks(source.api, source.scope, source.kind === 'managed')
    const { action } = useWorkbenchTasks(source.api, source.scope)
    // Show only teams started here. A worker's parent and siblings belong under related sessions.
    const ownTasks = useMemo(() => source.kind === 'managed'
        ? (tasks.data?.tasks ?? []).filter(task => (task.sourceSessionId ?? task.sessionId) === source.sessionId)
        : [], [source.kind, source.sessionId, tasks.data])
    const links = useQuery({
        queryKey: ['workbench', source.scope, 'links', source.sessionId],
        queryFn: ({ signal }) => source.api.workHandoffLinks(source.sessionId, signal),
        enabled: source.kind === 'managed',
        retry: false
    })
    const relations = useMemo(() => sessionRelations(source, session, sessions, links.data?.links ?? [], tasks.data?.tasks ?? []),
        [source, session, sessions, links.data, tasks.data])
    const elapsed = useElapsed(status === 'active' && page === 'overview' && !target ? props.startedAt : null)
    const health = useMemo(() => healthOf(session?.metadata?.flavor === 'codex' && !props.hasNewer
        ? getTurnSpeeds(source.sessionId, source.messages, session.metadata.startedBy === 'terminal' && !props.hasOlder) : []),
        [source.messages, source.sessionId, session?.metadata?.flavor, session?.metadata?.startedBy, props.hasOlder, props.hasNewer])
    const budget = props.contextWindow ?? getContextBudgetTokens(props.model, source.kind === 'native' ? 'codex' : session?.metadata?.flavor)
    const percentage = budget && props.contextSize && !props.hasNewer
        ? Math.min(100, Math.floor(100 * props.contextSize / budget)) : undefined
    const suggest = handoff && status === 'idle' && health.slow
    const fileSource: LocalServiceSource | null = source.kind === 'managed'
        ? { type: 'session', sessionId: source.sessionId }
        : source.machineId ? { type: 'native-codex', sessionId: source.sessionId, machineId: source.machineId } : null

    function scrollBody() {
        return main.current?.closest('[data-inspector-scroll], [data-chat-drawer-body]')
    }
    useLayoutEffect(() => {
        const body = scrollBody()
        if (body) body.scrollTop = target ? 0 : position.current
    }, [page, target, panelHost])

    function go(next: InspectorPage) {
        if (page === 'overview') overviewPosition.current = scrollBody()?.scrollTop ?? 0
        position.current = next === 'overview' ? overviewPosition.current : 0
        setReplace(false)
        setPage(next)
    }
    useEffect(() => {
        if (open) return
        const timer = setTimeout(props.close, 240)
        return () => clearTimeout(timer)
    }, [open, props.close])
    function leave(action: () => void) {
        if (panelHost) props.trigger?.focus({ preventScroll: true })
        props.close()
        action()
    }
    function jump(item: JumpTarget) {
        const row = source.messages.find(message => message.id === item.id)
        const stale = source.kind === 'native' && row && item.createdAt !== row.createdAt
        const element = !stale && findAnchors(item, visible)
            .map(anchor => document.getElementById(getConversationMessageAnchorId(anchor))).find(Boolean)
        if (!element) {
            position.current = scrollBody()?.scrollTop ?? 0
            setTarget(item)
            return
        }
        if (panelHost) props.trigger?.focus({ preventScroll: true })
        props.close()
        requestAnimationFrame(() => {
            if (!element.isConnected) return
            element.scrollIntoView({ block: 'center', behavior: 'instant' })
            if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                element.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--app-link) 18%, transparent)' },
                    { backgroundColor: 'transparent' }], { duration: 1500 })
            }
        })
    }
    const back = () => target ? setTarget(undefined) : go(page === 'timeline' ? 'technical' : 'overview')
    const title = target ? t('inspector.history') : t('inspector.' + page)
    const generate = () => {
        setReplace(false)
        if (summary && !summary.busy) {
            void summary.generate({ kind: 'summary', sourceSessionId: source.sessionId, locale })
        }
    }
    // Reopening a summary must not spend credits or overwrite edits.
    const hasDraft = Boolean(summary?.draft.generated || summary?.draft.text)
    const showSummary = () => {
        go('summary')
        if (!hasDraft) generate()
    }
    const handoffButton = handoff ? (
        <Button type="button" variant={suggest ? 'default' : 'outline'} className="min-h-11 flex-1 gap-1.5 rounded-xl" onClick={() => leave(handoff)}>
            <ArrowRightLeft size={16} />{t('session.action.handoff')}
        </Button>
    ) : null

    const backButton = page !== 'overview' || target ? (
        <button type="button" className="-ml-2 grid size-10 shrink-0 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)]"
            aria-label={t('session.back')} onClick={back}><ArrowLeft size={18} /></button>
    ) : null
    const content = (
        <div id={panelHost && open ? undefined : props.id} ref={main} className="min-w-0">
            {target ? <HistoryContext source={source} target={target} /> : null}
            <div hidden={Boolean(target)}>
                {page === 'overview' ? <SessionOverview blocks={blocks} identity={identity} status={status} model={props.model}
                    elapsed={elapsed} tasks={ownTasks} source={source} fileSource={fileSource} steps={props.steps ?? []} pinned={marks.pinned}
                    partial={Boolean(props.hasOlder || props.hasNewer)} percentage={percentage} estimated={!props.contextWindow}
                    count={{ queue: props.queued, files: data.files.length, agents: data.agents.length, related: relations.length,
                        marks: new Set([...marks.pinned, ...marks.saved].map(item => item.id)).size }}
                    go={go} onJump={jump} onQueue={() => leave(() => props.openQueue.current?.())}
                    rename={identity.onRename ? () => leave(identity.onRename!) : undefined}
                    actions={summary && handoff ? <div className="grid gap-2">
                        {suggest ? <p className="text-xs text-[var(--app-hint)]">{t('inspector.slow')}</p> : null}
                        <div className="flex flex-wrap gap-2">
                            <Button type="button" variant="outline" className="min-h-11 flex-1 gap-1.5 rounded-xl" onClick={showSummary}>
                                <Sparkles size={16} />{t(summary.pending ? 'workbench.draft.generating' : hasDraft ? 'inspector.read' : 'inspector.summary')}
                            </Button>
                            {handoffButton}
                        </div>
                    </div> : null} /> : null}
                {page === 'search' ? <HistorySearch source={source} onJump={jump} visible={!target && open} /> : null}
                {page === 'tasks' ? <TeamRuns tasks={ownTasks} loading={tasks.isPending} refreshing={tasks.isFetching}
                    error={tasks.error} onRefresh={() => void tasks.refetch()} action={action} inDrawer visible={open}
                    titles={new Map(sessions.map(item => [item.id, getSessionDisplayTitle(item)]))} /> : null}
                {page === 'technical' ? <>
                    <SessionActivity health={health} timeline={data.timeline.length} hasOlder={props.hasOlder} select={() => go('timeline')} />
                    <Technical identity={identity} close={props.close} />
                </> : null}
                {page === 'marks' ? <Marked marks={marks} jump={jump} /> : null}
                {page === 'related' ? <Related rows={relations} machineId={source.machineId} /> : null}
                {page === 'files' || page === 'timeline' || page === 'agents' ? (
                    <SessionEvents page={page} data={data} source={source} onJump={jump} hasNewer={props.hasNewer}
                        onLoadOlder={props.hasOlder ? async () => { await props.loadMore() } : undefined} />
                ) : null}
                {page === 'summary' && summary ? (
                    <div className="grid gap-3">
                        {summary.pending ? <div role="status" className="flex items-center gap-2 text-sm"><LoaderCircle size={16} className="animate-spin" />{t('workbench.draft.generating')}</div> : null}
                        {summary.draft.error ? <WorkError operation="summary" error={summary.draft.error} sessionId={summary.draft.errorSessionId} onRetry={generate} /> : null}
                        {hasDraft || (!summary.pending && !summary.draft.error) ? <>
                            <textarea rows={10} aria-label={title} className={fieldClass} readOnly={summary.pending}
                                value={summary.draft.text} onChange={e => summary.edit(e.currentTarget.value)} />
                            <div className="flex flex-wrap gap-2">
                                <WorkReportActions text={summary.draft.text} title={identity.title} />
                                {!summary.pending && handoffButton}
                            </div>
                            {replace ? <div className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] p-3">
                                <span className="mr-auto text-sm">{t('inspector.replace')}</span>
                                <Button type="button" variant="outline" onClick={() => setReplace(false)}>{t('button.cancel')}</Button>
                                <Button type="button" onClick={generate}>{t('button.confirm')}</Button>
                            </div> : !summary.busy && !summary.draft.error ? (
                                <button type="button" className="min-h-11 justify-self-start text-sm text-[var(--app-link)]" onClick={() => setReplace(true)}>
                                    {t('inspector.regenerate')}
                                </button>
                            ) : null}
                        </> : null}
                    </div>
                ) : null}
            </div>
        </div>
    )

    if (page === 'project' && fileSource && source.path) {
        return <SessionFilesDrawer api={source.api} source={fileSource} cwd={source.path}
            open={open} onOpenChange={next => { if (!next) go('overview') }} />
    }
    if (panelHost === undefined) return null
    if (panelHost && open) {
        return (
            <SessionInspectorPanel host={panelHost} title={title} id={props.id} close={props.close} trigger={props.trigger}
                header={
                    <div className="flex min-h-10 min-w-0 items-center gap-2">
                        {backButton}
                        <h2 className="truncate text-base font-semibold">{title}</h2>
                    </div>
                }>
                {content}
            </SessionInspectorPanel>
        )
    }

    return (
        <BottomDrawer open={open} onOpenChange={setOpen} title={title} inputDialog={mobile} fixedHeight={!mobile}
            desktopClassName={mobile ? 'h-[min(82dvh,44rem)]' : undefined}
            testId="session-inspector" header={
                <div className="flex min-h-10 min-w-0 items-center gap-2 pr-10">
                    {backButton}
                    <Dialog.Title className="truncate text-base font-semibold">{title}</Dialog.Title>
                </div>
            }>
            {content}
        </BottomDrawer>
    )
}
