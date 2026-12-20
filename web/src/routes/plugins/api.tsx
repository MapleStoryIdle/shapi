import { IndexNote } from '@/components/IndexNote'
import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Globe, Plus, RefreshCw } from 'lucide-react'
import { ApiServiceSchema, cnbPreset, shadowsApi, type ApiAdmin, type ApiService } from '@hapi/protocol/schemas'
import { PluginPage, pluginPanel } from '@/components/PluginLayout'
import { PluginSwitch } from '@/components/PluginSwitch'
import { RunnerSelect } from '@/components/RunnerSelect'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { sealCredential } from '@/lib/sealCredential'
import { useTranslation } from '@/lib/use-translation'

const button = 'inline-flex min-h-11 items-center justify-center gap-1 rounded-xl px-3 text-sm font-medium disabled:opacity-50'
const primary = button + ' bg-[var(--app-button)] text-[var(--app-button-text)]'
const field = 'min-h-11 w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 text-sm'
const hint = 'text-xs text-[var(--app-hint)]'
type Label = (zh: string, en: string) => string
const modes = (l: Label) => ({ read: l('只读', 'Read only'), confirm: l('写入逐次确认', 'Confirm each write'), write: l('长期读写', 'Read and write') })

export default function ApiServicesPage() {
    const { locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { api, baseUrl, user } = useAppContext()
    const { machines, isLoading } = useMachines(api, true)
    const [selected, choose] = useState('')
    const online = machines.filter(m => m.active)
    const machine = selected ? online.find(m => m.id === selected) : online.length === 1 ? online[0] : undefined
    return <PluginPage title={l('API 服务', 'API services')}>
        <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={choose} loading={isLoading} />
        {machine && <ServiceList key={JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine.id])} machine={machine.id} l={l} />}
    </PluginPage>
}

export function ServiceList({ machine, l }: { machine: string; l: Label }) {
    const { api, baseUrl, user } = useAppContext()
    const cache = useQueryClient()
    const key = ['api-services', baseUrl, user?.workspaceId, user?.id, machine]
    const [editing, edit] = useState<ApiService | 'new'>()
    const [busy, setBusy] = useState(false)
    const [problem, setProblem] = useState('')
    const call = async (request: ApiAdmin) => {
        const result = await api.mcpSettings(machine, { action: 'apiServices', request })
        if (!result.apiServices) throw Error()
        return result.apiServices
    }
    const query = useQuery({ queryKey: key, gcTime: 0, queryFn: () => call({ op: 'list' }), retry: false, refetchOnWindowFocus: !editing })
    const connections = useQuery({ queryKey: ['api-imports', baseUrl, user?.workspaceId, user?.id, machine], gcTime: 0,
        queryFn: () => api.getPipelineConnections(), retry: false, refetchOnWindowFocus: !editing })
    const data = query.data
    const inherited = connections.data?.inherited?.filter(s => data && !data.blockedInheritance?.includes(s.name)
        && !shadowsApi(data.services, s.name)) ?? []
    const errors = {
        document: l('未能读取接口文档，请检查文档地址和访问权限。', 'Check the API document URL and access.'),
        stale: l('配置已变动，请刷新重试', 'Settings changed. Refresh and retry.'),
        credential: l('凭据不可用，请重新选择', 'Select an available credential.'),
        duplicate: l('服务名已存在，请换个名称。', 'Service name already exists. Choose another name.'),
        expired: l('请求已失效', 'Request expired.'),
        invalid: l('请检查服务配置', 'Check service settings.')
    }
    const failed = l('操作失败，请检查 Runner 版本与连接', 'Check Runner version and connection.')
    async function send(request: ApiAdmin) {
        setBusy(true)
        setProblem('')
        try {
            const result = await call(request)
            cache.setQueryData(key, result)
            if (result.error) setProblem(errors[result.error])
            else edit(undefined)
        } catch { setProblem(failed) } finally { setBusy(false) }
    }
    const access = modes(l)
    const refresh = <button className={button} disabled={query.isFetching || busy} aria-label={l('刷新', 'Refresh')}
        onClick={() => { setProblem(''); void connections.refetch(); void query.refetch() }}><RefreshCw size={16} /></button>
    if (!data) return <div>{query.isError ? <>{failed}{refresh}</> : '…'}</div>
    const revision = data.revision
    return <>
        {(problem || query.isError) && <p role="alert" className="text-sm text-[var(--app-badge-error-text)]">{problem || failed}</p>}
        {editing ? <Editor connections={connections.data?.connections} machine={machine} l={l} service={editing === 'new' ? undefined : editing} busy={busy}
            cancel={() => { edit(undefined); setProblem('') }}
            save={service => send({ op: 'save', service, revision })}
            remove={id => send({ op: 'remove', id, revision })} /> : <>
            <div className="flex items-center gap-1">
                <span className="mr-auto text-sm font-medium">{l('本机全部项目', 'All Runner projects')} · {data.services.length + inherited.length}</span>
                {refresh}
                <button className={primary} disabled={busy} onClick={() => edit('new')}><Plus size={16} />{l('添加服务', 'Add service')}</button>
            </div>
            {data.pending.map(p => <section key={p.ticket} className={pluginPanel + ' space-y-2 p-3'}>
                <strong className="break-all text-sm">{p.service} · {l('请求写入', 'Write request')}</strong>
                <div className={hint + ' break-all'}>{p.session} · {new Date(p.expires).toLocaleTimeString()} {l('过期', 'expires')}</div>
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{p.preview}</pre>
                <div className="flex justify-end gap-2">{[false, true].map(allow =>
                    <button key={String(allow)} className={allow ? primary : button} disabled={busy || p.expires <= Date.now()}
                        onClick={() => void send({ op: 'decide', ticket: p.ticket, allow })}>
                        {allow ? l('仅允许这一次', 'Allow once') : l('拒绝', 'Deny')}
                    </button>)}</div>
            </section>)}
            {connections.isError && <p role="status" className={hint}>{l('暂时无法读取已有连接', 'Existing connections unavailable')}</p>}
            {data.services.length === 0 && !inherited.length && connections.isSuccess && <p className={hint}>{l('只需登记服务地址和认证，接口由 Agent 按需查找。', 'Register a URL and authentication. Agents discover endpoints on demand.')}</p>}
            {data.services.length + inherited.length > 0 && <div className={pluginPanel + ' divide-y divide-[var(--app-divider)]'}>
                    {inherited.map(s => <div key={s.name} className="flex items-center gap-3 px-3 py-3">
                        <Globe size={17} className="shrink-0" />
                        <div className="min-w-0 flex-1">
                            <div className="font-medium text-sm">{s.name === 'gitlab' ? 'GitLab MR' : l('云效', 'Yunxiao')}</div>
                            <span className={hint + ' block truncate'}>{s.name === 'yunxiao' && s.permission === 'write'
                                ? l('全部 OpenAPI · 按令牌权限', 'All OpenAPI operations · Token permissions')
                                : access[s.permission]} · {new URL(s.baseUrl).host}</span>
                        </div>
                        <span className={hint}>{l('继承流水线', 'From pipelines')}</span>
                    </div>)}
                    {data.services.map(s => <div key={s.id} className="flex items-center gap-3 px-3">
                        <button className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left" disabled={busy} onClick={() => edit(s)}>
                            <Globe size={19} className="shrink-0 text-[var(--app-link)]" />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-semibold">{s.name}</span>
                                <span className={hint + ' block truncate'}>{access[s.permission]} · {new URL(s.baseUrl).host}</span>
                                {data.indexes?.[s.id] && <IndexNote status={data.indexes[s.id]} />}
                            </span>
                            <ChevronRight size={15} className="shrink-0 text-[var(--app-hint)]" />
                        </button>
                        {s.enabled && <button className={button} disabled={busy} aria-label={l('同步接口 ', 'Index API ') + s.name}
                            onClick={() => void send({ op: 'index', id: s.id, revision })}><RefreshCw size={15} /></button>}
                        <PluginSwitch label={s.name} checked={s.enabled} disabled={busy}
                            onChange={enabled => void send({ op: 'save', revision, service: { ...s, enabled } })} />
                    </div>)}
                </div>}
        </>}
    </>
}

function Editor({ connections, service, machine, l, save, cancel, busy, remove }: {
    connections?: import('@hapi/protocol/schemas').PipelineConnection[]
    service?: ApiService; machine: string; l: Label; busy: boolean
    save: (service: ApiService) => Promise<void>; cancel: () => void; remove: (id: string) => Promise<void>
}) {
    const { api } = useAppContext()
    const [provider, setProvider] = useState(service?.provider)
    const [description, setDescription] = useState(service?.description ?? '')
    const [name, setName] = useState(service?.name ?? '')
    const [address, setAddress] = useState(service?.baseUrl ?? '')
    const [type, setType] = useState<ApiService['auth']['type']>(service?.auth.type ?? 'bearer')
    const [header, setHeader] = useState(service?.auth.type === 'header' ? service.auth.header : 'X-API-Key')
    const [ref, setRef] = useState(service && service.auth.type !== 'none' ? service.auth.credentialId : '')
    const [mode, setMode] = useState(service?.permission ?? 'write')
    const [saving, setSaving] = useState(false)
    const [problem, setProblem] = useState('')
    const [deleting, setDeleting] = useState(false)
    const [id] = useState(() => service?.id ?? crypto.randomUUID())
    const vault = useQuery({ queryKey: ['api-vault', machine, id], gcTime: 0, retry: false, enabled: type !== 'none',
        queryFn: () => api.credentialAction(machine, { action: 'status' }), refetchOnWindowFocus: false })
    const data = vault.data?.ok ? vault.data : null
    const candidates = data?.entries.filter(e => e.kind !== 'database' && e.plugin === 'api' && e.scope === 'machine'
        && e.kind === (type === 'basic' ? 'login' : 'token') && (!e.expiresAt || e.expiresAt > Date.now())) ?? []
    const registered = candidates.find(c => c.id === ref)
    const secret = type !== 'none' && !ref
    const defaultName = URL.canParse(address) ? new URL(address).hostname.replace(/^\[::1\]$/, 'localhost').slice(0, 80) : ''
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const value = (key: string) => String(form.get(key) ?? '').trim()
        let docs = value('docs')
        if (/^https?:\/\//i.test(docs)) {
            const prefix = address.trim().replace(/\/+$/, '') + '/'
            if (!docs.startsWith(prefix)) return setProblem(l('文档地址需位于服务地址下。', 'Use a document under this base URL.'))
            docs = '/' + docs.slice(prefix.length)
        }
        const parsed = ApiServiceSchema.safeParse({ id, name: name.trim() || defaultName, baseUrl: address, provider, description: description.trim(),
            docs: docs || undefined, enabled: service?.enabled ?? true, permission: mode,
            auth: type === 'none' ? { type } : { type, credentialId: ref || id, ...(type === 'header' && { header }) } })
        if (!parsed.success) return setProblem(l('检查名称、HTTPS 地址、请求头和文档路径。', 'Check name, HTTPS URL, header and docs path.'))
        setSaving(true)
        setProblem('')
        try {
            const entry = parsed.data
            if (secret && entry.auth.type !== 'none') {
                if (!data) throw Error()
                const alias = 'api-' + crypto.randomUUID().slice(0, 8)
                const binding = { plugin: 'api', scope: 'machine' as const, root: '', env: 'api', alias, isDefault: false, production: false, expiresAt: null }
                const sealed = await sealCredential(data.publicKey, data.revision, type === 'basic'
                    ? { ...binding, kind: 'login', username: value('username'), password: String(form.get('secret')) }
                    : { ...binding, kind: 'token', token: value('secret') })
                const result = await api.credentialAction(machine, sealed)
                if (!result.ok) throw Error()
                const created = result.entries.find(e => e.alias === alias && e.plugin === 'api')
                if (!created) throw Error()
                entry.auth.credentialId = created.id
                setRef(created.id)
                await vault.refetch()
            }
            await save(entry)
        } catch { setProblem(l('保存凭据失败，请检查 HTTPS 和凭据状态。', 'Check HTTPS and credentials.')) }
        finally { setSaving(false) }
    }
    const legacy = service && service.permission !== 'write'
    const cnb = provider === 'cnb'
    return <form onSubmit={submit} autoComplete="off" className={pluginPanel + ' p-4 text-sm'}>
        <fieldset key={provider} disabled={busy || saving} className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <strong>{service ? l('编辑服务', 'Edit service') : l('添加服务', 'Add service')}</strong>
                {!service && (['gitlab', 'yunxiao', 'cnb'] as const).map(key => {
                    const conn = connections?.find(c => c.provider === key && !c.slot)
                    const isCnb = key === 'cnb'
                    const gitlab = key === 'gitlab'
                    const host = conn?.baseUrl ?? (gitlab ? 'https://gitlab.com' : 'https://openapi-rdc.aliyuncs.com')
                    return <button key={key} type="button" aria-pressed={provider === key} className="min-h-11 text-xs text-[var(--app-link)] aria-pressed:font-bold" onClick={() => {
                        setProvider(key)
                        setName(key)
                        setRef('')
                        setProblem('')
                        if (isCnb) {
                            setAddress(cnbPreset.baseUrl)
                            setDescription(cnbPreset.description)
                            setType('bearer')
                            return
                        }
                        setAddress(host.replace(/\/+$/, '') + (gitlab ? '/api/v4' : ''))
                        setHeader(gitlab ? 'PRIVATE-TOKEN' : 'x-yunxiao-token')
                        setDescription(gitlab ? 'GitLab MR' : 'Codeup / Flow' + (conn?.organizationId ? ' · organizationId=' + conn.organizationId : ''))
                        setType('header')
                    }}>{isCnb ? 'CNB' : conn ? l('导入地址', 'Import URL') + ' · ' + key : gitlab ? 'GitLab' : l('云效', 'Yunxiao')}</button>
                })}
            </div>
            <input readOnly={cnb} required aria-label="Base URL" type="url" className={field} placeholder="https://api.example.com/v1"
                value={address} onChange={e => setAddress(e.target.value)} />
            <input aria-label={l('服务名称', 'Name')} className={field} placeholder={defaultName || l('服务名（默认使用域名）', 'Name (defaults to host)')}
                value={name} onChange={e => setName(e.target.value)} />
            <div className={legacy ? 'grid grid-cols-2 gap-2' : undefined}>
                <select disabled={cnb} className={field} aria-label={l('认证', 'Authentication')} value={type}
                    onChange={e => { setRef(''); setType(e.target.value as typeof type) }}>
                    <option value="none">{l('无需认证', 'No auth')}</option><option value="bearer">Bearer</option>
                    <option value="header">API Key</option><option value="basic">Basic</option>
                </select>
                {legacy && <select className={field} aria-label={l('原权限', 'Existing access')} value={mode} onChange={e => setMode(e.target.value as typeof mode)}>
                    {Object.entries(modes(l)).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
                </select>}
            </div>
            {type === 'header' && <input className={field} name="header" required aria-label="Header"
                value={header} onChange={event => setHeader(event.target.value)} />}
            {type !== 'none' && (ref || candidates.length > 0) && <select className={field} value={ref} aria-label={l('统一凭据', 'Credential')} onChange={e => setRef(e.target.value)}>
                <option value="">{l('新建统一凭据', 'New credential')}</option>
                {ref && !registered && <option value={ref} disabled>{l('凭据不可用', 'Credential unavailable')}</option>}
                {candidates.map(e => <option key={e.id} value={e.id}>{e.alias} · {e.env}</option>)}
            </select>}
            {secret && type === 'basic' && <input className={field} name="username" required placeholder={l('用户名', 'Username')} />}
            {secret && <input className={field} name="secret" type="password" autoComplete="new-password" required placeholder={type === 'basic' ? l('密码', 'Password') : 'Token'} />}
            <details className="space-y-2" open={!!(service?.docs || service?.description)}>
                <summary className="cursor-pointer py-2">{l('用途和接口文档（可选）', 'Keywords and API docs (optional)')}</summary>
                <input name="description" className={field} maxLength={180} value={description} onChange={e => setDescription(e.target.value)}
                    placeholder={l('用途或关键词', 'Description or keywords')} />
                <input className={field} name="docs" defaultValue={service?.docs ?? (cnb ? cnbPreset.docs : undefined)} placeholder={l('文档路径（默认自动查找）', 'Docs path (auto-detect)')} />
            </details>
            {type !== 'none' && (vault.isError || vault.data?.ok === false) &&
                <p role="alert">{l('读取凭据失败，请检查 Runner。', 'Could not load credentials. Check the Runner.')}</p>}
            <p className={hint}>{mode === 'write' ? l('所有项目的托管会话均可直接写入，直到撤销。', 'Managed sessions can write across projects until revoked.')
                : l('以 HTTP 方法区分读写。只读仅开放 GET 和 HEAD。', 'Read-only permits GET and HEAD only.')}</p>
            {problem && <p role="alert">{problem}</p>}
            <div className="flex flex-wrap justify-end gap-1">
                {service && <button type="button" className={button + ' mr-auto text-[var(--app-badge-error-text)]'}
                    onClick={() => deleting ? void remove(service.id) : setDeleting(true)}>
                    {deleting ? l('确认删除', 'Confirm removal') : l('删除', 'Delete')}</button>}
                <button type="button" className={button} onClick={cancel}>{l('取消', 'Cancel')}</button>
                <button className={primary} disabled={type !== 'none' && (!data || (!!ref && !registered))}>
                    {l('保存', 'Save')}</button>
            </div>
        </fieldset>
    </form>
}
