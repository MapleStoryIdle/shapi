import { Distribution } from '@/components/ui/MetricCharts'
import { useState } from 'react'
import { ArrowUpRight, Check, CircleAlert, Flag, GitBranch, Inbox, ListChecks, Milestone, UserRound } from 'lucide-react'
import { ProjectStageSchema, type ProjectBoard, type ProjectMilestone, type ProjectRole, type ProjectStage, type ProjectTicket } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { Costs } from './Costs'
import { Cockpit } from './Cockpit'
import { Status } from './Board'
import { useCopy } from './copy'

const stages = ProjectStageSchema.options
const roles: Record<ProjectStage, ProjectRole> = {
    intake: 'pm', analysis: 'analyst', design: 'architect', assign: 'pm', develop: 'developer', review: 'architect', qa: 'qa', release: 'pm'
}
const checkpoints: Record<ProjectStage | 'report', [string, string]> = {
    intake: ['PM 已接单', 'PM intake complete'], analysis: ['需求分析完成', 'Requirements ready'],
    design: ['技术方案完成', 'Design ready'], assign: ['开发任务已分配', 'Tasks assigned'],
    develop: ['开发任务已自测', 'Task self-tested'], review: ['代码审查通过', 'Review passed'],
    qa: ['联调回归通过', 'QA passed'], release: ['发布计划就绪', 'Release plan ready'], report: ['报告就绪', 'Report ready']
}

function eventTitle(event: ProjectMilestone, cn: boolean) {
    switch (event.kind) {
        case 'created': return cn ? '事项已创建' : 'Item created'
        case 'start': return cn ? '交给 PM' : 'Sent to PM'
        case 'received': return event.summary === 'review' ? cn ? 'PM 已接收审批' : 'PM reviewing' :
            event.summary === 'pm' ? cn ? '已收到 PM 指令' : 'PM instructions received' :
            event.summary === 'question' ? cn ? '已收到协作消息' : 'Question received' :
            cn ? '已收到任务' : 'Task received'
        case 'escalate': return cn ? '转交负责人判断' : 'Escalated to owner'
        case 'reply': return cn ? '已回复协作消息' : 'Reply sent'
        case 'done': return checkpoints[event.stage === 'release' && event.report ? 'report' : event.stage][cn ? 0 : 1]
        case 'approve': return event.stage === 'design' ? cn ? '需求已确认' : 'Requirements approved' : cn ? '方案及代码修改已批准' : 'Edits approved'
        case 'rework': return cn ? '退回开发修复' : 'Returned for fixes'
        case 'blocked': return cn ? '遇到阻塞' : 'Blocked'
        case 'resume': return cn ? '负责人已决定，继续推进' : 'Resumed by owner'
        case 'cancel': return cn ? '事项已取消' : 'Cancelled'
        case 'accept': return cn ? '验收完成' : 'Accepted'
    }
}

function EventList({ data, select }: { data: ProjectBoard; select: (id: string) => void }) {
    const { cn, label, stageLabel } = useCopy()
    const [itemOnly, setItemOnly] = useState(false)
    const [expanded, setExpanded] = useState(false)
    const events = itemOnly && data.selected ? data.itemMilestones ?? [] : data.milestones ?? []
    return <section className="pm-card min-w-0 p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 font-semibold"><Milestone className="pm-blue" size={19} aria-hidden />
                {cn ? '里程碑事件' : 'Milestones'}</h2>
            <div className="pm-filters" role="group" aria-label={cn ? '里程碑范围' : 'Milestone scope'}>
                <button aria-pressed={!itemOnly} onClick={() => setItemOnly(false)}>{cn ? '全项目' : 'Project'}</button>
                <button aria-pressed={itemOnly} onClick={() => setItemOnly(true)}>{cn ? '当前事项' : 'Selected'}</button>
            </div>
        </div>
        {events.length === 0 && <p className="pm-muted py-5 text-sm">{cn ? '还没有里程碑事件' : 'No milestones yet'}</p>}
        <ol className="pm-events">
            {(expanded ? events : events.slice(0, 5)).map(event => <li key={event.seq} data-event={event.kind}>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <strong className="text-[15px] font-semibold">{eventTitle(event, cn)}</strong>
                    <time className="pm-muted text-xs tabular-nums" dateTime={new Date(event.at).toISOString()}>
                        {new Date(event.at).toLocaleString(cn ? 'zh-CN' : 'en', { month: 'short', day: 'numeric',
                            hour: '2-digit', minute: '2-digit', hour12: false })}
                    </time>
                </div>
                {!itemOnly && <button className="pm-blue text-left text-sm" onClick={() => select(event.ticket)}>
                    {event.title}<ArrowUpRight size={14} className="ml-1 inline" aria-hidden />
                </button>}
                <p className="pm-muted text-[13px] leading-relaxed">
                    {label(event.author)}{event.stage !== event.author && ' · ' + stageLabel(event.stage, event.report)}
                    {event.kind !== 'received' && event.summary && ' · ' + event.summary}
                </p>
            </li>)}
        </ol>
        {events.length > 5 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            className="pm-blue min-h-11 w-full text-sm font-medium">
            {expanded ? cn ? '收起' : 'Show less' : cn ? '再看 ' + (events.length - 5) + ' 条' : 'Show ' + (events.length - 5) + ' more'}
        </button>}
    </section>
}

export function TicketPicker({ data, select, busy }: {
    data: ProjectBoard; select: (id: string) => void; busy?: boolean
}) {
    const { cn, label } = useCopy()
    if (!data.selected) return null
    const items = data.tickets.some(t => t.id === data.selected?.id) ? data.tickets : [data.selected, ...data.tickets]
    return <select className="pm-field" aria-label={cn ? '切换事项' : 'Select item'} value={data.selected.id}
        disabled={busy} onChange={e => select(e.target.value)}>
        {items.map(t => <option key={t.id} value={t.id}>{t.title} · {label(t.state)}</option>)}
    </select>
}

function Journey({ item, open }: { item: ProjectTicket; open: () => void }) {
    const { cn, label, stageLabel } = useCopy()
    const active = stages.indexOf(item.stage)
    const completed = item.state === 'acceptance' || item.state === 'completed'
    const owner = item.pmReview ? 'pm' : item.question?.to ?? (item.stage === 'develop' ? item.tasks[item.cursor]?.role : undefined) ?? roles[item.stage]
    const issues = item.issues.filter(issue => !issue.closed)
    const latest = item.history.at(-1)
    const message = item.state === 'blocked' ? item.reason ?? latest?.text : latest?.text
    return <section className="pm-card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <Status state={item.state} />
            <span className="pm-muted text-sm tabular-nums">{cn ? '阶段' : 'Stage'} {active + 1} / {stages.length}</span>
        </div>
        <h2 className="mt-3 text-xl font-semibold">{item.title}</h2>
        <p className="pm-muted mt-2 flex flex-wrap items-center gap-2 text-sm">
            {item.state === 'running' && <><UserRound size={15} aria-hidden />{item.pmReview ? cn ? 'PM 判断中' : 'PM reviewing' : label(owner)}</>}
            {['approval', 'blocked', 'acceptance'].includes(item.state) && <><UserRound size={15} aria-hidden />{cn ? '等待负责人处理' : 'Waiting for owner'}</>}
            {item.testBranch && <><GitBranch size={15} aria-hidden />{item.testBranch}</>}
        </p>
        <ol className="pm-journey" aria-label={cn ? '交付阶段' : 'Delivery stages'}>
            {stages.map((stage, index) => {
                const done = completed || index < active
                const current = !done && index === active && item.state !== 'cancelled' && item.state !== 'inbox'
                const role = current && item.state === 'running' ? owner : roles[stage]
                return <li key={stage} data-done={done} aria-current={current ? 'step' : undefined}>
                    <span aria-hidden>{done ? <Check size={14} strokeWidth={3} /> : index + 1}</span>
                    <strong>{stage === 'qa' ? cn ? '联调回归' : 'Integration tests' : stageLabel(stage, !!item.source)}</strong>
                    <span className="ml-auto text-[13px]">{label(role)}</span>
                </li>
            })}
        </ol>
        {!!item.tasks.length && <div className="pm-record mb-4 flex flex-wrap items-center gap-2 text-sm">
            <ListChecks size={17} aria-hidden />{cn ? '开发任务' : 'Tasks'} · {item.tasks.length}
            <span className="pm-muted ml-auto">{cn ? '返工' : 'Rework'} · {item.reworks}</span>
            {issues.length > 0 && <span className="pm-danger inline-flex items-center gap-1">
                <CircleAlert size={14} aria-hidden />{cn ? '未解决' : 'Unresolved'} · {issues.length}
            </span>}
        </div>}
        {message && <p className={'pm-code mb-4 whitespace-pre-wrap ' + (item.state === 'blocked' ? 'pm-danger' : '')}>
            {latest?.from === 'owner' ? label(message) : message}</p>}
        <Button className="w-full gap-2" onClick={open}>
            {item.state === 'blocked' ? cn ? '解决阻塞' : 'Resolve blocker' :
                ['approval', 'acceptance', 'inbox'].includes(item.state) ? label('ticket') : cn ? '查看详情' : 'View details'}
            <ArrowUpRight size={16} aria-hidden />
        </Button>
    </section>
}

export function Progress({ data, select, open, chat, stale }: { chat?: () => void; stale?: boolean; data: ProjectBoard; select: (id: string) => void; open: (id: string) => void }) {
    const { cn } = useCopy()
    const items = data.tickets
    const item = data.selected
    const cockpit = <Cockpit data={data} open={open} chat={chat} select={select} stale={stale} />
    if (!item) return <div className="pm-progress grid gap-4">{cockpit}<div className="pm-card pm-muted grid justify-items-center gap-3 py-14">
        <Inbox size={30} aria-hidden />{cn ? '录入事项后，这里会显示进度和里程碑。' : 'Create an item to track progress.'}
    </div></div>
    const counts = { inbox: 0, running: 0, approval: 0, blocked: 0, acceptance: 0, completed: 0, cancelled: 0 }
    for (const ticket of items) counts[ticket.state]++
    const heading = cn ? '最近事项' : 'Recent items'
    return <div className="pm-progress grid gap-4">
        {cockpit}
        <section className="pm-card grid gap-3 p-4">
            <h2 className="flex items-center gap-2 font-semibold">
                <Flag size={17} aria-hidden className="pm-blue" />{heading} · {items.length}
            </h2>
            <Distribution label={heading} rows={[
                [cn ? '待启动' : 'Inbox', counts.inbox, 'bg-slate-400'],
                [cn ? '执行中' : 'Running', counts.running, 'bg-sky-500'],
                [cn ? '待你处理' : 'Needs you', counts.approval + counts.blocked + counts.acceptance, 'bg-amber-500'],
                [cn ? '已验收' : 'Accepted', counts.completed, 'bg-teal-500'],
                [cn ? '已取消' : 'Cancelled', counts.cancelled, 'bg-zinc-400']
            ]} />
        </section>
        <Costs data={data} />
        <div className="pm-progress-grid grid items-start gap-4">
            <div className="grid gap-3">
                <TicketPicker data={data} select={select} />
                <Journey item={item} open={() => open(item.id)} />
            </div>
            <EventList data={data} select={select} />
        </div>
    </div>
}
