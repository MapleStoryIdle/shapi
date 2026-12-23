import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import type { SystemVpnRequest } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { useTranslation } from '@/lib/use-translation'

export type SystemVpnTarget = { api: ApiClient; machineId: string }

export function SystemVpnMenu({ api, machineId }: SystemVpnTarget) {
    const { t } = useTranslation()
    const client = useQueryClient()
    const queryKey = ['system-vpn', machineId] as const
    // Reading the native menu briefly opens it on the Mac. Never poll in the background.
    const status = useQuery({
        queryKey,
        queryFn: () => api.systemVpn(machineId, { action: 'status' }),
        refetchOnMount: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: false,
        networkMode: 'always'
    })
    const change = useMutation({
        mutationFn: (request: Exclude<SystemVpnRequest, { action: 'status' }>) => api.systemVpn(machineId, request),
        onSuccess: result => client.setQueryData(queryKey, result),
        networkMode: 'always',
        retry: false
    })
    const busy = status.isFetching || change.isPending
    const result = status.data
    const error = change.isError || status.isError ? 'unavailable' : result && 'error' in result ? result.error : null
    const profiles = result && 'profiles' in result ? result.profiles : []

    return (
        <>
            {status.isFetching ? (
                <div role="status" className="p-3 text-sm text-[var(--app-hint)]">{t('vpn.loading')}</div>
            ) : error ? (
                <div role="alert" className="p-3 text-sm">{t(`vpn.${error}`)}</div>
            ) : profiles.length === 0 ? (
                <div role="status" className="p-3 text-sm text-[var(--app-hint)]">{t('vpn.empty')}</div>
            ) : profiles.map(({ name, connected }) => {
                const pending = change.isPending && change.variables.name === name
                const action = connected ? 'disconnect' : 'connect'
                return (
                    <div key={name} className="flex min-h-14 items-center gap-2 pl-3 pr-1 text-sm">
                        <div className="min-w-0 flex-1 py-1">
                            <div className="font-medium [overflow-wrap:anywhere]">{name}</div>
                            <div className={`mt-0.5 text-xs ${connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--app-hint)]'}`} role="status">
                                {t(pending ? `vpn.${action}ing` : connected ? 'vpn.connected' : 'vpn.disconnected')}
                            </div>
                        </div>
                        <button type="button" role="menuitem" disabled={busy} aria-label={`${t(`vpn.${action}`)} ${name}`}
                            onClick={() => change.mutate({ name, action })}
                            className="flex min-h-11 shrink-0 items-center rounded-xl px-2 text-sm font-medium hover:bg-[var(--app-subtle-bg)] focus-visible:outline-[var(--app-link)] disabled:opacity-50">
                            {pending ? <LoaderCircle size={16} className="animate-spin" /> : t(`vpn.${action}`)}
                        </button>
                    </div>
                )
            })}
            <div role="separator" className="mx-2 my-1 border-t border-[var(--app-border)]" />
            <button type="button" role="menuitem" disabled={busy}
                onClick={() => { change.reset(); void status.refetch() }}
                className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm hover:bg-[var(--app-subtle-bg)] focus-visible:outline-[var(--app-link)] disabled:opacity-50">
                <RefreshCw size={16} aria-hidden="true" className={status.isFetching ? 'animate-spin' : ''} />
                {t('recentCodex.refresh')}
            </button>
        </>
    )
}
