import type { GrowthCosts, LearningBoard, LearningFeature, PredictionSettings } from '@hapi/protocol/schemas'
import { BookOpen, Brain, CalendarClock, Compass, FilePenLine, Library, Lightbulb, Moon, Radar, Route, Search, Sparkles, WandSparkles, Zap, type LucideIcon } from 'lucide-react'
import { formatNanoUsd } from '@/lib/format-cost'

type Local = 'learning' | 'search' | 'auto' | 'nightReview' | 'toolStats' | 'scene' | 'habit'
export type Ability = Local | LearningFeature
export type Label = (zh: string, en: string) => string
export const groups = (l: Label) => [
    l('记忆与偏好', 'Memory & preferences'), l('工具与能力', 'Tools & capabilities'),
    l('提示词与使用习惯', 'Prompts & habits'), l('综合成长', 'Growth')
]
export type Card = {
    id: Ability; title: string; icon: LucideIcon; group: number; enabled: boolean; reason?: string
    kind: 'local' | 'ai' | 'hybrid'; metrics: [string, number | string][]; source: string
    series?: number[]; rows?: GrowthCosts['rows']; status?: string
}

export function amount(rows: GrowthCosts['rows']) {
    if (rows.length && !rows.some(row => row.priced > 0)) return undefined
    return formatNanoUsd(rows.reduce((n, row) => n + (row.priced ? row.nanoUsd : 0), 0))
}

export function learningCards(board: LearningBoard, prefs: PredictionSettings, l: Label) {
    const { memory: m, tools, scenes, costs } = board
    const cards: Card[] = []
    const days = costs.starts
    const quotes = days.map(day => m.days.find(d => d.date === day)?.quotes ?? 0)
    const added = days.map(day => m.days.find(d => d.date === day)?.added ?? 0)
    const auto = days.map(day => costs.injections?.find(d => d.start === day)?.auto ?? 0)
    const sum = (a: number[]) => a.reduce((n, v) => n + v, 0)
    const active = l('已生效', 'Active')
    const pending = l('待审核', 'Pending')
    const needLearning = m.enabled ? undefined : l('先开启偏好学习', 'Enable preference learning first')
    const needDraft = prefs.enabled ? undefined : l('先开启草稿预测', 'Enable draft prediction first')
    const kind = m.backend === 'local' ? 'local' : 'hybrid'
    const ai = (id: LearningFeature, group: number, icon: LucideIcon, title: string, source: string,
        allowed = true, requires?: string, status?: string) => {
        const scheduled = id === 'prompts' || id === 'growth'
        const scope = scheduled ? board.workspace : board.personal
        if (!scope) return
        const rows = costs.rows.filter(row => row.feature === id)
        const series = days.map(day => rows.reduce((n, row) => n + (row.start === day ? row.calls : 0), 0))
        const reason = !scope.policy.enabled ? l('AI 总开关已关', 'AI paused') : requires
        const metrics: Card['metrics'] = [[l('7 天调用', '7d calls'), sum(series)]]
        const cost = amount(rows)
        if (cost) metrics.push([l('预估费用', 'Est. cost'), cost])
        cards.push({ id, group, icon, title, source, kind: 'ai', rows, series,
            enabled: !reason && allowed && !scope.policy.disabled.includes(id), reason,
            status: scope.limited ? l('预算暂停', 'Budget paused') : scheduled
                ? l('启用任务 ', 'Active jobs: ') + (board.jobs?.[id] ?? 0) : status,
            metrics })
    }
    if (board.owner) cards.push({ id: 'learning', group: 0, icon: Brain, title: l('偏好学习', 'Preference learning'),
        enabled: m.enabled, kind: 'local', series: added, metrics: [[active, m.active], [pending, m.pending]],
        source: l('从会话反馈中收集待审偏好与使用统计。关闭后保留已有记忆。', 'Collect preference candidates and usage from feedback. Pausing keeps existing memories.') })
    cards.push({ id: 'search', group: 0, icon: Search, title: l('记忆检索', 'Memory search'), enabled: m.search, kind,
        series: quotes, metrics: [[active, m.active], [l('7 天引用', '7d quotes'), sum(quotes)]],
        source: l('在已确认的记忆中检索，遵守每条记忆的范围。', 'Search confirmed memories within their approved scope.') })
    if (board.owner) {
        cards.push({ id: 'auto', group: 0, icon: BookOpen, title: l('自动引用', 'Auto-reference'), enabled: m.auto, kind,
            series: auto, metrics: [[l('7 天引用', '7d references'), sum(auto)], [l('今日', 'Today'), auto.at(-1) ?? 0]],
            source: l('仅在托管会话的普通短消息中引用，引用随消息保存。', 'Attach references to short managed-session messages. References are saved with the message.') })
        cards.push({ id: 'nightReview', group: 0, icon: Moon, title: l('夜间记忆整理', 'Nightly review'),
            enabled: m.enabled && m.night, reason: needLearning, kind: 'local',
            status: m.last && new Date(m.last.day * 86400000).toISOString().slice(0, 10),
            metrics: [[l('上次复查', 'Reviewed'), m.last?.reviewed ?? '—'], [l('已归档', 'Retired'), m.last?.retired ?? '—']],
            source: l('夜间按本地规则复查、归档记忆候选，不调用模型。', 'Review and retire candidates using local rules overnight.') })
        ai('memory', 0, Sparkles, l('AI 记忆润色', 'Memory refinement'),
            l('审核时手动润色单条候选，仍需确认后保存。', 'Refine a candidate on demand. Saving still needs confirmation.'), true, undefined, l('手动', 'Manual'))
        ai('retrieval', 0, Radar, l('语义向量检索', 'Embedding lookup'),
            l('允许已配置的检索后端生成向量。关闭不影响本地关键词检索。', 'Allow embeddings on configured backends. Local keyword search remains available.'),
            true, undefined, m.backend === 'local' ? l('当前仅本地', 'Local backend') : m.backend)
    }
    if (tools) cards.push({ id: 'toolStats', group: 1, icon: Compass, title: l('能力发现统计', 'Discovery insights'),
        enabled: m.enabled && m.tools, reason: needLearning, kind: 'local',
        metrics: [[l('7 天发现', '7d searches'), tools.searches], [l('无结果', 'No match'), tools.empty]],
        source: l('统计发现结果和后续工具选择，不修改工具权限或排序。', 'Track discovery and tool choices without changing grants or ranking.') })
    if (scenes) cards.push({ id: 'scene', group: 1, icon: Route, title: l('场景记忆', 'Scenario memory'),
        enabled: scenes.enabled, kind: 'local', metrics: [[active, scenes.active], [pending, scenes.pending]],
        source: l('管理个人场景规则、试用与审核。跨项目评估单独授权。', 'Review and trial personal rules. Cross-project evaluation requires separate consent.') })
    const history = Object.values(prefs.history)
    cards.push({ id: 'habit', group: 2, icon: Lightbulb, title: l('输入习惯学习', 'Typing habits'),
        enabled: prefs.enabled && prefs.learn, reason: needDraft, kind: 'local',
        metrics: [[l('项目', 'Projects'), history.length], [l('编辑', 'Edits'), history.reduce((n, x) => n + x.edited, 0)]],
        source: l('按项目记录本机的草稿选择与修改偏好。', 'Remember draft choices and edits by project on this device.') })
    ai('draft', 2, FilePenLine, l('草稿预测', 'Draft prediction'),
        l('根据最近对话建议下一条消息，不会自动发送。', 'Suggest your next message from recent turns. Never auto-send.'), prefs.enabled, undefined, l('本机', 'Device'))
    ai('prefetch', 2, Zap, l('草稿预生成', 'Draft prefetch'),
        l('回复完成后提前生成草稿，可能产生额外费用。', 'Generate drafts ahead of time after replies. This can incur charges.'), prefs.prefetch, needDraft, l('本机', 'Device'))
    ai('optimize', 2, WandSparkles, l('提示词优化', 'Prompt optimizer'),
        l('手动优化输入框内容，使用 Runner 优化器配置。', 'Polish drafts on demand using the Runner optimizer.'), true, undefined, l('手动', 'Manual'))
    ai('prompts', 2, Library, l('提示词沉淀', 'Prompt collection'),
        l('允许工作区定时任务提取提示词。保存方式由任务决定，开启不会创建任务。', 'Allow workspace jobs to extract prompts. Saving follows job settings. No job is created.'))
    ai('growth', 3, CalendarClock, l('提示词成长分析', 'Prompt growth review'),
        l('允许工作区定时分析近七天提问习惯，生成改写示例，不会自动创建任务。', 'Allow workspace jobs to generate reviews. No job is created.'))
    return cards
}
