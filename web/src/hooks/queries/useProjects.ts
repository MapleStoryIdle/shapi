import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ProjectCommand, ProjectCreate } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { getWorkbenchScope } from '@/lib/workbench'
import { queryKeys } from '@/lib/query-keys'

export function useProjects() {
    const { api, baseUrl, token } = useAppContext()
    const scope = getWorkbenchScope(baseUrl, token)
    const cache = useQueryClient()
    const key = ['projects', scope]
    const list = useQuery({ queryKey: key, queryFn: ({ signal }) => api.getProjects(signal) })
    const create = useMutation({
        mutationFn: (input: ProjectCreate) => api.createProject(input),
        onSuccess: async project => {
            if (project.boundPm) await cache.invalidateQueries({ queryKey: queryKeys.session(project.sourceSessionId) })
            await cache.invalidateQueries({ queryKey: key })
        }
    })
    return { scope, list, create }
}

export function useProjectBoard(scope: string, id: string, ticket?: string, progress = false, pm?: string) {
    const { api } = useAppContext()
    const cache = useQueryClient()
    const key = ['projects', scope, id]
    const board = useQuery({
        queryKey: [...key, ticket, progress], queryFn: ({ signal }) => api.getProject(id, ticket, signal, progress),
        // Retain the card rail, never a different project's data, while fetching a new selection.
        placeholderData: previous => previous?.project.id === id ? previous : undefined,
        refetchInterval: ({ state }) => state.data?.live?.state === 'running' || state.data?.tickets.some(t => t.state === 'running') ? 4000 :
            progress ? 15000 :
            state.data?.hookEnabled || state.data?.zen.length || state.data?.project.pipelines?.length ? 30000 : false,
        refetchIntervalInBackground: false
    })
    const command = useMutation({
        mutationFn: (input: ProjectCommand) => api.projectCommand(id, input, pm),
        retry: false, gcTime: 0,
        onSettled: async (_data, _error, input) => {
            if (input.op === 'update') {
                const affected = new Set([input.previousSource, input.sourceSessionId, board.data?.project.members.pm])
                for (const session of affected) if (session) void cache.invalidateQueries({ queryKey: queryKeys.session(session) })
            }
            await cache.invalidateQueries({ queryKey: input.op === 'update' ? ['projects', scope] : key })
        }
    })
    return { board, command }
}
