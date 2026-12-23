import { useQuery } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import { getWorkbenchScope } from '@/lib/workbench'

export function useEventRules() {
    const { api, baseUrl, token } = useAppContext()
    const key = ['event-rules', getWorkbenchScope(baseUrl, token)]
    const list = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => api.eventRules(signal),
        refetchOnWindowFocus: true
    })
    return { key, list }
}

export function useRuleOptions(sessionId?: string) {
    const { api, baseUrl, token } = useAppContext()
    return useQuery({
        queryKey: ['rule-options', getWorkbenchScope(baseUrl, token), sessionId],
        queryFn: ({ signal }) => api.ruleOptions(signal, sessionId),
        gcTime: 0
    })
}

export function useRuleHistory(id: string, before?: number) {
    const { api, baseUrl, token } = useAppContext()
    return useQuery({
        queryKey: ['rule-history', getWorkbenchScope(baseUrl, token), id, before],
        queryFn: ({ signal }) => api.ruleHistory(id, before, signal),
        gcTime: 0
    })
}
