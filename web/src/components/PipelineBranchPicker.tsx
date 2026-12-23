import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, History, Search, X } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'

export function PipelineBranchPicker({ api, sessionId, target, branch, recent, select, cancel }: {
    api: ApiClient
    sessionId: string
    target: string
    branch: string
    recent: string[]
    select: (branch: string) => void
    cancel: () => void
}) {
    const { t } = useTranslation()
    const [text, setText] = useState('')
    const [search, setSearch] = useState('')
    const list = (filter: string) => ({
        queryKey: ['pipeline-branches', sessionId, target, filter],
        queryFn: ({ signal }: { signal: AbortSignal }) => api.getPipelineBranches(sessionId, target, filter, signal),
        staleTime: 15_000, retry: false, refetchOnWindowFocus: false
    })
    const initial = useQuery(list(''))
    const remoteSearch = initial.data?.hasMore && text.trim() !== ''
    useEffect(() => {
        if (!remoteSearch) return
        const timer = setTimeout(() => setSearch(text.trim()), 300)
        return () => clearTimeout(timer)
    }, [text, remoteSearch])
    const filtered = useQuery({ ...list(search), enabled: Boolean(remoteSearch && search) })
    const branches = remoteSearch ? filtered : initial
    const remote = branches.data?.branches ?? []
    // A paginated first page may not contain a recent ref. Show it as history,
    // but the overview must still fetch a fresh remote SHA before triggering.
    const pinned = recent.filter(name => remote.includes(name) || (!text.trim() && branches.data?.hasMore))
    const names = [...new Set([...pinned, ...remote])].filter(name => name.toLowerCase().includes(text.trim().toLowerCase()))
    const label = t('pipelines.searchBranch')
    return <div>
        <div className="flex items-center gap-2">
            <Search className="size-4 shrink-0 text-[var(--app-hint)]" />
            <input type="search" className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none" autoFocus
                maxLength={512} aria-label={label} placeholder={label} value={text} onChange={event => setText(event.target.value)} />
            <button type="button" aria-label={t('button.cancel')} onClick={cancel} className="grid size-11 place-items-center">
                <X className="size-4" />
            </button>
        </div>
        <div className="max-h-[38dvh] overflow-y-auto overscroll-contain text-sm">
            {branches.isPending || (remoteSearch && search !== text.trim()) ? <p role="status" className="py-3">{t('loading')}</p>
                : branches.isError ? <button className="min-h-11 text-left" type="button" onClick={() => void branches.refetch()}>
                    {t('pipelines.branchesFailed')} <span className="text-[var(--app-link)]">{t('pipelines.refresh')}</span>
                </button> : <>
                    {names.map(name => <button type="button" key={name} aria-pressed={name === branch}
                        className="flex min-h-11 w-full items-center gap-2 border-t border-[var(--app-divider)] py-2 text-left font-mono text-xs hover:text-[var(--app-link)]"
                        onClick={() => select(name)}>
                        <span className="min-w-0 flex-1 break-all">{name}</span>
                        {name !== branch && pinned.includes(name) && <History aria-hidden className="size-3.5 shrink-0 text-[var(--app-hint)]" />}
                        {name === branch && <Check className="size-4 shrink-0 text-[var(--app-link)]" />}
                    </button>)}
                    {!names.length || branches.data.hasMore ? <p role="status" className="py-2 text-xs text-[var(--app-hint)]">
                        {t(branches.data.hasMore ? 'pipelines.moreBranches' : 'pipelines.noBranch')}
                    </p> : null}
                </>}
        </div>
    </div>
}
