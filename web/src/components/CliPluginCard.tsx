import { action as button } from '@/components/ui/FormControls'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { useId, useState } from 'react'
import { IndexNote } from '@/components/IndexNote'
import { BookOpen, Box, ChevronRight, Database, GitPullRequest, ListChecks, Logs, MoreHorizontal, RefreshCw, SquareTerminal, Trash2 } from 'lucide-react'
import type { CliPluginSummary } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { pluginPanel } from './PluginLayout'

type Label = (zh: string, en: string) => string

// A small, fixed palette. Executables cannot supply markup, images or icon names.
const categories = {
    database: { icon: Database, tone: 'bg-blue-500/10 text-blue-700 dark:text-blue-300' },
    observability: { icon: Logs, tone: 'bg-teal-500/10 text-teal-700 dark:text-teal-300' },
    build: { icon: Box, tone: 'bg-violet-500/10 text-violet-700 dark:text-violet-300' },
    code: { icon: GitPullRequest, tone: 'bg-orange-500/10 text-orange-700 dark:text-orange-300' },
    tasks: { icon: ListChecks, tone: 'bg-pink-500/10 text-pink-700 dark:text-pink-300' },
    knowledge: { icon: BookOpen, tone: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300' },
    utility: { icon: SquareTerminal, tone: 'bg-[var(--app-secondary-bg)] text-[var(--app-fg)]' }
}

export function cliCategory(item: CliPluginSummary) {
    return item.category ?? (item.pluginId === 'db' ? 'database' : item.pluginId === 'logs' ? 'observability' : 'utility')
}

export function CliGlyph({ item }: { item: CliPluginSummary }) {
    const { icon: Icon, tone } = categories[cliCategory(item)]
    return <span className={cn('grid size-11 shrink-0 place-items-center rounded-[14px]', tone)} aria-hidden="true">
        <Icon size={23} strokeWidth={1.85} />
    </span>
}

export function cliDescription(item: CliPluginSummary, l: Label) {
    if (item.skill) return item.description ?? item.skill.name
    if (item.mcp) return item.description ?? item.mcp.serverName + ' · ' + item.mcp.transport + ' · ' + l('Agent 直连', 'Direct connection')
    if (item.importRequest?.allowedCommands) return l('Agent 申请自动接入，尚未运行', 'Agent requested automatic import. Not yet run.')
    if (item.origin === 'external' && item.hints) return item.hints.summary
    if (item.description) return item.description
    if (item.pluginId === 'db') return l('查询数据与表结构，写入和建删表需逐次确认', 'Query data and schema. Each write requires approval.')
    if (item.pluginId === 'logs') return l('按关键词或 Trace ID 检索测试服务日志', 'Search test logs by keyword or trace ID')
    if (item.status === 'unsupported') return item.configPath ?? l('请检查配置文件和可执行程序', 'Check the manifest and executable')
    if (item.status === 'conflict') return l('发现多个同名程序，请先确认安装来源', 'Multiple installations found. Check the source.')
    if (item.origin === 'external') return l('尚未填写插件能力说明', 'No product description yet')
    const summary = item.actions.slice(0, 2).map(a => a.title).join(l('、', ', '))
    if (!summary) return l('尚无可用的功能说明', 'No description available')
    return summary + (item.actions.length > 2 ? l('等 ' + item.actions.length + ' 项', ' +' + (item.actions.length - 2)) : '')
}

const statusLabels = {
    pending: ['待确认接入', 'Import requested'], candidate: ['待信任', 'Pending'], enabled: ['已启用', 'Enabled'], disabled: ['已停用', 'Disabled'],
    changed: ['安装已变化', 'Changed'], expired: ['已过期', 'Expired'], missing: ['未安装', 'Missing'],
    conflict: ['同名冲突', 'Conflict'], unsupported: ['配置无效', 'Invalid config']
} as const

export const secondary = 'text-[color-mix(in_srgb,var(--app-fg)_38%,var(--app-hint))]'
export { button }

export function cliCardName(item: CliPluginSummary) {
    return item.skill?.name ?? item.mcp?.serverName ?? item.pluginId
}

function scopeLabel(item: CliPluginSummary, l: Label) {
    const { skill, mcp } = item
    if (skill) {
        const owner = skill.root?.split(/[\\/]/).filter(Boolean).at(-1)
            ?? (skill.source === 'user' ? l('个人', 'User') : l('插件', 'Plugin'))
        return owner + ' · ' + skill.flavor
    }
    if (mcp) return mcp.source + ' · ' + mcp.transport
    return item.pluginId
}

// No paths, fallback instructions or repeated action lists in the collapsed card.
function cardSummary(item: CliPluginSummary, sameName: boolean, l: Label) {
    if (sameName && (item.skill || item.mcp)) return scopeLabel(item, l)
    if (item.hints?.summary) return item.hints.summary
    if (item.description) return item.description
    if (item.skill || item.mcp) return scopeLabel(item, l)
    if (item.origin !== 'builtin') return undefined
    if (item.pluginId === 'db') return l('查询数据与表结构', 'Data and schema queries')
    if (item.pluginId === 'logs') return l('查询测试服务日志', 'Test service logs')
    return undefined
}

type CardActions = {
    item: CliPluginSummary
    edit: () => void
    disable: () => void
    remove: () => void
    configure?: () => void
    editProfile?: () => void
    editRouting?: () => void
    refreshIndex?: () => void
}

export function CliPluginCard({ expanded, sameName, onExpand, ...actions }: CardActions & {
    expanded: boolean
    sameName: boolean
    onExpand: () => void
}) {
    const { locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const id = useId()
    const { item } = actions
    const { status, pluginId, skill, mcp } = item
    const builtin = item.origin === 'builtin'
    const name = cliCardName(item)
    const type = builtin ? l('内置', 'Built-in') : skill ? 'Skill' : mcp ? 'MCP' : 'CLI'
    const summary = cardSummary(item, sameName, l)
    const route = item.routing
    const recommendation = route && [
        route.environment === 'production' ? l('生产', 'Production') : route.environment === 'test' ? l('测试', 'Test') : '',
        route.recommended ? l('推荐', 'Recommended') : route.replacement ? l('改用 ', 'Use ') + route.replacement : l('不推荐', 'Not recommended')
    ].filter(Boolean).join(' · ')
    const tone = status === 'enabled' ? 'success'
        : status === 'pending' || status === 'candidate' || status === 'changed' ? 'warning'
        : status === 'conflict' || status === 'missing' || status === 'expired' || status === 'unsupported' ? 'error' : 'muted'
    return <section aria-label={pluginId} className={pluginPanel + ' min-w-0 overflow-hidden'}>
        <button type="button" aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={onExpand}
            className="flex min-h-16 w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--app-link)]">
            <CliGlyph item={item} />
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                    <span dir="auto" title={name} className={cn('min-w-0 text-[15px] font-semibold', expanded ? '[overflow-wrap:anywhere]' : 'truncate')}>{name}</span>
                    <span className={cn('shrink-0 rounded-md bg-[var(--app-subtle-bg)] px-1.5 py-0.5 text-[11px] font-medium', secondary)}>{type}</span>
                </span>
                {recommendation && <span title={recommendation} className={cn('mt-0.5 block truncate text-xs', route?.recommended ? 'text-[var(--app-link)]' : secondary)}>{recommendation}</span>}
                {!expanded && summary && summary !== name && <span className={cn('mt-0.5 block truncate text-[13px]', secondary)}>{summary}</span>}
            </span>
            <StatusLabel tone={tone} className="max-w-[38%]">{statusLabels[status][locale === 'zh-CN' ? 0 : 1]}</StatusLabel>
            <ChevronRight size={15} aria-hidden className={cn('shrink-0 text-[var(--app-hint)]', expanded && 'rotate-90')} />
        </button>
        {expanded && <div id={id} className="border-t border-[var(--app-divider)]">
            <CliPluginDetails {...actions} />
        </div>}
    </section>
}

function CliPluginDetails({ item, edit, disable, remove, configure, editProfile, editRouting, refreshIndex }: CardActions) {
    const { locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { status, origin, expires, pluginId } = item
    const registered = expires !== undefined
    const builtin = origin === 'builtin'
    const externalCli = !builtin && !item.skill && !item.mcp
    const [more, setMore] = useState(false)
    const compact = externalCli && registered && status === 'enabled' && item.routing && editRouting
    const maintenance = <>
        {externalCli && refreshIndex && status === 'enabled' && !item.credentialId
            && item.actions.some(a => a.granted && a.nativePrefix?.length === 0)
            && <button type="button" className={cn(button, secondary)} onClick={refreshIndex}
                aria-label={l('同步命令 ', 'Index commands ') + pluginId} title={l('读取原生帮助', 'Read native help')}>
                <RefreshCw size={15} aria-hidden />
            </button>}
        {registered && status !== 'disabled' && <button type="button" className={cn(button, secondary, 'hover:bg-[var(--app-subtle-bg)]')} onClick={disable}>{l('停用', 'Disable')}</button>}
        {!builtin && <button type="button" aria-label={l('删除 ', 'Delete ') + pluginId} title={l('删除', 'Delete')}
            className={cn(button, 'mr-auto order-first px-0', secondary, 'hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-badge-error-text)]')}
            onClick={remove}><Trash2 size={17} aria-hidden /></button>}
    </>
    const granted = item.actions.filter(a => a.granted).map(a => a.id)
    const editable = !builtin && (item.skill || item.mcp ? !!item.configPath && status !== 'missing' : (!!item.actions.length || !!item.importRequest || !!item.commandAccess) && !!item.sha256)
    const duration = builtin || status === 'disabled' ? undefined : expires === null ? item.skill || item.mcp ? l('长期展示', 'Listed') : l('永久信任', 'Permanent') : expires
        ? new Date(expires).toLocaleDateString(locale) + l(' 到期', ' expiry') : undefined
    return <div className="min-w-0 p-3 text-sm [overflow-wrap:anywhere]">
        {(item.mcp || item.skill) && <p className={cn('mb-1 text-xs', secondary)}>
            {scopeLabel(item, l)} · {pluginId}
        </p>}
        <p className="leading-5">{(item.mcp || item.skill) && item.hints ? item.hints.summary : cliDescription(item, l)}</p>
        {externalCli && status === 'enabled' && <div className="mt-1 flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">
                {item.actions.some(a => a.granted && a.nativePrefix?.length === 0)
                    ? l('全部命令', 'All commands')
                    : item.commandAccess?.canUseLocalLogin ? l('旧版授权 · 仅部分命令', 'Legacy access · Limited commands')
                    : l('已接入命令：', 'Commands: ') + (granted.length > 5 ? granted.length : granted.join(l('、', ', ')) || l('无', 'None'))}
            </span>
            {editProfile && <button type="button" onClick={editProfile}
                className={cn(button, 'shrink-0 px-0 text-xs text-[var(--app-link)]')}>
                {l('编辑说明', 'Edit description')}
            </button>}
        </div>}
        {(!builtin || registered) && <div className="mt-2 space-y-2">
            <div className={cn('min-w-0 text-xs leading-5 [overflow-wrap:anywhere]', secondary)}>
                {item.version && <span className="font-mono tabular-nums">v{item.version}</span>}
                {duration && <span>{item.version && ' · '}{duration}</span>}
                {item.indexStatus && <IndexNote status={item.indexStatus} />}
                {registered && (!builtin || !item.machine) && <div>{item.machine ? l('此 Runner 所有项目', 'All projects on this Runner') : item.project}</div>}
                {builtin && !!item.logSources?.length && <div>{item.logSources.length + l(' 个日志源', ' log sources')}</div>}
                {item.importRequest && <span>{l('申请有效至 ', 'Review by ') + new Date(item.importRequest.expires).toLocaleTimeString(locale)}</span>}
                {!builtin && !item.mcp && !item.skill && !registered && !item.importRequest && !item.version && <span>{item.actions.length + l(' 条命令', ' commands')}</span>}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1 border-t border-[var(--app-divider)] pt-2 max-sm:[&>button]:px-2">
                {compact ? <button type="button" className={cn(button, secondary, 'mr-auto')}
                    aria-label={l('更多操作', 'More actions')} aria-expanded={more} onClick={() => setMore(!more)}>
                    <MoreHorizontal size={18} aria-hidden />
                </button> : maintenance}
                {editRouting && item.routing && (status === 'enabled' || status === 'disabled') &&
                    <button type="button" className={button} onClick={editRouting}>
                        {l('推荐设置', 'Recommendation settings')}
                    </button>}
                {builtin && configure && <button type="button" className={cn(button, 'text-[var(--app-link)]')} onClick={configure}>
                    {pluginId === 'db' ? l('管理数据库', 'Databases')
                        : item.configured ? l('管理日志源', 'Log sources') : l('配置日志源', 'Set up logs')}
                </button>}
                {builtin && status === 'disabled' && <button type="button" className={cn(button, 'text-[var(--app-link)]')}
                    onClick={edit}>{l('启用', 'Enable')}</button>}
                {editable && <button type="button" className={cn(button, 'bg-[color-mix(in_srgb,var(--app-link)_9%,transparent)] text-[var(--app-link)] hover:bg-[color-mix(in_srgb,var(--app-link)_14%,transparent)]')}
                    onClick={edit}>{item.importRequest ? l('审核接入', 'Review import') : registered && status === 'enabled' ? l('管理', 'Manage') : l('启用', 'Enable')}<ChevronRight size={15} aria-hidden="true" /></button>}
            </div>
            {compact && more && <div className="flex flex-wrap items-center justify-end gap-1">{maintenance}</div>}
        </div>}
    </div>
}
