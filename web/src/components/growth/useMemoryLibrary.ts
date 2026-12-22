import { useEffect, useMemo, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { filterLibrary, librarySummary, libraryTerm, type GrowthItem, type GrowthView } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { growthOwnerKey } from './useGrowth'
import type { ScopeFilter } from './MemoryScope'

type Filters = { term: string; level: ScopeFilter; project: string; state: GrowthItem['state'] }

export function useMemoryLibrary(data: GrowthView | undefined, version: number, open: boolean, filters: Filters, paused = false) {
    const app = useAppContext()
    const summary = useMemo(() => data?.library ?? librarySummary(data?.items ?? []), [data])
    const projects = useMemo(() => new Map(summary.projects), [summary])
    const project = projects.has(filters.project) && filters.level !== 'global' ? filters.project : ''
    const term = data?.searchEnabled ? filters.term.trim() : ''
    const level = filters.level === 'all' ? undefined : filters.level
    const state = filters.state
    const filtered = !!(term || project || level)
    // Complete libraries never need a request. Larger ones filter before
    // pagination on the Hub, without replaying the report or preview pages.
    const remote = open && !!data?.more
    const normalized = libraryTerm(term)
    const [settled, settle] = useState('')
    useEffect(() => {
        if (!remote || !normalized) {
            settle('')
            return
        }
        if (paused) return
        const timer = setTimeout(() => settle(normalized), 250)
        return () => clearTimeout(timer)
    }, [remote, normalized, paused])
    const typing = remote && !!normalized && normalized !== settled
    const pages = useInfiniteQuery({
        // A refreshed overview (including after mutations) starts at page zero.
        queryKey: remote ? ['growth-library', growthOwnerKey(app), version, normalized, level, project, state] : ['growth-library', 'idle'],
        // Settings is a child page. Keep the current pages subscribed, without fetching while hidden.
        enabled: remote && !paused && !typing,
        staleTime: Infinity,
        initialPageParam: 0,
        queryFn: ({ signal, pageParam }) => app.api.memoryLibrary({
            term, level, project: project || undefined, state, offset: pageParam
        }, signal),
        getNextPageParam: (last, _pages, offset) => last.more && last.items.length ? offset + last.items.length : undefined,
        gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false
    })
    const results = useMemo(() => {
        if (!open || !data) return
        if (!remote) return filterLibrary(data.items, { term, level, project: project || undefined, state })
        if (!pages.data || typing) return
        const items = new Map<string, GrowthItem>()
        for (const page of pages.data.pages) for (const item of page.items) items.set(item.id, item)
        return { items: [...items.values()], counts: pages.data.pages.at(-1)!.counts }
    }, [open, data, remote, term, level, project, state, pages.data, typing])
    return {
        summary, projects, project, filtered, items: results?.items ?? [],
        counts: results?.counts ?? (filtered ? undefined : summary.counts),
        loading: remote && (typing || pages.isPending), failed: remote && pages.isError,
        more: remote && pages.hasNextPage, fetching: remote && pages.isFetching,
        loadMore: () => void pages.fetchNextPage(),
        retry: () => pages.isFetchNextPageError ? void pages.fetchNextPage() : void pages.refetch()
    }
}
