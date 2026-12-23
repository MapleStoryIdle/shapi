import { useMemo } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { PromptTemplate } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'

type PromptTemplatesResponse = { templates: PromptTemplate[] }
const apiIds = new WeakMap<ApiClient, number>()
let nextApiId = 0

export function promptTemplatesQueryKey(api: ApiClient | undefined) {
    let id = api && apiIds.get(api)
    if (api && id === undefined) {
        id = ++nextApiId
        apiIds.set(api, id)
    }
    // One snapshot per authenticated client; switching projects or typing never changes the fetch key.
    return ['prompt-templates', id ?? null] as const
}

export function matchesPromptProject(template: PromptTemplate, projectPath: string | undefined) {
    return Boolean(projectPath) && template.projectPath === projectPath
}

export function usePromptTemplates(api: ApiClient | undefined, projectPath: string | undefined, enabled: boolean, search: string): {
    templates: PromptTemplate[]
    isLoading: boolean
    isError: boolean
} {
    const query = useQuery({
        queryKey: promptTemplatesQueryKey(api),
        queryFn: () => {
            if (!api) throw new Error('API unavailable')
            return api.getPromptTemplates()
        },
        enabled: Boolean(api && enabled),
        staleTime: 0,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
    })
    const templates = useMemo(() => {
        const term = search.trim().toLowerCase()
        return (query.data?.templates ?? []).filter(template =>
            (template.projectPath === null || matchesPromptProject(template, projectPath))
            && (!term || template.title.toLowerCase().includes(term) || template.content.toLowerCase().includes(term))
        ).sort((a, b) =>
            Number(b.pinned) - Number(a.pinned)
            || (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1)
            || b.updatedAt - a.updatedAt
        )
    }, [query.data, projectPath, search])

    return { templates, isLoading: query.isLoading, isError: query.isError }
}

export function syncPromptTemplate(client: QueryClient, api: ApiClient, change: PromptTemplate | { removedId: string }) {
    const queryKey = promptTemplatesQueryKey(api)
    client.setQueryData<PromptTemplatesResponse>(queryKey, current => {
        if (!current) return undefined
        if ('removedId' in change) return { templates: current.templates.filter(template => template.id !== change.removedId) }
        return { templates: [...current.templates.filter(template => template.id !== change.id), change] }
    })
    void client.invalidateQueries({ queryKey, exact: true })
}

const placeholder = /\{\{([^{}\r\n]+)\}\}/g

export function getPromptVariables(content: string): string[] {
    return [...new Set([...content.matchAll(placeholder)].map(match => match[1].trim()).filter(Boolean))]
}

export function fillPromptVariables(content: string, values: ReadonlyMap<string, string>): string {
    return content.replace(placeholder, (match: string, name: string) => values.get(name.trim()) ?? match)
}
