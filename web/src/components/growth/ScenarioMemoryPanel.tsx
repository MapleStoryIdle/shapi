import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ScenarioChangeSchema, type ScenarioChange, type ScenarioView } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { Button } from '@/components/ui/button'
import { SectionPanel, hintClass } from '@/components/ui/SectionPanel'
import { queryKeys } from '@/lib/query-keys'
import type { SessionsResponse } from '@/types/api'
import { growthOwnerKey } from './useGrowth'

const field = 'min-w-0 w-full rounded-lg border border-[var(--app-divider)] bg-transparent p-2 text-sm'
type Item = ScenarioView['items'][number]

export function ScenarioMemoryPanel({ expanded = false }: { expanded?: boolean }) {
    const app = useAppContext()
    const { t } = useTranslation()
    const [open, show] = useState(expanded)
    return <SectionPanel title={t('growth.scenes')}>
        <details open={open} onToggle={e => show(e.currentTarget.open)}>
            <summary className="cursor-pointer px-4 py-3 text-sm">{t('growth.sceneEnable')}</summary>
            {open && <Rules key={growthOwnerKey(app)} />}
        </details>
    </SectionPanel>
}

function Rules() {
    const app = useAppContext()
    const client = useQueryClient()
    const { t, locale } = useTranslation()
    const l = (cn: string, en: string) => locale === 'zh-CN' ? cn : en
    const key = ['growth-scenes', growthOwnerKey(app)]
    const query = useQuery({ queryKey: key, queryFn: ({ signal }) => app.api.scenarios(signal), retry: false, gcTime: 0 })
    const [editing, edit] = useState<Item | 'new'>()
    const [error, setError] = useState(false)
    const mutation = useMutation({
        mutationFn: (action: ScenarioChange) => app.api.changeScenario(action),
        onSuccess: () => { edit(undefined); setError(false) },
        onSettled: () => Promise.all([client.invalidateQueries({ queryKey: key }),
            client.invalidateQueries({ queryKey: ['learning-board', key[1]] })]), retry: false
    })
    if (query.isError) return <Button onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
    const data = query.data
    if (!data) return null
    const list = client.getQueryData<SessionsResponse>(queryKeys.sessions)?.sessions ?? []
    const projects = new Map<string, { machineId: string; path: string }>()
    for (const { metadata: m } of list.slice(0, 64)) {
        if (m?.machineId && m.path) projects.set(JSON.stringify([m.machineId, m.path]), { machineId: m.machineId, path: m.path })
    }
    const busy = mutation.isPending || query.isFetching
    const settings = (enabled: boolean, cross: boolean) => {
        if ((!enabled || data.cross && !cross) && !window.confirm(l('将清除试验样本并暂停相应策略，继续？', 'Clear samples and pause affected rules?'))) return
        mutation.mutate({ action: 'settings', epoch: data.epoch, enabled, cross })
    }
    function create(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const f = new FormData(event.currentTarget)
        const text = (name: string) => String(f.get(name) ?? '').trim()
        const terms = (name: string) => text(name).split(/[,，]/).map(v => v.trim()).filter(Boolean)
        const scope = text('scope')
        const [provider, action, revision, ...more] = text('target').split(/[/@]/)
        const cmd = ScenarioChangeSchema.safeParse({ action: 'create',
            replaces: f.has('replace') && editing && editing !== 'new' ? { id: editing.id, version: editing.version } : undefined,
            project: scope === 'global' ? undefined : projects.get(text('project')),
            rule: { name: text('name'), scope, shape: text('shape'), include: terms('include'), exclude: terms('exclude'),
                when: { ...(text('system') && { system: text('system') }),
                    ...(text('environment') && { environment: text('environment') }) },
                target: text('target') ? { provider, action, revision: Number(revision) } : null,
                pinned: f.has('pinned') } })
        const invalid = !cmd.success || more.length > 0 || (scope !== 'global' && !projects.has(text('project')))
        setError(invalid)
        if (cmd.success && !invalid && !busy) mutation.mutate(cmd.data)
    }
    const seed = editing && editing !== 'new' ? editing.rule : undefined
    const status = {
        pending: l('待审核', 'Pending'), active: l('已启用', 'Active'), trial: l('试用中', 'Trial'),
        cooled: l('冷却', 'Cooling'), paused: l('已暂停', 'Paused'), archived: l('已归档', 'Archived'),
        rolled_back: l('已回滚', 'Rolled back'), rejected: l('已拒绝', 'Rejected')
    }
    return <div className="space-y-3 px-4 pb-4 text-sm">
        <label className="block"><input type="checkbox" disabled={busy} checked={data.enabled}
            onChange={e => settings(e.target.checked, false)} /> {t('growth.sceneEnable')}</label>
        {data.enabled && <label className="block"><input type="checkbox" disabled={busy} checked={data.cross}
            onChange={e => settings(true, e.target.checked)} /> {t('growth.sceneCross')}</label>}
        {mutation.isError && <div role="alert">{t('growth.failed')}</div>}
        {data.enabled && !editing && <Button variant="outline" onClick={() => edit('new')}>{l('新建场景', 'New scenario')}</Button>}
        {data.enabled && editing && <form onSubmit={create} className="grid gap-2" key={seed?.name}>
            <label>{l('场景名称', 'Name')}<input name="name" className={field} required defaultValue={seed?.name} /></label>
            <label>{l('范围', 'Scope')}<select name="scope" className={field} required defaultValue="">
                <option value="" disabled>{l('请选择', 'Select')}</option>
                {(['directory', 'project', 'global'] as const).map(s => <option key={s} value={s}>{t('growth.scope.' + s)}</option>)}
            </select></label>
            <select aria-label={l('项目目录', 'Project folder')} name="project" className={field}>
                <option value="">{l('非全局时选择当前在线目录', 'Select a live folder for a local scope')}</option>
                {Array.from(projects, ([id, p]) => <option key={id} value={id}>{p.path} · {p.machineId.slice(0, 8)}</option>)}
            </select>
            <div className="grid grid-cols-3 gap-1">
                <select aria-label={l('动作', 'Action')} className={field} name="shape" defaultValue={seed?.shape}>
                    <option value="list">{l('列举', 'List')}</option><option value="search">{l('检索', 'Search')}</option>
                    <option value="detail">{l('详情', 'Details')}</option>
                </select>
                <select aria-label={l('仓库条件', 'Repository')} className={field} name="system" defaultValue={seed?.when.system}>
                    <option value="">{l('任意目录', 'Any folder')}</option><option value="git">Git</option>
                    <option value="folder">{l('非 Git', 'Non-Git')}</option>
                </select>
                <select aria-label={l('查询环境', 'Query environment')} className={field} name="environment" defaultValue={seed?.when.environment}>
                    <option value="">{l('任意环境', 'Any environment')}</option><option value="test">{l('测试', 'Test')}</option>
                    <option value="production">{l('生产', 'Production')}</option>
                </select>
            </div>
            <label>{l('同时匹配，至少两个标签，逗号分隔', 'Require all: two or more comma-separated tags')}
                <input className={field} name="include" required defaultValue={seed?.include.join(', ')} /></label>
            <label>{l('排除任一标签', 'Exclude any tag')}<input className={field} name="exclude" defaultValue={seed?.exclude.join(', ')} /></label>
            <label>{l('只读入口，留空表示此处不继承', 'Read-only target, blank masks inheritance')}
                <input className={field} name="target" placeholder="plugin/action@revision"
                    defaultValue={seed?.target && seed.target.provider + '/' + seed.target.action + '@' + seed.target.revision || ''} /></label>
            <label><input name="pinned" type="checkbox" defaultChecked={seed?.pinned} /> {l('固定，不按闲置淘汰', 'Pin against inactivity')}</label>
            {editing !== 'new' && editing.status === 'active' &&
                <label><input name="replace" type="checkbox" /> {l('批准后替换原版本，回滚仅恢复原范围', 'Replace on approval; rollback restores original scope only')}</label>}
            {error && <span role="alert">{l('请检查范围、标签和入口版本。', 'Check scope, tags and revision.')}</span>}
            <div className="flex gap-2">
                <Button type="submit" disabled={busy}>{l('存为待审', 'Save for review')}</Button>
                <Button type="button" variant="outline" onClick={() => { edit(undefined); setError(false) }}>{l('取消', 'Cancel')}</Button>
            </div>
        </form>}
        {data.items.map(row => {
            const { rule: r, id, version } = row
            const label = r.target ? r.target.provider + '/' + r.target.action + '@' + r.target.revision : l('不继承', 'Mask')
            const prior = row.replaces && data.items.find(item => item.id === row.replaces?.id)
            const scope = t('growth.scope.' + r.scope) + (row.binding ? ' · ' + row.binding : '')
                + (row.restricted ? ' · ' + l('限已验证环境：', 'Verified units only: ') + row.restricted : '')
                + (prior ? ' · ' + l('替换 ', 'Replaces ') + prior.rule.name + ' v' + row.replaces?.version : '')
            const decide = (decision: Extract<ScenarioChange, { action: 'decide' }>['decision'], title: string) =>
                <Button variant="outline" disabled={busy} onClick={() => {
                    if (['delete', 'resume', 'approve', 'trial'].includes(decision) &&
                        !window.confirm([title, r.name, scope, label, l('仅影响发现，不执行命令。', 'Discovery only. No execution.')].join('\n'))) return
                    mutation.mutate({ action: 'decide', id, version, decision })
                }}>{title}</Button>
            return <div className="space-y-1 border-t pt-3 break-words" key={id}>
                <strong>{r.name}</strong> · {status[row.status]} · v{version}
                <div>{scope} · {r.shape} → {label}</div>
                <div>{l('本人指定', 'Personal preference')}
                    {row.status === 'trial' && row.until && ' · ' + new Date(row.until).toLocaleDateString(locale)}</div>
                <div className={hintClass}>{[r.when.system, r.when.environment, r.include.join(' + '),
                    ...r.exclude.map(v => '−' + v)].filter(Boolean).join(' · ')}</div>
                <div className={hintClass}>{l('30 天调用成功 / 失败 / 未知', '30-day calls: verified / failed / unknown')} {row.verified} / {row.failures} / {row.unknown}
                    {' · '}{l('独立环境', 'Units')} {row.units} · {l('试用 / 对照', 'Trial / Control')} {row.trial} / {row.control}</div>
                <div className={hintClass}>{row.recommendation === 'nominate' ? l('可提名，仍需独立验证', 'Eligible for independent evaluation') :
                    l('收益未证实', 'Gain not established')} · {row.reason}</div>
                <div className="flex flex-wrap gap-1">
                    {data.enabled && row.status === 'pending' && <>
                        {decide('approve', l('批准个人设置', 'Approve preference'))}
                        {data.cross && row.canTrial && decide('trial', l('试用 28 天', 'Trial for 28 days'))}
                        {decide('reject', l('拒绝', 'Reject'))}
                    </>}
                    {(row.status === 'active' || row.status === 'trial') && <>
                        {decide('pause', l('暂停', 'Pause'))}{decide('rollback', l('回滚', 'Roll back'))}
                    </>}
                    {data.enabled && row.canResume &&
                        decide('resume', l('恢复个人设置', 'Resume preference'))}
                    {data.enabled && !editing &&
                        <Button variant="outline" onClick={() => edit(row)}>{l('复制并修改', 'Copy and edit')}</Button>}
                    {decide('delete', l('删除', 'Delete'))}
                </div>
            </div>
        })}
    </div>
}
