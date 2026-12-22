import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { historyEntry } from '@/components/session-details/history-search'
import { isOptimisticMessage, isQueuedForInvocation } from '@/lib/messages'
import { subscribeNativeCodexSessionUpdated } from '@/lib/native-codex-realtime-events'
import { queryKeys } from '@/lib/query-keys'
import type { DecryptedMessage, Session } from '@/types/api'

const EMPTY_TAIL: DecryptedMessage[] = []
const FALLBACK_REFRESH_MS = 15_000
const EVENT_REFRESH_DELAY_MS = 350

export function useCodexContinuation(
    api: ApiClient | null,
    session: Session | null,
    messages: DecryptedMessage[],
    pending: DecryptedMessage[],
    atLatestPage: boolean
) {
    const metadata = session?.metadata
    const eligible = session && !session.active
        && metadata?.flavor === 'codex'
        && metadata.controlOwner !== 'external'
        && metadata.lifecycleState !== 'archived'
    const threadId = eligible ? metadata.codexSessionId?.trim() : undefined
    const machineId = eligible ? metadata.machineId?.trim() : undefined
    const enabled = Boolean(api && threadId && machineId)
    const query = useQuery({
        queryKey: queryKeys.codexSessionContext(machineId ?? '', threadId ?? ''),
        queryFn: ({ signal }) => {
            if (!api || !machineId || !threadId) throw new Error('Codex transcript unavailable')
            return api.getCodexSessionContext(threadId, machineId, { limit: 100, signal })
        },
        enabled,
        retry: false,
        refetchInterval: query => enabled
            ? FALLBACK_REFRESH_MS * (query.state.status === 'error' ? 2 : 1)
            : false,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
        staleTime: 0
    })
    const refetch = query.refetch
    const refresh = useCallback(() => {
        if (enabled) void refetch({ cancelRefetch: false })
    }, [enabled, refetch])
    useEffect(() => {
        if (!enabled) return
        let timer: ReturnType<typeof setTimeout> | undefined
        const unsubscribe = subscribeNativeCodexSessionUpdated(event => {
            if (event.machineId !== machineId || event.codexSessionId !== threadId || timer !== undefined) return
            timer = setTimeout(() => {
                timer = undefined
                refresh()
            }, EVENT_REFRESH_DELAY_MS)
        })
        return () => {
            unsubscribe()
            clearTimeout(timer)
        }
    }, [enabled, machineId, threadId, refresh])

    // Store order and pagination still belong to Hub history. A stopped SHAPI
    // session can have a newer desktop tail on its Runner; show it read-only.
    // Use delivered rows, not session updatedAt (which also changes on rename),
    // and never treat a file modification timestamp as a new chat message.
    const snapshot = query.data
    const tail = useMemo(() => {
        if (!atLatestPage || !machineId || !threadId || snapshot?.session.id !== threadId) return EMPTY_TAIL
        if (snapshot.messages.length === 0) return EMPTY_TAIL
        let lastDeliveredAt = -Infinity
        for (const window of [messages, pending]) {
            for (const message of window) {
                if (isOptimisticMessage(message) || isQueuedForInvocation(message) || message.status === 'failed') continue
                lastDeliveredAt = Math.max(lastDeliveredAt, message.invokedAt ?? message.createdAt)
            }
        }
        const newer = snapshot.messages.flatMap((entry): DecryptedMessage[] => {
            const createdAt = entry.content.createdAt
            if (createdAt === undefined || createdAt <= lastDeliveredAt) return []
            const row = { id: entry.id, createdAt, seq: null, localId: null, content: entry.content }
            return historyEntry(row, 'native') ? [row] : []
        })
        return newer.length ? newer : EMPTY_TAIL
    }, [atLatestPage, machineId, threadId, snapshot, messages, pending])

    // The thread defers rendering and uses a monotonic revision to restore its
    // scroll position. Native updates must advance it without sharing Hub cursors.
    const [tracked, setTracked] = useState({ tail, version: 0 })
    if (tracked.tail !== tail) setTracked({ tail, version: tracked.version + 1 })

    return {
        messages: useMemo(() => tail.length ? [...messages, ...tail] : messages, [messages, tail]),
        version: tracked.version,
        refresh
    }
}
