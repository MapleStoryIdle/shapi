import { useEffect, useRef, useState } from 'react'
import { useQuery, type QueryFunctionContext } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { GitBranchResponse } from '@hapi/protocol/apiTypes'
import { parseStatusSummaryV2, type GitBranchInfo } from '@/lib/gitParsers'
import { queryKeys } from '@/lib/query-keys'

const GIT_BRANCH_STALE_TIME_MS = 60_000
const GIT_BRANCH_REFRESH_INTERVAL_MS = 60_000

type MachineGitBranchQueryOptions = {
    /** Detail headers only need an initial probe; project lists stay live. */
    refetchInterval?: number | false
    staleTime?: number
    listProbe?: boolean
}

// Each probe can spawn Git and scan child repositories on the Runner. Limit
// automatic list requests after React Query has deduplicated identical paths.
const MAX_LIST_PROBES = 2
const waiting: Array<() => void> = []
let inFlight = 0

async function listProbe(context: QueryFunctionContext, read: () => Promise<GitBranchResponse>) {
    const { signal, client, queryKey } = context
    if (inFlight < MAX_LIST_PROBES) inFlight++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
        // A fast scroll can disable the last observer while waiting for a slot.
        if (!signal.aborted && !client.getQueryCache().find({ queryKey })?.isActive()) {
            await client.cancelQueries({ queryKey, exact: true, type: 'inactive' })
        }
        signal.throwIfAborted()
        return await read()
    } finally {
        const next = waiting.shift()
        if (next) next()
        else inFlight--
    }
}

export function useSessionListGitBranch<T extends HTMLElement>(
    api: ApiClient, machineId: string | null, cwd: string | null, visible: boolean
) {
    const ref = useRef<T>(null)
    const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
    useEffect(() => {
        const node = ref.current
        if (!node || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '100px 0px' })
        observer.observe(node)
        return () => observer.disconnect()
    }, [])
    const git = useMachineGitBranch(api, machineId, cwd, visible && near, { listProbe: true })
    return { ref, git, near: visible && near }
}

/**
 * Read only the branch line from `git status`. The session-list project header
 * deliberately avoids the file-diff requests used by the Files view.
 */
export function getGitBranchFromStatusOutput(statusOutput: string): string | null {
    return displayBranch(parseStatusSummaryV2(statusOutput).branch.head)
}

function displayBranch(head?: string): string | null {
    if (!head || head === '(initial)') {
        return null
    }
    return head === '(detached)' ? 'detached' : head
}

export function useGitBranch(
    api: ApiClient | null,
    sessionId: string | null,
    enabled = true
): {
    branch: string | null
} {
    const resolvedSessionId = sessionId ?? 'unknown'
    const query = useQuery({
        queryKey: queryKeys.gitBranch(resolvedSessionId),
        queryFn: async () => {
            if (!api || !sessionId) {
                throw new Error('Session unavailable')
            }

            const result = await api.getGitBranch(sessionId)
            if (!result.success) {
                return null
            }
            return getGitBranchFromStatusOutput(result.stdout ?? '')
        },
        enabled: Boolean(enabled && api && sessionId),
        staleTime: GIT_BRANCH_STALE_TIME_MS,
        refetchOnWindowFocus: true,
        retry: false
    })

    return {
        branch: query.data ?? null
    }
}

/** Read a directory branch when no SHAPI session exists for that project yet. */
export function useMachineGitBranch(
    api: ApiClient | null,
    machineId: string | null,
    cwd: string | null,
    enabled = true,
    options?: MachineGitBranchQueryOptions
): {
    branch: string | null
    isWorktree: boolean
    isDirty: boolean
    tracking?: GitBranchInfo
    conflicted?: boolean
    fetching?: boolean
    isGitRepository: boolean
    repositoryState: 'git' | 'non-git' | 'loading' | 'error'
    childRepositories: NonNullable<GitBranchResponse['childRepositories']>
    childRepositoriesTruncated: boolean
    childRepositoriesError: boolean
} {
    const resolvedMachineId = machineId ?? 'unknown'
    const resolvedCwd = cwd?.trim() ?? ''
    const query = useQuery({
        queryKey: queryKeys.machineGitBranch(resolvedMachineId, resolvedCwd),
        queryFn: async context => {
            if (!api || !machineId || !resolvedCwd) {
                throw new Error('Machine directory unavailable')
            }

            const read = () => api.getMachineGitBranch(machineId, resolvedCwd)
            const result = await (options?.listProbe ? listProbe(context, read) : read())
            if (!result.success) {
                throw new Error('Git detection unavailable')
            }
            const status = parseStatusSummaryV2(result.stdout ?? '')
            return {
                branch: displayBranch(status.branch.head),
                tracking: status.branch,
                conflicted: /^u /m.test(result.stdout ?? ''),
                isWorktree: result.isWorktree === true,
                isDirty: result.isDirty ?? Boolean(status.files.length || status.notAdded.length),
                repositoryState: result.repositoryState ?? 'git',
                childRepositories: result.childRepositories ?? [],
                childRepositoriesTruncated: result.childRepositoriesTruncated === true,
                childRepositoriesError: Boolean(result.childRepositoriesError)
            }
        },
        enabled: Boolean(enabled && api && machineId && resolvedCwd),
        staleTime: options?.staleTime ?? GIT_BRANCH_STALE_TIME_MS,
        refetchInterval: options?.refetchInterval === undefined
            ? GIT_BRANCH_REFRESH_INTERVAL_MS
            : options.refetchInterval,
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: true,
        retry: false
    })

    return {
        branch: query.data?.branch ?? null,
        tracking: query.data?.tracking,
        conflicted: query.data?.conflicted === true,
        fetching: query.isFetching,
        isWorktree: query.data?.isWorktree === true,
        isDirty: query.data?.isDirty === true,
        isGitRepository: query.data?.repositoryState === 'git',
        repositoryState: query.isError ? 'error' : query.data?.repositoryState ?? (query.isFetching ? 'loading' : 'error'),
        childRepositories: query.data?.childRepositories ?? [],
        childRepositoriesTruncated: query.data?.childRepositoriesTruncated === true,
        childRepositoriesError: query.data?.childRepositoriesError === true
    }
}
