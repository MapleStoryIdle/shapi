import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ClockAlert } from 'lucide-react'
import { CommandWatchKindSchema, type CommandTimeoutPolicy, type CommandWatch, type CommandWatchRequest, type CommandWatchResponse } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { useSharedNow } from '@/hooks/useSharedNow'
import { useSavedCommandTimeoutPolicy } from '@/lib/command-timeout-preferences'
import { useToast } from '@/lib/toast-context'
import { useTranslation, type I18nContextValue } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

type Action = Exclude<CommandWatchRequest, { action: 'configure' }>
type CommandWatchContextValue = {
    items: readonly CommandWatch[]
    request: ((action: Action) => Promise<CommandWatchResponse>) | null
}
const EMPTY_ITEMS: readonly CommandWatch[] = []
const CommandWatchContext = createContext<CommandWatchContextValue>({ items: EMPTY_ITEMS, request: null })

function samePolicy(a: CommandTimeoutPolicy, b: CommandTimeoutPolicy): boolean {
    return a.autoStop === b.autoStop && CommandWatchKindSchema.options.every(kind => a[kind] === b[kind])
}

function CommandWatchPolicySync({ api, sessionId, current }: {
    api: Pick<ApiClient, 'requestCommandWatch'>
    sessionId: string
    current: CommandTimeoutPolicy | undefined
}) {
    const { t } = useTranslation()
    const { addToast } = useToast()
    const saved = useSavedCommandTimeoutPolicy()
    const applied = useRef<string | null>(null)
    const mounted = useRef(false)

    useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
    }, [])

    useEffect(() => {
        if (!saved || !current) return
        const signature = JSON.stringify([sessionId, saved])
        if (applied.current === signature) return
        // Try once per explicitly saved preference on this visit. SSE echoes
        // and changes from another connected browser must not trigger a retry.
        applied.current = signature
        if (samePolicy(saved, current)) return

        void api.requestCommandWatch(sessionId, { action: 'configure', policy: saved })
            .catch((): CommandWatchResponse => ({ ok: false, reason: 'failed' }))
            .then(result => {
                if (result.ok || !mounted.current || applied.current !== signature) return
                addToast({
                    title: t(result.reason === 'unavailable' ? 'commandWatch.unavailable' : 'commandWatch.settings.syncFailed'),
                    kind: 'warning'
                })
            })
    }, [api, sessionId, saved, current, addToast, t])

    return null
}

export function CommandWatchProvider({ api, session, children }: {
    api: Pick<ApiClient, 'requestCommandWatch'>
    session: Pick<Session, 'id' | 'active' | 'metadata' | 'agentState'>
    children: ReactNode
}) {
    const watch = session.metadata?.flavor === 'codex'
        && session.metadata.controlOwner !== 'external'
        && session.metadata.lifecycleState !== 'imported'
        ? session.agentState?.codex?.commandWatch
        : undefined
    const canControl = Boolean(watch && session.active && session.agentState?.controlledByUser !== true)
    const items = watch?.items ?? EMPTY_ITEMS
    const value = useMemo<CommandWatchContextValue>(() => ({
        items: canControl ? items : items.flatMap<CommandWatch>(item => {
            switch (item.phase) {
                case 'ended':
                case 'stopped':
                case 'unconfirmed':
                    return [item]
                case 'stopping':
                    return [{ ...item, phase: 'unconfirmed' }]
                default:
                    // A disconnected/locally controlled turn no longer has live
                    // command timings. Don’t turn old watch data into a spinner.
                    return []
            }
        }),
        request: canControl ? action => api.requestCommandWatch(session.id, action) : null
    }), [items, canControl, api, session.id])

    return (
        <CommandWatchContext.Provider value={value}>
            {watch ? <CommandWatchPolicySync api={api} sessionId={session.id} current={canControl ? watch.policy : undefined} /> : null}
            {children}
        </CommandWatchContext.Provider>
    )
}

export function useCommandWatchItems(): readonly CommandWatch[] {
    return useContext(CommandWatchContext).items
}

function isDecisionPhase(phase: CommandWatch['phase']): boolean {
    return phase === 'warning' || phase === 'overdue'
}

const actionStyle = 'inline-flex min-h-9 items-center justify-center whitespace-nowrap rounded-lg px-2 text-xs font-medium hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)] disabled:opacity-50 pointer-coarse:min-h-11'

function watchLabel(group: CommandWatch[], now: number, t: I18nContextValue['t']) {
    const watch = group[0]
    if (!isDecisionPhase(watch.phase) && watch.phase !== 'quiet') return t(`commandWatch.phase.${watch.phase}`)
    const action = group.length > 1 ? t('commandWatch.commands', { n: group.length }) : t(`commandWatch.kind.${watch.kind}`)
    const overdue = group.filter(item => item.phase === 'overdue').length
    if (overdue === group.length) return t('commandWatch.overdue', { action })
    if (overdue) return t('commandWatch.overdueGroup', { action, n: overdue })
    const elapsed = Math.floor((now - Math.max(...group.map(item => item.lastOutputAt))) / 60_000)
    if (elapsed <= 0) return t(watch.phase === 'quiet' ? 'commandWatch.quiet.short' : 'commandWatch.warning', { action })
    return t(elapsed === 1 ? 'commandWatch.quiet.one' : 'commandWatch.quiet.many', { action, n: elapsed })
}

function watchDetail(watch: CommandWatch, now: number, t: I18nContextValue['t']) {
    if (watch.phase === 'unconfirmed') return t('commandWatch.unconfirmedDetail')
    if (watch.phase === 'overdue') return t('commandWatch.overdueDetail')
    if (watch.phase !== 'warning') return null
    const seconds = Math.ceil((watch.deadlineAt - now) / 1000)
    if (seconds <= 0) return null
    const prefix = watch.autoStop ? 'commandWatch.autoStop' : 'commandWatch.remaining'
    return seconds <= 60
        ? t(`${prefix}.seconds`, { n: seconds })
        : t(`${prefix}.many`, { n: Math.ceil(seconds / 60) })
}

function WatchNotice({ watches, request }: { watches: CommandWatch[]; request: CommandWatchContextValue['request'] }) {
    const { t } = useTranslation()
    const actionInFlight = useRef(false)
    const [pending, setPending] = useState<Action['action'] | null>(null)
    const [feedback, setFeedback] = useState<{ key: string; result: CommandWatchResponse; action: Action['action'] }>()
    const decisions = watches.filter(item => isDecisionPhase(item.phase)).sort((a, b) => a.deadlineAt - b.deadlineAt)
    // A stop affects the whole turn, even when several commands are still reporting warnings.
    const watch = watches.find(item => item.phase === 'stopping' || item.phase === 'stopped')
        ?? watches.find(item => item.phase === 'unconfirmed')
        ?? decisions.find(item => item.autoStop) ?? decisions[0] ?? watches[0]
    const decision = isDecisionPhase(watch.phase)
    const quiet = watch.phase === 'quiet'
    const unconfirmed = watch.phase === 'unconfirmed'
    const group = decision ? decisions : quiet ? watches : [watch]
    const key = JSON.stringify(group.map(item => [item.callId, item.phase, item.deadlineAt]))
    const result = feedback?.key === key ? feedback.result : undefined
    const accepted = result?.ok ? feedback?.action : undefined
    const error = result && !result.ok ? result.reason : null
    const now = useSharedNow(decision || quiet)
    const multiple = group.length > 1
    const label = accepted === 'stop' ? t('commandWatch.phase.stopping')
        : accepted === 'extend' ? t('commandWatch.extendAccepted') : watchLabel(group, now, t)
    const statusDetail = watchDetail(watch, now, t)

    async function perform(action: Action['action']) {
        if (!request || actionInFlight.current || accepted) return
        actionInFlight.current = true
        setPending(action)
        setFeedback(undefined)
        try {
            // Extend is command-scoped. Only include currently due commands, with
            // their own observed deadlines. Never fan out a turn-wide stop.
            const targets = action === 'extend' ? decisions : [watch]
            const results = await Promise.all(targets.map(async ({ callId, turnId, deadlineAt }): Promise<CommandWatchResponse> => {
                try { return await request({ action, callId, turnId, deadlineAt }) }
                catch { return { ok: false, reason: 'failed' } }
            }))
            const failed = results.find(item => !item.ok)
            const result = failed && results.some(item => item.ok) ? { ok: false as const, reason: 'failed' as const }
                : failed ?? { ok: true as const }
            setFeedback({ key, action, result })
        } finally {
            actionInFlight.current = false
            setPending(null)
        }
    }

    if (error === 'stale' || error === 'unavailable') return (
        <p role="status" className="py-1 text-xs text-[var(--app-hint)]">{t(`commandWatch.${error}`)}</p>
    )

    const canAct = request && !accepted && (decision || quiet || unconfirmed)
    return (
        <div data-command-watch-phase={watch.phase} className="min-w-0 text-xs">
            <div className={cn(
                'flex flex-wrap items-center gap-x-2 rounded-xl px-2',
                (decision || unconfirmed) && 'bg-[color-mix(in_srgb,var(--app-badge-warning-bg)_30%,transparent)]'
            )}>
                <div role="status" className="flex min-w-[min(100%,9.5rem)] flex-1 items-center gap-1.5 py-1 leading-[17px]">
                    <ClockAlert aria-hidden className="size-3.5 shrink-0 text-[var(--app-badge-warning-text)]" />
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="font-medium text-[var(--app-fg)]">{label}</span>
                        {!accepted && statusDetail ? (
                            <span
                                role={watch.phase === 'warning' ? 'timer' : undefined}
                                className={watch.autoStop
                                    ? 'font-semibold tabular-nums text-[var(--app-badge-warning-text)]'
                                    : 'tabular-nums text-[var(--app-hint)]'}
                            >
                                {statusDetail}
                            </span>
                        ) : null}
                    </div>
                </div>
                {canAct && <div className="ml-auto flex items-center">
                    <button
                        type="button"
                        className={cn(actionStyle, 'text-[var(--app-badge-error-text)]')}
                        disabled={pending !== null}
                        onClick={() => void perform('stop')}
                    >
                        {t(pending === 'stop' ? 'commandWatch.requesting' : unconfirmed ? 'commandWatch.retryStop' : 'commandWatch.stop')}
                    </button>
                    {decision && <>
                        <span aria-hidden className="h-3 w-px bg-[var(--app-divider)]" />
                        <button
                            type="button"
                            className={cn(actionStyle, 'text-[var(--app-link)]')}
                            disabled={pending !== null}
                            onClick={() => void perform('extend')}
                        >
                            {t(pending === 'extend' ? 'commandWatch.requesting' : multiple ? 'commandWatch.extendAll' : 'commandWatch.extend')}
                        </button>
                    </>}
                </div>}
            </div>
            {error ? <p role="alert" className="px-2 py-1 text-xs text-[var(--app-badge-warning-text)]">{t(`commandWatch.${error}`)}</p> : null}
        </div>
    )
}

export function CommandWatchNotices({ tools }: { tools: readonly { id: string; tool?: { id: string } }[] }) {
    const { items, request } = useContext(CommandWatchContext)
    if (!items.length) return null
    const notices = new Map(items.filter(item => item.phase !== 'running' && item.phase !== 'ended')
        .map(item => [item.callId, item]))
    if (!notices.size) return null
    const turns = new Map<string, CommandWatch[]>()
    for (let i = tools.length - 1; i >= 0; i--) {
        const block = tools[i]
        const watch = notices.get(block.tool?.id ?? '') ?? notices.get(block.id)
        if (!watch) continue
        notices.delete(watch.callId)
        const group = turns.get(watch.turnId) ?? []
        group.push(watch)
        turns.set(watch.turnId, group)
        if (!notices.size) break
    }
    return <>{Array.from(turns, ([turnId, watches]) =>
        <WatchNotice key={turnId} watches={watches} request={request} />)}</>
}
