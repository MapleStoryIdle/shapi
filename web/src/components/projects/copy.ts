import type { ProjectStage } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'

const labels: Record<string, [string, string]> = {
    progress: ['驾驶舱', 'Cockpit'], costs: ['项目成本', 'Project cost'], automation: ['自动级别', 'Automation'], settings: ['项目设置', 'Settings'], input: ['录入事项', 'New item'], ticket: ['处理事项', 'Manage item'],
    pm: ['项目经理', 'PM'], analyst: ['分析师', 'Analyst'], architect: ['架构师', 'Architect'],
    frontend: ['前端', 'Frontend'], backend: ['后端', 'Backend'], developer: ['开发', 'Developer'], qa: ['测试', 'QA'],
    owner: ['负责人', 'Owner'], hub: ['系统', 'Hub'], intake: ['接单', 'Intake'], analysis: ['需求', 'Analysis'],
    design: ['方案', 'Design'], assign: ['派工', 'Assign'], develop: ['开发', 'Build'], review: ['审查', 'Review'],
    release: ['发布计划', 'Release plan'], report: ['报告', 'Report'], inbox: ['待启动', 'Inbox'], running: ['执行中', 'Running'],
    approval: ['待确认', 'Approval'], blocked: ['阻塞', 'Blocked'], acceptance: ['待验收', 'Acceptance'],
    completed: ['已完成', 'Completed'], cancelled: ['已取消', 'Cancelled'], start: ['交给 PM', 'Send to PM'],
    approve: ['确认', 'Approve'], resume: ['核对后继续', 'Resume'], accept: ['验收完成', 'Accept'],
    cancel: ['取消事项', 'Cancel item'], board: ['看板', 'Board'], team: ['团队', 'Team'], integrations: ['外部接入', 'Integrations']
}
export function useCopy() {
    const cn = useTranslation().locale === 'zh-CN'
    const label = (key: string) => labels[key]?.[cn ? 0 : 1] ?? key
    return { cn, label, stageLabel: (stage: ProjectStage, report?: boolean) => label(stage === 'release' && report ? 'report' : stage) }
}
