import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Newspaper } from 'lucide-react'
import { briefSections, type BriefSettings as Preferences, type DwsBriefResult } from '@hapi/protocol/schemas'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { PluginSwitch } from '@/components/PluginSwitch'
import { useBrief } from './useBrief'

export const sections = { projects: '项目进展', pending: '今日待办', ding: '钉钉', automation: '任务与流水线',
    prompts: '提示词优化', learning: '智能预写', usage: '用量' }
export const connection: Record<DwsBriefResult['state'], string> = {
    ok: '已连接', offline: 'Runner 离线', unavailable: '请检查 DWS 登录与权限', partial: '仅获取部分数据', upgrade: '需手动升级 Runner'
}
const row = 'flex min-h-11 items-center justify-between gap-3'
const input = 'min-h-10 min-w-0 max-w-[63%] rounded-lg bg-[var(--app-subtle-bg)] px-2 text-base'
export const primary = 'min-h-10 rounded-xl bg-[var(--app-button)] px-4 font-medium text-[var(--app-button-text)] disabled:opacity-50'

export function BriefSettingsForm({ plugin }: { plugin: boolean }) {
    const { api } = useAppContext()
    const { query, action } = useBrief()
    const [edit, change] = useState<Preferences>()
    const { machines } = useMachines(api, true)
    const value = edit ?? query.data?.settings
    if (!value) return <p className="py-3">{query.isError ? '读取失败' : '加载中…'}</p>
    const set = (part: Partial<Preferences>) => {
        action.reset()
        change({ ...value, ...part })
    }
    const choose = (id: string | null, name: string, onChange: (id: string | null) => void) =>
        <label className={row}>{name}<select className={input} value={id ?? ''} onChange={e => onChange(e.target.value || null)}>
            <option value="">{plugin ? '关闭' : '仅规则整理'}</option>
            {id && !machines.some(m => m.id === id) && <option value={id}>已选设备 · 离线</option>}
            {machines.map(m => <option key={m.id} value={m.id}>{m.metadata?.host || m.id.slice(0, 8)}{!m.active && ' · 离线'}</option>)}
        </select></label>
    const toggle = (name: string, checked: boolean, onChange: (v: boolean) => void) =>
        <div className={row}>{name}<PluginSwitch checked={checked} label={name} onChange={onChange} /></div>
    const time = (key: 'time' | 'remind', name: string) => <label className={row}>{name}
        <input className={input} type="time" value={value[key]} onChange={e => set({ [key]: e.target.value })} /></label>
    return <fieldset disabled={action.isPending} className="min-w-0 space-y-1 pb-4 text-sm">
        {plugin ? <>
            <p className="py-2 text-xs leading-5 text-[var(--app-hint)]">只读所选设备上 DWS 账号的昨日发言、@我、私聊、文档与待办。摘要保存在 Hub，关闭后会删除历史钉钉摘要。</p>
            {choose(value.dwsMachine, '钉钉来源', dwsMachine => set({ dwsMachine, dwsAi: false }))}
            {value.dwsMachine && <>
                <div className={row}><button type="button" className="min-h-10 text-[var(--app-link)]"
                    onClick={() => action.mutate({ action: 'probe', machine: value.dwsMachine! })}>检查 DWS 登录</button>
                    {action.data?.probe && <span role="status">{connection[action.data.probe]}</span>}</div>
                {value.aiMachine && toggle('允许模型读取消息摘录、文档标题和待办', value.dwsAi, dwsAi => set({ dwsAi }))}
            </>}
        </> : <>
            {toggle('启用日报', value.enabled, enabled => set({ enabled }))}
            {value.enabled && <>
                {time('time', '每日生成 · 北京时间')}
                {toggle('每日首次打开时提醒', value.popup, popup => set({ popup }))}
                {value.popup && time('remind', '最早提醒')}
                {choose(value.aiMachine, '模型整理', aiMachine => set({ aiMachine, dwsAi: false }))}
                {value.aiMachine && <>
                    <label className={row}>模型<input className={input} maxLength={100} value={value.model} placeholder="Runner 默认"
                        onChange={e => set({ model: e.target.value })} /></label>
                    <p className="text-xs text-[var(--app-hint)]">将脱敏工作摘录交给所选 Runner 的文本模型，每天最多一次。</p>
                </>}
                <div className="flex flex-wrap gap-1 py-2">
                    {briefSections.map(key => <button key={key} type="button" aria-pressed={value.sections.includes(key)}
                        className="min-h-9 rounded-full bg-[var(--app-subtle-bg)] px-3 text-xs aria-pressed:bg-[var(--app-link)] aria-pressed:text-white"
                        onClick={() => set({ sections: value.sections.includes(key) ? value.sections.filter(v => v !== key) : [...value.sections, key] })}>
                        {sections[key]}</button>)}
                </div>
                <Link className="inline-block py-2 text-[var(--app-link)]" to="/plugins/dws">钉钉插件 ›</Link>
            </>}
        </>}
        {(edit || action.isPending || action.isError || (action.isSuccess && !action.data.probe)) && <div className={row}>
            <span role="status">{action.isError ? '操作失败，请检查配置' : action.isPending ? '处理中…' : action.isSuccess && !action.data.probe ? '已保存' : ''}</span>
            {edit && <button type="button" className={primary} disabled={!value.time || !value.remind}
                onClick={() => action.mutate({ action: 'settings', settings: value }, { onSuccess: () => change(undefined) })}>保存</button>}
        </div>}
        {plugin && <Link className="flex min-h-11 items-center border-t border-[var(--app-divider)] text-[var(--app-link)]" to="/daily">查看日报 ›</Link>}
    </fieldset>
}

export function BriefSettings() {
    const [open, setOpen] = useState(false)
    return <details onToggle={e => setOpen(e.currentTarget.open)} className="px-4">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3">
            <Newspaper size={17} className="text-[var(--app-link)]" />
            <span className="flex-1">日报设置</span>
            <span className="text-[var(--app-hint)]">{open ? '−' : '›'}</span>
        </summary>
        {open && <BriefSettingsForm plugin={false} />}
    </details>
}
