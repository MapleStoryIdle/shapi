import { useRef } from 'react'
import type { ZenBrowse, ZenDashboard, ZenCommand } from '@hapi/protocol/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import type { ApiClient } from '@/api/client'

const queryKey = ['plugins', 'zentao'] as const

export function useZenTaoStatus(api: ApiClient | null, active = true) {
    return useQuery({
        queryKey: [...queryKey, 'status'],
        enabled: !!api && active,
        queryFn: ({ signal }) => api!.getZenTaoStatus(signal),
        staleTime: 0, retry: false
    })
}

export function useZenTao() {
    const { api } = useAppContext()
    const client = useQueryClient()
    const query = useQuery({ queryKey, queryFn: () => api.zenDashboard(), refetchInterval: 8000, retry: false })
    const command = useMutation({
        mutationFn: (input: ZenCommand) => api.zenCommand(input), retry: false, gcTime: 0,
        onSettled: (_, __, input) => {
            if (input.op !== 'bug') void client.invalidateQueries({ queryKey })
            if (['write', 'enable', 'connect'].includes(input.op)) {
                void client.invalidateQueries({ queryKey: ['plugins', 'zen-browse'] })
            }
        }
    })
    return { query, command, api }
}

export function useZenBrowse(data: ZenDashboard, request: ZenBrowse, enabled: boolean) {
    const { api } = useAppContext()
    const client = useQueryClient()
    const prefix = ['plugins', 'zen-browse', data.machineId, data.profile?.id]
    const fresh = useRef(false)
    const query = useQuery({
        queryKey: [...prefix, request],
        enabled: enabled && data.enabled && !!data.profile,
        retry: false, staleTime: 60_000, gcTime: 180_000, refetchOnWindowFocus: false,
        queryFn: async () => {
            const refresh = fresh.current
            fresh.current = false
            const result = await api.zenCommand({ ...request, refresh })
            if (result.kind !== 'browse') throw Error(result.kind === 'error' ? result.code : 'invalid')
            return result
        }
    })
    function refresh() {
        fresh.current = true
        client.removeQueries({ queryKey: prefix, type: 'inactive' })
        void query.refetch()
    }
    return { query, refresh }
}

export function useZenCatalog(data: ZenDashboard, product: number | undefined, enabled: boolean) {
    const { api } = useAppContext()
    return useQuery({
        queryKey: ['plugins', 'zen-catalog', data.machineId, data.profile?.id, product],
        enabled: enabled && !!data.profile && data.enabled, staleTime: 180_000, retry: false,
        queryFn: async () => {
            const result = await api.zenCommand({ op: 'catalog', product })
            if (result.kind !== 'catalog') throw Error('Catalog unavailable')
            return result
        }
    })
}
