import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react'
import { useAssistantState } from '@assistant-ui/react'
import type { BotDeliveryReceipt } from '@hapi/protocol/schemas'
import { ChevronDown, Clock3 } from 'lucide-react'
import { useSharedRelativeTime } from '@/hooks/useSharedNow'
import type { HappyChatMessageMetadata } from '@/lib/assistant-runtime'
import { useTranslation } from '@/lib/use-translation'
import { formatSpeedDuration } from '@/components/workbench/work-speed'
import { BotDeliveryIcon } from './BotDeliveryIcon'
import { useHappyChatContext } from './context'
import type { TurnSpeed } from './turn-speed'

type Footnote = { turn?: TurnSpeed; receipt?: BotDeliveryReceipt }
const TurnSpeedContext = createContext<ReadonlyMap<string, Footnote> | null>(null)

export function TurnSpeedProvider({ turns, children }: { turns: readonly TurnSpeed[]; children: ReactNode }) {
    const messages = useAssistantState(({ thread }) => thread.messages)
    const byMessage = useMemo(() => {
        const destinations = new Map<string, string>()
        const receipts = new Map<string, BotDeliveryReceipt>()
        for (const message of messages) {
            const custom = message.metadata.custom as Partial<HappyChatMessageMetadata> | undefined
            if (message.role === 'user' && custom?.scrollAnchorId?.startsWith('user-text:')) {
                const key = `user:${custom.scrollAnchorId.slice(10)}`
                destinations.set(key, message.id)
                if (custom.botDelivery) receipts.set(key, custom.botDelivery)
            } else if (message.role === 'assistant' && custom?.imageGalleryTurn) {
                destinations.set(custom.imageGalleryTurn, message.id)
            }
        }
        const indexed = new Map<string, Footnote>()
        for (const turn of turns) {
            const id = destinations.get(`user:${turn.userId}`)
            if (id) indexed.set(id, { turn })
        }
        // Receipts belong to a prompt, not the latest session binding. Timing
        // can be unavailable for a turn even though delivery was confirmed.
        for (const [key, receipt] of receipts) {
            const id = destinations.get(key)
            if (id) indexed.set(id, { ...indexed.get(id), receipt })
        }
        return indexed
    }, [messages, turns])
    return <TurnSpeedContext.Provider value={byMessage}>{children}</TurnSpeedContext.Provider>
}

export function TurnSpeedFootnote({ messageId }: { messageId: string }) {
    const note = useContext(TurnSpeedContext)?.get(messageId)
    if (!note) return null
    const speed = note.turn ? <MeasuredTurnFootnote turn={note.turn} /> : null
    if (!note.receipt) return speed
    return <DeliveryFootnote receipt={note.receipt}>{speed}</DeliveryFootnote>
}

function DeliveryFootnote({ receipt, children }: { receipt: BotDeliveryReceipt; children: ReactNode }) {
    const { t, locale } = useTranslation()
    const [open, setOpen] = useState(false)
    const detailsId = useId()
    const sent = new Date(receipt.at)
    return (
        <div className="flex max-w-full flex-wrap items-start gap-x-2 text-xs">
            {children}
            <button type="button" aria-expanded={open} aria-controls={detailsId}
                className="inline-flex min-h-8 items-center gap-1 rounded px-1 text-[var(--app-hint)] hover:text-[var(--app-fg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]"
                onClick={event => { event.stopPropagation(); setOpen(value => !value) }}>
                <BotDeliveryIcon channel={receipt.channel} />
                {t('session.botDelivery.' + receipt.channel)}
                <ChevronDown aria-hidden="true" className={open ? 'size-3 rotate-180' : 'size-3'} />
            </button>
            <div id={detailsId} hidden={!open} className="min-w-0 basis-full">
                {open && (
                    <dl className="mb-1 grid w-fit max-w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-lg border border-[var(--app-border)] px-3 py-2.5 text-[var(--app-fg)]">
                        <dt className="text-[var(--app-hint)]">{t('session.botDelivery.time')}</dt>
                        <dd className="tabular-nums"><time dateTime={sent.toISOString()}>{sent.toLocaleString(locale)}</time></dd>
                        <dt className="text-[var(--app-hint)]">{t('session.botDelivery.target')}</dt>
                        <dd className="break-all">{t('session.dingtalk.' + receipt.mode)} · <bdi>{receipt.target}</bdi></dd>
                    </dl>
                )}
            </div>
        </div>
    )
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
