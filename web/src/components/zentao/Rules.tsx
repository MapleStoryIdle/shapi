import { useState } from 'react'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import { zenRank, ZenRoutesSchema, type ZenRoutes } from '@hapi/protocol/schemas'
import { pluginPanel } from '@/components/PluginLayout'
import { AssignBug, action, field, muted, primary, type EditorProps } from './AssignBug'

export function Rules(props: Omit<EditorProps, 'close'> & { clearNotice: () => void }) {
    const { data, l, send, busy } = props
    const { routes, revision } = data
    const [editing, setEditing] = useState<number | null>(null)
    const edit = (index: number) => {
        props.clearNotice()
        setEditing(index)
    }
    const [settings, change] = useState<{ revision?: string, accounts: string, model: string }>()
    const [error, setError] = useState('')
    const save = (next: ZenRoutes) => {
        const parsed = ZenRoutesSchema.safeParse(next)
        if (!parsed.success) return setError(l('请检查监听账号、模型和规则。', 'Check accounts, model and rules.'))
        setError('')
        send({ op: 'routes', routes: parsed.data, revision: settings?.revision ?? revision }, r => {
            if (r.kind === 'ok') change(undefined)
        })
    }
    const items = routes.rules.map((rule, i) => ({ rule, i })).sort((a, b) => zenRank(b.rule) - zenRank(a.rule))
    const self = routes.assignees.length === 1 && routes.assignees[0] === data.profile?.account
    return <>
        <section className={pluginPanel + ' p-3 text-sm'}>
            <button className="flex min-h-10 w-full items-center gap-2" onClick={() => {
                setError('')
                change(settings ? undefined : { revision, accounts: routes.assignees.join(', '), model: routes.model ?? 'gpt-5.6-sol' })
            }}>
                {l('监听指派人', 'Assignees')}
                <span className={'ml-auto min-w-0 flex-1 truncate text-right ' + muted}>{self ? l('仅自己', 'Only me') : routes.assignees.join(', ')}</span>
                <ChevronRight size={16} />
            </button>
            {settings && <div className="space-y-2">
                <input className={field} aria-label={l('监听账号', 'Accounts')} value={settings.accounts}
                    onChange={e => change({ ...settings, accounts: e.target.value })} />
                <label>{l('默认审查模型', 'Default review model')}<input className={field} value={settings.model}
                    onChange={e => change({ ...settings, model: e.target.value })} /></label>
                <button className={primary} disabled={busy || settings.revision !== revision} onClick={() => save({ ...routes,
                    model: settings.model, assignees: [...new Set(settings.accounts.split(/[,，\s]+/).filter(Boolean))] })}>{l('保存', 'Save')}</button>
                {settings.revision !== revision && <p>{l('配置已变更，请重新打开', 'Reopen after settings changed')}</p>}
            </div>}
        </section>
        {error && <p role="alert" className={muted}>{error}</p>}
        <div className="flex items-center justify-between">
            <h2 className="font-semibold">{l('处理规则', 'Rules')}</h2>
            <button className={action} disabled={!!settings || !data.enabled} onClick={() => edit(-1)}><Plus size={16} />{l('添加规则', 'Add rule')}</button>
        </div>
        {items.map(({ rule, i }) => {
            const enabled = rule.enabled !== false
            const count = data.jobs.filter(j => j.rule === rule.name && j.sessionId === rule.sessionId).length
            const target = data.targets.find(t => t.id === rule.sessionId)
            const mode = rule.flow ? rule.flow.mode === 'auto' ? l('全自动', 'Auto') : l('半自动', 'Confirm')
                : !rule.auto && (target?.linkOnly || target?.writable) ? l('仅关联', 'Link only') : l('只读', 'Read only')
            return <article key={i} className={pluginPanel + ' flex items-center gap-2 p-3 text-sm'}>
                <button className="min-w-0 flex-1 space-y-1 text-left" disabled={!!settings} onClick={() => edit(i)}>
                    <strong className="block truncate">{rule.name}</strong>
                    <span className="block truncate">→ {target?.title ?? l('会话不可用', 'Unavailable')}</span>
                    <span className={'block ' + muted}>
                        {[rule.story ? l('需求', 'Story') + ' #' + rule.story : rule.product ? l('产品', 'Product') + ' #' + rule.product : l('全部产品', 'All products'),
                            rule.keyword, mode,
                            rule.auto ? l('自动接收', 'Auto-start') : l('手动接收', 'Manual'), count + ' Bug'].filter(Boolean).join(' · ')}
                    </span>
                </button>
                <div className="flex flex-col items-end">
                    <button role="switch" aria-checked={enabled} aria-label={rule.name} disabled={!!settings}
                        className={action + ' !pr-0'} onClick={() => {
                            if (!enabled && rule.auto && rule.flow?.mode === 'auto' && !window.confirm(l('启用自动修复、推送并解决？', 'Enable auto fix, push and resolve?'))) return
                            save({ ...routes, rules: routes.rules.map((r, j) => j === i ? { ...r, enabled: !enabled } : r) })
                        }}>{enabled ? l('● 启用', '● On') : l('○ 停用', '○ Off')}</button>
                    <button aria-label={l('删除规则', 'Delete rule')} disabled={!!settings} className="grid size-10 place-items-center text-[var(--app-hint)]" onClick={() => {
                        if (window.confirm(l('删除规则：', 'Remove rule: ') + rule.name + '?')) save({ ...routes, rules: routes.rules.filter((_, j) => i !== j) })
                    }}><Trash2 size={16} /></button>
                </div>
            </article>
        })}
        {!routes.rules.some(r => r.enabled !== false && !r.product && !r.story && !r.keyword) &&
            <p className={muted}>{l('未匹配的 Bug 等待手动分配', 'Unmatched bugs await assignment')}</p>}
        {editing !== null && <AssignBug {...props} index={editing < 0 ? undefined : editing} close={() => setEditing(null)} />}
    </>
}
