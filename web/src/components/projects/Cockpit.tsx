import { Activity, ArrowUpRight, MessageSquareText } from 'lucide-react'
import type { ProjectBoard, ProjectRole } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { automationName } from './Automation'
import { roles } from './Forms'
import { useCopy } from './copy'

type Live = NonNullable<ProjectBoard['live']>
function activity(live: Live, cn: boolean) {
    if (live.state === 'blocked') return cn ? '已阻塞' : 'Blocked'
    if (live.state !== 'running') return cn ? '等你确认' : 'Needs you'
    switch (live.phase) {
        case 'waiting': return cn ? '等待派发' : 'Queued'
        case 'dispatching': return cn ? '指令发送中' : 'Dispatching'
        case 'running': return live.review ? cn ? '已接收 · 判断中' : 'Reviewing' : cn ? '已接收 · 执行中' : 'Working'
        case 'completed': return cn ? '结果核对中' : 'Verifying'
        default: return cn ? '待核对' : 'Check status'
    }
}

const team: ProjectRole[] = ['pm', 'analyst', 'architect', 'backend', 'frontend', 'qa']

export function Cockpit({ data, select, chat, stale, open }: {
    data: ProjectBoard; open: (id: string) => void; select: (id: string) => void; chat?: () => void; stale?: boolean
}) {
    const { cn, label, stageLabel } = useCopy()
    const { live, project, milestones = [] } = data
    const members = project.members.developer || live?.role === 'developer' ? [...team, 'developer' as const] : team
    const status = stale ? cn ? '状态待刷新' : 'Status stale' : live ? activity(live, cn) : cn ? '暂无执行中事项' : 'No active item'
    const time = live && new Date(live.at).toLocaleTimeString(cn ? 'zh-CN' : 'en', { hour12: false })
    const running = !stale && live?.state === 'running'
    return <section className="pm-card pm-cockpit">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex flex-wrap items-center gap-2 font-semibold">
                <Activity size={19} className="pm-blue" aria-hidden />
                {cn ? '团队动态' : 'Agent activity'}
                <span className="pm-muted text-[13px] font-normal">{automationName(project.automation, cn)}</span>
            </h2>
            {chat && <Button onClick={chat} className="gap-2" aria-haspopup="dialog">
                <MessageSquareText size={16} aria-hidden />{cn ? '对话 PM' : 'Chat with PM'}
            </Button>}
        </div>
        <div className="pm-crew" style={{ '--crew': members.length } as React.CSSProperties}>
            {members.map(role => {
                const Icon = roles[role]
                const current = live?.role === role
                const last = milestones.find(e => e.ticket === live?.ticket && e.author === role)
                const line = current ? status : !live || !last ? cn ? '待命' : 'Standby' :
                    last.kind === 'blocked' ? cn ? '已反馈阻塞' : 'Reported issue' :
                    last.kind === 'received' ? cn ? '已收到指令' : 'Received' :
                    last.kind === 'reply' ? cn ? '已回复' : 'Replied' :
                    last.kind === 'rework' ? cn ? '已反馈问题' : 'Sent back' :
                    last.kind === 'approve' ? cn ? '已批准' : 'Approved' :
                    last.kind === 'escalate' ? cn ? '已转交' : 'Escalated' :
                    last.stage === 'assign' ? cn ? '已派工' : 'Assigned' : cn ? '已交付' : 'Done'
                const motion = current && running && (live.phase === 'running' || live.phase === 'dispatching')
                return <div key={role} className="pm-station" data-role={role} data-current={current} data-motion={motion ? live.phase : undefined}
                    data-alert={current && live.state === 'blocked'}>
                    <span className="pm-signal" key={current ? live.task : undefined}><Icon size={19} aria-hidden /></span>
                    <strong>{label(role)}</strong>
                    <span>{line}</span>
                </div>
            })}
        </div>
        <div role="status" aria-atomic className="pm-live-line">
            {live ? <>
                <div className="flex flex-wrap items-center gap-x-2">
                    <time className="pm-muted text-xs tabular-nums" dateTime={new Date(live.at).toISOString()}>{time}</time>
                    <strong>{live.from && (live.from === 'pm' ? 'PM' : label(live.from)) + ' → '}{label(live.role)} · {status}</strong>
                    {live.stage !== live.role && <span className="pm-muted">{stageLabel(live.stage, live.report)}</span>}
                </div>
                <button className="pm-blue inline-flex items-center gap-1 text-left" onClick={() => select(live.ticket)}>
                    {live.title}<ArrowUpRight className="shrink-0" size={15} aria-hidden />
                </button>
                {live.state === 'blocked' && <Button className="gap-1.5" onClick={() => open(live.ticket)}>
                    {cn ? '解决阻塞' : 'Resolve blocker'}<ArrowUpRight size={16} aria-hidden />
                </Button>}
                {live.note && <p className="pm-muted line-clamp-2 basis-full">{live.note}</p>}
            </> : <span className="pm-muted">{status}</span>}
        </div>
    </section>
}
