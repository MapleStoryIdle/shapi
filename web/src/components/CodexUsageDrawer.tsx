import { formatCompactTokenCount, formatTokenDetail } from '@/lib/format-token-count'
import { formatEstimate, formatNanoUsd } from '@/lib/format-cost'
import { estimateCodexCost, estimateSessionCost } from '@/lib/usage-cost'
import { MetricBar } from '@/components/ui/MetricCharts'
import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, RefreshCw, RotateCcw } from 'lucide-react'
import { getCodexProcessedTotal, getCodexNonCachedInput, type CodexTokenUsage, type CodexUsageAccount } from '@hapi/protocol/codexUsage'
import type { CodexResetBank, CodexResetRequest, CodexResetResult } from '@hapi/protocol/schemas'
import { randomId } from '@/lib/randomId'
import { useTranslation } from '@/lib/use-translation'
import { BottomDrawer } from './ui/BottomDrawer'
import { AgentFlavorIcon } from './AgentFlavorIcon'

export function formatCodexPlan(plan: string | null | undefined): string | null {
    if (!plan) return null
    const names: Record<string, string> = { pro: 'Pro', plus: 'Plus', free: 'Free', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }
    return names[plan.toLowerCase()] ?? plan
}

export function formatCodexAccountExpiry(expiresAt: number | null | undefined, locale: string): string | null {
    if (!expiresAt || !Number.isFinite(expiresAt)) return null
    const date = new Date(expiresAt)
    if (Number.isNaN(date.getTime())) return null
    return new Intl.DateTimeFormat(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
    }).format(date)
}


function SessionUsage({ usage, model }: { usage: CodexTokenUsage; model?: string | null }) {
    const { t, locale } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const cost = estimateSessionCost(usage, model)
    const tokenValue = (n: number | null) => (
        <span title={n != null && n >= 1_000 ? formatTokenDetail(n, locale) : undefined}>{formatCompactTokenCount(n)}</span>
    )
    const input = usage.input
    const total = getCodexProcessedTotal(usage)
    const hitRate = input && usage.cachedInput != null && usage.cachedInput <= input
        ? new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(usage.cachedInput / input)
        : null
    const breakdown = expanded ? usage.breakdown?.map(row => ({
        row, value: getCodexProcessedTotal(row) ?? row.total, cost: estimateCodexCost(row.model, row, usage.updatedAt)
    })) ?? [] : []
    const peak = breakdown.reduce((max, entry) => Math.max(max, entry.value ?? 0), 0)
    const details = [
        [t('usage.inputFresh'), tokenValue(getCodexNonCachedInput(usage))],
        [t('usage.cachedInput'), tokenValue(usage.cachedInput)],
        [t('usage.reasoningOutput'), tokenValue(usage.reasoningOutput)]
    ] as const
    return <section aria-label={usage.breakdown ? t('usage.sessionWithSubagents') : t('usage.session')} className="rounded-2xl bg-[var(--app-bg)]">
        <button type="button" aria-label={t('usage.details')} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            className="block w-full rounded-2xl p-4 text-left hover:bg-slate-500/5">
            <span className="flex flex-wrap items-center gap-x-2">
                <span className="font-semibold">{t('usage.session')}</span>
                <span className="ml-auto text-xl font-semibold leading-6 tracking-tight tabular-nums">{tokenValue(total ?? usage.total)}</span>
                <span className="text-xs text-[var(--app-hint)]">Tokens</span>
                <ChevronDown aria-hidden className={`size-4 text-[var(--app-hint)] ${expanded ? 'rotate-180' : ''}`} />
            </span>
            {usage.scope !== 'session' && <span className="mt-1 block text-xs text-[var(--app-hint)]">
                {t(usage.scope === 'lastTurn' ? 'usage.partial' : 'usage.partialSession')}
            </span>}
            {total !== null && total > 0 && input !== null && <span aria-hidden className="mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full">
                <span className="bg-sky-500" style={{ flex: input }} /><span className="bg-violet-500" style={{ flex: usage.output ?? 0 }} />
            </span>}
            <span className="mt-2.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-[13px] tabular-nums">
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-sky-500" />
                    <span className="text-[var(--app-hint)]">{t('usage.input')}</span>{tokenValue(input)}
                </span>
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-violet-500" />
                    <span className="text-[var(--app-hint)]">{t('usage.output')}</span>{tokenValue(usage.output)}
                </span>
            </span>
            {cost != null && <span className="mt-2.5 flex flex-wrap justify-between gap-x-2 text-[13px]">
                <span className="text-[var(--app-hint)]">{t('usage.estimatedCost')}</span>
                <span className="font-medium tabular-nums">{formatNanoUsd(cost)}</span>
            </span>}
            {hitRate && <span className="mt-2.5 flex justify-between border-t border-slate-500/15 pt-2.5 text-[13px]">
                <span className="text-[var(--app-hint)]">{t('usage.cacheRatio')}</span>
                <span className="font-semibold text-teal-700 dark:text-teal-300">{hitRate}</span>
            </span>}
        </button>
        {expanded && <div className="space-y-2 px-4 pb-4 text-[13px] tabular-nums">
            {details.map(([label, value]) => <div key={label} className="flex justify-between gap-2">
                <span className="text-[var(--app-hint)]">{label}</span>{value}
            </div>)}
            {breakdown.length > 0 && <div className="space-y-2 border-t border-slate-500/15 pt-3">
                <h4 className="font-medium">{t('usage.breakdown')}</h4>
                {breakdown.map(({ row, value, cost }) => <details key={`${row.model}-${row.reasoningEffort}`} className="group/model">
                    <summary className="cursor-pointer list-none py-1.5 [&::-webkit-details-marker]:hidden">
                        <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 break-words">{row.model || t('usage.unknownModel')}{row.reasoningEffort && ` · ${row.reasoningEffort}`}</span>
                            <span className="text-right font-medium tabular-nums">
                                {tokenValue(value)}
                                {cost != null && <span className="block text-xs text-[var(--app-hint)]">{formatEstimate(cost)}</span>}
                            </span>
                            <ChevronDown aria-hidden className="size-4 shrink-0 group-open/model:rotate-180" />
                        </span>
                        {peak > 0 && value !== null && <span className="mt-1.5 block">
                            <MetricBar value={value} max={peak} color="bg-teal-500" />
                        </span>}
                    </summary>
                    <dl className="grid gap-1 py-1 text-xs">
                        {([
                            ['usage.inputShort', row.input],
                            ['usage.cachedInputShort', row.cachedInput],
                            ['usage.outputShort', row.output],
                            ['usage.reasoningOutputShort', row.reasoningOutput]
                        ] as const).map(([key, n]) => <div key={key} className="flex justify-between gap-2">
                            <dt className="text-[var(--app-hint)]">{t(key)}</dt><dd>{tokenValue(n)}</dd>
                        </div>)}
                    </dl>
                </details>)}
            </div>}
        </div>}
    </section>
}

type Credit = CodexResetBank['credits'][number]
type ResetOutcome = CodexResetResult['outcome']

export function CodexUsageDrawer(props: {
    open: boolean
    onOpenChange: (open: boolean) => void
    account?: CodexUsageAccount | null
    usage?: CodexTokenUsage | null
    model?: string | null
    rows: { label: string; remaining: number | null; resetAt: string | null }[]
    updatedAt: string | null
    isFetching: boolean
    error: string | null
    onRefresh?: () => void
    resetBank?: CodexResetBank
    onReset?: (request: CodexResetRequest) => Promise<CodexResetResult>
}) {
    const { t, locale } = useTranslation()
    const [selected, setSelected] = useState<(Credit & { count: number }) | null>(null)
    const [showExpiries, setShowExpiries] = useState(false)
    const [pending, setPending] = useState(false)
    const sending = useRef(false)
    const [feedback, setFeedback] = useState<{ ref: string; outcome: ResetOutcome } | null>(null)
    const mode = props.account?.mode ?? 'unknown'
    const plan = mode === 'oauth' ? formatCodexPlan(props.account?.plan) : null
    const expiry = formatCodexAccountExpiry(props.account?.expiresAt, locale)
    const label = props.account?.label ?? t('usage.account')
    const bank = mode === 'oauth' ? props.resetBank : undefined
    const credit = bank?.credits[0]
    const expires = credit?.expiresAt == null ? Infinity : credit.expiresAt * 1000
    const [now, setNow] = useState(Date.now)
    const expired = expires <= now
    const near = expires - now <= 3 * 86400_000
    const locked = feedback && feedback.ref === credit?.ref && ['reset', 'alreadyRedeemed', 'noCredit', 'unknown'].includes(feedback.outcome)
    const canUse = Boolean(bank?.availableCount && credit && props.onReset && !expired && !props.error && !props.isFetching && !locked)
    const title = t('session.header.codexLimits.title')
    const timestamp = props.error ? t('usage.refreshFailed') : props.isFetching ? t('session.header.codexLimits.updating')
        : props.updatedAt ? t('session.header.codexLimits.updatedAt', { time: props.updatedAt }) : ''
    const formatExpiry = (row: Credit, detailed = false) => row.expiresAt === null ? t('usage.bank.never') : t('usage.bank.until', {
        time: new Date(row.expiresAt * 1000).toLocaleString(locale, {
            year: detailed ? 'numeric' : undefined, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
        })
    })

    useEffect(() => {
        if (!props.open) {
            setSelected(null)
            setShowExpiries(false)
            setFeedback(null)
            return
        }
        setNow(Date.now())
        if (!Number.isFinite(expires)) return
        const timer = window.setInterval(() => setNow(Date.now()), 30_000)
        return () => window.clearInterval(timer)
    }, [props.open, expires])

    useEffect(() => {
        if (selected && !pending && (selected.ref !== credit?.ref || expired || selected.count !== bank?.availableCount)) {
            setSelected(null)
            setFeedback({ ref: selected.ref, outcome: 'changed' })
        }
    }, [selected, pending, credit?.ref, expired, bank?.availableCount])

    async function confirm() {
        if (sending.current || !selected || !props.onReset || !canUse || selected.ref !== credit?.ref || selected.count !== bank?.availableCount) return
        if (expires <= Date.now()) {
            setNow(Date.now())
            return
        }
        sending.current = true
        setPending(true)
        try {
            const { outcome } = await props.onReset({ confirmed: true, creditRef: selected.ref, idempotencyKey: randomId() })
            setFeedback({ ref: selected.ref, outcome })
        } catch {
            setFeedback({ ref: selected.ref, outcome: 'unknown' })
        } finally {
            sending.current = false
            setPending(false)
            setSelected(null)
        }
    }

    const missing = bank ? Math.max(0, bank.availableCount - bank.credits.length) : 0
    const expandable = bank && bank.credits.length > 1 && !locked && !expired
    const bankSummary = bank && <>
        <span className="flex items-center gap-1.5 font-semibold">
            <RotateCcw aria-hidden className="size-4 text-[var(--app-link)] max-[360px]:hidden" />Reset Bank
            <span className="rounded-md bg-blue-500/10 px-1.5 text-xs leading-5 text-blue-700 dark:text-blue-300">
                {locked || expired ? '—' : t('usage.bank.count', { count: bank.availableCount })}
            </span>
            {expandable && <ChevronDown aria-hidden className={`size-4 text-[var(--app-hint)] ${showExpiries ? 'rotate-180' : ''}`} />}
        </span>
        {bank.availableCount > 0 && !locked && !(expandable && showExpiries) && <span className={`mt-0.5 block text-xs ${near ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-[var(--app-hint)]'}`}>
            {!credit ? t('usage.bank.unlisted') : expired ? t('usage.bank.expired') : formatExpiry(credit)}
        </span>}
    </>

    return <BottomDrawer open={props.open} onOpenChange={props.onOpenChange} title={title} density="compact" busy={pending}
        testId="codex-usage-drawer" desktopDialog desktopClassName="max-w-[440px]" bodyClassName="px-4 pb-4 sm:px-0 sm:pb-0"
        header={<div className="-my-2 flex min-h-11 items-center gap-1 sm:mr-10">
            <Dialog.Title className="mr-auto font-semibold">{selected ? 'Reset Bank' : title}</Dialog.Title>
            {!selected && <>
                <span className="truncate text-xs text-[var(--app-hint)]" role="status">{timestamp}</span>
                {props.onRefresh && <button type="button" aria-label={t('usage.refresh')} disabled={props.isFetching}
                    onClick={() => {
                        if (feedback?.outcome === 'unknown') setFeedback(null)
                        props.onRefresh?.()
                    }}
                    className="flex size-11 shrink-0 items-center justify-center rounded-full text-[var(--app-link)] hover:bg-slate-500/5 disabled:opacity-50">
                    <RefreshCw className={`size-4 ${props.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden />
                </button>}
            </>}
        </div>}>
        <div className="space-y-3 text-sm tabular-nums text-[var(--app-fg)]" data-testid="codex-usage-details">
            {selected ? <section className="rounded-2xl bg-[var(--app-bg)] p-4">
                <h3 className="text-lg font-semibold">{t('usage.bank.title')}</h3>
                <p className="mt-1 [overflow-wrap:anywhere]">{label}{plan && ` · ${plan}`}</p>
                <div className="my-4 rounded-xl bg-amber-500/10 px-3 py-2.5">
                    <div className="font-medium text-amber-900 dark:text-amber-300">{t('usage.bank.warning')}</div>
                    <div className="mt-1 text-[13px] text-[var(--app-hint)]">{t('usage.bank.after', { count: selected.count - 1 })} · {formatExpiry(selected)}</div>
                </div>
                <div className="flex gap-2">
                    <button type="button" autoFocus disabled={pending} onClick={() => setSelected(null)}
                        className="min-h-11 flex-1 rounded-xl bg-slate-500/10 font-medium disabled:opacity-50">{t('button.cancel')}</button>
                    <button type="button" disabled={pending || !canUse || credit?.ref !== selected.ref} onClick={confirm}
                        className="min-h-11 flex-[1.6] rounded-xl bg-blue-600 font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                        {t(pending ? 'usage.bank.pending' : 'usage.bank.confirm')}
                    </button>
                </div>
            </section> : <>
                <section aria-label={t('usage.account')} className="rounded-2xl bg-[var(--app-bg)] px-4">
                    {props.account && <div className="flex min-h-12 items-center gap-2">
                        <AgentFlavorIcon flavor="codex" className="size-5 shrink-0" />
                        <span className="min-w-0 flex-1 py-2 font-medium [overflow-wrap:anywhere]">{label}</span>
                        <div className="shrink-0 text-right">
                            <span className="rounded-md bg-slate-500/10 px-2 py-1 text-xs font-semibold">{plan ?? t(`usage.connection.${mode}`)}</span>
                            {mode === 'oauth' && expiry && <div className="mt-1 text-xs text-[var(--app-hint)]">{t('usage.expiresAt')} {expiry}</div>}
                        </div>
                    </div>}
                    {mode !== 'api' && props.rows.length > 0 && <div aria-label={t('usage.remaining')} role="group"
                        className="space-y-3.5 border-t border-slate-500/15 py-3.5">
                        {props.rows.map(row => {
                            const low = row.remaining !== null && row.remaining <= 10
                            const warn = row.remaining !== null && row.remaining <= 25
                            return <div key={row.label}>
                                <div className="flex flex-wrap items-baseline gap-x-2">
                                    <span className="font-medium">{row.label}</span>
                                    {locale === 'zh-CN' && <span className="text-[13px] text-[var(--app-hint)]">{t('usage.left')}</span>}
                                    <span className={`text-base font-semibold ${low ? 'text-red-600 dark:text-red-400' : warn ? 'text-amber-700 dark:text-amber-400' : ''}`}>
                                        {row.remaining === null ? '—' : `${row.remaining}%`}
                                    </span>
                                    {locale === 'en' && <span className="text-[13px] text-[var(--app-hint)]">{t('usage.left')}</span>}
                                    <span className="ml-auto text-xs text-[var(--app-hint)]">
                                        {row.resetAt ? t('session.header.codexLimits.resetAt', { time: row.resetAt }) : t('session.header.codexLimits.resetUnknown')}
                                    </span>
                                </div>
                                {row.remaining !== null && <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-500/15" aria-hidden>
                                    <div className={`h-full rounded-full ${low ? 'bg-red-500' : warn ? 'bg-amber-500' : 'bg-blue-500'}`}
                                        style={{ width: `${row.remaining}%` }} />
                                </div>}
                            </div>
                        })}
                    </div>}
                    {bank && <div className="flex flex-wrap items-start justify-between gap-2 border-t border-slate-500/15 py-3">
                        {expandable ? <button type="button" aria-expanded={showExpiries}
                            onClick={() => setShowExpiries(!showExpiries)} className="min-h-11 text-left">
                            {bankSummary}
                        </button> : <div className="min-w-0 self-center">{bankSummary}</div>}
                        {bank.availableCount > 0 && props.onReset && <button type="button" disabled={!canUse}
                            onClick={() => { if (credit && canUse) { setFeedback(null); setSelected({ ...credit, count: bank.availableCount }) } }}
                            className="min-h-11 rounded-xl bg-blue-500/10 px-3 text-[13px] font-semibold text-blue-700 hover:bg-blue-500/15 disabled:opacity-40 dark:text-blue-300">
                            {t('usage.bank.use')}
                        </button>}
                        {expandable && showExpiries && <ol className="w-full space-y-2 text-[13px]">
                            {bank.credits.map((row, index) => <li key={row.ref} className="flex flex-wrap justify-between gap-x-2">
                                <span className="text-[var(--app-hint)]">{t('usage.bank.ordinal', { number: index + 1 })}</span>
                                <span className={row.expiresAt !== null && row.expiresAt * 1000 - now <= 3 * 86400_000 ? 'font-medium text-amber-700 dark:text-amber-400' : ''}>
                                    {formatExpiry(row, true)}
                                </span>
                            </li>)}
                        </ol>}
                        {credit && !locked && missing > 0 && <p className="w-full text-xs text-[var(--app-hint)]">
                            {t('usage.bank.missing', { count: missing })}
                        </p>}
                    </div>}
                    {feedback && <p role="status" className="pb-3 text-[13px] font-medium">{t(`usage.bank.${feedback.outcome}`)}</p>}
                </section>
                {props.usage ? <SessionUsage usage={props.usage} model={props.model} />
                    : <p className="py-3 text-center text-[13px] text-[var(--app-hint)]">{t('usage.empty')}</p>}
            </>}
        </div>
    </BottomDrawer>
}
