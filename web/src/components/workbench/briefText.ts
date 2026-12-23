import { zenDailySummary } from '@hapi/protocol/schemas'
import type { BriefDay } from '@hapi/protocol/schemas'

export const audiences = ['个人', '工作', '技术'] as const
export function briefText(days: BriefDay[], version: typeof audiences[number], markdown: boolean, weekly: boolean) {
    const title = (s: string) => markdown ? '## ' + s : s
    const lines = [title(days[0].day + (weekly ? ' · 近 7 日周报' : ' · 日报'))]
    const groups = new Map<string, Set<string>>()
    for (const d of days) for (const project of d.projects) {
        const items = groups.get(project.name) ?? new Set<string>()
        for (const v of project.items) items.add(v.tag + '：' + (version === '工作' ? v.text.slice(0, 70) : v.text))
        groups.set(project.name, items)
    }
    for (const [name, values] of groups) lines.push('', title(name), ...[...values].map(v => '- ' + v))
    if (version === '技术') {
        const runs = days.flatMap(d => d.automation.map(v => '- ' + v.tag + '：' + v.text))
        if (runs.length) lines.push('', title('任务与流水线'), ...runs)
    }
    const zen = days.flatMap(d => d.zentao ? ['- ' + (weekly ? d.day + ' · ' : '') + zenDailySummary(d.zentao)] : [])
    if (zen.length) lines.push('', title('禅道'), ...zen)
    const todo = days[0].pending.filter(v => !v.tag.startsWith('钉钉'))
    if (todo.length) lines.push('', title('待跟进'), ...todo.map(v => '- ' + v.tag + '：' + v.text))
    if (version === '个人') lines.push('', '夜间整理样本：' + days.reduce((n,d) => n + d.learning.rules, 0))
    // Never export IM, linked documents, private habits, or free-form model output.
    return lines.join('\n').replace(/[\w.+-]+@[\w.-]+\.\w+|https?:\/\/\S+|\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '…')
}
