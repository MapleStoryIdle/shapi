import { useEffect, useRef, useState } from 'react'
import { getRecentCodexUsage, type CodexUsageSource } from '@/chat/codexRunUsage'
import { ToolbarMenu } from '@/components/AssistantChat/ComposerButtons'
import { formatThinkingDuration, SessionThinkingIndicator } from '@/components/SessionThinkingIndicator'
import { SESSION_COMPOSER_GUTTER_CLASS, SESSION_COMPOSER_RAIL_CLASS } from '@/components/SessionDetailBottomDock'
import { useTranslation } from '@/lib/use-translation'
import { formatCompactTokenCount, formatTokenDetail } from '@/lib/format-token-count'
import { formatRate, useMihomoStatus } from '@/lib/mihomo-status-realtime'
import { SessionOperation, useDisplayOperation } from '@/components/SessionOperation'
import type { Session } from '@/types/api'

function formatElapsed(milliseconds: number): string {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000))
    const hours = Math.floor(seconds / 3600)
    const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0')
    const remainder = String(seconds % 60).padStart(2, '0')
    return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`
}

type MetricsProps = {
    operation?: Session['liveOperation']
    operationTargets?: Partial<Record<NonNullable<Session['liveOperation']>, string | undefined>>
    operationOpener?: (kind: NonNullable<Session['liveOperation']>) => (() => void) | undefined
    usageSource: CodexUsageSource
    machineId?: string | null
    phase?: string | null
    startedAt?: number | null
    cacheRead?: number | null
}

// Avoid scanning a long transcript until requested. Keep the latest network sample ready.
function RunDetails(props: MetricsProps & { now: number; mihomo: ReturnType<typeof useMihomoStatus> }) {
    const { t, locale } = useTranslation()
    const usage = getRecentCodexUsage(props.usageSource, props.now)
    const { mihomo } = props
    const traffic = mihomo?.traffic
    const selection = mihomo?.selection
    const counts = [
        usage?.input != null ? t('message.usage.input', { value: formatTokenDetail(usage.input, locale) }) : null,
        usage?.output != null ? t('message.usage.output', { value: formatTokenDetail(usage.output, locale) }) : null
    ].filter(Boolean).join(' · ')
    return <div role="dialog" aria-label={t('composer.tools.metrics')} className="space-y-2 p-3 text-sm tabular-nums">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
            <span>{t('composer.tools.metrics')}</span>
            <span role={counts ? 'img' : undefined} aria-label={counts ? counts + ' tok' : undefined} title={counts || undefined}>
                {usage?.input != null && <span>↑{formatCompactTokenCount(usage.input)} </span>}
                {usage?.output != null && <span>↓{formatCompactTokenCount(usage.output)} </span>}
                {counts ? 'tok' : '— tok'}
            </span>
        </div>
        {props.cacheRead != null && <div className="text-xs text-[var(--app-hint)]">
            {t('contextUsage.cacheRead', { value: formatCompactTokenCount(props.cacheRead) })}
        </div>}
        {(traffic || selection) && <div data-testid="codex-processing-clash" className="space-y-1 border-t border-[var(--app-divider)] pt-2 text-xs text-[var(--app-hint)]">
            {traffic && <div className="flex justify-between gap-2">
                <span role="img" aria-label={t('clash.uploadRate', { value: formatRate(traffic.uploadBps) })}>↑ {formatRate(traffic.uploadBps)}</span>
                <span role="img" aria-label={t('clash.downloadRate', { value: formatRate(traffic.downloadBps) })}>↓ {formatRate(traffic.downloadBps)}</span>
            </div>}
            {selection && <div className="flex justify-between gap-2">
                <span className="min-w-0 break-words">{selection.node}</span>
                {selection.delayMs !== undefined && <span className="shrink-0">{selection.delayMs} ms</span>}
            </div>}
        </div>}
    </div>
}

export function CodexProcessingMetrics(props: MetricsProps) {
    const { t } = useTranslation()
    const mihomo = useMihomoStatus(props.machineId)
    const anchor = useRef<HTMLButtonElement>(null)
    const [open, setOpen] = useState(false)
    const [since] = useState(Date.now)
    const [now, setNow] = useState(Date.now)
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [])
    const elapsed = now - (props.startedAt ?? since)
    const operation = useDisplayOperation(props.operation)
    return <div className={`pointer-events-none w-full ${SESSION_COMPOSER_GUTTER_CLASS}`}>
        <div className={`${SESSION_COMPOSER_RAIL_CLASS} relative text-[11px] leading-4 tabular-nums text-[var(--app-hint)]`} data-testid="codex-processing-metrics">
            {operation && <SessionOperation kind={operation} target={props.operationTargets?.[operation]} onOpen={props.operationOpener?.(operation)} />}
            <button type="button" ref={anchor} aria-expanded={open} aria-haspopup="dialog" title={t('composer.tools.metrics')}
                aria-label={`${t('composer.tools.running')} · ${formatThinkingDuration(elapsed)} · ${t('composer.tools.metrics')}`}
                onMouseDown={event => event.preventDefault()} onClick={() => setOpen(value => !value)}
                onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}
                className="pointer-events-auto flex min-h-5 items-center gap-1.5 rounded-full bg-[var(--app-bg)] ring-4 ring-[var(--app-bg)] hover:text-[var(--app-fg)]">
                <span data-testid={props.phase ? `codex-direct-send-phase-${props.phase}` : undefined}>
                    <SessionThinkingIndicator compact hideLabel showElapsed={false} />
                </span>
                <span data-testid="codex-processing-usage">{formatElapsed(elapsed)}</span>
            </button>
            {open && <ToolbarMenu anchorRef={anchor} align="left" width={294} onClose={() => setOpen(false)}>
                <RunDetails {...props} now={now} mihomo={mihomo} />
            </ToolbarMenu>}
        </div>
    </div>
}
