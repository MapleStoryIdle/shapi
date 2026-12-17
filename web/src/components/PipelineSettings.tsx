import { pluginPanel } from '@/components/PluginLayout'
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PipelineConnection, PipelineProvider } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'
import { useMachines } from '@/hooks/queries/useMachines'
import { useTranslation } from '@/lib/use-translation'

const key = ['pipeline-connections'] as const
const providers = ['gitlab', 'yunxiao'] as const
const defaults: Record<PipelineProvider, string> = { gitlab: 'https://gitlab.com', yunxiao: 'https://openapi-rdc.aliyuncs.com' }
const field = 'min-h-11 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 text-sm'
const button = 'min-h-11 rounded-xl border border-[var(--app-border)] px-3 text-sm font-medium disabled:opacity-55'

export function PipelineSettings({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [provider, setProvider] = useState<PipelineProvider>('gitlab')
    const query = useQuery({ queryKey: key, queryFn: () => api.getPipelineConnections(), retry: false, refetchOnWindowFocus: false })
    return <section className={pluginPanel + ' space-y-3 p-4'}>
        <div className="flex gap-2" aria-label={t('pipelines.provider')}>
            {providers.map(item => <button key={item} type="button" aria-pressed={item === provider} onClick={() => setProvider(item)}
                className={button + ' flex-1 aria-pressed:border-[var(--app-fg)] aria-pressed:bg-[var(--app-subtle-bg)]'}>
                {t(`pipelines.provider.${item}`)}
            </button>)}
        </div>
        {query.isError ? <button className={button} onClick={() => void query.refetch()}>{t('pipelines.retry')}</button> : null}
        {query.isSuccess ? <ConnectionForm key={provider} api={api} provider={provider}
            connection={query.data.connections.find(item => item.provider === provider)} /> : null}
    </section>
}

function ConnectionForm(props: { api: ApiClient; provider: PipelineProvider; connection?: PipelineConnection }) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const { api, provider, connection } = props
    const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? defaults[provider])
    const [org, setOrg] = useState(connection?.organizationId ?? '')
    const { machines } = useMachines(api, true)
    const [runnerId, setRunnerId] = useState(connection?.runnerId ?? '')
    const [token, setToken] = useState('')
    const [triggerToken, setTriggerToken] = useState('')
    const [replace, setReplace] = useState(!connection)
    const [removing, setRemoving] = useState(false)
    const [busy, setBusy] = useState(false)
    const [result, setResult] = useState<'saved' | 'connected' | 'failed' | 'originDenied' | 'accessDenied' | 'tokenRequired' | 'runnerUnavailable' | null>(null)
    const [triggerResult, setTriggerResult] = useState<'saved' | 'failed' | null>(null)

    useEffect(() => {
        if (connection) setReplace(false)
    }, [connection])

    async function save(testOnly: boolean) {
        setBusy(true)
        setResult(null)
        try {
            await api.savePipelineConnection(provider, {
                baseUrl: baseUrl.trim(), organizationId: org.trim() || undefined, runnerId: runnerId || undefined, token: token.trim() || undefined
            }, testOnly)
            setResult(testOnly ? 'connected' : 'saved')
            if (!testOnly) {
                setReplace(false)
                setToken('')
                await queryClient.invalidateQueries({ queryKey: key })
            }
        } catch (error) {
            const code = error instanceof ApiError ? error.code : null
            setResult(code === 'origin_not_allowed' ? 'originDenied' : code === 'access_denied' ? 'accessDenied'
                : code === 'token_required' ? 'tokenRequired' : code === 'runner_unavailable' ? 'runnerUnavailable' : 'failed')
        } finally { setBusy(false) }
    }

    async function remove() {
        setBusy(true)
        try {
            await api.deletePipelineConnection(provider)
            setToken('')
            setReplace(true)
            setRemoving(false)
            setResult(null)
            await queryClient.invalidateQueries({ queryKey: key })
        } catch { setResult('failed') } finally { setBusy(false) }
    }

    async function saveTrigger(nextToken: string | null) {
        setBusy(true)
        setTriggerResult(null)
        try {
            await api.savePipelineTriggerToken(provider, nextToken)
            setTriggerToken('')
            setTriggerResult('saved')
            await queryClient.invalidateQueries({ queryKey: key })
        } catch { setTriggerResult('failed') } finally { setBusy(false) }
    }

    return <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(false) }}>
        <label className="block space-y-1 text-sm"><span>{t('pipelines.baseUrl')}</span>
            <input type="url" required className={field} value={baseUrl} onChange={event => setBaseUrl(event.target.value)} />
        </label>
        {provider === 'yunxiao' ? <label className="block space-y-1 text-sm"><span>{t('pipelines.organizationId')}</span>
            <input className={field} value={org} onChange={event => setOrg(event.target.value)} />
        </label> : null}
        <label className="block space-y-1 text-sm"><span>{t('pipelines.queryLocation')}</span>
            <select className={field} value={runnerId} onChange={event => setRunnerId(event.target.value)}>
                <option value="">Hub</option>
                {runnerId && !machines.some(machine => machine.id === runnerId) ? <option value={runnerId}>{runnerId}</option> : null}
                {machines.map(machine => <option key={machine.id} value={machine.id}>{machine.metadata?.displayName ?? machine.metadata?.host ?? machine.id}</option>)}
            </select>
        </label>
        {replace || !connection ? <label className="block space-y-1 text-sm"><span>{t('pipelines.token')}</span>
            <input type="password" autoComplete="new-password" className={field} value={token} onChange={event => setToken(event.target.value)} />
        </label> : <div className="flex min-h-11 items-center justify-between gap-2 text-sm">
            <span>{t('pipelines.tokenConfigured')}</span>
            <button type="button" className={button} onClick={() => setReplace(true)}>{t('pipelines.replace')}</button>
        </div>}
        <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className={button + ' bg-[var(--app-button)] text-[var(--app-button-text)]'}>
                {t('pipelines.save')}
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => void save(true)}>{t('pipelines.test')}</button>
            {connection ? <button type="button" disabled={busy} className={button} onClick={() => {
                if (removing) void remove()
                else setRemoving(true)
            }}>{t(removing ? 'pipelines.confirmRemove' : 'pipelines.remove')}</button> : null}
        </div>
        {result ? <p role="status" className="text-sm text-[var(--app-hint)]">{t(`pipelines.result.${result}`)}</p> : null}
        {connection ? <div className="space-y-2 border-t border-[var(--app-divider)] pt-3">
            <label className="block space-y-1 text-sm"><span>{t('pipelines.triggerToken')}</span>
                <input type="password" autoComplete="new-password" className={field} value={triggerToken}
                    placeholder={connection.triggerEnabled ? t('pipelines.triggerEnabled') : undefined}
                    onChange={event => setTriggerToken(event.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={busy || !triggerToken.trim()}
                    onClick={() => void saveTrigger(triggerToken.trim())}>{t('pipelines.enableTrigger')}</button>
                {connection.triggerEnabled ? <button type="button" className={button} disabled={busy}
                    onClick={() => void saveTrigger(null)}>{t('pipelines.disableTrigger')}</button> : null}
            </div>
            {triggerResult ? <p role="status" className="text-sm text-[var(--app-hint)]">
                {t(triggerResult === 'saved' ? 'pipelines.result.saved' : 'pipelines.triggerFailed')}
            </p> : null}
        </div> : null}
    </form>
}
