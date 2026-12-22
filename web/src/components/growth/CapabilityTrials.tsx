import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CapabilityTrial, CapabilityTrialDecision } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { Button } from '@/components/ui/button'
import { SectionPanel, hintClass } from '@/components/ui/SectionPanel'
import { growthOwnerKey } from './useGrowth'
import type { SessionsResponse } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

// Match only the owner's already loaded project names. Do not store paths in
// training data, enumerate repositories or fetch a session list for a label.
async function displayNames(rows: CapabilityTrial[], cached: SessionsResponse | undefined, signal: AbortSignal) {
    const names = new Map<string, string>()
    if (!rows.length || !cached || !globalThis.crypto?.subtle) return names
    const wanted = new Set(rows.map(row => row.projectKey))
    const seen = new Set<string>()
    for (const { metadata } of cached.sessions.slice(0, 64)) {
        if (signal.aborted || !wanted.size) break
        if (!metadata?.machineId || !metadata.path) continue
        const key = JSON.stringify([metadata.machineId, metadata.path])
        if (seen.has(key)) continue
        seen.add(key)
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))
        const id = Array.from(bytes.slice(0, 5), byte => byte.toString(16).padStart(2, '0')).join('')
        if (wanted.delete(id)) names.set(id, metadata.path + ' · ' + metadata.machineId.slice(0, 8))
    }
    return names
}

export function CapabilityTrials() {
    const app = useAppContext()
    const { t, locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const client = useQueryClient()
    const key = ['growth-trials', growthOwnerKey(app)]
    const query = useQuery({
        queryKey: key,
        queryFn: async ({ signal }) => {
            const rows = await app.api.capabilityTrials(signal)
            const names = await displayNames(rows, client.getQueryData<SessionsResponse>(queryKeys.sessions), signal)
            return rows.map(row => ({ ...row, projectName: names.get(row.projectKey) }))
        },
        retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false
    })
    const decision = useMutation({
        mutationFn: (input: CapabilityTrialDecision) => app.api.decideCapabilityTrial(input),
        retry: false,
        onSettled: () => client.invalidateQueries({ queryKey: key })
    })
    if (query.isError) return <Button variant="outline" onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
    if (!query.data?.length) return null
    const status = zh
        ? { active: '试用中', pending: '待审核', expired: '已过期', rejected: '已拒绝', rolled_back: '已回退' }
        : { active: 'In trial', pending: 'Pending', expired: 'Expired', rejected: 'Rejected', rolled_back: 'Rolled back' }
    const choose = (row: CapabilityTrial, action: CapabilityTrialDecision['decision']) => {
        if (decision.isPending) return
        decision.mutate({ id: row.id, version: row.version, decision: action })
    }
    const busy = decision.isPending || query.isFetching
    return <SectionPanel title={zh ? '工具排序试用' : 'Tool ranking trials'}>
        {decision.isError && <p role="alert" className={hintClass + ' px-4 pt-2'}>{t('growth.failed')}</p>}
        <div className="divide-y divide-[var(--app-divider)]">
            {query.data.map(row => {
                const until = new Date(row.expiresAt).toLocaleDateString(locale)
                return <article key={row.id} className="grid min-w-0 gap-1.5 px-4 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="[overflow-wrap:anywhere]">{row.target.provider}/{row.target.action} · r{row.target.revision}</strong>
                        <span>{row.status === 'pending' && !row.eligible ? (zh ? '留出验证未通过' : 'Holdout failed') : status[row.status]}</span>
                    </div>
                    <p className={hintClass + ' [overflow-wrap:anywhere]'}>{zh ? '项目' : 'Project'} {row.projectName ?? '#' + row.projectKey}
                        {' · '}{zh ? '训练' : 'Training'} {row.train} · {zh ? '留出验证' : 'Holdout'} {row.holdout}</p>
                    <p>{zh ? '与成功选择一致' : 'Agreed with successful picks'} {row.baseline.hits} → {row.trial.hits}
                        {' · '}{zh ? '首位失败' : 'Failed first picks'} {row.baseline.wrong} → {row.trial.wrong}</p>
                    {(row.status === 'pending' || row.status === 'active') && <div className="flex flex-wrap gap-2">
                        {row.eligible && <Button disabled={busy} onClick={() => choose(row, 'approve')}>
                            {zh ? '试用至 ' : 'Try until '}{until}</Button>}
                        {row.status === 'pending' ? <Button variant="outline" disabled={busy} onClick={() => choose(row, 'reject')}>
                            {zh ? '拒绝' : 'Reject'}</Button>
                            : <Button variant="outline" disabled={busy} onClick={() => choose(row, 'rollback')}>
                                {zh ? '回退到默认排序' : 'Restore default order'}</Button>}
                    </div>}
                </article>
            })}
        </div>
    </SectionPanel>
}
