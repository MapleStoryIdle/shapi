import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { pipelineIsFinal, type PipelinePush } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'

export const pipelineQueryKey = (sessionId: string) => ['session-pipelines', sessionId] as const

const DISCOVERY_MS = 60_000
const RUNNING_MS = 10_000
const WAITING_MS = 30_000

function subscribeVisibility(callback: () => void): () => void {
    document.addEventListener('visibilitychange', callback)
    return () => document.removeEventListener('visibilitychange', callback)
}

export function usePipelinePageVisible(): boolean {
    return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible', () => false)
}

export function pipelineRefreshDelay(push: PipelinePush, now: number): number | null {
    // Only the Hub looks for the first matching run. A visible card can
    // still discover a second provider while refreshing a confirmed run.
    if (!push.runs.length) return null
    if (push.discovering && !push.runs.some(r => r.provider === 'github' || r.provider === 'cnb')) {
        if (push.checkedAt === null) return 0
        // A single late check after returning to the session, then the server closes discovery.
        if (now >= push.pushedAt + DISCOVERY_MS) return 0
        const sincePush = push.checkedAt - push.pushedAt
        const gap = sincePush < 10_000 ? 3000 : sincePush < 30_000 ? 7000 : RUNNING_MS
        return Math.max(0, Math.min(push.checkedAt + gap, push.pushedAt + DISCOVERY_MS) - now)
    }
    const active = push.runs.filter(run => !pipelineIsFinal(run.status) && !push.blockedProviders.includes(run.provider))
    if (!active.length) return null
    return active.every(run => run.status === 'waiting') ? WAITING_MS : RUNNING_MS
}

export function useSessionPipelines<T = PipelinePush[]>(
    api: ApiClient,
    sessionId: string,
    select?: (pushes: PipelinePush[]) => T
) {
    return useQuery({
        queryKey: pipelineQueryKey(sessionId),
        queryFn: async ({ signal }) => (await api.getSessionPipelines(sessionId, signal)).pushes,
        staleTime: 5_000,
        // The Hub can confirm a push while this tab is asleep and misses SSE.
        refetchOnWindowFocus: true,
        retry: false,
        select
    })
}

// A chat card and its workbench row can both be visible. Share one request loop
// until the last visible observer leaves.
type Poller = { users: number; stop: () => void }
const pollers = new WeakMap<ApiClient, Map<string, Poller>>()

export function usePipelinePolling(api: ApiClient, sessionId: string, push: PipelinePush, enabled: boolean) {
    const queryClient = useQueryClient()
    const id = push.id
    const canPoll = pipelineRefreshDelay(push, Date.now()) !== null

    useEffect(() => {
        if (!enabled || !canPoll) return
        const key = JSON.stringify([sessionId, id])
        const active = pollers.get(api) ?? new Map<string, Poller>()
        pollers.set(api, active)
        const release = () => {
            const poller = active.get(key)
            if (poller && --poller.users === 0) {
                active.delete(key)
                poller.stop()
            }
        }
        const existing = active.get(key)
        if (existing) {
            existing.users++
            return release
        }
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const schedule = (delay: number) => { timer = setTimeout(() => { void refresh() }, delay) }
        async function refresh() {
            if (controller.signal.aborted || document.visibilityState !== 'visible') return
            try {
                const { push: next } = await api.refreshSessionPipeline(sessionId, id, controller.signal)
                if (controller.signal.aborted) return
                queryClient.setQueryData<PipelinePush[]>(pipelineQueryKey(sessionId), previous => previous?.flatMap(item =>
                    item.id !== id ? [item] : next.discovering || next.runs.length ? [next] : []
                ))
                const delay = pipelineRefreshDelay(next, Date.now())
                if (delay !== null) schedule(Math.max(1000, delay))
            } catch (error) {
                if (controller.signal.aborted || (error instanceof ApiError && [401, 403, 404].includes(error.status))) return
                // Hub failures are not pipeline failures and must not overwrite the cached status.
                schedule(WAITING_MS)
            }
        }
        schedule(0)
        active.set(key, { users: 1, stop: () => { controller.abort(); clearTimeout(timer) } })
        return release
    }, [api, canPoll, enabled, id, queryClient, sessionId])
}
