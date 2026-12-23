import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { hintClass, panelClass } from '@/components/ui/SectionPanel'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { growthOwnerKey } from './useGrowth'

export function CapabilityObservations({ expanded = false }: { expanded?: boolean }) {
    const app = useAppContext()
    const { t } = useTranslation()
    const [open, setOpen] = useState(expanded)
    const query = useQuery({
        queryKey: ['growth-observations', growthOwnerKey(app)],
        queryFn: ({ signal }) => app.api.capabilityObservations(signal),
        enabled: open, retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false
    })
    const data = query.data
    return <details open={open} className={panelClass} onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer px-4 py-4 text-sm font-semibold sm:text-base">{t('growth.discovery.title')}</summary>
        {open && <div className="grid gap-2 px-4 pb-4 text-sm">
            {query.isError ? <Button variant="outline" onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
                : !data ? t('growth.loading') : <>
                    <p>{t('growth.discovery.searches', { searches: data.searches, empty: data.empty, reference: data.reference })}</p>
                    <p>{t('growth.discovery.calls', { listed: data.listed, alternatives: data.alternatives,
                        ambiguous: data.ambiguous, missing: data.searches - data.listed - data.alternatives - data.ambiguous })}</p>
                    {data.alternatives > 0 && <div className={hintClass}>
                        <p>{t('growth.discovery.kinds', data.kinds)}</p>
                        <p>{t('growth.discovery.outcomes', { success: data.success, failed: data.failed,
                            executed: data.executed, unknown: data.unknown })}</p>
                    </div>}
                </>}
        </div>}
    </details>
}
