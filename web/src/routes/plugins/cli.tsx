import { EmptyState, ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { field, FormSelect, primary } from '@/components/ui/FormControls'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, ListFilter, LoaderCircle, RefreshCw, Search, ShieldCheck, X } from 'lucide-react'
import { ToolAuditDrawer } from '@/components/ToolAuditDrawer'
import { CliPluginRoutingSchema, DiscoveryHintsSchema } from '@hapi/protocol/schemas'
import { ApiError } from '@/api/client'
import type { CliApprovalFailure, CliPluginAdmin, CliPluginSummary, DatabaseWritePreview } from '@hapi/protocol/schemas'
import { CliGlyph, CliPluginCard, button, cliCardName, cliCategory, cliDescription, secondary } from '@/components/CliPluginCard'
import { PluginPage, pluginPanel } from '@/components/PluginLayout'
import { RunnerSelect } from '@/components/RunnerSelect'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import type { Machine } from '@/types/api'
import { LogBindings } from './LogSources'
import { usePluginBindings } from './usePluginBindings'

const check = 'flex min-h-11 cursor-pointer items-center gap-3 text-sm [&>input]:size-5 [&>input]:shrink-0 [&>input]:accent-[var(--app-link)]'
type ApprovalTarget = { bulk: 'imports' | 'candidates'; items: CliPluginSummary[] } | { bulk: false; item: CliPluginSummary }
function useLabels() {
    const { locale } = useTranslation()
    return useCallback((zh: string, en: string) => locale === 'zh-CN' ? zh : en, [locale])
}

function approvalMessage(l: ReturnType<typeof useLabels>, failure: CliApprovalFailure): string {
    const phase = failure.phase === 'help' ? l('帮助检查', 'Help check') : l('版本检查', 'Version check')
    const exit = failure.exitCode
    switch (failure.code) {
        case 'PLUGIN_EXITED': return exit === undefined
            ? phase + l('被中断，请检查 CLI 是否能正常启动。', ' was interrupted. Check that the CLI can start.')
            : phase + l('失败（退出码 ' + exit + '），请检查 CLI 和适配器的运行环境。',
                ' failed (exit code ' + exit + '). Check the CLI and adapter environment.')
        case 'PLUGIN_TIMEOUT': return phase + l('超时，请检查 CLI 启动耗时或是否等待输入。', ' timed out. Check startup time and interactive prompts.')
        case 'RESULT_TOO_LARGE': return phase + l('输出过长，请精简命令输出。', ' produced too much output. Reduce command output.')
        case 'INVALID_OUTPUT': return l('输出与指定格式不符，请检查配置或使用自动识别。', 'Output format mismatch. Check the manifest or use auto detection.')
        case 'INVALID_VERSION': return l('未识别到版本号，请检查版本命令是否返回如 1.2.3 的版本。', 'Invalid version. Check that the version command returns a version like 1.2.3.')
        case 'MANIFEST_REQUIRED': return l('未识别到支持的命令，请使用配置模板接入。', 'No supported commands found. Use a manifest.')
        case 'JSON_REQUIRED': return l('自动接入需要 --json，请改用配置模板。', 'Auto-import needs --json. Use a manifest.')
        case 'STALE': return l('授权信息已过期，请刷新列表后重新审核。', 'Approval is stale. Refresh and review again.')
        case 'SOURCE_CHANGED': return l('程序或配置已变更，请刷新后重新审核。', 'Program or manifest changed. Refresh and review again.')
        case 'SOURCE_UNAVAILABLE': return l('无法读取或启动 CLI，请检查安装路径、配置和执行权限。', 'Cannot load or start the CLI. Check its path, manifest and permissions.')
        case 'CONFLICT': return l('发现多个同名 CLI，请只保留一个安装来源。', 'Multiple installations found. Keep one source.')
        case 'BUSY': return l('Runner 正在检查其他命令，请稍后重试。', 'Runner is busy. Try again shortly.')
        case 'OFFLINE': return l('Runner 已离线，请重新连接。', 'Runner is offline. Reconnect and try again.')
        case 'INVALID_CREDENTIAL': return l('凭证不匹配或已过期，请重新选择有效凭证。', 'Credential mismatch or expiry. Select a valid credential.')
        case 'PLUGIN_LIMIT': return l('已达 128 个外部插件上限，请先移除不用的插件。', '128 external plugins registered. Remove unused ones first.')
        case 'SAVE_FAILED': return l('无法保存授权，请检查 Runner 的磁盘空间和写入权限。', 'Cannot save approval. Check Runner disk space and write permissions.')
        case 'UNAVAILABLE': return l('Runner 未返回授权详情，请刷新列表核对结果。', 'No approval details from Runner. Refresh to check the result.')
    }
}

function requestFailure(l: ReturnType<typeof useLabels>, error: unknown) {
    if (error instanceof ApiError) {
        if (error.status === 409) return approvalMessage(l, { code: 'OFFLINE' })
        if (error.status === 401 || error.status === 403) return l('没有管理权限，请重新登录并核对工作区。', 'Sign in and check workspace permissions.')
        if (error.status === 400) return l('授权参数无效，请刷新后重新选择。', 'Invalid approval request. Refresh and select again.')
        if (error.status === 503) return l('Hub 未收到有效的 Runner 响应，请检查连接和版本。', 'No valid Runner response. Check connectivity and versions.')
    }
    return l('未确认授权结果，请检查连接并刷新列表。', 'Approval not confirmed. Check connectivity and refresh.')
}

const exampleManifest = {
    schemaVersion: 1, pluginId: 'sample', executable: '/opt/tools/sample', category: 'build',
    adapter: 'native-argv-v1', versionArgv: [],
    actions: [{
        id: 'run', title: 'Native CLI', intents: ['sample'], risk: 'native',
        argvPrefix: [], helpArgv: [], inputs: [], result: { format: 'auto' }
    }]
}

const noPlugins: CliPluginSummary[] = []
type Origin = 'all' | CliPluginSummary['origin']
const normalize = (value: string) => value.normalize('NFKC').toLowerCase()

function isNative(item: CliPluginSummary) {
    return !!item.importRequest?.nativeOnly || !item.commandAccess && item.actions.some(action => action.nativePrefix !== undefined)
}

function wholeAccess(item: CliPluginSummary) {
    return item.commandAccess?.canUseLocalLogin && !item.credentialId ? item.commandAccess : undefined
}

function Source({ item }: { item: CliPluginSummary }) {
    const l = useLabels()
    const access = wholeAccess(item)
    const source = access?.requiresOriginal || access?.nativeSource ? access.alternative : undefined
    return <div className="flex min-w-0 items-start gap-3">
        <CliGlyph item={item} />
        <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
            <strong>{item.pluginId}</strong>
            {item.importRequest && <div className={secondary}>{l('申请会话：', 'Session: ')}{item.importRequest.sessionId}</div>}
            {item.mcp && <div className={cn('py-2 text-xs', secondary)}>{item.mcp.serverName} · {item.mcp.transport}<br />{item.configPath}</div>}
            {item.skill && <div className={cn('py-2 text-xs', secondary)}>{item.skill.name} · {item.skill.flavor} · {item.skill.source}<br />{item.configPath}</div>}
            {item.hints && <div className="mt-1 text-xs">{l('检索建议', 'Search hints')} · {item.hints.summary}<br />{item.hints.aliases.join(' · ')}</div>}
            {item.path && !item.mcp && !item.skill && <details className={cn('text-xs leading-5', secondary)}>
                <summary className="min-h-11 cursor-pointer py-3">{source?.path ?? item.path}</summary>
                <code>SHA256 {source?.sha256 ?? item.sha256}</code>
                {item.configPath && <div>{item.configPath}</div>}
            </details>}
            <p className={cn('mt-1 text-xs', secondary)}>{access || item.importRequest?.nativeOnly || item.importRequest?.allowedCommands
                ? l('全部命令', 'All commands') : item.actions.map(a => a.nativePrefix ? a.title + ' · ' + [...a.nativePrefix, '…'].join(' ') : a.title).join(l('、', ', '))}</p>
        </div>
    </div>
}

function Approval({ target, machine, submit, close, busy, failure, progress, remove }: {
    target: ApprovalTarget; machine: Machine; submit: (requests: CliPluginAdmin[]) => void; close: () => void
    busy: boolean; failure?: string; progress: string; remove: (item: CliPluginSummary) => void
}) {
    const l = useLabels()
    const item = target.bulk ? undefined : target.item
    const access = item && wholeAccess(item)
    const original = access?.requiresOriginal || access?.nativeSource ? access.alternative : undefined
    const unavailable = !!(access?.requiresOriginal || access?.nativeSource) && !original
    const native = !!item && isNative(item)
    const items = target.bulk ? target.items : [target.item]
    const full = !!access || items.some(row => row.importRequest?.allowedCommands || row.importRequest?.nativeOnly)
    const imports = target.bulk === 'imports'
    const bindings = usePluginBindings(machine, items.some(row => !!row.credentialKind), l)
    const title = imports ? l('批量审核接入', 'Review import requests')
        : target.bulk ? l('信任新 CLI', 'Trust new CLIs') : (item?.skill ? 'Skill · ' : item?.mcp ? l('外部 MCP · ', 'External MCP · ') : l('授权 · ', 'Authorize · ')) + target.item.pluginId
    return <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={title}
        busy={busy || bindings.busy} inputDialog desktopClassName="max-w-md" bodyClassName="px-0.5 pb-1">
        {bindings.editor}
        {bindings.error}
        <form hidden={!!bindings.editor} onSubmit={event => {
            event.preventDefault()
            if (unavailable || bindings.editor) return
            const data = new FormData(event.currentTarget)
            submit(items.map(row => ({
                op: 'enable', pluginId: row.pluginId, expectedRevision: row.revision, days: Number(data.get('days')),
                ...(target.bulk === 'candidates' && { newOnly: true }),
                ...((native || row.importRequest?.allowedCommands) && { native: true }),
                ...(access && { wholeCli: { useLocalLogin: data.has('nativeLogin'), nativeSource: original?.key } }),
                ...(!access && data.has('nativeLogin') && { nativeLogin: true }),
                ...(row.mcp && { mcp: true }),
                ...(row.skill && { skill: true }),
                ...(row.importRequest && { importTicket: row.importRequest.ticket }),
                followUpdates: !target.bulk && data.has('follow'),
                credentialId: data.get('credential-' + row.pluginId)?.toString() || undefined
            })))
        }}>
            <fieldset className="min-w-0 space-y-4" disabled={busy}>
                <div className={pluginPanel + ' space-y-3 p-3'}>
                    {items.map(row => <div key={row.pluginId} className="space-y-2">
                        <Source item={row} />
                        {row.credentialKind && <label className="block space-y-1.5 text-sm font-medium">
                            <span>{l('凭证', 'Credential')} · {row.credentialKind}</span>
                            <FormSelect name={'credential-' + row.pluginId} required
                                value={bindings.selected[row.pluginId] ?? row.credentialId ?? ''}
                                onChange={e => bindings.select(row.pluginId, e.target.value)}>
                                <option value="">{l('选择凭证', 'Select credential')}</option>
                                {bindings.entries.map(e => e.kind !== 'database' && e.kind === row.credentialKind && e.plugin === row.pluginId
                                    && !e.production
                                    && (e.expiresAt === null || e.expiresAt > Date.now())
                                    ? <option key={e.id} value={e.id}>{e.alias} · {e.env} · {e.scope === 'machine' ? l('本机', 'Runner') : e.root}</option> : null)}
                            </FormSelect>
                        </label>}
                        {row.credentialKind && bindings.add({ plugin: row.pluginId, kind: row.credentialKind })}
                    </div>)}
                </div>
                {unavailable && <ErrorNotice>{l('未找到可用的原生程序，请检查安装路径。', 'No eligible native executable. Check the installation path.')}</ErrorNotice>}
                {item?.skill ? <p className={cn('text-sm', secondary)}>
                    {l('仅提供技能名称、简介和文件位置，不代执行脚本。', 'List the Skill and its file location without running scripts.')}
                    {item.skill.root && <span className="block break-all">{item.skill.root}</span>}
                </p> : item?.mcp ? <p className={cn('text-sm', secondary)}>
                    {l('仅在此 Runner 的记忆搜索中展示服务。Agent 直连原 MCP，权限由原服务管理。',
                        'List in memory search on this Runner. Agents connect directly. The original server controls permissions.')}
                </p> : native || full ? <p className="text-sm font-medium text-[var(--app-badge-error-text)]">
                    {full || item?.actions.some(a => !a.nativePrefix?.length)
                        ? l('所有项目可执行此 CLI 的任意命令，包括写入和删除。', 'All projects can run any CLI command, including writes and deletes.')
                        : l('所有项目可在所列命令后传入任意参数，可能包含写操作。', 'All projects can pass any arguments after these prefixes, including write options.')}
                </p> : <>
                    <p className={cn(secondary, 'text-sm')}>{l('启用此 Runner 所有项目的全部所列操作。凭证范围不变。',
                        'Enable all listed actions across this Runner. Credential scopes stay unchanged.')}</p>
                </>}
                {item && !unavailable && (full || item.nativeLogin !== undefined) && <label className={check}>
                    <input type="checkbox" name="nativeLogin" defaultChecked={access?.useLocalLogin ?? item.nativeLogin} />
                    {l('使用 Runner 用户主目录和本机登录态', 'Use the Runner home and local sign-in')}
                </label>}
                <label className="block space-y-1.5 text-sm font-medium">
                    <span>{item?.mcp || item?.skill ? l('展示时长', 'Listing duration') : l('信任时长', 'Trust duration')}</span>
                    <FormSelect name="days" defaultValue="0">
                        <option value="0">{item?.mcp || item?.skill ? l('长期展示', 'Until disabled') : l('永久信任', 'Until revoked')}</option>
                        {[1, 7, 30, 90].map(n => <option key={n} value={n}>{n + l(' 天', ' days')}</option>)}
                    </FormSelect>
                </label>
                {item?.path && !item.mcp && !item.skill && <label className={check}>
                    <input type="checkbox" name="follow" defaultChecked={!access && item.followUpdates} />
                    {l('信任此路径的后续版本', 'Trust future versions at this path')}
                </label>}
                {failure && <ErrorNotice>{failure}</ErrorNotice>}
                <button className={primary + ' w-full'} type="submit" disabled={unavailable}>
                    {busy ? <LoaderCircle className="motion-safe:animate-spin" size={18} aria-hidden /> : <ShieldCheck size={18} aria-hidden />}
                    {busy && progress ? progress : imports
                        ? l('审核通过并启用 ' + items.length + ' 个 CLI', 'Approve and enable ' + items.length + ' CLIs')
                        : target.bulk ? l('信任并启用 ' + items.length + ' 个 CLI', 'Trust and enable ' + items.length + (items.length === 1 ? ' CLI' : ' CLIs'))
                        : item?.mcp || item?.skill ? l('登记并展示', 'List reference') : l('信任并启用', 'Trust and enable')}
                </button>
                {item?.importRequest && <button type="button" className={cn(button, 'w-full text-[var(--app-badge-error-text)]')}
                    onClick={() => submit([{ op: 'rejectImport', pluginId: item.pluginId, expectedRevision: item.revision,
                        importTicket: item.importRequest!.ticket }])}>{l('拒绝接入', 'Reject import')}</button>}
                {item?.expires !== undefined && item.origin === 'external' && <button type="button"
                    className={cn(button, 'w-full text-[var(--app-badge-error-text)]')} onClick={() => remove(item)}>{l('删除插件', 'Delete plugin')}</button>}
            </fieldset>
        </form>
    </BottomDrawer>
}

function ProfileEditor({ item, busy, failed, close, submit }: {
    item: CliPluginSummary; busy: boolean; failed: boolean; close: () => void; submit: (request: CliPluginAdmin) => void
}) {
    const l = useLabels()
    const [invalid, setInvalid] = useState(false)
    const selected = { op: 'setProfile' as const, pluginId: item.pluginId, expectedRevision: item.revision,
        expectedProfileRevision: item.profileRevision }
    return <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={item.pluginId}
        subtitle={l('仅用于检索，不改变执行授权。', 'Discovery only. Execution permissions stay unchanged.')}
        busy={busy} inputDialog desktopClassName="max-w-md">
        <form className="space-y-3" onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const aliases = String(data.get('aliases')).split(/[,，、\n]/).map(s => s.trim()).filter(Boolean)
            const hints = DiscoveryHintsSchema.safeParse({ summary: data.get('summary'), aliases: [...new Set(aliases)] })
            setInvalid(!hints.success)
            if (hints.success) submit({ ...selected, hints: hints.data })
        }}>
            <label className="block text-sm">{l('插件能力说明', 'Product description')}
                <textarea name="summary" required maxLength={160} rows={4} defaultValue={item.hints?.summary ?? item.description}
                    className={cn(field, 'mt-1')} />
            </label>
            <label className="block text-sm">{l('检索别名', 'Search aliases')}
                <input name="aliases" className={cn(field, 'mt-1')} defaultValue={item.hints?.aliases.join('、')}
                    placeholder={l('最多 8 个，用逗号分隔', 'Up to 8, separated by commas')} />
            </label>
            {invalid && <ErrorNotice>{l('请使用公开的简短说明和别名，不含敏感信息或特殊符号。', 'Use short public descriptions and aliases without secrets or special characters.')}</ErrorNotice>}
            {failed && <ErrorNotice>{l('保存失败，请刷新插件列表后重试。', 'Could not save. Refresh the plugin list and retry.')}</ErrorNotice>}
            <div className="flex justify-between gap-2">
                <button type="button" disabled={busy} className={cn(button, secondary)}
                    onClick={() => submit({ ...selected, hints: null })}>{l('恢复默认', 'Reset to default')}</button>
                <button type="submit" disabled={busy} className={primary}>{l('保存说明', 'Save description')}</button>
            </div>
        </form>
    </BottomDrawer>
}

function RoutingEditor({ item, plugins, busy, failed, close, submit }: {
    item: CliPluginSummary; plugins: CliPluginSummary[]; busy: boolean; failed: boolean
    close: () => void; submit: (request: CliPluginAdmin) => void
}) {
    const l = useLabels()
    const current = item.routing!
    const [mode, setMode] = useState(current.recommended ? 'show' : current.replacement ? 'replace' : 'hide')
    const [environment, setEnvironment] = useState(current.environment)
    const [invalid, setInvalid] = useState(false)
    const selected = { op: 'setRouting' as const, pluginId: item.pluginId, expectedRevision: item.revision,
        expectedProfileRevision: item.profileRevision }
    const targets = plugins.filter(p => p.pluginId !== item.pluginId && p.status === 'enabled' && p.routing?.recommended
        && (!p.project || p.project === item.project) && (environment === 'any' || p.routing.environment === 'any'
            || environment === p.routing.environment))
    return <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={item.pluginId}
        subtitle={l('只影响 Agent 推荐，不改变命令或授权。', 'Recommendations only. Commands and permissions stay unchanged.')}
        busy={busy} inputDialog desktopClassName="max-w-md">
        <form className="space-y-3 text-sm" onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const keywords = String(data.get('keywords')).split(/[,，、\n]/).map(s => s.trim()).filter(Boolean)
            const parsed = CliPluginRoutingSchema.safeParse({ recommended: mode === 'show', environment,
                replacement: mode === 'replace' ? data.get('replacement') : null, keywords: [...new Set(keywords)] })
            setInvalid(!parsed.success)
            if (parsed.success) submit({ ...selected, routing: parsed.data })
        }}>
            <label className="block">{l('推荐状态', 'Recommendation')}
                <FormSelect value={mode} onChange={e => setMode(e.target.value)}>
                    <option value="show">{l('推荐此插件', 'Recommend this plugin')}</option>
                    <option value="hide">{l('不推荐', 'Do not recommend')}</option>
                    <option value="replace">{l('改为推荐其他插件', 'Recommend another plugin')}</option>
                </FormSelect>
            </label>
            <label className="block">{l('适用环境', 'Environment')}
                <FormSelect value={environment} onChange={e => setEnvironment(CliPluginRoutingSchema.shape.environment.parse(e.target.value))}>
                    <option value="any">{l('所有环境', 'All environments')}</option>
                    <option value="production">{l('生产环境', 'Production')}</option>
                    <option value="test">{l('测试与开发环境', 'Test and development')}</option>
                </FormSelect>
            </label>
            {mode === 'replace' && <label className="block">{l('替代插件', 'Replacement plugin')}
                <FormSelect name="replacement" required defaultValue={current.replacement ?? ''}>
                    <option value="">{l('选择已启用的插件', 'Select an enabled plugin')}</option>
                    {targets.map(p => <option key={p.pluginId} value={p.pluginId}>
                        {cliCardName(p)}{cliCardName(p) !== p.pluginId && ' · ' + p.pluginId}
                    </option>)}
                </FormSelect>
            </label>}
            <label className={mode === 'hide' ? 'hidden' : 'block'}>{l('优先匹配词', 'Priority keywords')}
                <textarea className={cn(field, 'mt-1')}
                    name="keywords" rows={3} defaultValue={current.keywords.join(', ')}
                    placeholder={l('用逗号分隔，最多 32 个', 'Up to 32, separated by commas')} />
            </label>
            {invalid && <ErrorNotice>{l('最多 32 个公开关键词，每个不超过 40 字。', 'Use up to 32 public keywords of at most 40 characters each.')}</ErrorNotice>}
            {failed && <ErrorNotice>{l('未能保存，请刷新插件列表并核对替代插件。', 'Refresh the list and check the replacement plugin.')}</ErrorNotice>}
            <div className="flex justify-between gap-2">
                <button type="button" className={button} disabled={busy} onClick={() => submit({ ...selected, routing: null })}>
                    {l('恢复默认', 'Reset to default')}
                </button>
                <button type="submit" className={primary} disabled={busy || mode === 'replace' && !targets.length}>
                    {l('保存推荐设置', 'Save recommendations')}
                </button>
            </div>
        </form>
    </BottomDrawer>
}

function Manager({ machine }: { machine: Machine }) {
    const machineId = machine.id
    const [audit, setAudit] = useState(false)
    const [profile, setProfile] = useState<CliPluginSummary>()
    const [routing, setRouting] = useState<CliPluginSummary>()
    const navigate = useNavigate()
    const [logs, setLogs] = useState<CliPluginSummary>()
    const { api, user, baseUrl } = useAppContext()
    const l = useLabels()
    const cache = useQueryClient()
    const key = ['cli-plugins', baseUrl, user?.workspaceId, user?.id, machineId]
    const [target, setTarget] = useState<ApprovalTarget>()
    const [removal, setRemoval] = useState<CliPluginSummary>()
    const [expanded, setExpanded] = useState<string>()
    const [origin, setOrigin] = useState<Origin>('all')
    const [keyword, setKeyword] = useState('')
    const [filtersOpen, setFiltersOpen] = useState(false)
    const [category, setCategory] = useState('')
    const [state, setState] = useState('')
    const [route, setRoute] = useState('')
    const filterCount = [category, state, route].filter(Boolean).length
    const searchRef = useRef<HTMLInputElement>(null)
    const [notice, setNotice] = useState('')
    const [progress, setProgress] = useState('')
    const mounted = useRef(false)
    useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
    const list = useQuery({
        queryKey: key, retry: false, gcTime: 0, refetchOnWindowFocus: false,
        queryFn: ({ signal }) => api.mcpSettings(machineId, { action: 'cliPlugins', request: { op: 'sync' } }, signal)
    })
    const save = useMutation({
        mutationFn: async (requests: CliPluginAdmin[]) => {
            // Keep version probes serial and pin each approval to the displayed installation.
            let result = list.data
            const changed = new Map<string, CliPluginSummary>()
            const failed: string[] = []
            for (const [i, request] of requests.entries()) {
                if (!mounted.current) break
                const batch = request.op === 'enable' && target?.bulk
                if (batch) setProgress((i + 1) + ' / ' + requests.length + ' · ' + request.pluginId)
                let reply
                try {
                    reply = await api.mcpSettings(machineId, { action: 'cliPlugins', request })
                } catch (error) {
                    if (request.op === 'unregister') throw Error(l('删除未确认，请刷新列表核对。', 'Deletion not confirmed. Refresh to verify.'))
                    const message = requestFailure(l, error)
                    if (!batch) throw Error(message)
                    failed.push(request.pluginId + ': ' + message)
                    continue
                }
                if ((request.op === 'bindLogs' || request.op === 'removeLogs') && !reply.cliPlugins?.some(row =>
                    row.pluginId === 'logs' && row.revision !== request.expectedRevision)) throw Error('Log change not confirmed')
                if (request.op === 'unregister' && (!reply.cliPlugins || reply.cliPlugins.some(row => row.pluginId === request.pluginId))) {
                    throw Error(l('Runner 未移除插件，请刷新并检查版本。', 'Runner did not remove the plugin. Refresh and check its version.'))
                }
                if (request.op === 'setProfile' && !reply.cliPlugins?.some(row =>
                    row.pluginId === request.pluginId && row.profileRevision !== request.expectedProfileRevision)) throw Error('Profile not saved')
                if (request.op === 'setRouting' && !reply.cliPlugins?.some(row => row.pluginId === request.pluginId
                    && row.routing && row.profileRevision && row.profileRevision !== request.expectedProfileRevision)) {
                    throw Error('Routing not saved')
                }
                if (request.op === 'enable') {
                    const updated = reply.cliPlugins?.find(row => row.pluginId === request.pluginId)
                    if (reply.cliApprovalFailure || updated?.status !== 'enabled'
                        || request.wholeCli && (!updated.commandAccess?.nativeDiscovery
                            || updated.commandAccess.useLocalLogin !== request.wholeCli.useLocalLogin
                            || updated.commandAccess.nativeSource !== request.wholeCli.nativeSource)) {
                        const message = approvalMessage(l, reply.cliApprovalFailure ?? { code: 'UNAVAILABLE' })
                        if (!batch) throw Error(message)
                        failed.push(request.pluginId + ': ' + message)
                        continue
                    }
                    if (batch === 'candidates') {
                        changed.set(request.pluginId, updated)
                        continue
                    }
                }
                result = reply
            }
            if (changed.size && result?.cliPlugins) {
                result = { ...result, cliPlugins: result.cliPlugins.map(row => changed.get(row.pluginId) ?? row) }
            }
            return { result, failed }
        },
        onSuccess({ result, failed }, requests) {
            if (!mounted.current) return
            if (result) cache.setQueryData(key, result)
            setTarget(undefined)
            setLogs(requests[0]?.op === 'bindLogs' && requests[0].replace
                ? result?.cliPlugins?.find(row => row.pluginId === 'logs') : undefined)
            setProfile(undefined)
            setRouting(undefined)
            // A failed probe may already have consumed its ticket. Reconcile once, never replay an approval.
            if (failed.length && target?.bulk === 'imports') void list.refetch()
            const count = requests.length - failed.length
            setNotice(failed.length ? l('已启用 ' + count + ' 个，失败：', 'Enabled ' + count + '. Failed: ') + failed.join('\n')
                : target?.bulk === 'imports' ? l('已审核通过并启用 ' + count + ' 个 CLI', 'Approved and enabled ' + count + ' CLIs')
                : target?.bulk ? l('已信任并启用 ' + count + ' 个 CLI', 'Trusted and enabled ' + count + ' CLIs') : '')
        },
        onSettled: () => { if (mounted.current) setProgress('') },
        retry: false, gcTime: 0
    })
    const [review, setReview] = useState<DatabaseWritePreview>()
    const unknown = l('执行结果未知，请先核实，勿重复提交。', 'Outcome unknown. Verify before doing anything else.')
    const decision = useMutation({
        retry: false, gcTime: 0,
        mutationFn: async ({ preview, approve }: { preview: DatabaseWritePreview; approve: boolean }) => {
            const { ticket, sessionId, directory } = preview
            const reply = await api.mcpSettings(machineId, { action: 'decideDatabaseWrite', ticket, sessionId, directory, approve })
            return reply.writeOutcome
        },
        onSuccess: outcome => {
            const rows = outcome?.affectedRows
            setNotice(outcome?.status === 'executed' ? l('已执行一次', 'Executed once') +
                (rows === undefined ? '' : l('，影响 ' + rows + ' 行', ' · ' + rows + ' affected rows'))
                : outcome?.status === 'rejected' ? l('已拒绝', 'Rejected')
                : outcome?.status === 'unavailable' ? l('申请已失效，未执行', 'Request unavailable, not executed') : unknown)
        },
        onError: () => setNotice(unknown),
        onSettled: () => {
            setReview(undefined)
            if (mounted.current) void list.refetch()
        }
    })
    const policy = list.data?.policy
    const catalog = list.data?.cliPlugins ?? noPlugins
    // Log-source bindings remain available as an advanced repair surface. The
    // normal path is Agent discovery plus usage memory, so logs stay visible
    // even before a binding exists.
    const all = useMemo(() => catalog, [catalog])
    const nameCounts = useMemo(() => {
        const counts = new Map<string, number>()
        for (const item of all) {
            const name = normalize(cliCardName(item))
            counts.set(name, (counts.get(name) ?? 0) + 1)
        }
        return counts
    }, [all])
    const index = useMemo(() => all.map(item => ({
        item,
        text: normalize([item.pluginId, item.mcp?.serverName, item.mcp?.source, item.skill?.name, item.skill?.root, item.skill?.flavor, item.hints?.summary, ...(item.hints?.aliases ?? []), cliDescription(item, l), item.category, item.path, item.routing?.replacement, ...(item.routing?.keywords ?? []),
            ...item.actions.flatMap(action => [action.id, action.title, ...(action.nativePrefix ?? [])]),
            ...(item.importRequest?.allowedCommands ?? [])].join(' '))
    })), [all, l])
    const terms = normalize(keyword).trim().split(/\s+/).filter(Boolean)
    const searched = terms.length ? index.filter(row => terms.every(term => row.text.includes(term))).map(row => row.item) : all
    const matches = filterCount ? searched.filter(item => {
        if (category && cliCategory(item) !== category) return false
        if (state === 'attention' ? ['enabled', 'disabled'].includes(item.status) : state && item.status !== state) return false
        if (!route) return true
        if (!item.routing) return false
        if (route === 'replace') return !!item.routing.replacement
        if (route === 'show') return item.routing.recommended
        if (route === 'hide') return !item.routing.recommended && !item.routing.replacement
        return item.routing.environment === route
    }) : searched
    const builtinCount = matches.filter(row => row.origin === 'builtin').length
    const tabs = [
        ['all', l('全部', 'All'), matches.length],
        ['builtin', l('内置', 'Built-in'), builtinCount],
        ['external', l('外部', 'External'), matches.length - builtinCount]
    ] as const
    const rows = origin === 'all' ? matches : matches.filter(row => row.origin === origin)
    const pending = rows.filter(row => row.origin === 'external' && !row.mcp && !row.skill && row.status === 'pending'
        && !isNative(row) && !wholeAccess(row) && row.importRequest && row.importRequest.expires > Date.now() && row.sha256 && row.path)
    const candidates = rows.filter(row => row.origin === 'external' && !row.mcp && !row.skill && row.status === 'candidate'
        && !isNative(row) && !wholeAccess(row) && !row.credentialKind && row.sha256 && row.path && row.actions.length)
    const busy = list.isFetching || save.isPending || decision.isPending
    const open = (value: ApprovalTarget) => { save.reset(); setNotice(''); setTarget(value) }
    const remove = (item: CliPluginSummary) => { save.reset(); setNotice(''); setTarget(undefined); setRemoval(item) }
    const refresh = l('重新发现', 'Rescan')
    return <>
        {audit && <ToolAuditDrawer machineId={machineId} close={() => setAudit(false)} />}
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
            <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                    <Search size={17} className={cn(secondary, 'pointer-events-none absolute top-1/2 left-3 -translate-y-1/2')} aria-hidden />
                    <input ref={searchRef} type="search" value={keyword} className={cn(field, 'h-11 pr-11 pl-10 [&::-webkit-search-cancel-button]:hidden')}
                        placeholder={l('搜索插件或命令', 'Search plugins or commands')} aria-label={l('搜索插件或命令', 'Search plugins or commands')}
                        onChange={event => { setExpanded(undefined); setKeyword(event.target.value) }} />
                    {keyword && <button type="button" aria-label={l('清空搜索', 'Clear search')} className={cn(button, secondary, 'absolute top-0 right-0 px-0')}
                        onClick={() => { setExpanded(undefined); setKeyword(''); searchRef.current?.focus() }}><X size={17} aria-hidden /></button>}
                </div>
                <button type="button" className={cn(button, 'relative shrink-0 bg-[var(--app-bg)] px-2 shadow-xs', (filtersOpen || filterCount > 0) && 'text-[var(--app-link)]')}
                    aria-label={l('筛选插件', 'Filter plugins')} aria-expanded={filtersOpen} onClick={() => setFiltersOpen(v => !v)}>
                    <ListFilter size={18} aria-hidden />{filterCount > 0 && <span className="text-xs">{filterCount}</span>}
                </button>
                <button type="button" className={cn(button, 'shrink-0 bg-[var(--app-bg)] shadow-xs')}
                    aria-label={l('工具使用审计', 'Tool usage audit')} onClick={() => setAudit(true)}>
                    <ClipboardList size={17} aria-hidden /><span className="max-sm:hidden">{l('审计', 'Audit')}</span>
                </button>
                <button type="button" className={cn(button, 'bg-[var(--app-bg)] shadow-xs')} aria-label={refresh} title={refresh}
                    onClick={() => { save.reset(); setNotice(''); void list.refetch() }}>
                    <RefreshCw size={17} className={list.isFetching ? 'motion-safe:animate-spin' : ''} aria-hidden />
                </button>
            </div>
            {filtersOpen && <div className={pluginPanel + ' grid grid-cols-2 gap-2 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]'}>
                <FormSelect aria-label={l('功能分类', 'Category')} value={category} onChange={e => setCategory(e.target.value)}>
                    <option value="">{l('全部分类', 'All categories')}</option>
                    <option value="observability">{l('可观测性', 'Observability')}</option>
                    <option value="database">{l('数据库', 'Database')}</option>
                    <option value="build">{l('构建', 'Build')}</option>
                    <option value="code">{l('代码', 'Code')}</option>
                    <option value="tasks">{l('任务', 'Tasks')}</option>
                    <option value="knowledge">{l('知识', 'Knowledge')}</option>
                    <option value="utility">{l('通用工具', 'Utilities')}</option>
                </FormSelect>
                <FormSelect aria-label={l('插件状态', 'Plugin status')} value={state} onChange={e => setState(e.target.value)}>
                    <option value="">{l('全部状态', 'All states')}</option>
                    <option value="enabled">{l('已启用', 'Enabled')}</option>
                    <option value="disabled">{l('已停用', 'Disabled')}</option>
                    <option value="attention">{l('待处理', 'Needs attention')}</option>
                </FormSelect>
                <FormSelect aria-label={l('推荐筛选', 'Routing filter')} value={route} onChange={e => setRoute(e.target.value)}>
                    <option value="">{l('全部推荐设置', 'All routes')}</option>
                    <option value="show">{l('推荐', 'Recommended')}</option>
                    <option value="hide">{l('不推荐', 'Not recommended')}</option>
                    <option value="replace">{l('已设置替代', 'Replaced')}</option>
                    <option value="production">{l('仅生产', 'Production only')}</option>
                    <option value="test">{l('仅测试', 'Test only')}</option>
                </FormSelect>
                <button type="button" className={cn(button, 'text-[var(--app-link)]')} disabled={!filterCount}
                    onClick={() => { setCategory(''); setState(''); setRoute('') }}>{l('重置', 'Reset')}</button>
            </div>}
            <div role="group" aria-label={l('插件来源', 'Plugin source')} className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--app-subtle-bg)] p-1">
                {tabs.map(([value, label, count]) => <button key={value} type="button" aria-pressed={origin === value}
                    onClick={() => { setExpanded(undefined); setOrigin(value) }}
                    className={cn(button, 'gap-1.5 px-1', origin === value ? 'bg-[var(--app-bg)] text-[var(--app-link)] shadow-xs' : secondary)}>
                    {label}<span className="text-xs tabular-nums opacity-75">{count}</span>
                </button>)}
            </div>
            {(pending.length > 0 || candidates.length > 0) && <div className="flex flex-wrap items-center gap-2">
                {!!pending.length && <button type="button" className={primary}
                    onClick={() => open({ bulk: 'imports', items: pending })}>
                    <ShieldCheck size={17} aria-hidden /><span>{l('一键全部审核通过', 'Approve all imports')}</span>
                    <span className="ml-1 rounded-md bg-black/10 px-1.5 tabular-nums">{pending.length}</span>
                </button>}
                {!!candidates.length && <button type="button" className={cn(button, 'text-[var(--app-link)] hover:bg-[var(--app-bg)]')}
                    onClick={() => open({ bulk: 'candidates', items: candidates })}>
                    <ShieldCheck size={17} aria-hidden />{l('一键全部信任', 'Trust all new CLIs')}
                </button>}
            </div>}
            {origin !== 'builtin' && list.data?.cliPluginDirectory && <details className={cn('px-1 text-sm', secondary)}>
                <summary className="cursor-pointer py-2 text-[var(--app-link)]">{l('接入外部 CLI 或 MCP', 'Add an external CLI or MCP')}</summary>
                <p>{l('已启用的 MCP 和此目录中无需凭证的受限 CLI 将自动接入。仅放入可信的 mcp.json 或 <插件ID>.shapi-plugin.json。',
                    'Enabled MCP servers and typed CLIs without credential bindings are added automatically. Only install trusted mcp.json or <pluginId>.shapi-plugin.json files here.')}</p>
                <code className="mt-2 block select-all rounded-lg bg-[var(--app-bg)] p-2 text-xs [overflow-wrap:anywhere]">{list.data.cliPluginDirectory}</code>
                <a className="inline-flex min-h-11 items-center text-[var(--app-link)]" download="sample.shapi-plugin.json"
                    href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(exampleManifest, null, 4))}>
                    {l('下载配置模板', 'Download manifest template')}
                </a>
            </details>}
            {notice && <p role="status" className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{notice}</p>}
            {(save.isError && !target && !logs && !removal && !profile && !routing || list.isError || list.data && !list.data.cliPlugins) &&
                <ErrorNotice>{l('操作失败，请检查授权和 Runner 版本后刷新。', 'Check grants and Runner version, then rescan.')}</ErrorNotice>}
            {policy && !policy.enabled ? <p className="text-sm">{l('MCP 已关闭。', 'MCP is off.')}</p>
                : policy?.disabled.includes('memory_search') && <p className="text-sm">{l('记忆发现已关闭，已启用的 CLI 仍可直接调用。', 'Discovery is off. Enabled CLIs still work directly.')}</p>}
            {rows.flatMap(item => item.pendingWrites ?? []).map(p => <section key={p.ticket} className={pluginPanel + ' space-y-2 p-4'}>
                <h3 className="text-sm font-semibold [overflow-wrap:anywhere]">{l('待确认', 'Awaiting review')} · {p.env} / {p.alias}</h3>
                <div className={cn(secondary, 'text-xs [overflow-wrap:anywhere]')}>{p.directory} · {p.sql.split(/\s/)[0].toUpperCase()}</div>
                <div className="flex justify-end gap-2">
                    <button className={button} onClick={() => decision.mutate({ preview: p, approve: false })}>{l('拒绝', 'Reject')}</button>
                    <button className={primary} onClick={() => setReview(p)}>{l('核对 SQL', 'Review SQL')}</button>
                </div>
            </section>)}
            {list.isLoading && <ListSkeleton label={l('加载中…', 'Loading…')} />}
            {!rows.length && list.data?.cliPlugins && !list.isFetching && <EmptyState>
                {terms.length || filterCount ? l('没有匹配的插件', 'No matching plugins') : l('暂无插件', 'No plugins yet')}
            </EmptyState>}
            {rows.map(item => <CliPluginCard key={item.pluginId} item={item} expanded={expanded === item.pluginId}
                sameName={(nameCounts.get(normalize(cliCardName(item))) ?? 0) > 1}
                onExpand={() => setExpanded(expanded === item.pluginId ? undefined : item.pluginId)}
                edit={() => item.origin === 'builtin'
                    ? save.mutate([{ op: 'resume', pluginId: item.pluginId, expectedRevision: item.revision }]) : open({ bulk: false, item })}
                configure={item.pluginId === 'logs' ? () => { save.reset(); setLogs(item) }
                    : item.pluginId === 'db' ? () => void navigate({ to: '/plugins/database' }) : undefined}
                editProfile={() => { save.reset(); setProfile(item) }}
                editRouting={() => { save.reset(); setRouting(item) }}
                refreshIndex={() => save.mutate([{ op: 'index', pluginId: item.pluginId, expectedRevision: item.revision }])}
                disable={() => save.mutate([{ op: 'disable', pluginId: item.pluginId, expectedRevision: item.revision }])}
                remove={() => remove(item)} />)}
        </fieldset>
        {routing && <RoutingEditor item={routing} plugins={all} busy={save.isPending} failed={save.isError}
            close={() => { save.reset(); setRouting(undefined) }} submit={request => save.mutate([request])} />}
        {profile && <ProfileEditor item={profile} busy={save.isPending} failed={save.isError}
            close={() => { save.reset(); setProfile(undefined) }} submit={request => save.mutate([request])} />}
        {logs && <LogBindings key={logs.revision} item={logs} machine={machine} busy={save.isPending} failed={save.isError}
            close={() => { save.reset(); setLogs(undefined) }} submit={request => save.mutate([request])} />}
        {review && <ConfirmDialog isOpen isPending={decision.isPending} onClose={() => setReview(undefined)}
            title={l('确认数据库变更', 'Confirm database change')} contentClassName="max-w-lg" destructive
            description={<div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
                <strong>{review.env} / {review.alias} · {review.driver} / {review.database}</strong>
                <div className={cn(secondary, 'text-xs')}>{review.directory}<br />{l('会话', 'Session')} {review.sessionId}
                    <br />{l('连接', 'Connection')} {review.connectionId} · {l('截止', 'Until')} {new Date(review.expires).toLocaleTimeString()}</div>
                <pre dir="ltr" className="max-h-[40dvh] overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--app-subtle-bg)] p-3 text-left">{review.sql}</pre>
                <p>{l('确认后立即执行一次，可能无法撤销。', 'Runs immediately, once. This may be irreversible.')}</p>
            </div>}
            confirmLabel={l('确认并执行一次', 'Approve and execute once')} confirmingLabel="…"
            onConfirm={async () => { await decision.mutateAsync({ preview: review, approve: true }) }} />}
        {target && <Approval progress={progress} target={target} machine={machine} busy={save.isPending} failure={save.error?.message}
            close={() => { save.reset(); setTarget(undefined) }} submit={requests => save.mutate(requests)} remove={remove} />}
        {removal && <ConfirmDialog isOpen onClose={() => setRemoval(undefined)} isPending={save.isPending}
            destructive title={(removal.skill ? l('移除技能索引', 'Remove Skill reference') : removal.mcp ? l('删除外部 MCP', 'Delete external MCP') : l('删除外部 CLI', 'Delete external CLI')) + ' · ' + removal.pluginId}
            description={removal.skill ? l('不再提供技能引用，保留本机文件。', 'Hide this Skill reference without deleting local files.') : removal.mcp ? l('从 SHAPI 记忆和发现列表移除，Agent 无法重新导入。原 MCP 与客户端配置不变。',
                'Hide from SHAPI memory, discovery and agent imports. Original MCP and client settings stay unchanged.')
                : l('从此 Runner 的所有项目移除并撤销授权。保留本机程序和配置，重新使用需再次导入。',
                'Remove from all projects on this Runner and revoke access. The executable and configuration stay on disk. Import again to restore.')}
            confirmLabel={l('删除', 'Delete')} confirmingLabel="…"
            onConfirm={async () => { await save.mutateAsync([{ op: 'unregister', pluginId: removal.pluginId, expectedRevision: removal.revision }]) }} />}
    </>
}

export default function CliPluginPage() {
    const { api, user, baseUrl } = useAppContext()
    const { t } = useTranslation()
    const { machines, isLoading } = useMachines(api, true)
    const [selected, select] = useState('')
    const online = machines.filter(m => m.active)
    const machine = selected ? online.find(m => m.id === selected) : online.length === 1 ? online[0] : undefined
    return <PluginPage title={t('plugins.cli')}>
        <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={select} loading={isLoading} />
        {machine && <Manager machine={machine} key={JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine.id])} />}
    </PluginPage>
}
