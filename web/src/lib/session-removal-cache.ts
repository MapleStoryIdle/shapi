import type { QueryClient } from '@tanstack/react-query'
import type { SessionsResponse } from '@/types/api'
import { clearMessageWindow } from '@/lib/message-window-store'
import { queryKeys } from '@/lib/query-keys'

export function removeSessionsFromCache(queryClient: QueryClient, sessionIds: readonly string[]): void {
    if (!sessionIds.length) return
    const removed = new Set(sessionIds)
    queryClient.setQueryData<SessionsResponse | undefined>(queryKeys.sessions, (previous) => {
        if (!previous) return previous
        const sessions = previous.sessions.filter(session => !removed.has(session.id))
        return sessions.length === previous.sessions.length ? previous : { ...previous, sessions }
    })
    // removeQueries scans the cache. Match both kinds in a single pass for this batch.
    queryClient.removeQueries({
        predicate: ({ queryKey: [kind, id] }) =>
            (kind === 'session' || kind === 'messages') && typeof id === 'string' && removed.has(id)
    })
    for (const id of removed) clearMessageWindow(id)
}
