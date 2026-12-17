import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { JevContextFilterSettings } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'

export function useJevSettings() {
    const { api } = useAppContext()
    const client = useQueryClient()
    const queryKey = ['jev-context-filter'] as const
    const query = useQuery({ queryKey, queryFn: () => api.getJevContextFilterSettings(), retry: false })
    const save = useMutation({
        mutationFn: (settings: JevContextFilterSettings) => api.setJevContextFilterSettings(settings),
        onSuccess: settings => client.setQueryData(queryKey, settings)
    })
    const value = save.isPending ? save.variables : query.data
    return {
        value,
        failed: query.isError || save.isError,
        retry: query.refetch,
        disabled: !value || save.isPending,
        update: (patch: Partial<JevContextFilterSettings>) => {
            if (value && !save.isPending) save.mutate({ ...value, ...patch })
        }
    }
}
