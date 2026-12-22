import { createContext } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { BriefAction } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { getWorkbenchScope } from '@/lib/workbench'

export const BriefUnread = createContext(false)

export function useBrief(day?: string, status = false) {
    const { api, baseUrl, token, user } = useAppContext()
    const client = useQueryClient()
    const key = ['daily-brief', getWorkbenchScope(baseUrl, token), user?.workspaceId, user?.id]
    const query = useQuery({
        queryKey: [...key, status ? 'status' : day || 'yesterday'],
        queryFn: ({ signal }) => api.getBrief(day, status, signal),
        enabled: typeof api.getBrief === 'function',
        staleTime: 10000, retry: 1, gcTime: 60000,
        refetchOnWindowFocus: 'always',
        refetchInterval: q => q.state.data?.busy ? 2500 : status ? 60000 : false
    })
    const action = useMutation({
        mutationFn: (value: BriefAction) => api.briefAction(value),
        onSuccess: (data, value) => {
            if (value.action === 'probe') return
            client.setQueryData([...key, 'yesterday'], data)
            void client.invalidateQueries({ queryKey: key })
        }
    })
    return { query, action }
}
