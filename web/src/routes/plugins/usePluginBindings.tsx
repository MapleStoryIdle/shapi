import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { CredentialInput } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { sealCredential } from '@/lib/sealCredential'
import type { Machine } from '@/types/api'
import type { PluginBinding } from '@/components/CredentialEditor'

const Editor = lazy(() => import('@/components/CredentialEditor').then(m => ({ default: m.CredentialEditor })))

// One inventory for the entire drawer. Keep plaintext out of query and mutation caches.
export function usePluginBindings(machine: Machine, enabled: boolean, l: (zh: string, en: string) => string) {
    const { api, user, baseUrl } = useAppContext()
    const cache = useQueryClient()
    const key = ['cli-bindings', baseUrl, user?.workspaceId, user?.id, machine.id]
    const vault = useQuery({
        queryKey: key, enabled, retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
        queryFn: () => api.credentialAction(machine.id, { action: 'list' })
    })
    const active = useRef(false)
    useEffect(() => {
        active.current = true
        return () => { active.current = false }
    }, [])
    const snapshot = vault.data?.ok ? vault.data : undefined
    const [target, edit] = useState<PluginBinding>()
    const [selected, setSelected] = useState<Record<string, string>>({})
    const [busy, setBusy] = useState(false)
    const [failed, setFailed] = useState(false)
    function select(plugin: string, id: string) {
        setSelected(previous => ({ ...previous, [plugin]: id }))
    }
    async function save(input: CredentialInput) {
        if (!snapshot || busy || !target || input.kind !== target.kind || input.plugin !== target.plugin || input.production) return
        setBusy(true)
        setFailed(false)
        try {
            const sealed = await sealCredential(snapshot.publicKey, snapshot.revision, input)
            if (!active.current) return
            const result = await api.credentialAction(machine.id, sealed)
            if (!active.current) return
            if (!result.ok) return setFailed(true)
            cache.setQueryData(key, result)
            const prior = new Set(snapshot.entries.map(e => e.id))
            const added = result.entries.find(e => !prior.has(e.id) && e.plugin === target.plugin && e.kind === target.kind
                && e.alias === input.alias && e.env === input.env && !e.production)
            if (!added) return setFailed(true)
            select(target.plugin, added.id)
            edit(undefined)
        } catch {
            setFailed(true)
        } finally {
            setBusy(false)
        }
    }
    return {
        busy, selected, select, entries: snapshot?.entries ?? [],
        add: (binding: PluginBinding) => <button type="button" disabled={!snapshot || !globalThis.crypto?.subtle}
            className="min-h-11 text-sm font-medium text-[var(--app-link)] disabled:opacity-40"
            onClick={() => { setFailed(false); edit(binding) }}>{l('新建凭据', 'New credential')}</button>,
        error: enabled && !globalThis.crypto?.subtle
            ? <p className="text-sm">{l('新建凭据需要 HTTPS。', 'Use HTTPS to create credentials.')}</p>
            : enabled && !vault.isFetching && !snapshot && <p role="alert" className="text-sm">
            {l('读取凭据失败', 'Cannot load credentials')}
            <button type="button" className="min-h-11 px-3 text-[var(--app-link)]" onClick={() => void vault.refetch()}>{l('重试', 'Retry')}</button>
        </p>,
        editor: target && <fieldset disabled={busy || vault.isFetching} className="min-w-0">
            <Suspense fallback={<p role="status">{l('加载中…', 'Loading…')}</p>}>
                <Editor machine={machine} l={l} target={target} close={() => edit(undefined)} save={save} />
            </Suspense>
            {failed && <p role="alert" className="text-sm text-red-500">
                {l('保存失败，请检查凭据和别名，或刷新后重试。', 'Check the credential and alias, or refresh and retry.')}
                <button type="button" className="min-h-11 px-3" disabled={vault.isFetching}
                    onClick={() => void vault.refetch()}>{l('刷新', 'Refresh')}</button>
            </p>}
        </fieldset>
    }
}
