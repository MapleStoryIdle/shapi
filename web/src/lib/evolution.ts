import { useCallback, useContext, useSyncExternalStore } from 'react'
import { learningDay, learningMidnight, liveRule } from '@hapi/protocol/schemas'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import type { BrowserLearning, LearningPolicy, PromptTemplate } from '@hapi/protocol/schemas'
import { useOptionalAppContext } from './app-context'
import { getShareCacheNamespace } from './shareCacheScope'

const disabled: LearningPolicy = { enabled: false, rules: [] }
const standalone = new QueryClient()
export type Vote = BrowserLearning extends infer T ? T extends BrowserLearning ? Omit<T, 'id' | 'at'> : never : never

// One shared wake-up for mounted consumers with cached rules, no refetch.
const subscribers = new Set<() => void>()
const day = () => learningDay(Date.now())
const idle = () => () => {}
let timer: ReturnType<typeof setTimeout> | undefined
function schedule() {
    if (timer) clearTimeout(timer)
    if (!subscribers.size || document.hidden) return
    const midnight = learningMidnight(day() + 1)
    timer = setTimeout(refresh, Math.max(1, midnight - Date.now()))
}
function refresh() {
    schedule()
    if (!document.hidden) subscribers.forEach(notify => notify())
}
function subscribe(notify: () => void) {
    subscribers.add(notify)
    if (subscribers.size === 1) {
        document.addEventListener('visibilitychange', refresh)
        schedule()
    }
    return () => {
        subscribers.delete(notify)
        if (!subscribers.size) {
            document.removeEventListener('visibilitychange', refresh)
            schedule()
        }
    }
}

// One viewer-scoped read for all consumers. No polling per chat or template.
export function useEvolution() {
    const app = useOptionalAppContext()
    const api = app?.api
    const client = useContext(QueryClientContext)
    const { data } = useQuery({
        queryKey: ['evolution', app?.baseUrl, app?.token && getShareCacheNamespace(app.token), app?.user?.workspaceId, app?.user?.id],
        queryFn: ({ signal }) => api!.learningPolicy(signal),
        enabled: !!api?.learningPolicy && !!app?.user, retry: false, staleTime: 60_000, gcTime: 120_000
    }, client ?? standalone)
    const current = data ?? disabled
    const now = Date.now()
    const rules = current.enabled ? current.rules.filter(r => liveRule(r.last, now)) : []
    useSyncExternalStore(rules.length ? subscribe : idle, day, day)
    const vote = useCallback((signal: Vote) => {
        if (!current.enabled || !api?.learningVote || !globalThis.crypto?.randomUUID) return
        void api.learningVote({ ...signal, id: crypto.randomUUID(), at: Date.now() }).catch(() => {})
    }, [current.enabled, api])
    return { ...current, rules, ready: !!data, vote }
}

export const templateChoice = (item: PromptTemplate) => item.id + ':' + item.updatedAt

export function preferTemplate(rows: PromptTemplate[], choice?: string) {
    if (!choice) return rows
    const match = rows.findIndex(item => !item.pinned && templateChoice(item) === choice)
    const first = rows.findIndex(item => !item.pinned)
    if (match <= first) return rows
    const result = rows.slice()
    result.unshift(...result.splice(match, 1))
    if (first > 0) result.splice(first, 0, result.shift()!)
    return result
}
