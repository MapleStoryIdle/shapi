import { useState } from 'react'
import { LearningPolicySchema, type LearningBoard, type LearningPolicy, type LearningPolicyChange } from '@hapi/protocol/schemas'
import { PluginSwitch } from '@/components/PluginSwitch'
import { SectionPanel, fieldClass, hintClass } from '@/components/ui/SectionPanel'
import { Button } from '@/components/ui/button'
import { formatNanoUsd } from '@/lib/format-cost'
import type { Label } from './learningCards'

export function LearningBudget({ scope, entry, save, busy, l }: {
    scope: LearningPolicyChange['scope']; entry: LearningBoard['personal']; busy: boolean; l: Label
    save: (change: LearningPolicyChange) => void
}) {
    const [draft, set] = useState(entry.policy)
    const title = scope === 'personal' ? l('个人 AI 学习', 'Personal AI learning') : l('工作区定时学习', 'Workspace learning jobs')
    const limits = [
        ['dailyCalls', l('每日调用次数', 'Calls / day')],
        ['dailyUsd', l('每日美元', 'USD / day')],
        ['monthlyUsd', l('每月美元', 'USD / month')]
    ] as const
    const names: Record<keyof LearningPolicy, string> = {
        enabled: l('总开关', 'Master'), disabled: l('能力开关', 'Abilities'), model: l('模型', 'Model'), effort: l('推理等级', 'Effort'),
        dailyCalls: limits[0][1], dailyUsd: limits[1][1], monthlyUsd: limits[2][1]
    }
    const { policy, revision } = entry
    const valid = LearningPolicySchema.safeParse(draft)
    const dirty = JSON.stringify(policy) !== JSON.stringify(draft)
    return <SectionPanel title={title} action={<PluginSwitch label={title} checked={policy.enabled} disabled={busy || dirty}
        onChange={enabled => save({ scope, revision, policy: { ...policy, enabled } })} />}>
        <form className="grid gap-3 p-4 text-sm" onSubmit={e => {
            e.preventDefault()
            if (valid.success && !busy && dirty) save({ scope, policy: valid.data, revision })
        }}>
            <div className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
                <span>{l('今日调用', 'Calls today')} {entry.todayCalls}</span>
                <span>{l('今日', 'Today')} {formatNanoUsd(entry.todayNano)}</span>
                <span>{l('本月', 'Month')} {formatNanoUsd(entry.monthNano)}</span>
                {!!entry.monthUnpriced && <span>{l('未计价', 'Unpriced')} {entry.monthUnpriced}</span>}
            </div>
            {entry.limited && <p role="status" className="text-amber-600">{l('达到限额或有未计价调用，已暂停新请求。', 'New requests paused: limit or missing price.')}</p>}
            <div className="grid grid-cols-3 gap-2">
                {limits.map(([key, label]) => <label key={key} className="grid gap-1 text-xs">{label}
                    <input className={fieldClass} type="number" min="0" max="1000000" step={key === 'dailyCalls' ? 1 : 'any'}
                        required value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={e => set({ ...draft, [key]: e.target.valueAsNumber })} />
                </label>)}
            </div>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
                <label className="grid gap-1 text-xs">{l('默认文本模型', 'Default text model')}
                    <input className={fieldClass} value={draft.model} placeholder={l('跟随 Runner', 'Runner default')} maxLength={128}
                        onChange={e => set({ ...draft, model: e.target.value.trim() })} />
                </label>
                <label className="grid gap-1 text-xs">{l('推理等级', 'Effort')}
                    <select className={fieldClass} value={draft.effort}
                        onChange={e => set({ ...draft, effort: e.target.value as LearningPolicy['effort'] })}>
                        {LearningPolicySchema.shape.effort.options.map(v => <option key={v} value={v}>{v === 'default' ? l('默认', 'Default') : v}</option>)}
                    </select>
                </label>
            </div>
            <p className={hintClass}>{l('0 不限。按已结算估价拦截下一次请求，单次可能超额。设金额上限后，价格未知也会暂停。模型设置不影响向量、优化器和普通会话。', '0 = unlimited. Caps stop the next call after settlement; the last may exceed the cap. Unpriced calls pause capped spend. Model settings exclude embeddings, optimization and chats.')}</p>
            {!valid.success && <p role="alert">{l('检查模型名称和限额。', 'Check model name and limits.')}</p>}
            <Button type="submit" disabled={busy || !dirty || !valid.success}>{l('保存设置', 'Save settings')}</Button>
        </form>
        {!!entry.history?.length && <details className="px-4 pb-4 text-xs">
            <summary className="cursor-pointer py-2">{l('最近设置变更', 'Recent changes')}</summary>
            {entry.history.map(row => <div className="flex flex-wrap justify-between gap-2 py-1" key={row.revision}>
                <time>{new Date(row.at).toLocaleString()}</time>
                <span>{row.fields.map(k => names[k]).join(' · ')} · {row.enabled ? l('已开启', 'On') : l('已关闭', 'Off')}</span>
            </div>)}
        </details>}
    </SectionPanel>
}
