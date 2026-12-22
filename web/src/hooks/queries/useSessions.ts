import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { SessionsResponse, SessionSummary } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

// SSE writes into the same cache while a REST snapshot is in flight. Replay
// only those changes: a heartbeat updating activeAt must not mask a missed
// thinking -> idle transition that the snapshot is about to repair.
function reconcileSessions(
    snapshot: SessionsResponse,
    before: SessionsResponse | undefined,
    current: SessionsResponse | undefined
): SessionsResponse {
    if (!before || !current || before === current) return snapshot
    const original = new Map(before.sessions.map(session => [session.id, session]))
    const result = new Map(snapshot.sessions.map(session => [session.id, session]))
    for (const session of current.sessions) {
        const previous = original.get(session.id)
        original.delete(session.id)
        if (previous === session) continue
        const fetched = result.get(session.id)
        if (!previous || !fetched) {
            result.set(session.id, session)
            continue
        }
        const merged = { ...fetched }
        for (const key of Object.keys(session) as (keyof SessionSummary)[]) {
            if (session[key] !== previous[key]) Object.assign(merged, { [key]: session[key] })
        }
        result.set(session.id, merged)
    }
    for (const removedId of original.keys()) result.delete(removedId)
    return { ...snapshot, sessions: Array.from(result.values()) }
}

export function useSessions(
    api: ApiClient | null,
    options: { live?: boolean } = {}
): {
    sessions: SessionSummary[]
    isLoading: boolean
    isFetching: boolean
    error: string | null
    refetch: () => Promise<unknown>
} {
    const queryClient = useQueryClient()
    const live = options.live !== false
    const hasCachedSessions = queryClient.getQueryData(queryKeys.sessions) !== undefined
    const query = useQuery({
        queryKey: queryKeys.sessions,
        queryFn: async () => {
            if (!api) {
                throw new Error('API unavailable')
            }
            const before = queryClient.getQueryData<SessionsResponse>(queryKeys.sessions)
            const snapshot = await api.getSessions()
            return reconcileSessions(snapshot, before, queryClient.getQueryData<SessionsResponse>(queryKeys.sessions))
        },
        // A hidden mobile sidebar and SessionChat's side-session picker keep a
        // cache observer only. If the cache is empty they may cold-load once;
        // afterwards SSE cache patches remain visible without invalidation-
        // driven REST reads. The visible index/desktop sidebar stays live.
        enabled: Boolean(api && (live || !hasCachedSessions)),
    })

    return {
        sessions: query.data?.sessions ?? [],
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        error: query.error instanceof Error ? query.error.message : query.error ? 'Failed to load sessions' : null,
        refetch: query.refetch,
    }
}
