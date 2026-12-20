import { useState } from 'react'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CodexRuntimeAdopt, CodexRuntimeRequest } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { SessionSummary } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

export function RunnerCodexRuntime({ api, machineId, sessions }: {
    api: ApiClient
    machineId: string
    sessions: SessionSummary[]
}) {
    const cache = useQueryClient()
    const key = ['runner-codex-runtime', machineId] as const
    const [confirm, setConfirm] = useState<CodexRuntimeAdopt[] | null>(null)
    const query = useQuery({
        queryKey: key,
        queryFn: () => api.codexRuntime(machineId, { action: 'status' }),
        refetchInterval: 60_000,
        refetchIntervalInBackground: false,
        retry: false
    })
    const update = useMutation({
        mutationFn: (request: CodexRuntimeRequest) => api.codexRuntime(machineId, request),
        onSuccess: result => cache.setQueryData(key, result)
    })
    const adoptionKey = ['codex-adopt', machineId] as const
    const adopting = useIsMutating({ mutationKey: adoptionKey }) > 0
    const adopt = useMutation({
        mutationKey: adoptionKey,
        mutationFn: async (targets: CodexRuntimeAdopt[]) => {
            let succeeded = 0
            for (const target of targets) {
                if (await api.adoptCodexRuntime(machineId, target)) succeeded++
            }
            return { succeeded, skipped: targets.length - succeeded }
        },
        onSettled: () => cache.invalidateQueries({ queryKey: queryKeys.sessions })
    })
    const policy = query.data
    const version = policy?.installed
    const active = sessions.filter(s => s.active && s.metadata?.machineId === machineId
        && s.metadata.flavor === 'codex' && s.metadata.startedFromRunner && s.metadata.controlOwner !== 'external')
    const legacy = active.filter(s => !s.metadata?.managedCodexRuntime)
    const eligible = legacy.flatMap(s => version && s.metadata?.agentSessionId && !s.thinking && !s.pendingRequestsCount
        && !s.backgroundTaskCount && !s.futureScheduledMessageCount
        ? [{ version, sessionId: s.id, threadId: s.metadata.agentSessionId }] : [])
    const other = active.filter(s => s.metadata?.managedCodexRuntime && s.metadata.codexCliVersion && s.metadata.codexCliVersion !== version)
    const failed = active.filter(s => s.metadata?.codexSwitchState === 'failed').length
    const switching = active.filter(s => s.metadata?.codexSwitchState === 'switching').length
    const busy = update.isPending || adopting
    const action = 'min-h-10 font-medium text-[var(--app-link)] disabled:opacity-50'
    return (
        <section aria-label="Codex CLI" className="mt-3 rounded-2xl border border-[var(--app-border)] px-3 py-2 text-xs text-[var(--app-fg)]">
            <div className="flex min-h-9 items-center justify-between gap-2">
                <span className="font-semibold">Codex CLI <span className="font-normal tabular-nums">{version || '—'}</span></span>
                {policy && <button type="button" role="switch" aria-checked={policy.automatic} disabled={busy}
                    onClick={() => update.mutate({ action: 'automatic', enabled: !policy.automatic })}
                    className="flex min-h-10 items-center gap-2 disabled:opacity-50">
                    空闲自动切换
                    <span aria-hidden className={`flex h-5 w-8 items-center rounded-full p-0.5 ${policy.automatic ? 'justify-end bg-[var(--app-link)]' : 'bg-[var(--app-hint)]'}`}>
                        <span className="h-4 w-4 rounded-full bg-white" />
                    </span>
                </button>}
            </div>
            {version ? <>
                <div className="flex flex-wrap items-center justify-between gap-x-4 empty:hidden">
                    {legacy.length > 0 && !confirm && <button type="button" className={action} disabled={busy || !eligible.length}
                        onClick={() => setConfirm(eligible)}>{adopting ? '正在逐个升级…' : `升级旧会话（${eligible.length} 个可升级）`}</button>}
                    {(other.length > 0 || failed > 0) && <button type="button" className={action} disabled={busy} onClick={() => update.mutate({ action: 'switch' })}>
                        {failed ? `重试切换（${failed}）` : '全部切换'}
                    </button>}
                </div>
                {switching ? <div role="status">正在切换 {switching} 个会话…</div>
                    : update.isSuccess && update.variables.action === 'switch' && other.length > 0 && <div role="status">已通知，任务结束后切换</div>}
                {confirm && <div className="mt-1 border-t border-[var(--app-divider)] pt-2">
                    <div>将逐个重启 {confirm.length} 个旧会话，切换到 Codex CLI {confirm[0]?.version}。保留对话和绑定，跳过忙碌的会话。</div>
                    <div className="flex justify-end gap-5">
                        <button className="min-h-10" onClick={() => setConfirm(null)}>取消</button>
                        <button className={action} disabled={busy} onClick={() => { adopt.mutate(confirm); setConfirm(null) }}>确认升级</button>
                    </div>
                </div>}
                {adopt.data && <div role="status">已升级 {adopt.data.succeeded} 个会话{adopt.data.skipped > 0 && `，跳过或未确认 ${adopt.data.skipped} 个`}</div>}
            </> : <span className="text-[var(--app-hint)]">{query.isPending ? '正在检测…' : '未能读取 Codex CLI 版本'}</span>}
            {(query.isError || update.isError || adopt.isError) && <div role="alert">状态未确认，请刷新后重试</div>}
        </section>
    )
}
