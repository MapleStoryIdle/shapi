import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense } from 'react'
import { RefreshCw } from 'lucide-react'
import { SessionToolPage } from '@/components/SessionToolPage'
import { growthOwnerKey, useGrowth } from '@/components/growth/useGrowth'
import { RetrievalSettings } from '@/components/growth/RetrievalSettings'
import { MemorySwitches } from '@/components/growth/MemorySwitches'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

const MemoryDashboard = lazy(() => import('@/components/growth/MemoryDashboard').then(module => ({ default: module.MemoryDashboard })))

export default function MemoryRuntimePage() {
    const app = useAppContext()
    const { t, locale } = useTranslation()
    const owner = growthOwnerKey(app)
    const { action } = useGrowth(false, false)
    const { data, isFetching, isError, refetch } = useQuery({
        queryKey: ['memory-runtime', owner],
        queryFn: ({ signal }) => app.api.getMemoryRuntime(signal),
        retry: false, staleTime: 30_000, gcTime: 5 * 60_000,
        refetchOnWindowFocus: false, refetchInterval: 60_000, refetchIntervalInBackground: false
    })
    return <SessionToolPage title={t('growth.runtime')}>
        <div className="flex min-w-0 items-center justify-between gap-2 text-sm">
            <span className="text-[var(--app-hint)]">
                {locale === 'zh-CN' ? '近 7 天 · 当前工作区' : 'Last 7 days · This workspace'}
                {data && !isError && ' · ' + new Date(data.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
            </span>
            <button type="button" className="flex min-h-11 shrink-0 items-center gap-1.5 font-medium text-[var(--app-link)]"
                disabled={isFetching} onClick={() => void refetch()}>
                <RefreshCw aria-hidden size={15} className={isFetching ? 'animate-spin' : ''} />{t('growth.refresh')}
            </button>
        </div>
        {!isError && data && <MemorySwitches data={data} owner busy={action.isPending} save={input => action.mutate(input)} />}
        {!isError && data?.retrieval && <RetrievalSettings key={owner} settings={data.retrieval} searchable={data.searchEnabled}
            busy={action.isPending} save={input => action.mutate(input)} />}
        {(action.isError || action.data?.ok === false) && <p role="alert">{t('growth.failed')}</p>}
        {isError ? <p role="alert">{t('growth.failed')}</p> : data ? <Suspense fallback={<p role="status">{t('growth.loading')}</p>}><MemoryDashboard key={owner} data={data} /></Suspense>
            : <p role="status">{t('growth.loading')}</p>}
    </SessionToolPage>
}
