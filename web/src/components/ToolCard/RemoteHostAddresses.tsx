import { createContext, Fragment, useContext, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RemoteHostSchema, RemoteIpSchema, type RemoteHostAddress } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { useOptionalHappyChatContext } from '@/components/AssistantChat/context'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useTranslation } from '@/lib/use-translation'
import { Check, Copy } from 'lucide-react'

// The composer dock is a sibling of HappyThread, outside its chat context.
export const RemoteRunnerContext = createContext<{ api: ApiClient; machineId?: string | null } | null>(null)

// Keep the original name:port on screen. Only bare names go to the Runner.
export function splitHost(display: string) {
    const name = display.match(/^\[([^\]]+)\](?::\d+)?$/)?.[1]
        ?? display.match(/^([^:]+):\d+$/)?.[1] ?? display
    const literal = (name.includes(':') || /^[\d.]+$/.test(name)) && RemoteIpSchema.safeParse(name).success
    return { name, literal }
}

type BatchProps = { names: string[]; children: (addresses: RemoteHostAddress[]) => ReactNode }

function ResolvedBatch({ names, api, machineId, children }: BatchProps & { api: ApiClient; machineId: string }) {
    const { data } = useQuery({
        queryKey: ['remote-hosts', machineId, names],
        queryFn: ({ signal }) => api.resolveRemoteHosts(machineId, names, signal),
        retry: false, staleTime: 60_000, gcTime: 120_000,
        refetchOnWindowFocus: false, refetchOnReconnect: false
    })
    return children(data ?? [])
}

// Only the drawer mounts this component. Never resolve hosts while reading cards.
type AddressProps = { hosts: string[]; children?: (host: string, address: ReactNode) => ReactNode }

export function RemoteHostAddresses({ hosts, children }: AddressProps) {
    const { t } = useTranslation()
    const [limit, setLimit] = useState(8)
    const content = <>
        {Array.from({ length: Math.ceil(Math.min(limit, hosts.length) / 8) }, (_, i) =>
            <HostBatch key={i} hosts={hosts.slice(i * 8, i * 8 + 8)}>{children}</HostBatch>)}
        {hosts.length > limit && <button type="button" className="min-h-9 text-xs text-[var(--app-link)]"
            onClick={() => setLimit(n => n + 8)}>{t('remote.moreHosts')}</button>}
    </>
    return children ? content : <span className="block max-h-24 overflow-y-auto">{content}</span>
}

function HostBatch({ hosts, children }: AddressProps) {
    const ctx = useOptionalHappyChatContext()
    const runner = useContext(RemoteRunnerContext)
    const api = runner?.api ?? ctx?.api
    const machineId = runner ? runner.machineId : ctx?.fileLinkTarget?.machineId ?? ctx?.metadata?.machineId
    const entries = hosts.map(host => ({ host, ...splitHost(host) }))
    const names = [...new Set(entries.filter(e => !e.literal && RemoteHostSchema.safeParse(e.name).success)
        .map(e => e.name))].sort()
    const render = (addresses: RemoteHostAddress[]) => entries.map(({ host, name, literal }) => {
        const ip = literal ? name : addresses.find(item => item.host === name)?.ip
        if (children) {
            const copy = ip && <CopyAddress ip={ip} display={literal ? '' : ip} />
            return <Fragment key={host}>{children(host, copy)}</Fragment>
        }
        return <span key={host} className="flex min-h-8 flex-wrap items-center gap-x-3 break-all font-mono text-xs">
            {!literal && <span>{host}</span>}
            {ip && <CopyAddress ip={ip} display={literal ? host : ip} />}
        </span>
    })
    if (!machineId || !names.length || !api?.resolveRemoteHosts) return render([])
    return <ResolvedBatch api={api} machineId={machineId} names={names}>{render}</ResolvedBatch>
}

function CopyAddress({ ip, display }: { ip: string; display: string }) {
    const { t } = useTranslation()
    const { copy, copied } = useCopyToClipboard()
    return <button type="button" aria-label={t('remote.copy') + ' ' + ip} title={ip}
        className="relative flex min-h-8 min-w-8 items-center justify-center gap-1 text-[var(--app-hint)] hover:text-[var(--app-link)]"
        onClick={() => void copy(ip)}>
        {display && <span className="break-all text-left">{display}</span>}
        {copied ? <Check size={13} className="shrink-0 text-[var(--app-badge-success-text)]" />
            : <Copy size={12} aria-hidden className="shrink-0 opacity-60" />}
    </button>
}
