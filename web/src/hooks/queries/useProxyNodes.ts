import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ProxyNodesResult } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'

type Listing = Extract<ProxyNodesResult, { action: 'list' }>
type Failure = Extract<ProxyNodesResult, { action: 'error' }>['error']
type Progress = { names: string[]; done: number; total: number }

export function useProxyNodes(api: ApiClient, machineId: string) {
    const client = useQueryClient()
    const [group, setGroup] = useState<string>()
    const [error, setError] = useState<Failure>()
    const [progress, setProgress] = useState<Progress>()
    const [switching, setSwitching] = useState<string>()
    const operation = useRef<AbortController | null>(null)
    useEffect(() => () => operation.current?.abort(), [])
    const queryKey = ['proxy-nodes', machineId, group] as const
    const query = useQuery({
        queryKey,
        queryFn: ({ signal }) => api.proxyNodes(machineId, { action: 'list', group }, signal),
        gcTime: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: false,
        networkMode: 'always'
    })
    const list = query.data?.action === 'list' ? query.data : undefined
    const failure = query.isError ? 'unavailable' : query.data?.action === 'error' ? query.data.error : error
    const busy = query.isFetching || !!progress || !!switching

    async function test(names: string[]) {
        if (!list?.group || busy || operation.current) return
        const controller = new AbortController()
        operation.current = controller
        setError(undefined)
        try {
            for (let i = 0; i < names.length; i += 4) {
                const batch = names.slice(i, i + 4)
                setProgress({ names: batch, done: i, total: names.length })
                const result = await api.proxyNodes(machineId, { action: 'test', group: list.group, names: batch }, controller.signal)
                if (controller.signal.aborted) return
                if (result.action !== 'test') {
                    setError(result.action === 'error' ? result.error : 'unavailable')
                    return
                }
                const delays = new Map(result.samples.map(sample => [sample.name, sample.delayMs]))
                client.setQueryData<Listing>(queryKey, previous => previous && {
                    ...previous,
                    nodes: previous.nodes.map(node => delays.has(node.name) ? { ...node, delayMs: delays.get(node.name) } : node)
                })
            }
        } catch {
            if (!controller.signal.aborted) setError('unavailable')
        } finally {
            operation.current = null
            setProgress(undefined)
        }
    }

    async function select(name: string) {
        if (!list?.selectable || !list.group || busy || operation.current) return
        const controller = new AbortController()
        operation.current = controller
        setError(undefined)
        setSwitching(name)
        try {
            const result = await api.proxyNodes(machineId, { action: 'select', group: list.group, name }, controller.signal)
            if (controller.signal.aborted) return
            if (result.action === 'select') {
                client.setQueryData<Listing>(queryKey, { ...list, selected: result.selected })
            } else {
                setError(result.action === 'error' ? result.error : 'unconfirmed')
            }
        } catch {
            if (!controller.signal.aborted) setError('unconfirmed')
        } finally {
            operation.current = null
            setSwitching(undefined)
        }
    }

    function load(next?: string) {
        if (busy) return
        setError(undefined)
        if (next === group) void query.refetch()
        else setGroup(next)
    }

    return {
        list, busy, switching, progress, error: failure, loading: query.isFetching, load, test, select,
        refresh: () => load(failure === 'changed' ? undefined : group),
        stop: () => operation.current?.abort()
    }
}
