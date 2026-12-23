import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { CreateWorkTasks, WorkEvidenceReviewInput, WorkPlanInput, WorkTask } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'

export type WorkTaskAction = { id: string } & (
    { operation: 'approve' | 'retry' | 'cancel' } |
    { operation: 'review'; review: WorkEvidenceReviewInput }
)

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
        mutationFn: (input: WorkTaskAction) => {
            const { id } = input
            switch (input.operation) {
                case 'approve': return api.approveWorkTask(id)
                case 'retry': return api.retryWorkTask(id)
                case 'cancel': return api.cancelWorkTask(id)
                case 'review': return api.reviewWorkTaskEvidence(id, input.review)
            }
        },
        retry: false,
        onSettled: refresh
    })
    return { plan, create, action }
}
