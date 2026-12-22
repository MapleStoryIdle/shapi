import { RunnerSelect } from '@/components/RunnerSelect'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Folder, Search } from 'lucide-react'
import { isProjectOrigin, MemoryCheckSchema, MemorySignalSchema, type MemoryBrowse, type GrowthItem, type GrowthProject, type MemoryCheck } from '@hapi/protocol/schemas'
import { useMachines } from '@/hooks/queries/useMachines'
import { Button } from '@/components/ui/button'
import { fieldClass, hintClass } from '@/components/ui/SectionPanel'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { memoryReasons } from './memoryReasons'
import { growthOwnerKey } from './useGrowth'

export function TestRecall({ project, target, sessionId }: { project?: GrowthProject; target?: string; sessionId?: string }) {
    const app = useAppContext()
    const { api } = app
    const { locale, t } = useTranslation()
    const zh = locale === 'zh-CN'
    const { machines } = useMachines(api, true)
    const [selected, select] = useState(project?.machineId ?? '')
    const online = machines.filter(m => m.active)
    const machineId = selected || (online.length === 1 ? online[0].id : '')
    const [path, setPath] = useState(project?.path ?? '')
    const [text, setText] = useState('')
    const input = MemoryCheckSchema.safeParse({ project: { path, machineId }, text })
    // No requests on keystrokes, no automatic retries, no persistent question cache.
    const check = useQuery({
        queryKey: ['growth', growthOwnerKey(app), 'probe', machineId, path, text, sessionId],
        queryFn: ({ signal }) => {
            const target = { machineId, path: path.trim() }
            return sessionId ? api.checkMemory(target, text.trim(), signal, sessionId) : api.checkMemory(target, text.trim(), signal)
        },
        enabled: false, retry: false, gcTime: 0
    })
    const methods: Record<MemoryCheck['method'], string> = zh
        ? { local: '本地匹配', semantic: '按需语义', mixed: '混合检索', skipped: '跳过检索', fallback: '语义不可用' }
        : { local: 'Local', semantic: 'Semantic', mixed: 'Hybrid', skipped: 'Skipped', fallback: 'Semantic unavailable' }
    const reasons = memoryReasons(locale)
    const ready = input.success && online.some(m => m.id === machineId)
    const hit = check.data?.items.some(i => i.id === target)
    return <form className="grid min-w-0 gap-2 rounded-xl bg-[var(--app-bg)] p-3" onSubmit={event => {
        event.preventDefault()
        if (ready && !check.isFetching) void check.refetch()
    }}>
        <RunnerSelect machines={online} label={t('openViking.machine')} value={machineId}
            empty={t(online.length ? 'openViking.machine' : 'skills.noOnlineRunners')}
            onChange={id => { select(id); setPath('') }} />
        <input className={fieldClass} value={path} onChange={e => setPath(e.target.value)}
            placeholder={t('growth.path')} aria-label={t('growth.path')} maxLength={512} />
        <input className={fieldClass} maxLength={200} value={text} onChange={e => setText(e.target.value)}
            aria-label={zh ? '验证问题' : 'Test question'} placeholder={zh ? '输入实际会问的问题' : 'Enter a real question'} />
        {text && path && machineId && !input.success && <p className={hintClass}>{t('growth.invalid')}</p>}
        <p className={hintClass}>{zh ? '模拟自动召回，不发消息。按当前配置可能调用向量模型。'
            : 'Tests automatic recall without sending a message. May use the configured embedding model.'}</p>
        <Button disabled={!ready || check.isFetching}>{check.isFetching ? t('growth.loading') : zh ? '验证检索' : 'Test retrieval'}</Button>
        {check.isError ? <p role="alert" className={hintClass}>{zh ? '无法验证，请检查项目路径、登录权限和 Runner。' : 'Check project path, owner access and Runner.'}</p>
            : check.data && !check.isFetching && <div role="status" className="grid gap-2 text-sm">
                <strong>{methods[check.data.method]} · {target ? hit ? (zh ? '命中本条' : 'Matched this note')
                    : (zh ? '未命中本条' : 'No match for this note')
                    : check.data.items.length ? (zh ? '命中 ' : 'Matches: ') + check.data.items.length : zh ? '未命中' : 'No match'}</strong>
                {check.data.reason && <p className={hintClass}>{reasons[check.data.reason]}</p>}
                {check.data.items.map((item, i) => <p key={item.id} className="break-words">{i + 1}. {item.text}</p>)}
            </div>}
    </form>
}

export default function MemoryCatalog({ owner }: { owner: boolean }) {
    const app = useAppContext()
    const { locale, t } = useTranslation()
    const zh = locale === 'zh-CN'
    const [input, change] = useState('')
    const [term, search] = useState('')
    const [filter, setFilter] = useState<MemoryBrowse['signal']>()
    const [folder, select] = useState<string>()
    const [limit, show] = useState(40)
    const [offset, page] = useState(0)
    const [probe, verify] = useState<GrowthItem | 'any'>()
    const query = useQuery({
        queryKey: ['growth', growthOwnerKey(app), 'catalog', term, folder, offset, filter],
        queryFn: ({ signal }) => app.api.memoryCatalog({ term, folder, offset, signal: filter }, signal),
        retry: false, gcTime: 0, refetchOnWindowFocus: false
    })
    const data = query.data
    const count = data?.folders.reduce((n, f) => n + f.count, 0) ?? 0
    const note = probe && probe !== 'any' ? probe : undefined
    const pick = (id?: string) => { select(id); page(0); verify(undefined) }
    return <div className="grid min-w-0 gap-3 border-t border-[var(--app-divider)] p-3 text-sm">
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); search(input.trim()); pick() }}>
            <input className={fieldClass + ' min-w-0 flex-1'} type="search" maxLength={100} value={input}
                aria-label={zh ? '搜索记忆目录' : 'Search catalog'} onChange={e => change(e.target.value)}
                placeholder={zh ? '内容、主题、路径' : 'Text, topic, path'} />
            <Button aria-label={t('growth.search')}><Search size={16} /></Button>
        </form>
        <select className={fieldClass} value={filter ?? ''} aria-label={zh ? '采用反馈' : 'Usage feedback'}
            onChange={e => { setFilter(MemorySignalSchema.safeParse(e.target.value).data); pick() }}>
            <option value="">{zh ? '全部反馈状态' : 'All feedback'}</option>
            <option value="used">{zh ? '已确认采用' : 'Confirmed use'}</option>
            <option value="unconfirmed">{zh ? '已返回，30 天未确认采用' : 'Offered, no confirmed use in 30 days'}</option>
            <option value="irrelevant">{zh ? '多次反馈不相关' : 'Repeatedly irrelevant'}</option>
            <option value="corrected">{zh ? '人工修订过' : 'Manually edited'}</option>
        </select>
        {owner && <Button variant="outline" aria-expanded={!!probe} onClick={() => verify(probe ? undefined : 'any')}>
            {probe ? t('button.cancel') : zh ? '检索验证' : 'Test recall'}
        </Button>}
        {owner && probe && <>
            {note && <p className="break-words">{note.text}</p>}
            <TestRecall key={note?.id ?? 'any'} target={note?.id} sessionId={note?.scope === 'session' ? note.sessionId : undefined} project={note?.project.machineId === '-' ? undefined : note?.project} />
        </>}
        {query.isError ? <Button variant="outline" onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
            : !data ? <p className={hintClass}>{t('growth.loading')}</p> : <>
                <div className="max-h-48 overflow-auto [content-visibility:auto]">
                    <button type="button" className="flex min-h-10 w-full items-center justify-between font-medium"
                        aria-pressed={!folder} onClick={() => pick()}>{zh ? '全部已生效' : 'All active'}<span>{count}</span></button>
                    {data.folders.slice(0, limit).map(f => <button key={f.id} type="button" aria-pressed={f.id === folder}
                        className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left aria-pressed:bg-[var(--app-subtle-bg)] aria-pressed:text-[var(--app-link)]"
                        onClick={() => pick(f.id)}>
                        <Folder size={16} className="shrink-0" />
                        <span className="min-w-0 flex-1 break-all">{t('growth.scope.' + f.scope)}
                            {f.scope !== 'global' && ' · ' + f.label}
                            {(f.scope === 'directory' || (f.scope === 'project' && !isProjectOrigin(f.label))) && ' · ' + f.machineId.slice(0, 8)}</span>
                        <span className="tabular-nums">{f.count}</span>
                    </button>)}
                    {data.folders.length > limit && <Button variant="outline" onClick={() => show(limit + 40)}>{t('growth.more')}</Button>}
                </div>
                {!data.items.length && <p className={hintClass}>{zh ? '没有匹配的记忆' : 'No matching notes'}</p>}
                {data.items.map(item => <details key={item.id} className="border-t border-[var(--app-divider)] pt-2">
                    <summary className="cursor-pointer break-words py-1">{item.topic || item.text}</summary>
                    <div className="grid gap-2 py-2 [overflow-wrap:anywhere]">
                        {item.topic && <p>{item.text}</p>}
                        <p className={hintClass}>{t('growth.scope.' + (item.scope ?? 'project'))} · {item.binding || item.project.path}</p>
                        <p className={hintClass}>{item.source} · {new Date(item.approvedAt ?? item.lastSeen).toLocaleString()}
                            {' · '}{item.expiresAt ? t('growth.until', { date: new Date(item.expiresAt).toLocaleString() }) : t('growth.life.permanent')}
                            {' · '}{t('growth.recalls', { n: item.recalls ?? 0 })}</p>
                        {item.profile && <p className={hintClass}>
                            {[t('growth.category.' + item.profile.category), item.profile.applies && t('growth.applies') + item.profile.applies,
                                item.profile.excludes && t('growth.excludes') + item.profile.excludes,
                                item.profile.aliases?.join(' / ')].filter(Boolean).join(' · ')}
                        </p>}
                        {!!(item.offered || item.corrections) && <p className={hintClass}>{t('growth.decisions', {
                            offered: item.offered ?? 0, used: item.adopted ?? 0, irrelevant: item.irrelevant ?? 0, corrected: item.corrections ?? 0
                        })}</p>}
                        {owner && <Button variant="outline" onClick={event => {
                            verify(item)
                            event.currentTarget.closest('details')?.parentElement?.scrollIntoView?.({ block: 'start' })
                        }}>{zh ? '验证这条记忆' : 'Test this note'}</Button>}
                    </div>
                </details>)}
                {(offset > 0 || data.more) && <div className="flex items-center justify-between">
                    <Button variant="outline" disabled={!offset} onClick={() => { page(offset - 20); verify(undefined) }}>{zh ? '上一页' : 'Previous'}</Button>
                    <span>{offset / 20 + 1}</span>
                    <Button variant="outline" disabled={!data.more} onClick={() => { page(offset + 20); verify(undefined) }}>{zh ? '下一页' : 'Next'}</Button>
                </div>}
            </>}
    </div>
}
