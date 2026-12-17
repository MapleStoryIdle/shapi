import { useEffect, useRef } from 'react'
import type { CodexUsageAccount } from '@hapi/protocol/codexUsage'
import type { CodexResetRequest, CodexResetResult } from '@hapi/protocol/schemas'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { CodexSubscriptionLimits } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { sessionGroupsClientKey } from '../useSessionGroups'

const CODEX_SUBSCRIPTION_LIMITS_MIN_REFETCH_INTERVAL_MS = 5 * 60 * 1000

export function useCodexSubscriptionLimits(args: {
    api: ApiClient | null
    sessionId?: string | null
    machineId?: string | null
    model?: string | null
    enabled?: boolean
    thinking?: boolean
    cwd?: string | null
    provider?: string | null
}): {
    limits: CodexSubscriptionLimits | null
    isLoading: boolean
    isFetching: boolean
    error: string | null
    account: CodexUsageAccount | null
    refresh: () => void
    reset: (request: CodexResetRequest) => Promise<CodexResetResult>
} {
    const { api, sessionId, machineId } = args
    const model = args.model ?? null
    const thinking = args.thinking === true
    const enabled = Boolean(args.enabled && api && (sessionId || machineId))
    const clientKey = api ? sessionGroupsClientKey(api)[1] : 'none'
    const queryClient = useQueryClient()
    const force = useRef(false)
    const query = useQuery({
        queryKey: sessionId
            ? [...queryKeys.sessionCodexSubscriptionLimits(sessionId, model), args.provider ?? '', clientKey]
            : [...queryKeys.machineCodexSubscriptionLimits(machineId ?? 'unknown', model), args.cwd ?? '', args.provider ?? '', clientKey],
        queryFn: async () => {
            const fresh = force.current
            force.current = false
            if (!api) {
                throw new Error('API unavailable')
            }
            if (sessionId) {
                if (fresh) return await api.getSessionCodexSubscriptionLimits(sessionId, true)
                return await api.getSessionCodexSubscriptionLimits(sessionId)
            }
            if (machineId) {
                if (fresh) return await api.getMachineCodexSubscriptionLimits(machineId, model, args.cwd, args.provider, true)
                return await api.getMachineCodexSubscriptionLimits(machineId, model, args.cwd, args.provider)
            }
            throw new Error('Codex target unavailable')
        },
        enabled,
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnWindowFocus: false,
        retry: false
    })

    const prevThinkingRef = useRef(thinking)
    useEffect(() => {
        prevThinkingRef.current = thinking
    }, [machineId, sessionId, model])

    useEffect(() => {
        if (enabled && prevThinkingRef.current && !thinking) {
            const lastUpdatedAt = query.dataUpdatedAt || 0
            const shouldRefetch = Date.now() - lastUpdatedAt >= CODEX_SUBSCRIPTION_LIMITS_MIN_REFETCH_INTERVAL_MS
            if (shouldRefetch) {
                void query.refetch()
            }
        }
        prevThinkingRef.current = thinking
    }, [enabled, thinking, query, machineId, sessionId, model])

    function refresh() {
        if (!enabled) return
        force.current = true
        void query.refetch()
    }

    return {
        account: query.data?.account ?? null,
        refresh,
        async reset(request) {
            const target = sessionId ? { sessionId } : machineId ? { machineId, cwd: args.cwd, provider: args.provider } : null
            if (!enabled || !api || !target) return { outcome: 'unavailable' }
            try {
                // Direct call only: no queued/offline mutations or automatic retries.
                return await api.consumeCodexReset(target, request)
            } catch {
                return { outcome: 'unknown' }
            } finally {
                void queryClient.invalidateQueries({
                    predicate: ({ queryKey }) => queryKey.at(-1) === clientKey && (
                        queryKey[0] === 'session-codex-subscription-limits' || queryKey[0] === 'machine-codex-subscription-limits'
                    ),
                    refetchType: 'none'
                })
                refresh()
            }
        },
        limits: query.data?.limits ?? null,
        isLoading: query.isLoading,
        isFetching: query.isFetching,
        error: query.data?.success === false
            ? (query.data.error ?? 'Failed to read Codex subscription limits')
            : query.error instanceof Error
                ? query.error.message
                : query.error
                    ? 'Failed to read Codex subscription limits'
                    : null
    }
}
