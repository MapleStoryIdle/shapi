import { useState } from 'react'
import { Check, Settings2 } from 'lucide-react'
import { ProjectAutomationSchema, type ProjectAutomation, type ProjectCommand } from '@hapi/protocol/schemas'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useCopy } from './copy'

const names = {
    manual: ['人工确认', 'Manual'],
    assisted: ['PM 协助', 'Assisted'],
    delegated: ['PM 托管', 'Delegated']
}
const explanations = {
    manual: ['你确认需求、代码修改和验收。', 'You confirm requirements, edits and acceptance.'],
    assisted: ['PM 判断需求，你确认代码修改和验收。', 'PM reviews requirements. You confirm edits and acceptance.'],
    delegated: ['PM 判断常规需求、代码修改和验收，有风险时交给你。', 'PM decides on routine requirements, edits and acceptance. Risks return to you.']
}
export function automationName(level: ProjectAutomation = 'manual', cn: boolean) {
    return names[level][cn ? 0 : 1]
}

export function Automation({ level = 'manual', send, busy }: {
    level?: ProjectAutomation; send: (cmd: ProjectCommand) => void; busy: boolean
}) {
    const { cn } = useCopy()
    const [confirm, setConfirm] = useState(false)
    function change(next: ProjectAutomation) {
        if (next === level || busy) return
        send({ op: 'automation', previous: level, level: next, confirmEdits: next === 'delegated' })
    }
    return <section className="grid gap-2">
        <h2 className="flex items-center gap-2 font-semibold"><Settings2 size={17} aria-hidden />{cn ? '自动级别' : 'Automation'}</h2>
        {ProjectAutomationSchema.options.map(key => <button key={key} type="button" disabled={busy}
            className="pm-card pm-pick flex items-center gap-3 p-3 text-left" aria-current={level === key || undefined}
            onClick={() => { if (key !== level && key === 'delegated') setConfirm(true); else change(key) }}>
            <span className="flex-1">
                <strong className="block text-sm">{automationName(key, cn)}</strong>
                <span className="pm-muted block text-[13px]">{explanations[key][cn ? 0 : 1]}</span>
            </span>
            {level === key && <Check size={18} className="pm-blue" aria-hidden />}
        </button>)}
        {confirm && <ConfirmDialog isOpen onClose={() => setConfirm(false)}
            title={cn ? '开启 PM 托管？' : 'Delegate to PM?'}
            description={cn ? '从下一个审批节点起，允许 PM 批准本项目的常规代码修改并验收。阻塞、外部来单、提交、推送和发布不在授权范围内。' :
                'From the next checkpoint PM can approve routine code changes and acceptance. This excludes blockers, webhook items, commits, pushes and deployments.'}
            confirmLabel={cn ? '授权 PM 托管' : 'Delegate to PM'} confirmingLabel="…" isPending={busy}
            onConfirm={async () => change('delegated')} />}
    </section>
}
