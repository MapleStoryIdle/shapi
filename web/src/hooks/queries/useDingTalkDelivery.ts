import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

export function useDingTalkDelivery(api: ApiClient, sessionId: string) {
    const client = useQueryClient()
    const queryKey = queryKeys.dingTalkDelivery(sessionId)
    const { data } = useQuery({
        queryKey,
        queryFn: () => api.getDingTalkBinding(sessionId),
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        retry: false
    })
    const resend = useMutation({
        mutationFn: (ticket: string) => api.retryDingTalkDelivery(sessionId, ticket),
        retry: false,
        networkMode: 'always',
        onSuccess: status => { client.setQueryData(queryKey, status) },
        onError: () => client.invalidateQueries({ queryKey })
    })
    return { status: data, resend }
}
