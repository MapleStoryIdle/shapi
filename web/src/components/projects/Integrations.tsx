import { useState } from 'react'
import { Repositories } from './Forms'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Bug, GitBranch, Webhook } from 'lucide-react'
import { DEFAULT_TEST_BRANCH, TestBranchSchema, type ProjectBoard, type ProjectCommand, type PipelineProvider } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { SessionJump, workLinkClass } from '@/components/workbench/WorkbenchUI'
import { useAppContext } from '@/lib/app-context'
import { useCopy } from './copy'

type Props = {
    data: ProjectBoard; busy: boolean; send: (input: ProjectCommand) => void; token?: string
}

const payloads = [
    { eventId: 'R1', kind: 'requirement', title: 'Search', content: 'Filter by status' },
    { eventId: 'T1', kind: 'testcase', target: 'R1', content: 'Verify empty results' },
    { eventId: 'B1', kind: 'bug', title: 'Search', content: 'Wrong order' }
].map(item => JSON.stringify(item)).join('\n\n')

function WebhookCard({ data: { hookEnabled }, busy, send, token }: Props) {
    const { cn } = useCopy()
    const { baseUrl } = useAppContext()
    const [confirm, setConfirm] = useState<'rotate' | 'revoke'>()
    const rotate = cn ? '轮换密钥' : 'Rotate key'
    const revoke = cn ? '撤销密钥' : 'Revoke key'
    return <section className="pm-card pm-integration">
        <h2><span className="pm-mark"><Webhook size={21} aria-hidden /></span>
            {cn ? '需求与用例' : 'Requirements & tests'}
            <span className="pm-status ml-auto" data-state={hookEnabled ? 'completed' : 'inbox'}>
                {hookEnabled ? cn ? '已启用' : 'Enabled' : cn ? '未启用' : 'Disabled'}
            </span>
        </h2>
        <code className="pm-code"><b className="pm-blue">POST</b> {(baseUrl || window.location.origin).replace(/\/$/, '')}/hooks/projects</code>
        <p className="pm-muted">{cn ? '使用 Bearer 密钥提交 JSON。事项进入收件箱，启动前可追加用例。' : 'Send JSON with a Bearer key. Items go to the inbox. Append tests before starting.'}</p>
        {token && <label className="grid gap-2 font-medium">{cn ? '密钥仅显示一次，请立即复制' : 'Copy now — shown once'}
            <input className="pm-field" readOnly value={token} onFocus={e => e.target.select()} /></label>}
        <details>
            <summary className={workLinkClass + ' content-center'}>{cn ? '请求示例' : 'Example payloads'}</summary>
            <pre className="pm-code whitespace-pre-wrap">{payloads}</pre>
        </details>
        <div className="flex flex-wrap justify-end gap-2">
            {hookEnabled && <Button variant="outline" disabled={busy} onClick={() => setConfirm('revoke')}>{revoke}</Button>}
            <Button variant={hookEnabled ? 'outline' : 'default'} disabled={busy}
                onClick={() => hookEnabled ? setConfirm('rotate') : send({ op: 'rotate' })}>
                {hookEnabled ? rotate : cn ? '启用 Webhook' : 'Enable webhook'}
            </Button>
        </div>
        {confirm && <ConfirmDialog isOpen destructive onClose={() => setConfirm(undefined)}
            title={confirm === 'rotate' ? rotate : revoke} confirmLabel={confirm === 'rotate' ? rotate : revoke}
            description={cn ? '现有密钥将立即失效，使用它的外部请求将被拒绝。' : 'The current key will stop working immediately.'}
            confirmingLabel="…" isPending={busy} onConfirm={async () => send({ op: confirm })} />}
    </section>
}

function PipelineForm({ data: { project: p, selected }, busy, send, close }: Props & { close: () => void }) {
    const { cn } = useCopy()
    const origins = p.repositories?.filter(r => r.origin && !p.pipelines?.some(item => item.repo === r.dir)) ?? []
    const [provider, setProvider] = useState<PipelineProvider>('gitlab')
    const [target, setTarget] = useState(origins.length === 1 ? origins[0].dir : '')
    const [testBranch, setTestBranch] = useState(selected?.testBranch ?? DEFAULT_TEST_BRANCH)
    const [pipelineId, setPipelineId] = useState('')
    const [confirm, setConfirm] = useState(false)
    const repo = origins.find(t => t.dir === target)?.origin
    const validBranch = TestBranchSchema.safeParse(testBranch).success
    const validId = provider !== 'yunxiao' || /^\d{1,24}$/.test(pipelineId)
    const authorize = cn ? '授权自动触发' : 'Authorize automatic runs'
    return <div className="pm-form">
        <label>{cn ? '仓库' : 'Repository'}
            <select className="pm-field" value={target} disabled={busy} onChange={e => setTarget(e.target.value)}>
                <option value="">{cn ? '选择仓库' : 'Select repository'}</option>
                {origins.map(t => <option key={t.dir} value={t.dir}>{t.dir} · {t.origin?.host}/{t.origin?.project}</option>)}
            </select>
        </label>
        <label>{cn ? '流水线平台' : 'Provider'}
            <select className="pm-field" value={provider} disabled={busy} onChange={e => setProvider(e.target.value === 'gitlab' ? 'gitlab' : 'yunxiao')}>
                <option value="gitlab">GitLab</option><option value="yunxiao">{cn ? '云效' : 'Flow'}</option>
            </select>
        </label>
        {provider === 'yunxiao' && <label>{cn ? '流水线 ID' : 'Pipeline ID'}
            <input className="pm-field" inputMode="numeric" maxLength={24} value={pipelineId} disabled={busy}
                aria-invalid={!validId} onChange={e => setPipelineId(e.target.value)} />
            {!validId && <span className="pm-danger">{cn ? '请输入数字 ID' : 'Enter a numeric ID'}</span>}
        </label>}
        <label>{cn ? '测试分支' : 'Test branch'}
            <input className="pm-field" value={testBranch} maxLength={512} autoCapitalize="none" spellCheck={false}
                disabled={busy} aria-invalid={!validBranch} onChange={e => setTestBranch(e.target.value)} />
            {!validBranch && <span className="pm-danger">{cn ? '请输入有效的分支名，如 release/uat' : 'Enter a branch name such as release/uat'}</span>}
        </label>
        <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>{cn ? '取消' : 'Cancel'}</Button>
            <Button disabled={busy || !repo || !validBranch || !validId} onClick={() => setConfirm(true)}>{authorize}</Button>
        </div>
        {confirm && repo && <ConfirmDialog isOpen onClose={() => setConfirm(false)} title={authorize} confirmLabel={authorize}
            description={<span className="block [overflow-wrap:anywhere]">
                {cn ? '请确认此目标仅用于测试环境。此后符合条件的修复将自动触发流水线。' : 'Confirm this is a test environment. Eligible fixes will trigger automatic runs.'}
                <strong className="mt-3 block">{target} · {provider} · {repo.host}/{repo.project} · {testBranch} {provider === 'yunxiao' && pipelineId}</strong>
            </span>}
            confirmingLabel="…" isPending={busy} onConfirm={async () => send({ op: 'enablePipeline', confirmTestBranch: true,
                target: { repo: target, provider, project: repo.project, host: repo.host, testBranch, pipelineId: provider === 'yunxiao' ? pipelineId : undefined } })} />}
    </div>
}

export function Integrations(props: Props) {
    const { data: { project: p, zen, deliveries }, busy, send } = props
    const { cn } = useCopy()
    const [editing, setEditing] = useState(false)
    const link = workLinkClass + ' inline-flex items-center gap-1 ml-auto text-sm'
    return <div className="grid items-start gap-5 md:grid-cols-2">
        <div className="grid gap-5">
            <WebhookCard {...props} />
            <section className="pm-card pm-integration">
                <h2><span className="pm-mark" data-role="architect"><Bug size={21} aria-hidden /></span>
                    {cn ? '禅道缺陷' : 'ZenTao bugs'}
                    <Link className={link} to="/plugins/zentao">{cn ? '配置规则' : 'Rules'}<ArrowUpRight size={16} aria-hidden /></Link>
                </h2>
                <SessionJump id={p.sourceSessionId} className="inline-flex items-center">{cn ? '来源会话' : 'Source session'} · {p.sourceSessionId.slice(0, 8)}</SessionJump>
                {zen.map(z => <div className="pm-record" key={z.id}>
                    <strong>#{z.id} {z.title}</strong><div className="pm-muted">{z.stage} {z.state}</div>
                </div>)}
            </section>
        </div>
        <div className="grid gap-5">
            <div className="pm-card pm-integration"><Repositories project={p} busy={busy} send={send} /></div>
            <section className="pm-card pm-integration">
                <h2><span className="pm-mark" data-role="qa"><GitBranch size={21} aria-hidden /></span>
                    {cn ? '测试流水线' : 'Test pipeline'}
                    <Link to="/plugins/pipelines" className={link}>{cn ? '管理连接' : 'Connections'}<ArrowUpRight size={16} aria-hidden /></Link>
                </h2>
                <p className="pm-muted">{cn ? '测试分支须与禅道规则一致。修复已推送且禅道已标记为解决，才会触发流水线。' :
                    'Use the same test branch as ZenTao. Only verified pushes with confirmed resolution qualify.'}</p>
                {p.pipelines?.map(item => <div key={item.approval} className="pm-record flex flex-wrap items-center justify-between gap-2">
                    <div>{item.repo} · {item.provider} · {item.host}/{item.project}
                        <strong className="pm-blue mt-1 block">{item.testBranch} {item.pipelineId}</strong>
                    </div>
                    <Button variant="outline" disabled={busy} onClick={() => { setEditing(false); send({ op: 'disablePipeline', approval: item.approval }) }}>
                        {cn ? '关闭自动触发' : 'Disable automatic runs'}
                    </Button>
                </div>)}
                {p.repositories?.some(r => r.origin && !p.pipelines?.some(item => item.repo === r.dir)) ?
                    editing ? <PipelineForm {...props} close={() => setEditing(false)} send={cmd => { setEditing(false); send(cmd) }} /> :
                        <Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>{cn ? '配置测试流水线' : 'Set up test pipeline'}</Button>
                    : !p.pipelines?.length && <p className="pm-muted">{cn ? '需要有 origin 的仓库' : 'Requires a repository with an origin remote'}</p>}
                {deliveries.map(d => <div className="pm-record" key={d.repo + ':' + d.branch + ':' + d.sha}>
                    <strong>#{d.bug} · {d.repo} · {d.branch} · {d.sha.slice(0, 8)}</strong><div className="pm-muted">{d.status} {d.run}</div>
                </div>)}
            </section>
        </div>
    </div>
}
