import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { LogSourceSchema, type CliPluginAdmin, type CliPluginSummary, type LogSource } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { ErrorNotice } from '@/components/ui/Feedback'
import { button, field, FormSelect, linkButton, primary } from '@/components/ui/FormControls'
import { StatusLabel } from '@/components/ui/StatusLabel'
import type { Machine } from '@/types/api'
import { usePluginBindings } from './usePluginBindings'

function target(s: LogSource) {
    return { root: s.root, business: s.business ?? 'default', environment: s.environment, source: s.source }
}

type Props = {
    item: CliPluginSummary
    machine: Machine
    close: () => void
    submit: (request: CliPluginAdmin) => void
    busy: boolean
    failed: boolean
}

export function LogBindings(props: Props) {
    const { item, machine, close, busy, failed, submit } = props
    const { api } = useAppContext()
    const { locale, t } = useTranslation()
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    const sources = item.logSources ?? []
    const [edit, setEdit] = useState<LogSource | 'new' | undefined>(sources.length ? undefined : 'new')
    const [savingCredential, setSavingCredential] = useState(false)
    const [remove, setRemove] = useState<LogSource>()
    const selected = { pluginId: 'logs' as const, expectedRevision: item.revision }
    const probe = useMutation({
        retry: false, gcTime: 0,
        mutationFn: async (source: LogSource) => {
            const reply = await api.mcpSettings(machine.id, { action: 'cliPlugins',
                request: { ...selected, op: 'testLogs', target: target(source) } })
            return reply.logTest ?? 'failed'
        }
    })
    const title = edit && edit !== 'new' ? l('编辑日志源', 'Edit log source') : l('日志源', 'Log sources')
    return <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={title}
        busy={busy || savingCredential} inputDialog desktopClassName="max-w-lg">
        {edit ? <LogEditor {...props} initial={edit === 'new' ? undefined : edit}
            onCredentialBusy={setSavingCredential} back={sources.length ? () => setEdit(undefined) : close} /> : <>
            <fieldset disabled={busy || probe.isPending} className="grid min-w-0 gap-3 px-1 pb-2">
                {sources.map(s => <section key={JSON.stringify(target(s))} className="min-w-0 rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                        <strong className="min-w-0 [overflow-wrap:anywhere]">{s.source}</strong>
                        <StatusLabel tone={s.scope === 'machine' ? 'active' : 'muted'}>
                            {s.scope === 'machine' ? l('Runner 共享', 'Runner-wide') : l('仅项目', 'Project only')}
                        </StatusLabel>
                    </div>
                    <p className="mt-1 text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{s.business ?? 'default'} · {s.environment} · {s.provider}</p>
                    {s.root && <p className="mt-1 break-all text-xs">{s.root}</p>}
                    <p className="mt-2 break-all text-xs">{s.origin}</p>
                    <p className="mt-1 line-clamp-2 break-all font-mono text-xs text-[var(--app-hint)]">{s.container ?? s.query}</p>
                    {probe.variables === s && !probe.isPending && <div role="status" className="mt-2">
                        {probe.data === 'ok' ? <StatusLabel tone="success">{l('连接正常', 'Connected')}</StatusLabel> :
                            <StatusLabel tone="error">{probe.data === 'disabled' ? l('MCP 或读取工具已停用', 'MCP or plugin reads disabled')
                                : l('测试失败，请检查服务、凭据和 Runner 版本', 'Check service, credentials and Runner version')}</StatusLabel>}
                    </div>}
                    <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--app-divider)] pt-1">
                        <button type="button" className={button + ' mr-auto text-[var(--app-badge-error-text)]'} onClick={() => setRemove(s)}
                            aria-label={l('移除 ', 'Remove ') + s.source}><Trash2 size={16} /></button>
                        <button type="button" className={button} disabled={item.status !== 'enabled'} onClick={() => probe.mutate(s)}>
                            {probe.variables === s && probe.isPending && <LoaderCircle size={16} className="motion-safe:animate-spin" />}
                            {l('测试连接', 'Test connection')}
                        </button>
                        <button type="button" className={linkButton} onClick={() => setEdit(s)}>{l('编辑', 'Edit')}</button>
                    </div>
                </section>)}
                {failed && <ErrorNotice>{l('变更未确认，请刷新核对', 'Change not confirmed. Refresh to verify.')}</ErrorNotice>}
                <button type="button" className={primary} disabled={sources.length >= 32} onClick={() => setEdit('new')}>
                    <Plus size={16} />{l('添加日志源', 'Add log source')}
                </button>
            </fieldset>
            {remove && <ConfirmDialog isOpen destructive title={l('移除日志源？', 'Remove log source?')}
                description={[remove.business ?? 'default', remove.environment, remove.source, remove.root || l('此 Runner 所有项目', 'All projects on this Runner')].join(' · ')}
                confirmLabel={l('移除', 'Remove')} confirmingLabel={t('loading')} isPending={busy}
                onClose={() => setRemove(undefined)} onConfirm={async () => submit({ ...selected, op: 'removeLogs', ...target(remove) })} />}
        </>}
    </BottomDrawer>
}

function LogEditor({ initial, item, machine, busy, failed, submit, back, onCredentialBusy }: Props & {
    initial?: LogSource; back: () => void; onCredentialBusy: (busy: boolean) => void
}) {
    const { locale, t } = useTranslation()
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    const [provider, setProvider] = useState<LogSource['provider']>(initial?.provider ?? 'docker')
    const [environment, setEnvironment] = useState<string>(initial?.environment ?? 'test')
    const [root, setRoot] = useState(initial?.root ?? '')
    const [shared, setShared] = useState(!initial?.root)
    const [problem, setProblem] = useState<string>()
    const [origin, setOrigin] = useState(initial?.origin ?? '')
    const bindings = usePluginBindings(machine, true, l)
    useEffect(() => onCredentialBusy(bindings.busy), [bindings.busy, onCredentialBusy])
    const credential = bindings.selected.logs ?? initial?.credentialId ?? ''
    const eligible = bindings.entries.filter(e => e.kind === 'token' && !e.production && e.plugin === 'logs' &&
        (e.scope === 'machine' || !shared && e.root === root.trim()) && (e.expiresAt ?? Infinity) > Date.now())
    const unavailable = !!credential && !eligible.some(e => e.id === credential)
    const keepSharedToken = () => {
        if (!eligible.some(e => e.id === credential && e.kind !== 'database' && e.scope === 'machine')) bindings.select('logs', '')
    }
    const required = provider === 'portainer' || provider === 'grafana'
    return <>
        {bindings.editor}
        {bindings.error}
        <form hidden={!!bindings.editor} onChange={() => setProblem(undefined)} onSubmit={event => {
            event.preventDefault()
            if (bindings.editor || busy || unavailable) return
            const form = new FormData(event.currentTarget)
            const read = (key: string) => form.get(key)?.toString().trim()
            const binding = LogSourceSchema.safeParse({
                source: read('source'), business: read('business') || 'default', container: read('container'), environment,
                ...(shared ? { scope: 'machine', root: '' } : { scope: 'project', root: root.trim() }),
                origin: origin.trim().replace(/\/$/, ''), provider, credentialId: credential || undefined,
                query: provider === 'loki' || provider === 'grafana' ? read('query') : undefined,
                datasourceUid: provider === 'grafana' ? read('datasourceUid') : undefined,
                endpoint: provider === 'portainer' ? Number(read('endpoint')) : undefined
            })
            if (!binding.success) return setProblem(l('请核对项目、业务、环境和地址，仅支持 HTTPS 或内网/本机地址。', 'Check the project, business, environment and origin.'))
            const key = JSON.stringify(target(binding.data))
            if (item.logSources?.some(s => s !== initial && JSON.stringify(target(s)) === key)) {
                return setProblem(l('该范围内已有相同业务和环境的同名日志源，请修改别名。', 'This source already exists in this scope. Choose a different alias.'))
            }
            submit({ op: 'bindLogs', pluginId: 'logs', expectedRevision: item.revision,
                binding: binding.data, ...(initial && { replace: target(initial) }) })
        }}>
            <fieldset disabled={busy || bindings.busy} className="min-w-0 space-y-3 px-1 pb-2 text-sm [&_label]:block [&_label]:min-w-0 [&_label]:space-y-1">
                <FormSelect value={provider} onChange={e => {
                    setProvider(e.target.value as typeof provider)
                    bindings.select('logs', '')
                }} aria-label={l('来源', 'Provider')}>
                    <option value="docker">Docker</option><option value="portainer">Portainer</option>
                    <option value="loki">Loki</option><option value="grafana">Grafana（Loki）</option>
                </FormSelect>
                <label>{l('适用范围', 'Source scope')}<FormSelect value={shared ? 'machine' : 'project'} onChange={e => {
                    setShared(e.target.value === 'machine')
                    keepSharedToken()
                }}>
                    <option value="machine">{l('此 Runner 所有项目', 'All projects on this Runner')}</option>
                    <option value="project">{l('指定项目', 'One project')}</option>
                </FormSelect></label>
                {!shared && <label>{l('项目绝对路径', 'Absolute project path')}<input required className={field} value={root} onChange={e => { setRoot(e.target.value); keepSharedToken() }} /></label>}
                <div className="grid grid-cols-2 gap-2">
                    <label>{l('业务', 'Business')}<input name="business" defaultValue={initial?.business} className={field} placeholder="default" /></label>
                    <label>{l('环境', 'Environment')}<FormSelect name="environment" value={environment} onChange={e => setEnvironment(e.target.value)}>
                        <option value="dev">dev</option><option value="test">test</option><option value="qa">qa</option><option value="staging">staging</option>
                    </FormSelect></label>
                </div>
                <label>{l('日志源别名', 'Source alias')}<input name="source" defaultValue={initial?.source} required className={field} placeholder="orders-test" /></label>
                <label>{l('只读服务地址', 'Read-only origin')}<input type="url" required name="origin" value={origin}
                    onChange={e => { setOrigin(e.target.value); if (credential) bindings.select('logs', '') }} className={field} placeholder="https://logs.test.example" /></label>
                {(provider === 'docker' || provider === 'portainer')
                    ? <label>{l('容器名或 ID', 'Container name or ID')}<input name="container" defaultValue={initial?.container} required className={field} /></label>
                    : <>
                        <label>{l('固定 Loki 标签选择器', 'Fixed Loki label selector')}<input name="query" defaultValue={initial?.query} required className={field} placeholder={'{service="orders"}'} /></label>
                        {provider === 'grafana' && <label>{l('Grafana 数据源 UID', 'Grafana datasource UID')}<input name="datasourceUid" defaultValue={initial?.datasourceUid} required className={field} /></label>}
                    </>}
                {provider === 'portainer' && <label>Endpoint ID<input type="number" min={1} name="endpoint" defaultValue={initial?.endpoint} required className={field} /></label>}
                <label>{l('日志凭据', 'Credential · logs token')}
                    <FormSelect name="credential" required={required} value={credential}
                        onChange={e => bindings.select('logs', e.target.value)}>
                        <option value="">{!required ? l('无需凭据', 'None') : shared ? l('请选择 Runner 共享凭据', 'Select a Runner-wide token') : l('请选择', 'Select')}</option>
                        {unavailable && <option disabled value={credential}>{l('原凭据不可用', 'Original credential unavailable')}</option>}
                        {eligible.map(e => <option key={e.id} value={e.id}>{e.alias} · {e.env}</option>)}
                    </FormSelect>
                </label>
                {bindings.add({ plugin: 'logs', kind: 'token', root: shared ? undefined : root.trim() })}
                <label className="flex! min-h-11 items-center gap-3"><input key={JSON.stringify([origin, credential, provider, shared, root])}
                    required type="checkbox" className="size-5 shrink-0 accent-[var(--app-link)]" />
                    {l('确认仅连接非生产服务，所选凭据将发送至此地址', 'Non-production only. Send the selected token to this origin.')}</label>
                {problem && <ErrorNotice>{problem}</ErrorNotice>}
                {failed && <ErrorNotice>{l('保存未确认，请检查重复来源和凭据范围，刷新后核对。', 'Save not confirmed. Check for conflicts and credential scope, then refresh.')}</ErrorNotice>}
                <div className="flex justify-end gap-2">
                    <button type="button" className={button} onClick={back}>{t('button.cancel')}</button>
                    <button type="submit" className={primary} disabled={unavailable}>{initial ? l('保存修改', 'Save changes') : l('添加日志源', 'Add log source')}</button>
                </div>
            </fieldset>
        </form>
    </>
}
