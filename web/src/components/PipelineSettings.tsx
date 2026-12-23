import { button, field, FormSelect, primary } from './ui/FormControls'
import { EmptyState, ErrorNotice, ListSkeleton } from './ui/Feedback'
import { StatusLabel } from './ui/StatusLabel'
import { ChevronRight, Plus } from 'lucide-react'
import { useOptionalAppContext } from '@/lib/app-context'
import { PipelineIcon } from './PipelineRunView'
import { randomId } from '@/lib/randomId'
import { useNavigate } from '@tanstack/react-router'
import { RunnerSelect } from '@/components/RunnerSelect'
import { pluginPanel, usePluginPane } from '@/components/PluginLayout'
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PipelineConnection, PipelineCardProvider } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'
import { useMachines } from '@/hooks/queries/useMachines'
import { useTranslation } from '@/lib/use-translation'

const key = ['pipeline-connections'] as const
const providers = ['gitlab', 'yunxiao', 'github', 'cnb'] as const
const defaults: Record<PipelineCardProvider, string> = {
    gitlab: 'https://gitlab.com', yunxiao: 'https://openapi-rdc.aliyuncs.com',
    github: 'https://api.github.com', cnb: 'https://api.cnb.cool'
}

export function PipelineSettings({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [editor, setEditor] = useState<{ provider: PipelineCardProvider; slot?: string; create?: boolean }>()
    const [search, setSearch] = useState('')
    const [busy, setBusy] = useState(false)
    usePluginPane(editor ? () => { if (!busy) setEditor(undefined) } : undefined)
    const [saved, setSaved] = useState(false)
    const app = useOptionalAppContext()
    const query = useQuery({ queryKey: [...key, app?.baseUrl, app?.user?.workspaceId, app?.user?.id], queryFn: () => api.getPipelineConnections(), retry: false, refetchOnWindowFocus: !editor })
    const connections = query.data?.connections ?? []
    const term = search.trim().toLowerCase()
    const visible = !term ? connections : connections.filter(c => [
        c.name, c.gitHost, c.scope, c.githubAccount?.login, new URL(c.baseUrl).host, t('pipelines.provider.' + c.provider)
    ].some(value => value?.toLowerCase().includes(term)))
    const connection = editor && !editor.create ? connections.find(c => c.provider === editor.provider && c.slot === editor.slot) : undefined
    const create = (provider: PipelineCardProvider) => {
        setSaved(false)
        setEditor({ provider, create: true, slot: connections.some(c => c.provider === provider && !c.slot) ? randomId() : undefined })
    }
    return <section className={pluginPanel + ' min-w-0 space-y-3 p-4'}>
        <div className="flex min-h-11 items-center justify-between gap-2">
            <strong className="text-sm">{t(editor ? editor.create ? 'pipelines.add' : 'pipelines.editConnection' : 'pipelines.connections')}</strong>
            {editor ? <button type="button" className={button} disabled={busy} onClick={() => setEditor(undefined)}>{t('button.cancel')}</button>
                : <button type="button" className={primary} disabled={!query.isSuccess}
                    onClick={() => create('gitlab')}><Plus size={16} />{t('pipelines.add')}</button>}
        </div>
        {query.isError && <ErrorNotice><button className={button} onClick={() => void query.refetch()}>{t('pipelines.retry')}</button></ErrorNotice>}
        {query.isPending && <ListSkeleton label={t('loading')} />}
        {!editor && (connections.length > 3 || search) && <input className={field} type="search"
            aria-label={t('pipelines.searchConnections')} placeholder={t('pipelines.searchConnections')}
            value={search} onChange={e => setSearch(e.target.value)} />}
        {!editor && query.isSuccess && !visible.length && <EmptyState>
            {t(term ? 'pipelines.noMatches' : 'pipelines.noConnections')}
        </EmptyState>}
        {!editor && <div className="divide-y divide-[var(--app-divider)]">
            {visible.map(conn => <button key={conn.provider + (conn.slot ?? '')} type="button"
                className="flex min-h-16 w-full items-center gap-2 py-2 text-left text-sm"
                onClick={() => { setSaved(false); setEditor({ provider: conn.provider, slot: conn.slot }) }}>
                <PipelineIcon provider={conn.provider} />
                <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{t('pipelines.provider.' + conn.provider)}{conn.githubAccount && ' · @' + conn.githubAccount.login}{conn.name && ' · ' + conn.name}</span>
                    <span className="block text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">
                        {conn.gitHost ?? (conn.provider === 'github' ? 'github.com' : conn.provider === 'cnb' ? 'cnb.cool' : new URL(conn.baseUrl).host)}
                        {conn.scope && '/' + conn.scope}
                    </span>
                </span>
                <StatusLabel tone={conn.cardEnabled === false ? 'muted' : 'active'}>
                    {t(conn.cardEnabled === false ? 'pipelines.paused' : 'statusFilter.enabled')}
                </StatusLabel>
                <ChevronRight size={16} className="text-[var(--app-hint)]" />
            </button>)}
        </div>}
        {saved && <p role="status"><StatusLabel tone="success">{t('pipelines.result.saved')}</StatusLabel></p>}
        {editor && <>
            <label className="block space-y-1 text-sm"><span>{t('pipelines.provider')}</span>
                <FormSelect value={editor.provider} disabled={busy || !editor.create}
                    onChange={event => create(event.target.value as PipelineCardProvider)}>
                    {providers.map(item => <option key={item} value={item}>{t('pipelines.provider.' + item)}</option>)}
                </FormSelect>
            </label>
            <ConnectionForm key={JSON.stringify([app?.baseUrl, app?.user?.workspaceId, app?.user?.id, editor.provider, editor.slot])} api={api} provider={editor.provider}
                busy={busy} setBusy={setBusy} connection={connection} slot={editor.slot} done={() => { setSearch(''); setSaved(true); setEditor(undefined) }} />
        </>}
    </section>
}

function ConnectionForm(props: {
    busy: boolean; setBusy: (value: boolean) => void
    api: ApiClient; provider: PipelineCardProvider; connection?: PipelineConnection; slot?: string; done: () => void
}) {
    const navigate = useNavigate()
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const { api, provider, connection, slot, done } = props
    const hosted = provider === 'github' || provider === 'cnb'
    const [name, setName] = useState(connection?.name ?? '')
    const [scope, setScope] = useState(connection?.scope ?? '')
    const [gitHost, setGitHost] = useState(connection?.gitHost ?? '')
    const [enabled, setEnabled] = useState(connection?.cardEnabled !== false)
    const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? defaults[provider])
    const [org, setOrg] = useState(connection?.organizationId ?? '')
    const { machines } = useMachines(api, true)
    const [runnerId, setRunnerId] = useState(connection?.runnerId ?? '')
    const [useLogin, setUseLogin] = useState(Boolean(connection?.githubAccount))
    const [changeLogin, setChangeLogin] = useState(false)
    const app = useOptionalAppContext()
    const pinned = !changeLogin && runnerId === connection?.runnerId ? connection.githubAccount : undefined
    const lookup = useQuery({
        queryKey: ['pipeline-github-account', app?.baseUrl, app?.user?.workspaceId, app?.user?.id, runnerId],
        enabled: useLogin && !!runnerId && !pinned,
        queryFn: ({ signal }) => api.getPipelineGithubAccount(runnerId, signal),
        retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false
    })
    const githubAccount = useLogin ? pinned ?? (lookup.isSuccess && !lookup.isFetching ? lookup.data.account : undefined) : undefined
    const [token, setToken] = useState('')
    const [triggerToken, setTriggerToken] = useState('')
    const [replace, setReplace] = useState(!connection)
    const [removing, setRemoving] = useState(false)
    const { busy, setBusy } = props
    const [result, setResult] = useState<'saved' | 'connected' | 'failed' | 'originDenied' | 'accessDenied' | 'tokenRequired' | 'runnerUnavailable' | 'scopeConflict' | 'invalidScope' | 'githubLogin' | null>(null)
    const [triggerResult, setTriggerResult] = useState<'saved' | 'failed' | null>(null)

    useEffect(() => {
        if (connection) setReplace(false)
    }, [connection])

    const canSave = !busy && (!useLogin || !!githubAccount)
    async function save(testOnly: boolean) {
        if (!canSave) return
        setBusy(true)
        setResult(null)
        try {
            await api.savePipelineConnection(provider, {
                slot, name: name.trim() || undefined, scope: scope.trim().replace(/\.git$/, '') || undefined,
                gitHost: gitHost.trim() || undefined, cardEnabled: enabled,
                baseUrl: baseUrl.trim(), organizationId: org.trim() || undefined, runnerId: runnerId || undefined,
                ...(githubAccount ? { githubAccount } : { token: token.trim() || undefined })
            }, testOnly, !connection)
            setResult(testOnly ? 'connected' : 'saved')
            if (!testOnly) {
                setReplace(false)
                setToken('')
                await queryClient.invalidateQueries({ queryKey: key })
                done()
            }
        } catch (error) {
            const code = error instanceof ApiError ? error.code : null
            setResult(code === 'github_login' ? 'githubLogin' : code === 'scope_conflict' ? 'scopeConflict' : code === 'invalid_scope' ? 'invalidScope'
                : code === 'origin_not_allowed' ? 'originDenied' : code === 'access_denied' ? 'accessDenied'
                : code === 'token_required' ? 'tokenRequired' : code === 'runner_unavailable' ? 'runnerUnavailable' : 'failed')
        } finally { setBusy(false) }
    }

    async function remove() {
        setBusy(true)
        try {
            await api.deletePipelineConnection(provider, slot)
            setToken('')
            setReplace(true)
            setRemoving(false)
            setResult(null)
            await queryClient.invalidateQueries({ queryKey: key })
            done()
        } catch { setResult('failed') } finally { setBusy(false) }
    }

    async function saveTrigger(nextToken: string | null) {
        if (slot || (provider !== 'gitlab' && provider !== 'yunxiao')) return
        setBusy(true)
        setTriggerResult(null)
        try {
            await api.savePipelineTriggerToken(provider, nextToken)
            setTriggerToken('')
            setTriggerResult('saved')
            await queryClient.invalidateQueries({ queryKey: key })
        } catch { setTriggerResult('failed') } finally { setBusy(false) }
    }

    return <><form onChange={() => { setResult(null); setRemoving(false) }} onSubmit={(event: FormEvent) => { event.preventDefault(); void save(false) }}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
            <label className="block space-y-1 text-sm"><span>{t('pipelines.connectionName')}</span>
                <input className={field} maxLength={64} value={name} placeholder={t('pipelines.provider.' + provider)} onChange={e => setName(e.target.value)} />
            </label>
            {!hosted && <label className="block space-y-1 text-sm"><span>{t('pipelines.baseUrl')}</span>
                <input type="url" required className={field} value={baseUrl} onChange={event => setBaseUrl(event.target.value)} />
            </label>}
            {provider === 'yunxiao' && <label className="block space-y-1 text-sm"><span>{t('pipelines.gitHost')}</span>
                <input className={field} value={gitHost} placeholder="codeup.aliyun.com" onChange={e => setGitHost(e.target.value)} />
            </label>}
            <label className="block space-y-1 text-sm"><span>{t('pipelines.scope')}</span>
                <input className={field} value={scope} maxLength={1024} placeholder={t('pipelines.scopeExample')} onChange={e => setScope(e.target.value)} />
            </label>
            <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />{t('pipelines.cardsEnabled')}
            </label>
            {provider === 'yunxiao' ? <label className="block space-y-1 text-sm"><span>{t('pipelines.organizationId')}</span>
                <input className={field} value={org} onChange={event => setOrg(event.target.value)} />
            </label> : null}
            {provider === 'github' && <label className="flex min-h-10 items-center gap-2 text-sm">
                <input type="checkbox" checked={useLogin} disabled={busy} onChange={e => {
                    const next = e.target.checked
                    setUseLogin(next)
                    setResult(null)
                    setToken('')
                    const online = machines.filter(m => m.active)
                    if (next && !runnerId && online.length === 1) setRunnerId(online[0].id)
                }} />{t('pipelines.reuseGithub')}
            </label>}
            <label className="block space-y-1 text-sm"><span>{t('pipelines.queryLocation')}</span>
                <RunnerSelect label={t('pipelines.queryLocation')} machines={machines} value={runnerId} disabled={busy}
                    onChange={id => { setRunnerId(id); setResult(null) }} disableOffline={useLogin} empty={useLogin ? undefined : 'Hub'} />
            </label>
            {useLogin ? runnerId && <div className="flex min-h-11 items-center justify-between gap-2 text-sm" aria-live="polite">
                {githubAccount ? <>
                    <span className="min-w-0 truncate font-medium">@{githubAccount.login}</span>
                    {pinned && <button type="button" className={button} disabled={busy} onClick={() => {
                        setChangeLogin(true)
                        setResult(null)
                    }}>{t('pipelines.replace')}</button>}
                </> : lookup.isError ? <>
                    <span>{t('pipelines.result.githubLogin')}</span>
                    <button type="button" className={button + ' shrink-0'} onClick={() => void lookup.refetch()}>{t('pipelines.retry')}</button>
                </> : t('loading')}
            </div> : replace || !connection || connection.githubAccount ? <label className="block space-y-1 text-sm"><span>{t('pipelines.token')}</span>
                <input type="password" autoComplete="new-password" className={field} value={token} onChange={event => setToken(event.target.value)} />
            </label> : <div className="flex min-h-11 items-center justify-between gap-2 text-sm">
                <span>{t('pipelines.tokenConfigured')}</span>
                <button type="button" className={button} onClick={() => setReplace(true)}>{t('pipelines.replace')}</button>
            </div>}
            <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={!canSave} className={primary}>
                    {t('pipelines.save')}
                </button>
                <button type="button" disabled={!canSave} className={button} onClick={() => void save(true)}>{t('pipelines.test')}</button>
                {connection ? <button type="button" disabled={busy} className={button} onClick={() => {
                    if (removing) void remove()
                    else setRemoving(true)
                }}>{t(removing ? 'pipelines.confirmRemove' : 'pipelines.remove')}</button> : null}
            </div>
            {result && <p role="status"><StatusLabel tone={result === 'saved' || result === 'connected' ? 'success' : 'error'}>
                {t(`pipelines.result.${result}`)}
            </StatusLabel></p>}
            {connection && !hosted && !slot ? <details className="space-y-2 border-t border-[var(--app-divider)] pt-3">
                <summary className="cursor-pointer text-sm">
                    {t(connection.writeTokenConfigured ? 'pipelines.triggerEnabled' : 'pipelines.triggerToken')}
                </summary>
                <input type="password" aria-label={t('pipelines.triggerToken')} autoComplete="new-password"
                    className={field} value={triggerToken} onChange={event => setTriggerToken(event.target.value)} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={busy || !triggerToken.trim()}
                        onClick={() => void saveTrigger(triggerToken.trim())}>{t('pipelines.enableTrigger')}</button>
                    {connection.writeTokenConfigured ? <button type="button" className={button} disabled={busy}
                        onClick={() => void saveTrigger(null)}>{t('pipelines.disableTrigger')}</button> : null}
                </div>
                {triggerResult ? <p role="status" className="text-sm text-[var(--app-hint)]">
                    {t(triggerResult === 'saved' ? 'pipelines.result.saved' : 'pipelines.triggerFailed')}
                </p> : null}
            </details> : null}
        </fieldset>
    </form>
    {!hosted && !slot && <button type="button" className="min-h-11 text-sm text-[var(--app-link)]"
        onClick={() => void navigate({ to: '/plugins/api' })}>
        {provider === 'gitlab' ? 'GitLab MR' : 'Codeup / Flow'} · {t('pipelines.apiServices')}
    </button>}
    </>
}
