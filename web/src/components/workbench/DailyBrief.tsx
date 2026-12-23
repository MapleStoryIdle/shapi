import { costSuffix } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { CountBars, type MetricRow } from '@/components/ui/MetricCharts'
import { zenDailySummary } from '@hapi/protocol/schemas'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { promptTemplatesQueryKey } from '@/components/AssistantChat/PromptLibraryData'
import { useNavigate } from '@tanstack/react-router'
import {
    Bug, ChartColumn, ChevronDown, ChevronRight, ClipboardList, Folder, History, MessagesSquare,
    RefreshCw, Settings2, Share2, Sparkles, TextQuote, Workflow, type LucideIcon
} from 'lucide-react'
import type { BriefDay, BriefItem } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { getDraft, saveDraft } from '@/lib/composer-drafts'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { shiftWorkDay } from '@/lib/workbench'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { HistoryContext } from '@/components/session-details/HistorySearch'
import { BriefFocus, followUps } from './BriefFocus'
import { BriefSettingsForm, connection, sections } from './BriefSettings'
import { audiences, briefText } from './briefText'
import { useBrief } from './useBrief'

const muted = 'text-xs text-[var(--app-hint)]'
const button = 'min-h-10 px-2 text-[13px] font-medium text-[var(--app-link)] disabled:opacity-45'
const group = 'divide-y divide-[var(--app-divider)]'
const labels = { sent: '我发送', at: '@我', direct: '私聊', doc: '文档', done: '完成', todo: '待办' }
function zenStatus(day: NonNullable<BriefDay['zentao']>) {
    if (!day.total || day.state === 'offline' || day.state === 'unavailable') return zenDailySummary(day).replace(/^禅道 */, '')
    return [day.total + ' 个 Bug 有变动', day.pending && '待处理 ' + day.pending, day.state === 'partial' && '数据不完整'].filter(Boolean).join(' · ')
}

function ZenCounts({ day }: { day: NonNullable<BriefDay['zentao']> }) {
    if (!day.total || day.state === 'offline' || day.state === 'unavailable') return null
    const rows: MetricRow[] = [
        ['新增', day.opened, 'bg-sky-500'], ['转入', day.assigned, 'bg-indigo-400'],
        ['解决', day.resolved, 'bg-teal-500'], ['重新激活', day.activated, 'bg-amber-500'],
        ['关闭', day.closed, 'bg-slate-400']
    ]
    return <CountBars rows={rows.filter(([, value]) => value > 0)} className="py-2 text-xs" />
}

const dayTotal = (d: BriefDay) => d.usage.length ? d.usage.reduce((n, u) => n + u.tokens, 0) : null

const disclosure = 'flex min-h-12 cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden'
const chevron = 'shrink-0 text-[var(--app-hint)] transition-transform group-open/row:rotate-90 motion-reduce:transition-none'

function Section({ name, icon: Icon, count, children }: {
    name: string
    icon: LucideIcon
    count?: number | string
    children: ReactNode
}) {
    const [open, setOpen] = useState(false)
    return <details className="group/row" onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className={disclosure}>
            <Icon size={17} strokeWidth={1.8} aria-hidden className="shrink-0 text-[var(--app-hint)]" />
            <span className="shrink-0 font-medium">{name}</span>
            <span className={muted + ' ml-auto text-right tabular-nums'}>{count}</span>
            <ChevronRight size={15} className={chevron} aria-hidden />
        </summary>
        {open && <div className="pb-3 [overflow-wrap:anywhere]">{children}</div>}
    </details>
}

function ProjectList({ projects, weekly, today, render }: {
    projects: Map<string, BriefItem[]>
    weekly: boolean
    today: boolean
    render: (item: BriefItem, index: number) => ReactNode
}) {
    const [all, setAll] = useState(false)
    const rows = [...projects]
    return <section>
        <h2 className="mb-1 text-base font-semibold">{weekly ? '本周进展' : today ? '昨日进展' : '项目进展'}</h2>
        <div className={group}>
            {rows.slice(0, all ? rows.length : 3).map(([name, entries]) => <details key={name} className="group/row">
                <summary className={disclosure + ' py-3'}>
                    <Folder size={17} aria-hidden className="shrink-0 self-start mt-0.5 text-[var(--app-link)]" />
                    <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{name}</span>
                        <span className="mt-1 line-clamp-2 text-[13px] leading-5 text-[var(--app-hint)] [overflow-wrap:anywhere] group-open/row:hidden">{entries[0]?.text}</span>
                    </span>
                    <ChevronRight size={15} className={chevron} aria-hidden />
                </summary>
                <div className={group + ' pl-2'}>{entries.map(render)}</div>
            </details>)}
        </div>
        {rows.length > 3 && <button aria-expanded={all} className={button} onClick={() => setAll(!all)}>
            {all ? '收起' : '其余 ' + (rows.length - 3) + ' 个项目'}
        </button>}
    </section>
}

function Usage({ days, date }: { days: BriefDay[]; date: string }) {
    const bars = Array.from({ length: 7 }, (_, i) => {
        const day = shiftWorkDay(date, i - 6)
        const d = days.find(v => v.day === day)
        return { day, n: d ? dayTotal(d) : null }
    })
    const max = Math.max(1, ...bars.map(b => b.n ?? 0))
    return <div className="flex items-end gap-1 pb-3 text-[10px] tabular-nums text-[var(--app-hint)]">
        {bars.map(({ day, n }) => <div key={day} className="min-w-0 flex-1 text-center" title={day + ' · ' + (n === null ? '未上报' : formatCompactTokenCount(n))}>
            <p>{formatCompactTokenCount(n)}</p>
            <div className="mx-auto my-1 w-3 rounded bg-[var(--app-link)]" style={{ height: n === null ? 0 : Math.max(2, n / max * 44) }} />
            {day.slice(5)}</div>)}
    </div>
}

function Export({ days, weekly }: { days: BriefDay[]; weekly: boolean }) {
    const [version, select] = useState<typeof audiences[number]>('工作')
    const [notice, tell] = useState('')
    const text = briefText(days, version, false, weekly)
    return <>
        <div className="flex">{audiences.map(v => <button key={v} className={button + ' aria-pressed:rounded-lg aria-pressed:bg-[var(--app-subtle-bg)]'}
            aria-pressed={v === version} onClick={() => select(v)}>{v}版</button>)}</div>
        <pre className="my-2 max-h-52 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-5">{text}</pre>
        {[false,true].map(md => <button key={String(md)} className={button} onClick={() => void safeCopyToClipboard(briefText(days, version, md, weekly))
            .then(() => tell('已复制'), () => tell('复制失败'))}>{md ? 'Markdown' : '复制文本'}</button>)}
        {typeof navigator.share === 'function' && <button className={button} onClick={() => void navigator.share({ text }).catch(() => {})}>分享</button>}
        <span role="status" className={muted}>{notice}</span>
    </>
}

export function DailyBrief({ children }: { children: ReactNode }) {
    const [day, select] = useState<string>()
    const [weekly, week] = useState(false)
    const [source, preview] = useState<BriefItem>()
    const [saved, remember] = useState<string[]>([])
    const [notice, tell] = useState('')
    const [undo, setUndo] = useState<string>()
    const { api } = useAppContext()
    const navigate = useNavigate()
    const client = useQueryClient()
    const { query, action } = useBrief(day)
    const v = query.data
    const date = day ?? v?.yesterday
    const today = date === v?.yesterday
    const d = v?.days.find(x => x.day === date)
    const { mutate } = action
    const seen = useRef('')
    useEffect(() => {
        if (v?.unread && today && d && !v.busy && seen.current !== d.day) {
            seen.current = d.day
            mutate({ action: 'read', day: d.day }, { onError: () => { seen.current = '' } })
        }
    }, [today, d, v?.unread, v?.busy, mutate])
    if (!v) return <div className="p-4 text-sm">{query.isError
        ? <button onClick={() => void query.refetch()}>读取日报失败，重试</button> : '加载中…'}</div>
    const days = weekly ? v.days : d ? [d] : []
    const show = (key: keyof typeof sections) => v.settings.sections.includes(key)
    const pending = d ? followUps(d, v.settings) : []
    const items = (pick: (x: BriefDay) => BriefItem[]) => days.flatMap(pick)
    const projects = new Map<string, BriefItem[]>()
    for (const p of days.flatMap(x => x.projects)) projects.set(p.name, [...projects.get(p.name) ?? [], ...p.items])
    const prompts = [...new Map(items(x => x.prompts).map(p => [p.id, p])).values()]
    const habits = [...new Map(items(x => x.habits).map(p => [p.id, p])).values()]
    const runs = items(x => x.automation)
    const learning = days.reduce((n, x) => n + x.learning.rules, 0)
    const totals = days.flatMap(x => dayTotal(x) ?? [])
    const jump = (line: BriefItem, prefill = false) => {
        if (!line.session) return
        if (prefill) {
            if (getDraft(line.session)) { tell('已有草稿，未覆盖。点击标题查看会话。'); return }
            saveDraft(line.session, '请核实这件事目前的进度，列出还没完成的部分和下一步建议：' + line.text)
        }
        void navigate({ to: '/sessions/$sessionId', params: { sessionId: line.session } })
    }
    const line = (p: BriefItem, i: number, type?: 'prompt' | 'habit') => <div key={p.id + i} className="py-1.5">
        <div className="flex items-start gap-2">
            <span className={muted + ' max-w-[35%] shrink-0 break-words pt-1'}>{p.tag}</span>
            {p.session ? <button className="min-w-0 flex-1 break-words text-left leading-5 hover:underline" onClick={() => jump(p)}>{p.text}</button>
                : <span className="min-w-0 break-words leading-5">{p.text}</span>}
        </div>
        <div className="flex flex-wrap justify-end">
            {p.messageId && <button className={button} onClick={() => preview(p)}>查看原文</button>}
            {type === 'prompt' && <button className={button} disabled={saved.includes(p.id)} onClick={() => {
                remember(ids => [...ids, p.id])
                void api.createPromptTemplate({ title: p.text.slice(0,32), content: p.text, pinned: false, projectPath: null })
                    .then(() => client.invalidateQueries({ queryKey: promptTemplatesQueryKey(api) })).catch(() => {
                        remember(ids => ids.filter(id => id !== p.id))
                        tell('保存失败，请稍后重试')
                    })
            }}>{saved.includes(p.id) ? '已保存' : '保存为模板'}</button>}
            {type === 'habit' && (['keep','wrong','forget'] as const).map(value => <button key={value} className={button} onClick={() => {
                if (value !== 'forget' || window.confirm('清除这个项目近 7 天的预写学习记录？')) mutate({ action: 'feedback', value, id: p.id })
            }}>{value === 'keep' ? v.kept.includes(p.id) ? '已保留' : '保留' : value === 'wrong' ? '不准确' : '忘记'}</button>)}
        </div>
    </div>
    const ai = !weekly && (!v.settings.dwsAi || show('ding')) ? d?.ai : undefined
    const zen = days.filter(x => x.zentao)
    const labelsZen = { opened: '新增', assigned: '转入', resolved: '解决', closed: '关闭', activated: '重新激活', updated: '更新' }
    const ding = days.flatMap(x => x.ding ?? [])
    const dingWarning = ding.find(source => source.state !== 'ok')
    const dingCount = (key: string) => ding.reduce((n, x) => n + (x.counts[key] ?? 0), 0)
    const dingStats = [dingCount('done') && '完成 ' + dingCount('done'), !weekly && dingCount('todo') && '待办 ' + dingCount('todo')]
        .filter(Boolean).join(' · ')
    const accepted = days.flatMap(x => x.learning.accepted ?? [])
    const learningStats = [
        learning ? '整理 ' + learning + ' 条' : '',
        accepted.length ? '采纳 ' + accepted.reduce((a, b) => a + b, 0) + ' 条' : ''
    ].filter(Boolean).join(' · ')
    const completed = (show('automation') ? runs.filter(v => v.tag === '任务完成' || v.tag === '定时 · done').length : 0)
        + (show('ding') ? dingCount('done') : 0)
    const stats: [string, number][] = []
    if (weekly) stats.push(['近 7 天日报', days.length])
    if (show('projects') && projects.size) stats.push(['项目', projects.size])
    if (!weekly && show('projects') && d?.sessions) stats.push(['会话', d.sessions])
    if (completed) stats.push(['已完成', completed])
    const dateLabel = today ? '昨天 · ' + v.yesterday.slice(5).replace('-', '/') : date
    return <div className="mx-auto w-full min-w-0 max-w-[760px] text-sm text-[var(--app-fg)]">
        <header className="mb-3">
            <div className="flex items-center justify-between gap-1">
                <label className="relative flex min-h-11 min-w-0 items-center gap-1 rounded-md font-semibold focus-within:ring-2 focus-within:ring-[var(--app-link)]">
                    <span className="truncate">{dateLabel}</span><ChevronDown aria-hidden size={14} />
                    <select aria-label="历史日报" className="absolute inset-0 w-full cursor-pointer opacity-0" value={date}
                        onChange={e => { select(e.target.value === v.yesterday ? undefined : e.target.value); setUndo(undefined); tell('') }}>
                        {[...new Set([v.yesterday, ...v.history])].map(x => <option key={x} value={x}>{x === v.yesterday ? '昨天 · ' : ''}{x}</option>)}
                    </select>
                </label>
                <div className="flex shrink-0 items-center gap-1">
                    <div className="flex rounded-xl bg-[var(--app-subtle-bg)] p-1">
                        {['日报', '周报'].map((s, i) => <button key={s} aria-pressed={weekly === !!i} onClick={() => week(!!i)}
                            className="min-h-8 rounded-lg px-3 text-[13px] text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:font-semibold aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm">{s}</button>)}
                    </div>
                    {today && v.settings.enabled && <button className="-mr-3 grid size-11 place-items-center text-[var(--app-hint)] disabled:opacity-50"
                        aria-label="重新整理昨日" disabled={v.busy || action.isPending} onClick={() => mutate({ action: 'generate' })}>
                        <RefreshCw size={16} className={v.busy ? 'animate-spin' : ''} /></button>}
                </div>
            </div>
            {!v.settings.enabled && <p className={muted}>日报已关闭</p>}
            {d ? <>
                {!!stats.length && <dl className="mt-2 flex divide-x divide-[var(--app-divider)] rounded-xl bg-[var(--app-bg)] py-3">
                    {stats.map(([name, value]) => <div key={name} className="flex flex-1 flex-col-reverse items-center gap-1">
                        <dt className={muted}>{name}</dt>
                        <dd className="text-xl font-semibold tabular-nums">{value}</dd>
                    </div>)}
                </dl>}
                {!stats.length && !pending.length && !ai?.summary && !d.sessions && !zen.length && !ding.length && <p className="py-2">{d.summary}</p>}
                {days.some(x => x.limited) && <p className={muted}>部分记录超出整理上限</p>}
                {ai && ai.state !== 'ok' && <p className={muted}>{ai.state === 'offline' ? '等待 Runner 上线' : '模型未返回有效摘要，已用规则整理'}</p>}
            </> : v.settings.enabled && <p className="py-2">{v.busy ? '整理中…' : <button className={button} onClick={() => mutate({ action: 'generate' })}>立即整理昨日</button>}</p>}
            {undo && <button className={button} onClick={() => mutate({ action: 'feedback', id: undo, value: 'undo' },
                { onSuccess: () => setUndo(undefined) })}>已收起 · 撤销</button>}
            {notice && <button className={button} onClick={() => tell('')}>{notice}</button>}
            {action.isError && <p role="alert">操作失败，请重试</p>}
        </header>
        <div key={String(date) + String(weekly)} className="space-y-5">
            {d && <>
                <BriefFocus items={pending} historical={!today} actions={{
                    jump, dismiss: (p, value) => mutate({ action: 'feedback', id: p.id, value }, { onSuccess: () => setUndo(p.id) })
                }} />
                {ai?.summary && (ai.summary.length > 86
                    ? <details className="group/row"><summary className={disclosure}>
                        <span className="line-clamp-2 flex-1 text-[15px] leading-6 [overflow-wrap:anywhere] group-open/row:line-clamp-none">{ai.summary}</span>
                        <ChevronRight size={15} className={chevron} aria-hidden />
                    </summary></details>
                    : <p className="text-[15px] leading-6 [overflow-wrap:anywhere]">{ai.summary}</p>)}
                {show('projects') && projects.size > 0 &&
                    <ProjectList projects={projects} weekly={weekly} today={today} render={(p, i) => line(p, i)} />}
            </>}
            <div className={group + ' border-t border-[var(--app-divider)]'}>
                {d && <>
                    {!!ai?.suggestions?.length && <Section name="下一步建议" icon={ClipboardList} count={ai.suggestions.length + ' 条'}>
                        <ul className="list-disc space-y-2 pl-5">{ai.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
                    </Section>}
                    {zen.length > 0 && <Section name="禅道" icon={Bug} count={weekly ? zen.length + ' 天' : zenStatus(zen[0].zentao!)}>
                        {zen.map(x => <div key={x.day}>
                            {weekly && <p className={muted + ' py-2'}>{x.day} · {zenStatus(x.zentao!)}</p>}
                            <ZenCounts day={x.zentao!} />
                            {x.zentao!.items.map(b => <div key={b.id} className="py-2 leading-5 [overflow-wrap:anywhere]">
                                <p>#{b.id} {b.title}</p>
                                <span className={muted}>{b.actions.map(a => labelsZen[a]).join(' · ')}{b.pending && ' · 当日待处理'}</span>
                            </div>)}
                            {x.zentao!.total > x.zentao!.items.length && <p className={muted}>仅展示前 8 项，待处理优先</p>}
                        </div>)}
                    </Section>}
                    {show('ding') && ding.length > 0 && <Section name="钉钉" icon={MessagesSquare}
                        count={dingWarning?.todoRestricted ? '待办受组织权限限制' : dingWarning ? connection[dingWarning.state] : dingStats || connection.ok}>
                        <div className={group}>{days.map(x => x.ding && <div key={x.day}>
                            {weekly && <p className={muted + ' pt-2'}>{x.day} · {connection[x.ding.state]}</p>}
                            <CountBars className="py-2 text-xs" rows={Object.entries(x.ding.counts).map(([key, n]) =>
                                [labels[key as keyof typeof labels] ?? key, n, key === 'todo' ? 'bg-amber-500' : key === 'done' ? 'bg-teal-500' : 'bg-sky-500'])} />
                            {x.ding.items.map((p,i) => line(p,i))}
                        </div>)}</div>
                    </Section>}
                    {show('automation') && runs.length > 0 && <Section name={sections.automation} icon={Workflow} count={runs.length + ' 条'}>
                        <div className={group}>{runs.map((p,i) => line(p,i))}</div>
                    </Section>}
                    {show('prompts') && prompts.length > 0 && <Section name={sections.prompts} icon={TextQuote} count={prompts.length + ' 条可保存'}>
                        {prompts.map((p,i) => line(p,i,'prompt'))}
                    </Section>}
                    {show('learning') && <Section name={sections.learning} icon={Sparkles} count={learningStats || '无整理记录'}>
                        {days.map(x => <p className="py-1" key={x.day}>{weekly && x.day + ' · '}{x.learning.calls ? '模型辅助 · ' + (x.learning.tokens !== undefined ? formatCompactTokenCount(x.learning.tokens) + ' tokens' : '用量未上报') : x.learning.rules ? '仅规则' : '无整理记录'}
                            {x.learning.accepted !== undefined && ' · 采纳 ' + x.learning.accepted}</p>)}
                        {habits.map((p,i) => line(p,i,'habit'))}
                    </Section>}
                    {show('usage') && <Section name="已上报用量" icon={ChartColumn} count={totals.length ? formatCompactTokenCount(totals.reduce((a, b) => a + b, 0)) + ' tokens' : '未上报'}>
                        <Usage days={v.days} date={d.day} />
                        {days.map(x => x.usage.length > 0 && <div key={x.day}>
                            {weekly && <time className={muted}>{x.day}</time>}
                            <CountBars className="py-2 text-xs" format={formatCompactTokenCount} rows={x.usage.map(u => [u.name + costSuffix(u.nanoUsd), u.tokens, 'bg-teal-500'])} />
                        </div>)}
                    </Section>}
                    <Section name="复制与分享" icon={Share2} count="不含钉钉"><Export days={days} weekly={weekly} /></Section>
                </>}
                <Section name="日报设置" icon={Settings2}><BriefSettingsForm plugin={false} /></Section>
                <Section name="会话统计与手动报告" icon={History}>{children}</Section>
            </div>
        </div>
        {source?.session && source.messageId && source.seq !== undefined && source.at !== undefined && <BottomDrawer open desktopDialog fixedHeight title="原始提问"
            onOpenChange={open => { if (!open) preview(undefined) }}>
            <HistoryContext source={{ api, sessionId: source.session, kind: 'managed', scope: source.id, messages: [] }}
                target={{ id: source.messageId, createdAt: source.at, role: 'user', historyPosition: { seq: source.seq, at: source.at } }} />
        </BottomDrawer>}
    </div>
}
