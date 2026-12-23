import { ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { linkButton } from '@/components/ui/FormControls'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { RunnerSelect } from '@/components/RunnerSelect'
import { lazy, Suspense, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ChevronRight, FolderOpen, RefreshCw } from 'lucide-react'
import {
    databaseMcpTools, memoryMcpTools, sessionMcpTools, shapiMcpTools,
    type McpSettingsRequest, type ShapiMcpTool
} from '@hapi/protocol/schemas'
import { ApiError } from '@/api/client'
import { DirectoryPickerDrawer } from '@/components/DirectoryPickerDrawer'
import { PluginGroup, PluginPage, pluginPanel } from '@/components/PluginLayout'
import { PluginSwitch } from '@/components/PluginSwitch'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import type { Machine } from '@/types/api'

const labels: Record<ShapiMcpTool, [string, string]> = {
    change_title: ['修改当前会话标题', 'Rename this session'],
    display_image: ['展示本地图片', 'Display a local image'],
    display_data: ['展示 JSON / CSV 数据卡片', 'Show a JSON or CSV card'],
    list_peers: ['列出同工作空间会话', 'List workspace sessions'],
    inspect_peer: ['只读查看其他会话', 'Read another session'],
    plugin_read: ['Codex 只读调用内置插件', 'Codex read-only built-in plugin calls'],
    logs_configure: ['配置 Loki / Grafana 日志源', 'Configure Loki / Grafana log sources'],
    db_list: ['查看数据库别名与环境', 'List database aliases and environments'],
    db_tables: ['查看数据表', 'List tables'],
    db_schema: ['查看表结构与索引', 'Inspect columns and keys'],
    db_search: ['搜索表与字段', 'Find tables and columns'],
    db_query: ['只读 SELECT 查询', 'Run a read-only SELECT'],
    db_explain: ['查看查询执行计划', 'Explain a read-only query'],
    db_connect_temp: ['使用会话临时数据库', 'Open a temporary session database'],
    db_disconnect: ['断开临时数据库', 'Disconnect a temporary database'],
    db_add_connection: ['从会话添加数据库连接', 'Add a connection from chat'],
    memory_search: ['检索已确认的记忆', 'Search approved memories'],
    memory_suggest: ['提交待审核记忆', 'Suggest a memory for review'],
    memory_save: ['保存明确授权的记忆，否则提交审核', 'Save an authorized memory or request review']
}

type Label = (zh: string, en: string) => string
const DatabaseEditor = lazy(() => import('./credentials').then(module => ({ default: module.McpDatabaseEditor })))
const row = 'flex min-h-14 w-full min-w-0 items-center justify-between gap-3 border-t border-[var(--app-divider)] px-4 py-2 text-left text-sm first:border-0'
const hint = 'text-xs leading-5 text-[var(--app-hint)]'
const link = row + ' text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]'
const commands = ['shapi mcp grant --memory', 'shapi mcp revoke']

function DatabaseSetup({ machine, l, finish }: { machine: Machine; l: Label; finish: () => void }) {
    const [saved, setSaved] = useState('')
    if (saved) return <div className={pluginPanel + ' ' + row} role="status">
        <span className="break-all">{l('已保存并关联', 'Saved and linked')} · {saved}</span>
        <button type="button" className="shrink-0 text-[var(--app-link)]" onClick={finish}>{l('完成', 'Done')}</button>
    </div>
    return <Suspense fallback={<p role="status">…</p>}>
        <DatabaseEditor machine={machine} l={l} project="" close={finish} saved={(_, alias) => setSaved(alias)} />
    </Suspense>
}

function ProjectAccess({ machine, l }: { machine: Machine; l: Label }) {
    const { api } = useAppContext()
    const [picker, setPicker] = useState(false)
    const check = useMutation({
        mutationFn: (directory: string) => api.mcpSettings(machine.id, { action: 'check', directory }),
        gcTime: 0, retry: false
    })
    const grant = check.data?.grant
    const status = (ok: boolean) => ok ? l('已授权', 'Granted') : l('未授权', 'Not granted')
    return <PluginGroup title={l('项目记忆授权', 'Project memory access')}>
        <div className={row}>
            <button type="button" className="flex min-h-11 min-w-0 items-center gap-2 break-all text-left text-[var(--app-link)]"
                disabled={check.isPending} onClick={() => setPicker(true)}>
                <FolderOpen size={18} className="shrink-0" />
                {check.variables ?? l('选择目录查看授权', 'Choose a folder to check access')}
            </button>
            {check.variables && <button type="button" className="grid size-11 shrink-0 place-items-center" disabled={check.isPending}
                onClick={() => check.mutate(check.variables!)} aria-label={l('重新检查', 'Check again')}><RefreshCw size={16} /></button>}
        </div>
        {picker && <DirectoryPickerDrawer open onOpenChange={setPicker} api={api} machines={[machine]} machinesLoading={false}
            initialMachineId={machine.id} onSelect={(id, directory) => {
                setPicker(false)
                if (id === machine.id) check.mutate(directory)
            }} />}
        {check.isPending && <div className={row} role="status">{l('检查中…', 'Checking…')}</div>}
        {grant && <div className={row + ' flex-wrap'} role="status">
            <StatusLabel tone={grant.memory ? 'success' : 'warning'}>{status(grant.memory)}</StatusLabel>
            {grant.memoryExpires && <span className={hint}>{l('到期 ', 'Expires ') + new Date(grant.memoryExpires).toLocaleDateString()}</span>}
        </div>}
        {check.isError && <ErrorNotice>{l('无法检查授权', 'Could not check grants')}</ErrorNotice>}
        <details className="border-t border-[var(--app-divider)] px-4 text-sm">
            <summary className="cursor-pointer py-4">{l('授权与撤销命令', 'Grant and revoke commands')}</summary>
            <p className={hint}>{l('记忆查询由成长中心的「搜索已有记忆」控制，外部客户端需项目授权。', 'Memory lookups use Search saved memories in Growth Center. External clients require a separate grant.')}</p>
            <p className={hint}>{l('在 Runner 的项目目录执行。外部客户端记忆授权有效 30 天，不要分享令牌。',
                'Run in the project directory on the Runner. External memory grants last 30 days. Keep tokens private.')}</p>
            <p className={hint}>{l('原生 Codex：在授权目录使用 shapi mcp memory 作为 stdio 命令。仅提供记忆工具，保存需审核。', 'Native Codex: use shapi mcp memory as the stdio command in the granted directory. Memory only; saves require review.')}</p>
            {commands.map(command => <div key={command} className="flex items-center justify-between gap-2 py-2">
                <code className="break-all text-xs">{command}</code>
                <DetailCopyButton value={command} label={l('复制 ', 'Copy ') + command} iconOnly />
            </div>)}
        </details>
    </PluginGroup>
}

function Settings({ machine, l }: { machine?: Machine; l: Label }) {
    const { api, baseUrl, user } = useAppContext()
    const navigate = useNavigate()
    const cache = useQueryClient()
    const key = ['mcp-settings', baseUrl, user?.workspaceId, user?.id, machine?.id]
    const query = useQuery({
        queryKey: key, enabled: !!machine, retry: false, gcTime: 0, refetchOnWindowFocus: false,
        queryFn: ({ signal }) => api.mcpSettings(machine!.id, { action: 'get' }, signal)
    })
    const save = useMutation({
        mutationFn: (input: Extract<McpSettingsRequest, { action: 'toggle' | 'restoreTools' }>) => api.mcpSettings(machine!.id, input),
        onSuccess: result => cache.setQueryData(key, result),
        retry: false, gcTime: 0
    })
    const [manage, setManage] = useState(false)
    const policy = query.data?.policy
    const busy = !policy || save.isPending || query.isFetching
    const toggle = (enabled: boolean) => save.mutate({ action: 'toggle', enabled })
    function group(title: string, tools: readonly ShapiMcpTool[], settings?: { to: '/plugins/database' | '/growth' | '/plugins/cli'; label: string }) {
        const enabled = policy?.enabled ? tools.filter(tool => !policy.disabled.includes(tool)).length : 0
        return <PluginGroup title={policy ? title + ' · ' + enabled + '/' + tools.length : title}>
            {tools.map(tool => {
                const name = l(...labels[tool])
                return <div key={tool} className={row}>
                    <div className="min-w-0">
                        <div>{name}</div>
                        <code className={hint + ' break-all'}>{tool}</code>
                    </div>
                    {policy && manage ? <PluginSwitch label={tool} checked={policy.enabled && !policy.disabled.includes(tool)}
                        disabled={busy || !policy.enabled} onChange={enabled => save.mutate({ action: 'toggle', tool, enabled })} />
                        : policy?.disabled.includes(tool) && <StatusLabel tone="muted">{l('已停用', 'Disabled')}</StatusLabel>}
                </div>
            })}
            {settings && <button type="button" className={link} onClick={() => void navigate({ to: settings.to })}>{settings.label}<ChevronRight size={16} /></button>}
        </PluginGroup>
    }
    return <>
        {policy && <div className={pluginPanel}>
            <div className={row}>
                <span className="font-semibold">SHAPI MCP · {policy.enabled ? shapiMcpTools.length - policy.disabled.length : 0}/{shapiMcpTools.length}</span>
                <PluginSwitch label="SHAPI MCP" disabled={busy} checked={policy.enabled} onChange={toggle} />
            </div>
            <div className={row}>
                <StatusLabel tone={policy.enabled ? 'success' : 'muted'}>{policy.enabled ? l('已启用', 'Enabled') : l('已关闭', 'Off')}</StatusLabel>
                <button type="button" className={linkButton} aria-pressed={manage} disabled={busy || !policy.enabled && !manage}
                    onClick={() => setManage(!manage)}>{manage ? l('完成', 'Done') : l('管理工具', 'Manage tools')}</button>
            </div>
            {!!policy.disabled.length && <button type="button" className={link} disabled={busy || !policy.enabled}
                onClick={() => save.mutate({ action: 'restoreTools' })}>
                {l('恢复之前单独停用的 ' + policy.disabled.length + ' 项工具', 'Restore ' + policy.disabled.length + ' previously disabled tools')}
            </button>}
        </div>}
        {machine && query.isPending && <ListSkeleton label={l('读取配置中…', 'Loading…')} />}
        {(query.isError || save.isError) && <ErrorNotice>
            {query.error instanceof ApiError && query.error.status === 403
                ? l('请使用工作空间主人账号登录网页。', 'Sign in to the web app as the workspace owner.')
                : l('配置不可用，请检查 Runner 版本和连接。', 'Check the Runner version and connection.')}
            <button type="button" className="shrink-0 text-[var(--app-link)]" onClick={() => { save.reset(); void query.refetch() }}>
                {l('刷新', 'Refresh')}</button>
        </ErrorNotice>}
        {policy && !policy.enabled && <p role="status" className={hint + ' px-3'}>
            {l('已暂停全部调用，单项设置保留。', 'Calls paused. Individual settings are preserved.')}
        </p>}
        {policy && manage && <p className={hint + ' px-3'}>{l('停用立即生效，新会话刷新工具列表。', 'Disabling takes effect immediately. New sessions refresh the tool list.')}</p>}
        {group(l('会话', 'Session'), sessionMcpTools)}
        {group(l('插件与日志', 'Plugins and logs'), ['plugin_read', 'logs_configure'], { to: '/plugins/cli', label: l('管理 CLI 插件', 'Manage CLI plugins') })}
        {group(l('数据库 · 非生产只读', 'Database · non-production, read only'), databaseMcpTools, { to: '/plugins/database', label: l('配置数据库', 'Configure databases') })}
        {group(l('项目记忆', 'Project memory'), memoryMcpTools, { to: '/growth', label: l('成长中心 · 项目记忆', 'Growth center · Project memory') })}
        {machine && policy && <ProjectAccess machine={machine} l={l} />}
    </>
}

export default function McpPluginPage() {
    const { machineId, add } = useSearch({ from: '/plugins/mcp' })
    return <RunnerSettings key={machineId} machineId={machineId} addingDatabase={add === 'database'} />
}

function RunnerSettings({ machineId, addingDatabase }: { machineId?: string; addingDatabase: boolean }) {
    const { api, baseUrl, user } = useAppContext()
    const navigate = useNavigate()
    const { locale, t } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { machines, isLoading } = useMachines(api, true)
    const [selected, select] = useState(machineId ?? '')
    const online = machines.filter(m => m.active)
    const machine = selected ? online.find(m => m.id === selected) : online.length === 1 ? online[0] : undefined
    const key = JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine?.id])
    const finish = () => void navigate({ to: '/plugins/mcp', search: { machineId: machine?.id }, replace: true })
    return <PluginPage title={t('plugins.mcp')} onBack={addingDatabase ? finish : undefined}>
        <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={select} loading={isLoading} />
        {addingDatabase
            ? machine && <DatabaseSetup key={key} machine={machine} l={l} finish={finish} />
            : <Settings key={key} machine={machine} l={l} />}
    </PluginPage>
}
