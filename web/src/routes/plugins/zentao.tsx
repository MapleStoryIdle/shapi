import { ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { field, FormSelect, linkButton as button, primary } from '@/components/ui/FormControls'
import { RunnerSelect } from '@/components/RunnerSelect'
import { Rules } from '@/components/zentao/Rules'
import { AssignBug, type Labels, type Send } from '@/components/zentao/AssignBug'
import { BugList, BugStatus } from '@/components/zentao/BugList'
import { useNavigate } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { Bug, MessageSquarePlus, ChevronRight, RefreshCw } from 'lucide-react'
import { DEFAULT_TEST_BRANCH, type ZenBug, type ZenDashboard } from '@hapi/protocol/schemas'
import { PluginPage, PluginRow, pluginPanel, usePluginPane } from '@/components/PluginLayout'
import { useMachines } from '@/hooks/queries/useMachines'
import { useZenTao } from '@/hooks/queries/useZenTao'
import { useTranslation } from '@/lib/use-translation'

const hint = 'text-xs text-[var(--app-hint)]'
const row = 'flex min-h-14 w-full items-center gap-3 border-b border-[var(--app-divider)] p-3 text-left text-sm last:border-0'
type Tab = 'bugs' | 'routes' | 'events' | 'settings'
type Props = { data: ZenDashboard, send: Send, l: Labels }

function Panel({ children }: { children: ReactNode }) {
    return <section className={pluginPanel + ' space-y-3 p-4 text-sm [overflow-wrap:anywhere]'}>{children}</section>
}

const stages = { analyze: '分析', fix: '修复与测试', review: '独立审查', deliver: '合入测试分支', resolve: '解决' }

function Settings({ data, l, send, machines }: Props & { machines: ReturnType<typeof useMachines>['machines'] }) {
    const [selected, select] = useState(data.machineId || '')
    const [hook, setHook] = useState('')
    const machineId = selected || machines.find(m => m.active)?.id || ''
    return <>
        <Panel>
            {data.profile && <div className="flex items-center justify-between gap-2">
                <div><strong>{data.profile.account}</strong><p className={hint}>{data.profile.baseUrl}</p></div>
            </div>}
            <RunnerSelect machines={machines} value={machineId} onChange={select} empty={l('选择设备', 'Choose Runner')} />
            <details className="text-sm">
                <summary className="cursor-pointer">{l('配置 Runner 本地凭证', 'Runner credentials')}</summary>
                <p className="my-2">{l('在设备的 HAPI_HOME 下创建 zentao.json，权限 600。请填写禅道网页地址，不是数据库地址。', 'Create zentao.json under HAPI_HOME, mode 600. Use the web URL, not the database.')}</p>
                <pre className="whitespace-pre-wrap rounded-lg bg-[var(--app-secondary-bg)] p-3 text-xs">{JSON.stringify({
                    machineId, baseUrl: 'https://example.com/zentao', username: 'account', password: '…', writes: []
                }, null, 2)}</pre>
                <p className="mt-2">{l('可用 authFile 指向本机 .zendao-auth 绝对路径，替代用户名和密码。', 'Use authFile with an absolute .zendao-auth path instead of username/password.')}</p>
                <p className="mt-2">{l('按需在 writes 中加入 assign、comment。', 'Optional writes: assign, comment.')}</p>
            </details>
            <button className={primary} disabled={!machineId} onClick={() => send({ op: 'connect', machineId })}>{l('测试并连接', 'Test & connect')}</button>
        </Panel>
        {data.profile && <Panel>
            <strong>Webhook</strong>
            <p>{l('自定义 JSON · Bug 事件 · 勾选 objectType、objectID 和 action', 'Custom JSON · Bug events · Include objectType, objectID and action')}</p>
            <button className={button} onClick={() => {
                if (window.confirm(l('生成新地址会立即停用原地址，继续？', 'Replace the previous webhook URL?'))) {
                    send({ op: 'rotate' }, r => { if (r.kind === 'hook') setHook(r.path) })
                }
            }}>{l('生成新地址', 'Generate new URL')}</button>
            {hook && <label className="block">{l('仅显示一次，请立即复制', 'Copy now, shown once')}
                <input className={field} readOnly value={hook} onFocus={e => e.target.select()} />
            </label>}
        </Panel>}
    </>
}

function Detail({ data, l, send, bug, show, allocate, close }: Props & { close: () => void; bug: ZenBug, show: (b: ZenBug) => void, allocate: () => void }) {
    const navigate = useNavigate()
    const job = data.jobs.find(j => j.bug.id === bug.id)
    const [account, assign] = useState('')
    const [comment, edit] = useState('')
    const [resolution, setResolution] = useState<'fixed' | 'bydesign'>('fixed')
    const [build, setBuild] = useState('trunk')
    const [op, action] = useState<'assign' | 'comment' | 'resolve' | null>(null)
    usePluginPane(() => op ? action(null) : close())
    const { id, version } = bug
    const labels = { assign: l('指派', 'Assign'), comment: l('评论', 'Comment'), resolve: l('解决', 'Resolve') }
    const testBranch = job?.flow?.testBranch ?? DEFAULT_TEST_BRANCH
    const outdated = job?.flow && job.state === 'completed' && job.bug.version !== version && bug.status === 'active'
    const available = !outdated && bug.status === 'active' && job?.state !== 'running' && data.enabled
    return <>
        <Panel>
            <div className="flex items-start justify-between gap-2">
                <h2 className="min-w-0 text-lg font-semibold [overflow-wrap:anywhere]">{bug.title}</h2>
                <button aria-label={l('刷新', 'Reload')} className={button} onClick={() => send({ op: 'bug', id }, r => { if (r.kind === 'bug') show(r.bug) })}>
                    <RefreshCw size={16} />
                </button>
            </div>
            {outdated && <p>{l('处理已完成，请刷新 Bug 状态', 'Workflow complete. Reload the bug.')}</p>}
            <div className="flex flex-wrap items-center gap-2">
                <BugStatus status={bug.status} l={l} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{bug.assignedTo || '—'}</span>
                <span className={'ml-auto font-mono ' + (bug.priority === 1 ? 'text-[var(--app-badge-error-text)]' : hint)}>P{bug.priority} / S{bug.severity}</span>
            </div>
            <p className={hint}>{l('产品', 'Product')} #{bug.product}{bug.edited && ' · ' + bug.edited}</p>
            {job?.sessionId && <button className={button} onClick={() => void navigate({ to: '/sessions/$sessionId', state: { returnToTool: true }, params: { sessionId: job.sessionId! } })}>
                {l('打开处理会话', 'Open session')} <ChevronRight size={15} /></button>}
            {bug.steps && <p className="max-h-[40dvh] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{bug.steps}</p>}
            {!!bug.history.length && <details>
                <summary className="cursor-pointer py-3 text-[var(--app-link)]">{l('变更记录', 'Changes')} · {bug.history.length}</summary>
                {bug.history.map((h, i) => <p key={i} className="whitespace-pre-wrap border-t border-[var(--app-divider)] py-2 [overflow-wrap:anywhere]">{h}</p>)}
            </details>}
        </Panel>
        {job && (job.result || job.stage) && <Panel>
            {job.stage && <strong>{l(stages[job.stage], job.stage)} · {job.flow?.branch} → {testBranch}</strong>}
            {job.history?.map((v, i) => <p key={i}>{v}</p>)}
            {job.result && !job.history?.at(-1)?.endsWith(job.result) && <p className="whitespace-pre-wrap">{job.result}</p>}
            {job.proof?.commit && <p className={hint}>{job.flow?.branch} {job.proof.commit.slice(0, 10)} · {testBranch} {job.proof.test?.slice(0, 10)}</p>}
            {job.state === 'approval' && job.requestId && data.enabled && <div className="flex gap-2">
                <button className={primary} onClick={() => send({ op: 'continue', id, requestId: job.requestId! })}>
                    {job.stage === 'fix' ? l('确认修复', 'Approve fix') : l('确认推送并合入 ', 'Approve push to ') + testBranch}</button>
                <button className={button} onClick={() => send({ op: 'cancel', id })}>{l('取消', 'Cancel')}</button>
            </div>}
        </Panel>}
        {job?.state === 'queued' && data.enabled && <Panel>
            <span>{l('排队中', 'Queued')}{job.position && ' · #' + job.position}</span>
            <button className={button} onClick={() => send({ op: 'cancel', id })}>{l('取消排队', 'Cancel job')}</button>
        </Panel>}
        {available && job?.state !== 'approval' && job?.state !== 'queued' && job?.state !== 'uncertain' &&
            <button className={primary + ' w-full'} onClick={allocate}>
                <MessageSquarePlus size={16} />{l('分配会话', 'Assign session')}
            </button>}
        {available && !!data.profile?.writes.length && <Panel>
            <div className="flex gap-1">{data.profile.writes.map(key =>
                <button key={key} className={op === key ? primary : button} onClick={() => {
                    setResolution('fixed')
                    action(key)
                    assign(key === 'resolve' ? bug.openedBy : '')
                    edit('')
                }}>{labels[key]}</button>)}</div>
            {op && <>
                {op !== 'comment' && <input className={field} placeholder={l('指派账号', 'Assign to')} value={account} onChange={e => assign(e.target.value)} />}
                {op === 'resolve' && <FormSelect aria-label={l('解决方案', 'Resolution')} value={resolution}
                    onChange={e => setResolution(e.target.value === 'bydesign' ? 'bydesign' : 'fixed')}>
                    <option value="fixed">{l('已修复', 'Fixed')}</option>
                    <option value="bydesign">{l('已确认非缺陷', 'Confirmed by design')}</option>
                </FormSelect>}
                {op === 'resolve' && resolution === 'fixed' && <label>{l('解决版本', 'Build')}<input className={field} value={build} onChange={e => setBuild(e.target.value)} /></label>}
                {op !== 'assign' && <textarea className={field + ' py-2'} placeholder={l('备注', 'Comment')} value={comment} onChange={e => edit(e.target.value)} />}
                <button className={primary} disabled={op !== 'comment' && !account.trim() || op !== 'assign' && !comment.trim() || op === 'resolve' && resolution === 'fixed' && !/^(trunk|[1-9]\d{0,9})$/.test(build)}
                    onClick={() => {
                        if (op !== 'resolve' && !window.confirm(`${labels[op]} #${id} · ${bug.title}\n${account}\n${comment}`)) return
                        const change = op === 'assign' ? { op, account } : op === 'comment' ? { op, comment }
                            : { op, account, comment, build: resolution === 'fixed' ? build : 'trunk', resolution }
                        send({ op: 'write', id, version, change, ...(op !== 'resolve' ? { confirmed: true as const } : {}) }, r => {
                            if (r.kind === 'bug') { action(null); show(r.bug) }
                        })
                    }}>{op === 'resolve' ? l('解决 Bug', 'Resolve bug') : l('确认写入禅道', 'Confirm ZenTao update')}</button>
            </>}
        </Panel>}
    </>
}

export default function ZenTaoPage() {
    const { locale, t } = useTranslation()
    const l: Labels = (zh, en) => locale === 'zh-CN' ? zh : en
    const { api, query, command } = useZenTao()
    const { machines } = useMachines(api, true)
    const [tab, select] = useState<Tab>('bugs')
    const [bug, show] = useState<ZenBug | null>(null)
    const [allocation, allocate] = useState<ZenBug | null>(null)
    const [notice, setNotice] = useState('')
    const errors = {
        config: l('检查 Runner 的 zentao.json 和设备 ID。不能切换到其他实例或账号。', 'Check Runner zentao.json and machine ID. Instance and account must match.'),
        auth: l('认证失败，请检查禅道账号和权限。', 'Check ZenTao credentials and access.'),
        conflict: l('状态或权限已变化，或操作已提交。请重新查询。', 'Changed state, permissions or already submitted. Reload first.'),
        unsupported: l('当前实例未开放此操作。', 'Operation unavailable.'),
        invalid: l('禅道返回数据异常。', 'Invalid ZenTao response.'),
        uncertain: l('写入结果未确认，请先到禅道核对，勿重复操作。', 'Unverified write. Check ZenTao before retrying.'),
        unavailable: l('Runner 或禅道暂时不可用。', 'Runner or ZenTao unavailable.')
    }
    const send: Send = (input, done) => {
        setNotice('')
        command.mutate(input, {
            onSuccess(result) {
                if (result.kind === 'error') return setNotice(errors[result.code])
                if (input.op === 'queue' && result.kind === 'ok') {
                    setNotice('#' + input.id + l(' 已加入处理队列', ' added to queue'))
                    done?.(result)
                    return
                }
                if (['ok', 'profile'].includes(result.kind) || input.op === 'write') setNotice(l('操作成功', 'Saved'))
                done?.(result)
            },
            onError() { setNotice(input.op === 'write' ? errors.uncertain : l('请求失败，请检查输入和连接。', 'Request failed. Check input and connection.')) }
        })
    }
    const open = (id: number, assign = false) => send({ op: 'bug', id }, r => {
        if (r.kind === 'bug' && r.bug.id === id) {
            if (assign) allocate(r.bug)
            else show(r.bug)
        }
    })
    const data = query.data
    const tabs: Record<Tab, string> = { bugs: 'Bug', routes: l('需求路由', 'Routing'), events: l('记录', 'Activity'), settings: l('连接', 'Connection') }
    const active = data?.profile ? tab : 'settings'
    return <PluginPage title={bug ? 'Bug #' + bug.id : t('plugins.zentao')}>
        {query.isError && <ErrorNotice><button className={button} onClick={() => void query.refetch()}>{l('加载失败，重试', 'Load failed · Retry')}</button></ErrorNotice>}
        {query.isLoading && <ListSkeleton label={t('loading')} />}
        {data && <fieldset disabled={command.isPending} className="min-w-0 space-y-4">
            {data.profile && !bug && <section className={pluginPanel}>
                <PluginRow icon={Bug} title={t('plugins.zentao.toggle')}
                    toggle={{ label: t('plugins.zentao.toggle'), checked: data.enabled, disabled: command.isPending,
                        onChange: enabled => send({ op: 'enable', enabled }) }} />
            </section>}
            {data.profile && !bug && <nav className="flex justify-between overflow-x-auto rounded-xl bg-[var(--app-bg)] p-1">
                {(Object.keys(tabs) as Tab[]).map(key => <button key={key} aria-pressed={active === key} className={(active === key ? primary : button) + ' flex-1 whitespace-nowrap'}
                    onClick={() => { select(key); setNotice('') }}>{tabs[key]}</button>)}
            </nav>}
            {command.isPending && <RefreshCw className="mx-auto animate-spin" size={17} />}
            {notice && !allocation && <p role="status" className="text-sm">{notice}</p>}
            {data.profile && !data.enabled && <p className={hint}>{l('插件已停用', 'Plugin disabled')}</p>}
            {active === 'bugs' && data.enabled && <div hidden={!!bug}>
                <BugList data={data} l={l} open={open} />
            </div>}
            {allocation && <AssignBug key={allocation.version} data={data} l={l} bug={allocation} send={send}
                busy={command.isPending} notice={notice} close={() => allocate(null)} />}
            {bug ? <Detail close={() => { if (!command.isPending) { show(null); setNotice('') } }} key={bug.version} data={data} l={l} send={send} bug={bug} show={show}
                allocate={() => { setNotice(''); allocate(bug) }} /> : <>
                {active === 'settings' && <Settings data={data} l={l} send={send} machines={machines} />}
                {active === 'routes' && <Rules clearNotice={() => setNotice('')} data={data} l={l} send={send} busy={command.isPending} notice={notice} />}
                {active === 'events' && <section className={pluginPanel}>
                    <div className={row}>{l('待同步', 'Pending sync')} · {data.pending}</div>
                    {data.failed.map(id => <button className={button} key={id} onClick={() => send({ op: 'retry', id })}>#{id} {l('重新同步', 'Retry')}</button>)}
                    {data.events.map((e, i) => <div key={i} className={row}>
                        <span className="flex-1">#{e.id} · {e.action}<span className={'block ' + hint}>{new Date(e.at).toLocaleString()}</span></span>
                        <span>{e.status}</span>
                    </div>)}
                </section>}
            </>}
        </fieldset>}
    </PluginPage>
}
