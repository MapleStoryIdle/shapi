import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CreateWorkTasks, WorkPlanInput, WorkTask } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

export function useWorkbenchTasks(api: ApiClient, scope: string) {
    const client = useQueryClient()
    const key = queryKeys.workTasks(scope)
    const refresh = () => client.invalidateQueries({ queryKey: key })
    const plan = useMutation({ mutationFn: (input: WorkPlanInput) => api.planWorkTasks(input), retry: false })
    const create = useMutation({
        mutationFn: (input: CreateWorkTasks) => api.createWorkTasks(input),
        retry: false,
        onSuccess: async ({ tasks }) => {
            await client.cancelQueries({ queryKey: key })
            client.setQueryData<{ tasks: WorkTask[] }>(key, (previous) => ({
                tasks: [...new Map([...(previous?.tasks ?? []), ...tasks].map((task) => [task.id, task])).values()]
            }))
            void refresh()
        },
        onError: () => { void refresh() }
    })
    const action = useMutation({
        mutationFn: ({ id, operation }: { id: string; operation: 'approve' | 'retry' | 'cancel' }) => {
            switch (operation) {
                case 'approve': return api.approveWorkTask(id)
                case 'retry': return api.retryWorkTask(id)
                case 'cancel': return api.cancelWorkTask(id)
            }
        },
        retry: false,
        onSettled: refresh
    })
    return { plan, create, action }
}
