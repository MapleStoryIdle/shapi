import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useAssistantState } from '@assistant-ui/react'
import { ChevronDown, Clock3 } from 'lucide-react'
import { useSharedRelativeTime } from '@/hooks/useSharedNow'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'
import { useTranslation } from '@/lib/use-translation'
import { formatSpeedDuration } from '@/components/workbench/work-speed'
import { useHappyChatContext } from './context'
import type { TurnSpeed } from './turn-speed'

const TurnSpeedContext = createContext<ReadonlyMap<string, TurnSpeed> | null>(null)

export function TurnSpeedProvider({ turns, children }: { turns: readonly TurnSpeed[]; children: ReactNode }) {
    const messages = useAssistantState(({ thread }) => thread.messages)
    const byMessage = useMemo(() => {
        const destinations = new Map<string, string>()
        for (const message of messages) {
            const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
            if (message.role === 'user' && custom?.scrollAnchorId?.startsWith('user-text:')) {
                destinations.set(`user:${custom.scrollAnchorId.slice(10)}`, message.id)
            } else if (message.role === 'assistant' && custom?.imageGalleryTurn) {
                destinations.set(custom.imageGalleryTurn, message.id)
            }
        }
        const indexed = new Map<string, TurnSpeed>()
        for (const turn of turns) {
            const id = destinations.get(`user:${turn.userId}`)
            if (id) indexed.set(id, turn)
        }
        return indexed
    }, [messages, turns])
    return <TurnSpeedContext.Provider value={byMessage}>{children}</TurnSpeedContext.Provider>
}

export function TurnSpeedFootnote({ messageId }: { messageId: string }) {
    const turn = useContext(TurnSpeedContext)?.get(messageId)
    return turn ? <MeasuredTurnFootnote turn={turn} /> : null
}

function MeasuredTurnFootnote({ turn }: { turn: TurnSpeed }) {
    const { t, locale } = useTranslation()
    const { onHandoff } = useHappyChatContext()
    const { sample, baseline } = turn
    const duration = (value: number | null) => formatSpeedDuration(locale, value)
    const total = (sample.queueMs ?? 0) + (sample.totalMs ?? 0)
    // The invocation timestamp already includes queue wait. Only add processing time.
    const endedAt = sample.outcome && sample.totalMs !== null ? sample.at + sample.totalMs : null
    const relative = useSharedRelativeTime(endedAt, t)
    const end = endedAt !== null && relative ? new Date(endedAt) : null
    const exact = end?.toLocaleString(locale)
    const label = relative ? t(`workbench.speed.${sample.outcome}Ago`, { time: relative }) : null
    const title = t('workbench.speed.titleWithDuration', { duration: duration(total) })
    const delta = sample.totalMs != null && baseline ? sample.totalMs - baseline.totalMs : 0
    return (
        <details className="group/speed w-fit max-w-full text-xs" onClick={(event) => event.stopPropagation()}>
            <summary
                className="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded px-1 tabular-nums text-[var(--app-hint)] hover:text-[var(--app-fg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)] [&::-webkit-details-marker]:hidden"
                aria-label={label ? `${title} · ${label}` : title}
            >
                <Clock3 className="size-3" aria-hidden="true" />
                <span>{duration(total)}</span>
                {end && (
                    <>
                        <span aria-hidden="true">·</span>
                        <time dateTime={end.toISOString()} title={exact}>{label}</time>
                    </>
                )}
                <ChevronDown className="size-3 transition-transform group-open/speed:rotate-180" aria-hidden="true" />
            </summary>
            <div className="mb-1 grid gap-2 rounded-lg border border-[var(--app-border)] px-3 py-2.5 text-[var(--app-fg)]">
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1">
                    {end && (
                        <>
                            <dt className="text-[var(--app-hint)]">{t('workbench.speed.endedAt')}</dt>
                            <dd className="text-right tabular-nums">{exact}</dd>
                        </>
                    )}
                    <dt className="text-[var(--app-hint)]">{t('workbench.day.queue')}</dt><dd className="text-right tabular-nums">{duration(sample.queueMs)}</dd>
                    <dt className="text-[var(--app-hint)]">{t('workbench.day.first')}</dt><dd className="text-right tabular-nums">{duration(sample.firstReplyMs)}</dd>
                    <dt className="text-[var(--app-hint)]">{t('workbench.day.total')}</dt><dd className="text-right tabular-nums">{duration(sample.totalMs)}</dd>
                    <dt className="text-[var(--app-hint)]">{t('workbench.speed.configuredModel')}</dt><dd className="break-all text-right">{sample.configuredModel ?? t('workbench.speed.unknownModel')}</dd>
                </dl>
                {sample.outcome !== 'completed' ? <p>{t(sample.outcome === 'failed' ? 'workbench.speed.failed' : 'workbench.speed.aborted')}</p> : null}
                {baseline ? (
                    <p className="text-[var(--app-hint)]">
                        {t('workbench.speed.baseline', { n: baseline.count, duration: duration(baseline.totalMs) })}
                        {' · '}
                        {Math.abs(delta) < 200 ? t('workbench.speed.similar') : t(delta > 0 ? 'workbench.speed.slower' : 'workbench.speed.faster', { duration: duration(Math.abs(delta)) })}
                    </p>
                ) : null}
                {baseline?.suggestHandoff && onHandoff ? (
                    <button
                        type="button"
                        onClick={onHandoff}
                        className="w-fit py-1 font-medium text-[var(--app-link)] underline underline-offset-4"
                    >
                        {t('workbench.speed.handoff')}
                    </button>
                ) : null}
            </div>
        </details>
    )
}
