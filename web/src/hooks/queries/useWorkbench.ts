import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { ApiClient } from '@/api/client'
import { readCodexImportedSessions, subscribeCodexImportedSessions } from '@/lib/codexImportedSessions'
import { queryKeys } from '@/lib/query-keys'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { isWorkbenchSource } from '@/lib/workbench'
import { useMachines } from './useMachines'
import { useSessions } from './useSessions'

export function useWorkbenchSources(api: ApiClient, visible = true) {
    const { sessions, isLoading: sessionsLoading, error: sessionsError } = useSessions(api, { live: visible })
    const { machines, isLoading: machinesLoading, error: machinesError } = useMachines(api, visible)
    const [imported, setImported] = useState(readCodexImportedSessions)
    useEffect(() => subscribeCodexImportedSessions(() => setImported(readCodexImportedSessions())), [])

    const titles = useMemo(() => new Map(sessions.map((session) => [session.id, getSessionDisplayTitle(session)])), [sessions])
    const sessionPaths = useMemo(() => new Map(sessions.map(session => [session.id, session.metadata?.path ?? ''])), [sessions])
    const draftOptions = useMemo(() => {
        const byMachine = new Map(machines.map((machine) => [machine.id, machine]))
        return sessions.flatMap((session) => {
            const id = session.metadata?.machineId ?? ''
            const machine = byMachine.get(id)
            if (!machine?.active || !isWorkbenchSource(session, imported)) return []
            return [{ ...session, machineLabel: machine.metadata?.displayName || machine.metadata?.host || id.slice(0, 8) }]
        }).sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt)
    }, [sessions, machines, imported])

    return {
        titles, sessionPaths, draftOptions,
        taskOptions: draftOptions.filter(session => session.active && session.metadata?.lifecycleState !== 'archived'),
        sessionsLoading: sessionsLoading || machinesLoading,
        sessionsError: sessionsError ?? machinesError
    }
}

export function useWorkDay(api: ApiClient, scope: string, from: number, to: number, enabled: boolean) {
    return useQuery({
        queryKey: queryKeys.workDay(scope, from, to),
        queryFn: ({ signal }) => api.getWorkDay(from, to, signal),
        refetchInterval: from <= Date.now() && Date.now() < to ? 60_000 : false,
        enabled
    })
}

export function useWorkConflicts(api: ApiClient, scope: string, enabled: boolean) {
    return useQuery({
        queryKey: queryKeys.workConflicts(scope),
        queryFn: ({ signal }) => api.getWorkConflicts(signal),
        enabled,
        refetchInterval: 5_000
    })
}

export function useWorkTasks(api: ApiClient, scope: string, enabled: boolean) {
    return useQuery({
        queryKey: queryKeys.workTasks(scope),
        queryFn: ({ signal }) => api.getWorkTasks(signal),
        enabled,
        refetchInterval: 4_000
    })
}
