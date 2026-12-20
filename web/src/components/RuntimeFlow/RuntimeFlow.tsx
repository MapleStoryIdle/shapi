import * as Dialog from '@radix-ui/react-dialog'
import { useNavigate } from '@tanstack/react-router'
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
    Activity, ArrowUpRight, Blocks, Bot, Braces, BookOpen, ChevronDown, ChevronLeft,
    CircleAlert, CircleCheck, CircleHelp, EyeOff, KeyRound, ListTree, LoaderCircle, Monitor, ShieldCheck,
    SquareTerminal, Waypoints
} from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'
import { useSessionConnection } from '@/lib/session-connection-context'
import { runtimeFlow, sameFlow, type FlowEvent, type FlowSource } from './flow'
import { eventKey, useConcurrentCalls } from './useConcurrentCalls'
import './flow.css'

const icons = { MCP: Blocks, CLI: SquareTerminal, API: Braces, Skill: BookOpen }
const actions = new Map<string, [string, string]>([
    ['gh pr list', ['查看 PR 列表', 'List pull requests']],
    ['gh pr view', ['查看 PR 详情', 'View pull request']],
    ['gh pr checks', ['查看 PR 检查结果', 'Check pull request']],
    ['gh pr diff', ['查看 PR 差异', 'View changes']],
    ['gh pr create', ['创建 PR', 'Create pull request']],
    ['gh pr merge', ['合并 PR', 'Merge pull request']],
    ['gh issue list', ['查看问题列表', 'List issues']],
    ['gh issue view', ['查看问题详情', 'View issue']],
    ['gh run list', ['查看工作流运行列表', 'List workflow runs']],
    ['gh run view', ['查看工作流运行详情', 'View workflow run']],
    ['kubectl get pods', ['查看 Pod 列表', 'List pods']],
    ['kubectl logs', ['查看容器日志', 'View container logs']],
    ['bc-prod-obs logs', ['日志查询', 'Search logs']],
    ['bc-prod-obs inventory', ['资源清单', 'Resource inventory']],
    ['bc-prod-obs dms guide', ['查看 DMS 使用说明', 'View DMS guide']],
    ['pipeline list', ['查看流水线', 'List pipelines']],
    ['pipeline trigger', ['触发流水线', 'Trigger pipeline']],
    ['logs search', ['查询日志', 'Search logs']],
    ['SHAPI db_query', ['查询数据库', 'Query database']],
    ['SHAPI db_schema', ['查看表结构', 'Inspect schema']],
    ['SHAPI db_search', ['搜索表和字段', 'Search tables and columns']],
    ['SHAPI db_list', ['查看数据库连接', 'List connections']]
])
const catalog = new Map<string, [string, string]>([
    ['list', ['查看列表', 'List services']], ['info', ['查看详情', 'View details']],
    ['search', ['搜索插件', 'Search plugins']], ['discover', ['发现插件', 'Discover plugins']],
    ['inspect', ['检查插件', 'Inspect plugin']], ['import', ['导入插件', 'Import plugin']],
    ['refresh', ['刷新插件', 'Refresh plugin']], ['doctor', ['诊断插件', 'Diagnose plugin']],
    ['help', ['查看用法', 'View usage']]
])
const routes = { MCP: '/plugins/mcp', CLI: '/plugins/cli', API: '/plugins/api', Skill: '/skills',
    memory: '/growth', credentials: '/settings/credentials', database: '/plugins/database' } as const
type Destination = keyof typeof routes

type Props = { source: FlowSource; title: string; close: () => void }

function Unobserved({ label }: { label: string }) {
    return <EyeOff className="rf-unobserved" size={14} role="img" aria-label={label} />
}

// The marker travels one wire height. Non-overlapping CSS phases keep only
// one light visible without a timer, path measurement or JS frame loop.
function Straight({ phase }: { phase?: 'start' | 'approval' | 'end' | 'direct' }) {
    return <div className="rf-wire" aria-hidden>
        {phase && <span className="rf-pulse" data-phase={phase} />}
    </div>
}

function RuntimeFlow(props: Props) {
    const [visible, setVisible] = useState(!document.hidden)
    useEffect(() => {
        const update = () => setVisible(!document.hidden)
        document.addEventListener('visibilitychange', update)
        return () => document.removeEventListener('visibilitychange', update)
    }, [])
    const { locale } = useTranslation()
    return <Dialog.Root open onOpenChange={open => { if (!open) props.close() }}>
        <Dialog.Portal>
            <Dialog.Overlay className="runtime-shade" />
            <Dialog.Content aria-describedby={undefined} onOpenAutoFocus={e => {
                e.preventDefault()
                if (e.target instanceof HTMLElement) e.target.focus()
            }} className="runtime-flow" data-testid="runtime-flow">
                <Dialog.Title className="sr-only">{locale === 'zh-CN' ? 'Agent 调用链' : 'Agent flow'}</Dialog.Title>
                {visible && <Live {...props} />}
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
}

export default memo(RuntimeFlow, (a, b) => a.title === b.title && a.close === b.close && sameFlow(a.source, b.source))

type Snapshot = ReturnType<typeof runtimeFlow>

function Live(props: Props) {
    const connection = useSessionConnection()
    const stale = !!connection && connection.health !== 'connected'
    const { blocks, running, waiting, incomplete } = props.source
    const snapshot = useMemo(() => runtimeFlow({ blocks, running: running && !stale, waiting: waiting && !stale, incomplete }),
        [blocks, running, waiting, incomplete, stale])
    return <MapView {...props} key={snapshot.turn ?? 'partial'} snapshot={snapshot} stale={stale} />
}

function MapView({ source, title, close, snapshot, stale }: Props & { snapshot: Snapshot; stale: boolean }) {
    const { locale } = useTranslation()
    const l = (cn: string, en: string) => locale === 'zh-CN' ? cn : en
    const navigate = useNavigate()
    function go(target: Destination) {
        close()
        if (target === 'MCP') void navigate({ to: '/plugins/mcp', search: { machineId: source.machineId } })
        else void navigate({ to: routes[target] })
    }
    const [scope, setScope] = useState('*')
    const [selected, select] = useState<string>()
    const [expanded, expand] = useState(false)
    const body = useRef<HTMLDivElement>(null)
    function showEvent(id?: string) {
        select(id)
        if (body.current) body.current.scrollTop = 0
    }
    const { agents, events, references, truncated, turn } = snapshot
    const activeScope = scope && !agents.includes(scope) ? '*' : scope
    const rows = activeScope === '*' ? events : events.filter(row => row.agent === activeScope)
    const { active, held } = useConcurrentCalls(events, activeScope, stale)
    const pinned = selected ? rows.find(row => eventKey(row) === selected) : undefined
    const focus = pinned ?? active.find(row => row.op !== 'agent') ?? active[0] ?? held[0] ?? rows[0]
    const parallel = !pinned && active.length + held.length > 1
    const sub = (key: string) => key ? l('子 Agent ', 'Child ') + (agents.indexOf(key) + 1) : l('主 Agent', 'Main')
    const states: Record<FlowEvent['state'], string> = {
        completed: l('工具已返回', 'Returned'), error: l('工具报错', 'Failed'), running: l('调用中', 'Running'),
        pending: l('等待中', 'Pending'), denied: l('已拒绝', 'Denied'), canceled: l('已取消', 'Canceled'),
        unknown: l('调用结果', 'Tool result')
    }
    const labels: Record<FlowEvent['op'], string> = {
        knowledge: l('知识检索', 'Knowledge search'), capability: l('能力检索', 'Capability search'),
        suggest: l('提交记忆候选', 'Suggest memory'), save: l('请求保存记忆', 'Save request'),
        database: l('数据库工具', 'Database tool'), internal: l('调用工具', 'Call tool'), external: l('调用外部工具', 'Call external tool'),
        catalog: l('查询工具说明', 'Tool lookup'), plugin: l('插件命令', 'Plugin command'),
        request: l('发送请求', 'Send request'), skillRead: l('读取技能说明', 'Read skill file'),
        skill: l('调用技能', 'Skill invocation'), shell: l('终端命令', 'Terminal command'),
        direct: l('疑似直接调用', 'Possible direct call'), agent: l('子 Agent', 'Child agent'), system: l('其他工具', 'Other tool')
    }
    const heading = (row: FlowEvent) => row.branch
        ? [row.branch, row.target].filter(Boolean).join(' · ') : labels[row.op]
    function detail(row: FlowEvent) {
        if (!row.branch) return
        if (!row.action) return labels[row.op]
        const description = row.op === 'catalog' ? catalog.get(row.action)
            : row.op === 'plugin' || row.op === 'direct' || row.op === 'database'
                ? actions.get(row.target + ' ' + row.action) : undefined
        const summary = description ? l(...description) : labels[row.op]
        return summary + ' · ' + row.action
    }
    const label = (row: FlowEvent) => [heading(row), detail(row)].filter(Boolean).join(' · ')
    const live = !stale && !source.incomplete && (source.running || source.waiting)
    const health = stale ? l('连接异常', 'Disconnected') : source.incomplete ? l('未同步', 'Not current')
        : source.waiting ? l('等待输入', 'Awaiting input') : live ? l('实时', 'Live') : l('未运行', 'Idle')
    const permissionLabels = {
        pending: l('等待审批', 'Awaiting approval'), approved: l('工具审批通过', 'Tool approved'),
        denied: l('审批已拒绝', 'Approval denied'), canceled: l('审批已取消', 'Approval canceled')
    }
    const flowName = source.flavor ? source.flavor[0].toUpperCase() + source.flavor.slice(1) : 'Agent'
    const unknownResult = <Unobserved label={l('结果不可观测', 'Result not visible')} />
    const eventLimit = 30

    function agentNode(agent: string) {
        return <button className="rf-node" onClick={() => go('memory')}>
            <i><Bot /></i><span><b>{flowName}</b>
                {!!references && !agent && <small><BookOpen size={12} />
                    {l('消息附带 ', 'Message includes ') + references + l(' 条记忆', ' references')}
                </small>}
            </span>
            <small>{sub(agent)}<ArrowUpRight size={13} /></small>
        </button>
    }

    function callPath(row: FlowEvent) {
        const state = row.state
        const resultText = row.hits != null ? l('返回 ', 'Returned ') + row.hits + l(' 项', ' items')
            : row.learning === 'pending' ? l('等待成长中心审核', 'Awaiting review')
            : row.learning === 'saved' ? l('已保存记忆', 'Memory saved') : states[state]
        const busy = state === 'running' && live && (!source.waiting || parallel)
        const failed = state === 'error' || state === 'denied' || state === 'canceled'
        const StatusIcon = failed ? CircleAlert : busy ? LoaderCircle : state === 'completed' ? CircleCheck : CircleHelp
        const permission = row.permission
        const branch = row.branch
        const destination = row.op === 'database' ? 'database' : ['capability', 'knowledge', 'save', 'suggest'].includes(row.op)
            ? 'memory' : branch
        const ToolIcon = branch ? icons[branch] : row.op === 'shell' ? SquareTerminal : row.op === 'agent' ? Bot : Blocks
        const toolDetail = detail(row)
        const approved = permission === 'approved'
        const routeKey = JSON.stringify([row.agent, row.id, branch, approved])
        const nextPhase = approved ? 'approval' : 'direct'
        const requestLink = row.op === 'plugin' || row.op === 'request' || row.op === 'database'
        return <>
            <Straight key={'start' + routeKey} phase={busy ? 'start' : undefined} />
            <button className="rf-node rf-tool" disabled={!destination} onClick={() => destination && go(destination)}>
                <i><ToolIcon /></i>
                <span><b>{heading(row)}{row.unknownServer && <Unobserved label={l('MCP 来源不可观测', 'MCP origin unknown')} />}</b>
                    {toolDetail && <small>{toolDetail}</small>}</span>
                {destination && <ArrowUpRight size={15} />}
            </button>
            <Straight key={'next' + routeKey} phase={busy ? nextPhase : undefined} />
            {permission && <>
                <div className="rf-gate" data-approved={approved} data-error={failed && !approved}>
                    {approved ? <ShieldCheck size={15} /> : <CircleHelp size={15} />}
                    {permissionLabels[permission]}
                </div>
                {approved && <Straight key={routeKey} phase={busy ? 'end' : undefined} />}
            </>}
            {(!permission || approved) && (row.credentialError ? <button
                className="rf-gate rf-credential" data-error="true" onClick={() => go('credentials')}>
                <KeyRound size={16} />
                {l('凭据不可用', 'Credentials unavailable')}
                <ArrowUpRight size={14} />
            </button> : <div className="rf-node rf-result" data-busy={busy} data-error={failed} aria-live="polite">
                <i>{state === 'unknown' ? unknownResult : <StatusIcon className={busy ? 'motion-safe:animate-spin' : ''} />}</i>
                <b>{resultText}</b>
                {row.duration != null && <small>{Math.round(row.duration)} ms</small>}
                {requestLink && state !== 'unknown' && <Unobserved label={l('上游执行不可观测', 'Upstream execution unknown')} />}
            </div>)}
        </>
    }

    return <>
        <header>
            <div className="rf-line">
                <Dialog.Close aria-label={l('返回会话', 'Return to session')}><ChevronLeft size={22} /></Dialog.Close>
                <strong>{l('Agent 调用链', 'Agent flow')}</strong>
                <span className="rf-state" data-live={live} role="status">{health}</span>
            </div>
            <div className="rf-title">{title}</div>
            <small><Monitor size={13} /> {source.native ? l('原生 Codex', 'Native Codex') : 'SHAPI'}
                {' · '}{l('本轮', 'Current turn')}{active.length > 1 && l(' · 进行中 ', ' · Active ') + active.length}</small>
            {agents.length > 0 && <div className="rf-scopes">
                {['*', '', ...agents].map(id => <button key={id} aria-pressed={activeScope === id}
                    onClick={() => { setScope(id); showEvent() }}>{id === '*' ? l('全部', 'All') : sub(id)}</button>)}
            </div>}
        </header>
        <div className="rf-body" ref={body}>
            <div className="rf-map">
                {truncated && turn && <p>{l('本轮较长，仅展示部分事件。', 'Partial view of a long turn.')}</p>}
                {parallel ? <Parallel key={activeScope} active={active} held={held} agentNode={agentNode} callPath={callPath} /> : <>
                    {agentNode(focus?.agent ?? (activeScope === '*' ? '' : activeScope))}
                    {focus ? callPath(focus) : <p className="rf-empty">{turn ? l('暂无工具调用', 'No tool calls yet')
                        : <Unobserved label={l('本轮起点不可观测', 'Turn boundary not visible')} />}</p>}
                </>}
            </div>
            <button className="rf-more" aria-expanded={expanded} onClick={e => {
                if (expanded) select(undefined)
                else {
                    const button = e.currentTarget
                    requestAnimationFrame(() => button.scrollIntoView?.({ block: 'start' }))
                }
                expand(!expanded)
            }}>
                <ListTree size={17} /> {l('本轮事件', 'Turn events')} · {rows.length}
                <small>{l('观测范围', 'Coverage')} <ChevronDown size={16} /></small>
            </button>
            {expanded && <div className="rf-details">
                {selected && <button className="rf-follow" onClick={() => showEvent()}><Activity size={15} />{l('跟随最新', 'Follow latest')}</button>}
                {rows.slice(0, eventLimit).map(row => <button key={eventKey(row)} aria-pressed={pinned === row} onClick={() => showEvent(eventKey(row))}>
                    <time>{new Date(row.time).toLocaleTimeString(locale, { hour12: false })}</time>
                    <span>{label(row)}{agents.length > 0 && <small>{sub(row.agent)}</small>}</span>
                    <small>{row.state === 'unknown' ? unknownResult : states[row.state]}</small>
                </button>)}
                {rows.length > eventLimit && <p>{l('仅列出最近 30 条。', 'Showing the latest 30.')}</p>}
                <p><Waypoints size={14} /> {l('仅依据会话消息。记忆标记不代表模型已使用；命中不代表执行。',
                    'Session events only. References and matches do not prove use.')}</p>
                {focus?.op === 'direct' && <p>{l('仅识别到命令入口，无法确认是否绕过 SHAPI。', 'Only the command is visible. Bypass cannot be established.')}</p>}
                {agents.length > 0 && <p>{l('子 Agent 仅显示明确归属的事件。', 'Only attributed child events are visible.')}</p>}
            </div>}
        </div>
    </>
}

const branchLimit = 5

function Parallel({ active, held, agentNode, callPath }: {
    active: FlowEvent[]
    held: FlowEvent[]
    agentNode: (id: string) => ReactNode
    callPath: (row: FlowEvent) => ReactNode
}) {
    const [all, setAll] = useState(false)
    const { locale } = useTranslation()
    const calls = [...active, ...held]
    const extra = calls.length - branchLimit
    const groups = new Map<string, FlowEvent[]>()
    // Live work has priority over lingering results for the visible slots.
    // Restore start order within each group so a completion doesn't swap lanes.
    const visible = all ? calls : calls.slice(0, branchLimit)
    visible.sort((a, b) => a.time - b.time || eventKey(a).localeCompare(eventKey(b)))
    for (const row of visible) {
        const group = groups.get(row.agent)
        if (group) group.push(row)
        else groups.set(row.agent, [row])
    }
    return <div className="rf-parallel">
        {Array.from(groups, ([agent, group]) => <section className="rf-group" key={agent}>
            {agentNode(agent)}
            {Array.from({ length: Math.ceil(group.length / branchLimit) }, (_, index) =>
                <div className="rf-lanes" key={index}>
                    {group.slice(index * branchLimit, (index + 1) * branchLimit).map(row =>
                        <div className="rf-lane" key={eventKey(row)} data-state={row.state}>
                            {callPath(row)}
                        </div>)}
                </div>)}
        </section>)}
        {extra > 0 && <button className="rf-overflow" aria-expanded={all} onClick={() => setAll(!all)}>
            {locale === 'zh-CN' ? all ? '收起' : '展开其余 ' + extra + ' 个调用' : all ? 'Show less' : extra === 1 ? 'Show 1 more call' : 'Show ' + extra + ' more calls'}
            <ChevronDown size={16} />
        </button>}
    </div>
}
