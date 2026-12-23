import { useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRight, ArrowUpRight, CircleAlert, MessageCircle, RefreshCw, Settings2 } from 'lucide-react'
import type { Project, ProjectBoard, ProjectCommand, ProjectRole, ProjectStage, ProjectTicket } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { useCopy } from './copy'

export type RecoveryActions = {
    project?: Project
    recovery?: ProjectBoard['recovery']
    settings?: () => void
    integrations?: () => void
    refresh?: () => void
    refreshing?: boolean
}

const roles: Record<ProjectStage, ProjectRole> = {
    intake: 'pm', analysis: 'analyst', design: 'architect', assign: 'pm', develop: 'developer', review: 'architect', qa: 'qa', release: 'pm'
}

const steps = {
    source: ['先恢复来源会话，或在项目设置中更换同目录的在线会话。', 'Restore the source session or select an online session in the same directory in Settings.'],
    member: ['若成员已离线且无法恢复，在项目设置勾选「下次派工时重建离线成员会话」并保存。', 'If offline, enable replacement in Settings and save.'],
    busy: ['会话仍有任务。等它结束后再检查，避免重复执行。', 'Wait for the current turn to finish, then recheck.'],
    locked: ['同目录的禅道任务还未结束。在外部接入中核对交付状态，结束后再检查。', 'Check the ZenTao job in Integrations. Recheck after it finishes.'],
    limit: ['这条事项太长，无法继续。先保存已有成果，再取消事项并把剩余工作拆成小需求。取消不会回滚代码。', 'Save the work so far, cancel this oversized item, then split the remaining work. Cancellation does not undo edits.'],
    decision: ['补充缺少的业务规则或条件。不确定时先让 PM 给出处理方案。', 'Supply the missing rule or condition, or ask PM for a plan first.'],
    result: ['未能确认本阶段的交付结果。先看会话核对已完成的工作，再写明需要补充的内容。', 'Check what was done in the session, then specify the missing result or evidence.'],
    uncertain: ['上次执行可能已产生改动。先核对会话和现有代码，只让成员补做未完成的部分。', 'Check existing edits and the session. Request only the unfinished work.'],
    rework: ['核对最近一次未通过的用例，写清预期结果和修复范围。', 'Review the last failing check. Specify the expected result and scope of the fix.'],
    scope: ['在项目设置重新识别仓库，核对目录和分支，再告诉 PM 每项任务对应的仓库。', 'Rescan repositories in Settings, check branches and tell PM which repository each task belongs to.'],
    session: ['会话检查已通过。核对之前的工作，再说明从哪里继续。', 'Session check passed. Verify earlier work and specify where to resume.'],
    lock: ['目录占用已解除。确认改动没有冲突，再说明从哪里继续。', 'The directory is free. Check for conflicts before resuming.']
}

export function Recovery({ ticket: t, send, busy, error, project, recovery, settings, integrations, refresh, refreshing }: RecoveryActions & {
    ticket: ProjectTicket; send: (cmd: ProjectCommand) => void; busy: boolean; error?: string
}) {
    const { cn, label, stageLabel } = useCopy()
    const [decision, setDecision] = useState('')
    const [question, setQuestion] = useState('')
    const [asking, setAsking] = useState(false)
    const input = useRef<HTMLTextAreaElement>(null)
    const task = t.stage === 'develop' ? t.tasks[t.cursor] : undefined
    const role = recovery?.role ?? task?.role ?? roles[t.stage]
    const cause = t.blocker
    const last = t.history.at(-1)
    const previous = last?.from === 'pm' && last.milestone === 'reply' ? last.text : undefined
    const advice = cause?.advice ?? previous
    const stop = recovery?.unavailable
    const kind = stop ?? cause?.kind ?? 'decision'
    const member = stop === 'source' ? project?.sourceSessionId : project?.members[stop ? role : cause?.role ?? role]
    const pmReady = !recovery?.pmUnavailable && kind !== 'limit'
    const write = ['developer', 'frontend', 'backend'].includes(role)
    const proposal = !cause?.pmError && !stop ? cause?.proposal : undefined
    const consult = (note: string) => send({ op: 'consult', ticket: t.id, version: t.version, note })
    const request = cn ? '请说明阻塞原因、处理步骤和验证方法，并给一条我能修改的决定草案。' :
        'Explain the blocker, steps and verification. Suggest a decision I can edit.'
    return <section className="pm-recovery grid gap-3" aria-label={cn ? '解决阻塞' : 'Resolve blocker'}>
        <div className="pm-problem grid gap-2">
            <h3 className="pm-danger flex items-center gap-2 text-sm font-semibold">
                <CircleAlert size={17} aria-hidden />{label(cause?.role ?? role)} · {stageLabel(t.stage, !!t.source)}
                {task?.repo && <span className="font-mono">{task.repo}</span>}
            </h3>
            <p className="whitespace-pre-wrap text-[15px] font-medium">{t.reason || last?.text || (cn ? '当前阶段需要你处理' : 'Your input is needed')}</p>
            {kind === 'member' && <p className="text-sm">{cn ?
                '请核对' + label(role) + '会话：需要在线、同一目录、' + (write ? '默认写权限。' : '只读权限。') :
                'Check that ' + label(role) + ' is online in this directory with ' + (write ? 'default permissions.' : 'read-only permissions.')}</p>}
            {!(kind === 'decision' && advice) && <p className="text-sm leading-relaxed">{steps[kind][cn ? 0 : 1]}</p>}
        </div>
        {(stop || member || settings) && <div className="flex flex-wrap gap-2 empty:hidden">
            {integrations && kind === 'locked' && <Button variant="outline" disabled={busy} onClick={integrations}>{label('integrations')}</Button>}
            {member && <Button variant="outline" asChild className="gap-1.5">
                <Link to="/sessions/$sessionId" params={{ sessionId: member }}>
                    {cn ? '核对会话' : 'Check session'}<ArrowUpRight size={15} aria-hidden />
                </Link>
            </Button>}
            {settings && (['member', 'source', 'scope', 'session'].includes(kind) || !!recovery?.pmUnavailable && !stop) &&
                <Button variant="outline" className="gap-1.5" disabled={busy} onClick={settings}>
                    <Settings2 size={15} aria-hidden />{label('settings')}
                </Button>}
            {refresh && kind !== 'limit' && (stop || recovery?.pmUnavailable) && <Button variant="outline" className="gap-1.5"
                disabled={busy || refreshing} onClick={refresh}>
                <RefreshCw size={15} aria-hidden className={refreshing ? 'motion-safe:animate-spin' : ''} />
                {cn ? '重新检查' : 'Recheck'}
            </Button>}
        </div>}
        {advice && <div className="pm-code grid gap-1">
            <strong className="pm-blue text-sm">{cn ? 'PM 建议' : 'PM advice'}</strong>
            <p className="whitespace-pre-wrap text-sm leading-relaxed">{advice}</p>
            {proposal && <>
                <p className="whitespace-pre-wrap pt-1 text-sm">{cn ? '决定草案：' : 'Draft: '}{proposal}</p>
                <button className="pm-blue justify-self-start text-sm font-medium" disabled={busy || !!decision.trim()} onClick={() => {
                    setDecision(proposal)
                    setAsking(false)
                    requestAnimationFrame(() => input.current?.focus())
                }}>{cn ? '填入决定，暂不执行' : 'Use draft without sending'}</button>
            </>}
        </div>}
        {cause?.pmError && <p role="alert" className="pm-danger text-sm">{cn ? 'PM 未能答复：' : 'PM could not reply: '}{cause.pmError}</p>}
        {!pmReady && !stop && <p className="pm-muted text-sm">{cn ? 'PM 暂不可用，可检查会话或直接填写决定。' : 'PM unavailable. Check the session or enter your decision.'}</p>}
        {pmReady && <div className="flex flex-wrap items-center gap-2">
            {!advice && <Button variant="outline" className="gap-1.5" disabled={busy || !!decision.trim() || !!question.trim()} onClick={() => consult(request)}>
                <MessageCircle size={16} aria-hidden />{cn ? '让 PM 给方案' : 'Get PM advice'}
            </Button>}
            <button className="pm-blue px-2 text-sm font-medium" disabled={busy || !!decision.trim()} aria-expanded={asking}
                onClick={() => setAsking(!asking)}>{asking ? cn ? '收起提问' : 'Close question' : cn ? '向 PM 提问' : 'Ask PM'}</button>
        </div>}
        {asking && pmReady && <div className="grid gap-2">
            <textarea className="pm-field" rows={2} maxLength={700} disabled={busy} value={question} onChange={e => setQuestion(e.target.value)}
                aria-label={cn ? '给 PM 的问题' : 'Question for PM'} placeholder={cn ? '只发给 PM，不会恢复任务' : 'Ask without resuming work'} />
            <Button variant="outline" disabled={busy || !question.trim()} onClick={() => consult(question.trim())}>
                {cn ? '发送问题' : 'Send question'}
            </Button>
        </div>}
        {!stop && !(asking && pmReady) && <div className="grid gap-2">
            <label className="grid gap-1.5 text-sm font-semibold">
                {cn ? '你的决定' : 'Your decision'}
                <textarea className="pm-field" ref={input} rows={2} disabled={busy} maxLength={700} value={decision}
                    placeholder={kind === 'decision' ? cn ? '写清采用哪条规则、预期结果是什么' : 'Which rule and expected outcome?'
                        : cn ? '写清已核对的结果和剩余工作' : 'What was verified and what remains?'}
                    onChange={e => setDecision(e.target.value)} />
            </label>
            <Button className="gap-2" disabled={busy || refreshing || !decision.trim()} onClick={() =>
                send({ op: 'resume', ticket: t.id, version: t.version, note: decision.trim() })}>
                {cn ? '交给' + label(role) + '继续' : 'Resume with ' + label(role)}<ArrowRight size={16} aria-hidden />
            </Button>
        </div>}
        {error && <p role="alert" className="pm-danger text-sm">{error}</p>}
    </section>
}
