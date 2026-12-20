import { useMemo, useState } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { FeatureUsageSummary } from '@hapi/protocol'
import { PluginPage, PluginGroup, pluginPanel } from '@/components/PluginLayout'
import { useAppContext } from '@/lib/app-context'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { useTranslation } from '@/lib/use-translation'

function tokens(value: number) {
    if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + 'M'
    if (value >= 1_000) return (value / 1_000).toFixed(1) + 'K'
    return String(value)
}

function UsageRows({ summary, t }: { summary: FeatureUsageSummary; t: (key: string, vars?: Record<string, string | number>) => string }) {
    if (!summary.byCapability.length) return <p role="status" className="px-4 py-10 text-center text-sm text-[var(--app-hint)]">{t('capabilityUsage.empty')}</p>
    return <div className="divide-y divide-[var(--app-divider)]">
        {summary.byCapability.map(row => <div key={row.capabilityId} className="flex min-w-0 items-center gap-3 px-4 py-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-[var(--app-link)]/10 text-[var(--app-link)]"><BarChart3 size={18} aria-hidden /></span>
            <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{row.capabilityId}</p>
                <p className="mt-0.5 text-xs text-[var(--app-hint)]">{t('capabilityUsage.source', { source: row.source })} · {t('capabilityUsage.calls', { n: row.calls })}</p>
            </div>
            <div className="shrink-0 text-right text-xs leading-5">
                <p className="text-emerald-700 dark:text-emerald-300">{t('capabilityUsage.success', { n: row.successes })}</p>
                <p className="text-[var(--app-hint)]">{t('capabilityUsage.failures', { n: row.failures + row.rejected })}</p>
            </div>
        </div>)}
    </div>
}

export default function CapabilityUsagePage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const goBack = useAppGoBack('/plugins')
    const [days, setDays] = useState(30)
    const range = useMemo(() => {
        const to = Date.now()
        return { from: to - days * 86_400_000, to }
    }, [days])
    const usage = useQuery({
        queryKey: ['capability-usage', days],
        queryFn: ({ signal }) => api.getCapabilityUsage(range, signal),
        staleTime: 30_000
    })
    const summary = usage.data
    const successful = summary?.byCapability.reduce((n, row) => n + row.successes, 0) ?? 0
    const failures = summary?.byCapability.reduce((n, row) => n + row.failures + row.rejected, 0) ?? 0
    const totalTokens = summary?.byCapability.reduce((n, row) => n + row.inputTokens + row.outputTokens, 0) ?? 0
    return <PluginPage title={t('capabilityUsage.title')} onBack={goBack}>
        <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-[var(--app-hint)]">{t('capabilityUsage.subtitle')}</p>
            <button type="button" aria-label={t('capabilityUsage.refresh')} onClick={() => void usage.refetch()}
                className="grid size-10 shrink-0 place-items-center rounded-xl text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]">
                <RefreshCw size={18} className={usage.isFetching ? 'animate-spin' : undefined} aria-hidden />
            </button>
        </div>
        <div className="flex gap-2" role="group" aria-label={t('capabilityUsage.range')}>
            {[7, 30, 90].map(option => <button key={option} type="button" aria-pressed={days === option} onClick={() => setDays(option)}
                className="min-h-10 rounded-xl border border-[var(--app-border)] px-3 text-sm aria-pressed:border-[var(--app-link)] aria-pressed:bg-[var(--app-link)]/10">
                {t('capabilityUsage.days', { n: option })}
            </button>)}
        </div>
        {usage.isLoading && <p role="status" className="py-12 text-center text-sm text-[var(--app-hint)]">{t('capabilityUsage.loading')}</p>}
        {usage.isError && <p role="alert" className="py-12 text-center text-sm text-red-600 dark:text-red-300">{t('capabilityUsage.error')}</p>}
        {summary && <>
            <div className="grid grid-cols-3 gap-2">
                {[
                    [t('capabilityUsage.total'), summary.total],
                    [t('capabilityUsage.successTotal'), successful],
                    [t('capabilityUsage.tokens'), tokens(totalTokens)]
                ].map(([label, value]) => <div key={String(label)} className={pluginPanel + ' min-w-0 p-3'}>
                    <p className="truncate text-xs text-[var(--app-hint)]">{label}</p>
                    <p className="mt-1 text-xl font-semibold">{value}</p>
                </div>)}
            </div>
            <PluginGroup title={t('capabilityUsage.byCapability')}>
                <UsageRows summary={summary} t={t} />
            </PluginGroup>
            {failures > 0 && <p className="px-3 text-xs text-[var(--app-hint)]">{t('capabilityUsage.failureHint', { n: failures })}</p>}
        </>}
    </PluginPage>
}
