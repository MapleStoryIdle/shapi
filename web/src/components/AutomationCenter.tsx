import type { ToolView } from '@/hooks/useToolView'
import { useStatusFilter } from './ui/useStatusFilter'
import { panelClass as panel } from './ui/SectionPanel'
import { runTone } from './runTone'
import { ErrorNotice, ListSkeleton } from './ui/Feedback'
import { StatusLabel } from './ui/StatusLabel'
import { button as btn, field, FormSelect, primary } from '@/components/ui/FormControls'
import { costSuffix } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { MetricBar, StatusDistribution } from '@/components/ui/MetricCharts'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'
import { useEffect, useState, useRef, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookMarked, CalendarDays, Check, CirclePlay, Clock3, FileText, History, ListChecks, MessageSquare, Pause, Pencil, Play, Plus, Sparkles, Trash2 } from 'lucide-react'
import { AutomationKindSchema, type Automation, type AutomationConfig, type AutomationIndex, type AutomationRun, type DeliveryPreview } from '@hapi/protocol/schemas'
import { ApiError } from '@/api/client'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { recordTemplateIntent, usePredictionPreferences } from '@/lib/prompt-prediction'
import { getWorkbenchScope } from '@/lib/workbench'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { promptTemplatesQueryKey, usePromptTemplates } from '@/components/AssistantChat/PromptLibraryData'

type Kind = AutomationConfig['kind']
type Source = AutomationIndex['sources'][number]
type Editor = { id?: string; config: AutomationConfig }
const icons = { yesterday: FileText, progress: ListChecks, session: MessageSquare, prompts: BookMarked, weekly: CalendarDays, growth: Sparkles }
const times = { yesterday: '08:30', progress: '08:40', session: '09:00', prompts: '22:00', weekly: '18:00', growth: '20:00' }
const hint = 'text-xs leading-relaxed text-[var(--app-hint)]'
const label = 'grid min-w-0 gap-1.5 text-sm font-medium'
const active = (run?: AutomationRun) => !!run && ['running', 'retry', 'waiting', 'approval'].includes(run.status)

function RunStatus({ run }: { run: AutomationRun }) {
    const { t } = useTranslation()
    return <StatusLabel tone={runTone(run.status)}>{t('automation.' + run.status)}</StatusLabel>
}

function ScheduleLimits({ config, runCount, full = false }: Pick<Automation, 'config' | 'runCount'> & { full?: boolean }) {
    const { t } = useTranslation()
    if (!config.maxRuns && !config.stopWhen) return null
    return <span className="mt-2 grid min-w-0 gap-1.5 border-t border-[var(--app-divider)] pt-2 text-xs">
        {config.maxRuns && <>
            <span className="tabular-nums">{t('automation.runBudget', { done: runCount, total: config.maxRuns })}</span>
            <MetricBar value={runCount} max={config.maxRuns} color="bg-[var(--app-link)]" />
        </>}
        {config.stopWhen && <span className={full ? 'whitespace-pre-wrap' : 'line-clamp-2'}>
            {t('automation.stopWhen')} · {config.stopWhen}
        </span>}
        <span className={config.onComplete === 'delete' ? 'text-[var(--app-badge-warning-text)]' : hint}>
            {t('automation.onComplete')} → {t(config.onComplete === 'delete' ? 'automation.deleteHistory' : 'automation.pause')}
        </span>
    </span>
}

function initial(kind: Kind, name: string, locale: AutomationConfig['locale'], source?: Source): AutomationConfig {
    return {
        name, kind, locale, enabled: true, retries: 1, notify: true, prompt: '', autoSave: false,
        newSession: false, autoSend: false, projectOnly: false,
        sourceSessionId: source?.id ?? '', machineId: source?.machineId ?? '', path: source?.path ?? '',
        startAt: null, endAt: null, stopWhen: null, maxRuns: null, onComplete: 'pause',
        schedule: { time: times[kind], mode: kind === 'weekly' || kind === 'growth' ? 'weekly' : 'daily',
            dayOfWeek: kind === 'growth' ? 0 : 5, cron: '0 9 * * 1-5', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    }
}

function date(time: number, locale: string, zone: string) {
    return new Date(time).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: zone })
}

function dateTimeLocal(value: number | null | undefined) {
    if (!value) return ''
    const d = new Date(value)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromDateTimeLocal(value: string) {
    const time = value ? new Date(value).getTime() : null
    return time && Number.isFinite(time) ? time : null
}

function CheckRow({ children, value, set }: { children: ReactNode; value: boolean; set: (v: boolean) => void }) {
    return <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
        {children}<input type="checkbox" className="size-5 shrink-0 accent-[var(--app-link)]" checked={value} onChange={e => set(e.target.checked)} />
    </label>
}

function DeliveryRehearsal({ config, disabled }: { config: AutomationConfig; disabled: boolean }) {
    const { api, user } = useAppContext()
    const { t, locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const workspace = user?.workspaceId
    const owner = user?.id
    const [request, show] = useState<{
        config: AutomationConfig; api: typeof api; workspace: typeof workspace; owner: typeof owner
        result: DeliveryPreview | 'loading' | 'error'
    }>()
    // Effects run after render. Do not render a previous workspace's counts or
    // format them with an unfinished time zone from the next edit.
    const preview = request && request.api === api && request.config === config &&
        request.workspace === workspace && request.owner === owner ? request.result : undefined
    const running = useRef<AbortController | null>(null)
    useEffect(() => {
        show(undefined)
        return () => {
            running.current?.abort()
            running.current = null
        }
    }, [api, config, workspace, owner])
    async function check() {
        if (running.current) return
        const controller = new AbortController()
        running.current = controller
        const binding = { api, config, workspace, owner }
        show({ ...binding, result: 'loading' })
        try {
            const result = await api.previewDelivery(config, controller.signal)
            if (!controller.signal.aborted) show({ ...binding, result })
        } catch {
            if (!controller.signal.aborted) show({ ...binding, result: 'error' })
        } finally {
            if (running.current === controller) running.current = null
        }
    }
    if (user?.id !== 1 || !['progress', 'yesterday', 'weekly'].includes(config.kind)) return null
    const timeZone = typeof preview === 'object' ? preview.config.schedule.timeZone : undefined
    const format = (at: number) => {
        try { return new Date(at).toLocaleString(locale, { timeZone }) }
        catch { return new Date(at).toISOString() }
    }
    return <div className="grid gap-2 text-sm">
        <button type="button" className={btn} disabled={disabled || preview === 'loading'} onClick={check}>
            {zh ? '预览验收摘要与通知' : 'Preview acceptance summary and notice'}
        </button>
        {preview === 'error' && <ErrorNotice>{t('automation.error')}</ErrorNotice>}
        {typeof preview === 'object' && <div className="grid gap-1" role="status">
            <strong>{preview.config.name} · {t('automation.next')} {preview.nextAt
                ? format(preview.nextAt) + ' ' + timeZone : '—'}</strong>
            <p className={hint}>{zh ? '按现在试算' : 'As of now'} · {format(preview.from)} – {format(preview.to)}
                {preview.partial && (zh ? ' · 仅最近 128 个节点' : ' · Last 128 nodes only')}</p>
            <p>{zh ? '已验收' : 'Accepted'} {preview.accepted} · {zh ? '待验收' : 'Pending'} {preview.pending}
                {' · '}{zh ? '返工' : 'Rework'} {preview.rework} · {zh ? '未交付' : 'Unresolved'} {preview.unresolved}</p>
            {preview.notificationExample && <p>{zh ? '通知示例：' : 'Example notice: '}{preview.notificationExample}</p>}
            <span className={hint}>{zh ? '仅统计有验收要求的节点。未调用模型、保存任务或发送通知。'
                : 'Only nodes with acceptance criteria. No model call, save or notification.'}</span>
        </div>}
    </div>
}

function EditForm({ editor, sources, save, busy, error, locked }: {
    locked: boolean
    editor: Editor; sources: Source[]; save: (c: AutomationConfig) => void; busy: boolean; error: ReactNode
}) {
    const { t, locale } = useTranslation()
    const { api } = useAppContext()
    const [c, set] = useState(editor.config)
    const patch = (fields: Partial<AutomationConfig>) => set(previous => ({ ...previous, ...fields }))
    const s = c.schedule
    const change = (fields: Partial<typeof s>) => patch({ schedule: { ...s, ...fields } })
    const source = sources.find(item => item.id === c.sourceSessionId)
    const session = c.kind === 'session'
    const stopWhen = c.stopWhen?.trim() || null
    const tooLong = !!stopWhen && c.prompt.trim().length + stopWhen.length > 7500
    const limited = !!(stopWhen || c.maxRuns)
    const { templates } = usePromptTemplates(api, c.path, session, '')
    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (source && !busy && !tooLong) save({ ...c, stopWhen, onComplete: limited ? c.onComplete : 'pause',
            model: session && !c.newSession ? undefined : c.model?.trim() || undefined })
    }
    return <form onSubmit={submit} className="grid min-w-0 gap-4 px-1 pb-3 sm:px-2">
        {!locked && <>
            <label className={label}>{t('automation.type')}
                <FormSelect value={c.kind} disabled={!!editor.id} onChange={e => {
                    const kind = AutomationKindSchema.parse(e.target.value)
                    set(initial(kind, t('automation.' + kind), locale, source))
                }}>
                    {AutomationKindSchema.options.map(kind => <option key={kind} value={kind}>{t('automation.' + kind)}</option>)}
                </FormSelect>
            </label>
            <p className={hint}>{t('automation.hint.' + c.kind)}</p>
        </>}
        <label className={label}>{t('automation.name')}<input className={field} value={c.name} maxLength={80} required onChange={e => patch({ name: e.target.value })} /></label>
        {!locked && <label className={label}>{t('automation.source')}
            <FormSelect required value={source?.id ?? ''} onChange={e => {
                const item = sources.find(value => value.id === e.target.value)
                if (item) patch({ sourceSessionId: item.id, path: item.path, machineId: item.machineId })
            }}>
                <option value="" disabled>{t('automation.select')}</option>
                {sources.map(item => <option key={item.id} value={item.id}>{item.title} · {item.path} · {item.machineId}{item.online ? '' : ' · Offline'}</option>)}
            </FormSelect>
        </label>}
        {!source && <p role="alert" className={hint}>{t(locked ? 'automation.sourceChanged' : 'automation.noSource')}</p>}
        {session ? <>
            {!locked && <CheckRow value={c.newSession} set={v => patch({ newSession: v, model: v ? source?.model ?? undefined : undefined })}>{t('automation.newSession')}</CheckRow>}
            <label className={label}>{t('automation.library')}
                <FormSelect value="" onChange={e => patch({ prompt: templates.find(v => v.id === e.target.value)?.content ?? c.prompt })}>
                    <option value="" disabled>{t('promptLibrary.title')}</option>
                    {templates.map(template => <option value={template.id} key={template.id}>{template.title}</option>)}
                </FormSelect>
            </label>
            <label className={label}>{t('automation.instruction')}<textarea required rows={4} maxLength={8000} value={c.prompt} onChange={e => patch({ prompt: e.target.value })} className={field} /></label>
            <CheckRow value={c.autoSend} set={autoSend => patch({ autoSend })}>{t('automation.autoSend')}</CheckRow>
        </> : <>
            <CheckRow value={c.projectOnly} set={projectOnly => patch({ projectOnly })}>{t('automation.project')}</CheckRow>
            {c.kind === 'prompts' && <CheckRow value={c.autoSave} set={autoSave => patch({ autoSave })}>{t('automation.autoSave')}</CheckRow>}
        </>}
        {(!session || c.newSession) && <label className={label}>{t('automation.model')}
            <input className={field} required={session} value={c.model ?? ''} maxLength={128} placeholder={session ? 'Codex' : t('automation.defaultModel')}
                onChange={e => patch({ model: e.target.value })} />
        </label>}
        <div className="grid min-w-0 grid-cols-2 gap-3 border-t border-[var(--app-border)] pt-4">
            <label className={label}>{t('automation.when')}
                <FormSelect value={s.mode} onChange={e => change({ mode: e.target.value as typeof s.mode })}>
                    <option value="daily">{t('automation.daily')}</option><option value="weekly">{t('automation.weeklyMode')}</option><option value="cron">Cron</option>
                </FormSelect>
            </label>
            {s.mode === 'cron' ? <label className={label}>{t('automation.cron')}<input className={field} value={s.cron} required onChange={e => change({ cron: e.target.value })} /></label>
                : <label className={label}>{t('automation.time')}<input className={field} type="time" required value={s.time} onChange={e => change({ time: e.target.value })} /></label>}
            {s.mode === 'weekly' && <label className={label + ' col-span-full'}>{t('automation.weekday')}
                <FormSelect value={s.dayOfWeek} onChange={e => change({ dayOfWeek: Number(e.target.value) })}>
                    {Array.from({ length: 7 }, (_, i) => <option key={i} value={i}>
                        {new Date(2026, 0, 4 + i).toLocaleDateString(locale, { weekday: 'long' })}
                    </option>)}
                </FormSelect>
            </label>}
            <label className={label}>{t('automation.zone')}<input className={field} required value={s.timeZone} onChange={e => change({ timeZone: e.target.value })} /></label>
            <label className={label}>{t('automation.retries')}<FormSelect value={c.retries} onChange={e => patch({ retries: Number(e.target.value) })}>
                {[0, 1, 2, 3].map(i => <option key={i}>{i}</option>)}
            </FormSelect></label>
            <label className={label + ' col-span-full sm:col-span-1'}>{t('automation.startAt')}<input className={field} type="datetime-local"
                value={dateTimeLocal(c.startAt)} onChange={e => patch({ startAt: fromDateTimeLocal(e.target.value) })} /></label>
            <label className={label + ' col-span-full sm:col-span-1'}>{t('automation.endAt')}<input className={field} type="datetime-local"
                value={dateTimeLocal(c.endAt)} min={dateTimeLocal(c.startAt)} onChange={e => patch({ endAt: fromDateTimeLocal(e.target.value) })} /></label>
            {session && <label className={label + ' col-span-full'}>{t('automation.stopWhen')}
                <input className={field} aria-invalid={tooLong} value={c.stopWhen ?? ''} maxLength={500} placeholder={t('automation.conditionExample')}
                    onChange={e => patch({ stopWhen: e.target.value || null })} />
                {tooLong && <span role="alert" className="text-[var(--app-badge-error-text)]">{t('automation.conditionLength')}</span>}
            </label>}
            <label className={label + ' col-span-full sm:col-span-1'}>{t('automation.maxRuns')}
                <input className={field} type="number" min={1} max={100000} step={1} value={c.maxRuns ?? ''}
                    placeholder={t('automation.unlimited')} onChange={e => patch({ maxRuns: e.target.value ? Number(e.target.value) : null })} />
            </label>
            {limited && <label className={label + ' col-span-full sm:col-span-1'}>{t('automation.onComplete')}
                <FormSelect value={c.onComplete} onChange={e => patch({ onComplete: e.target.value === 'delete' ? 'delete' : 'pause' })}>
                    <option value="pause">{t('automation.pause')}</option>
                    <option value="delete">{t('automation.deleteHistory')}</option>
                </FormSelect>
            </label>}
        </div>
        <div>
            <CheckRow value={c.notify} set={notify => patch({ notify })}>{t('automation.notify')}</CheckRow>
            <CheckRow value={c.enabled} set={enabled => patch({ enabled })}>{t('automation.enabled')}</CheckRow>
        </div>
        {!session && <p className={hint}>{t('automation.consent')}</p>}
        <DeliveryRehearsal config={c} disabled={busy || !source || !c.name.trim()} />
        {error}
        <button className={primary} disabled={busy || !source || tooLong || !c.name.trim() || (session && !c.prompt.trim())}>{t('automation.save')}</button>
    </form>
}

function RecentScheduledRuns({ items, show }: {
    items: Automation[]
    show: (id: string, runId: string) => void
}) {
    const { t, locale } = useTranslation()
    const recent = items.flatMap(item => item.runs
        .filter(run => !run.manual)
        .map(run => ({ item, run })))
        .sort((a, b) => b.run.at - a.run.at).slice(0, 5)
    return <section className="min-w-0">
        <h2 className="mb-2 text-sm font-semibold">{t('automation.recentScheduled')}</h2>
        {!recent.length && <p className={hint}>{t('automation.noScheduled')}</p>}
        {recent.map(({ item, run }) => <button key={run.id} onClick={() => show(item.id, run.id)}
            className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-[var(--app-border)] py-2 text-left text-sm">
            <span className="min-w-0">
                <span className="block truncate">{item.config.name}</span>
                <span className={hint}>{date(run.at, locale, item.config.schedule.timeZone)} · {item.config.schedule.timeZone}</span>
            </span>
            <RunStatus run={run} />
        </button>)}
    </section>
}

type AutomationCenterProps = {
    view?: ToolView
    tabs?: ReactNode
    back: () => void
    openTask: (id: string) => void
    sessionId?: string
    editTaskId?: string
    open?: boolean
    growthOnly?: boolean
}

export default function AutomationCenter({ back, view, tabs, openTask, sessionId, editTaskId, open = true, growthOnly = false }: AutomationCenterProps) {
    const { api, token, baseUrl } = useAppContext()
    const { t, locale } = useTranslation()
    const client = useQueryClient()
    const { settings, update, policy } = usePredictionPreferences()
    const suggested = policy?.rules.find(r => r.domain === 'automation' && r.slot === 'schedule')?.choice
    const kinds = [...AutomationKindSchema.options].sort((a, b) => Number(b === suggested) - Number(a === suggested))
    const key = ['automations', getWorkbenchScope(baseUrl, token)]
    const [editor, edit] = useState<Editor>()
    const [selected, select] = useState<{ id: string; runId?: string }>()
    const [deleting, confirm] = useState(false)
    const scoped = sessionId !== undefined
    const list = useQuery({
        queryKey: [...key, 'list', sessionId],
        queryFn: ({ signal }) => api.getAutomations(sessionId, signal),
        refetchInterval: query => growthOnly ? false : scoped && query.state.data?.items.some(item =>
            item.runs[0]?.status === 'waiting' || item.runs[0]?.status === 'running') ? 5000 : 15000
    })
    const detail = useQuery({ queryKey: [...key, 'detail', selected?.id], enabled: !!selected,
        queryFn: ({ signal }) => api.getAutomation(selected!.id, signal),
        refetchInterval: query => active(query.state.data?.runs[0]) ? 2500 : 15000 })
    const mutation = useMutation({
        mutationFn: (fn: () => Promise<unknown>) => fn(),
        onSuccess: async result => {
            const deleted = !!result && typeof result === 'object' && 'ok' in result
            await client.invalidateQueries({ queryKey: deleted ? [...key, 'list'] : key })
            void client.invalidateQueries({ queryKey: promptTemplatesQueryKey(api) })
        }
    })
    const busy = mutation.isPending
    const matchesSession = ({ config }: Automation) => config.kind === 'session'
        && !config.newSession && config.sourceSessionId === sessionId
    const allItems = list.data?.items ?? []
    // A schedule may remove itself while its history is open.
    useEffect(() => {
        if (!selected || !list.data || list.data.items.some(item => item.id === selected.id)) return
        select(undefined)
        confirm(false)
    }, [list.data, selected])
    const items = scoped ? allItems.filter(matchesSession) : growthOnly
        ? allItems.filter(item => item.config.kind === 'prompts' || item.config.kind === 'growth') : allItems
    const now = Date.now()
    const states = items.map(({ config, completedBy }) => {
        if (completedBy || !config.enabled) return 'paused'
        return config.endAt && config.endAt <= now ? 'ended' : 'enabled'
    })
    const filter = useStatusFilter(states, state => t(state === 'enabled' ? 'statusFilter.enabled' : 'automation.' + state), { view })
    const sources = list.data?.sources ?? []
    const current = sources.find(source => source.id === sessionId)
    const job = scoped && detail.data && !matchesSession(detail.data) ? undefined : detail.data
    useEffect(() => {
        if (!editTaskId || editor || selected || !list.data) return
        const item = list.data.items.find(value => value.id === editTaskId)
        if (item) edit({ id: item.id, config: item.config })
    }, [editTaskId, editor, list.data, selected])
    const close = () => { select(undefined); edit(undefined); confirm(false); mutation.reset() }
    const show = (id: string, runId?: string) => { close(); select({ id, runId }) }
    const runs = job?.runs.filter(run => !selected?.runId || run.id === selected.runId) ?? []
    const create = (kind: Kind) => {
        close()
        const source = scoped ? current : sources.find(s => s.online) ?? sources[0]
        edit({ config: initial(kind, t('automation.' + kind), locale, source) })
    }
    const error = mutation.error instanceof ApiError ? mutation.error.code : undefined
    const errorText = (code?: string) => code && ['busy', 'missing', 'schedule', 'invalid', 'limit', 'offline', 'delivery', 'interrupted'].includes(code)
        ? t('automation.' + code) : code === 'source' ? t('automation.sourceChanged')
        : code?.startsWith('text_api_') ? t('promptAssist.' + code) : t('automation.error')
    const alert = mutation.isError ? <ErrorNotice>{errorText(error)}</ErrorNotice> : null
    const loadError = <button className={btn} onClick={() => void client.invalidateQueries({ queryKey: key })}>{t('automation.retryLoad')}</button>
    const cards = <div className="grid min-w-0 gap-3">
        {filter.controls}
        {items.map((item, index) => {
            const { id, config, runs, nextAt, completedBy } = item
            const state = states[index]
            if (filter.selected && filter.selected !== state) return null
            const Icon = icons[config.kind]
            const run = runs[0]
            const format = (at: number) => date(at, locale, config.schedule.timeZone)
            const bounds = [config.startAt && t('automation.startAt') + ' ' + format(config.startAt),
                config.endAt && t('automation.endAt') + ' ' + format(config.endAt)].filter(Boolean).join(' · ')
            return <article key={id} className={panel + ' overflow-hidden'}>
                <button className="grid w-full min-w-0 gap-2 px-4 py-3 text-left [overflow-wrap:anywhere] hover:bg-[var(--app-subtle-bg)]" onClick={() => show(id)}>
                    <span className="flex min-w-0 items-center gap-2">
                        <Icon size={18} className="shrink-0 text-[var(--app-link)]" aria-hidden />
                        <span className="min-w-0 flex-1 truncate font-semibold">{config.name}</span>
                        <StatusLabel tone={state === 'enabled' ? 'active' : 'muted'}>
                            {t(state === 'enabled' ? 'statusFilter.enabled' : 'automation.' + state)}
                        </StatusLabel>
                    </span>
                    {scoped && <span className="truncate text-sm">{config.prompt}</span>}
                    {state === 'enabled' && nextAt && <span className="flex items-center gap-2 text-sm font-medium tabular-nums">
                        <Clock3 size={15} className="shrink-0" aria-hidden />
                        <span>{t('automation.next')} {format(nextAt)} <span className={hint}>{config.schedule.timeZone}</span></span>
                    </span>}
                    {completedBy && <span className={hint}>{t(completedBy === 'stopWhen' ? 'automation.conditionMet' : 'automation.limitMet')}</span>}
                    {bounds && <span className={hint}>{bounds}</span>}
                    <ScheduleLimits {...item} />
                    {run && <span className="flex flex-wrap items-center justify-between gap-x-2">
                        <span className={hint}>{t('automation.latest')} · {format(run.at)} · {t(run.manual ? 'automation.manual' : 'automation.scheduled')}</span>
                        <RunStatus run={run} />
                    </span>}
                    {run?.status === 'failed' && run.error && <span className="text-xs text-[var(--app-badge-error-text)]">{errorText(run.error)}</span>}
                </button>
                <div className="grid grid-cols-[1fr_1fr_1fr_auto] border-t border-[var(--app-border)] max-sm:[&>button]:px-1 max-sm:[&>button]:text-[13px] max-sm:[&>button:not(:last-child)_svg]:hidden sm:flex sm:flex-wrap sm:justify-end sm:gap-1 sm:px-1">
                    <button className={btn} disabled={busy} onClick={() => mutation.mutate(() => api.automationAction(id, { action: 'toggle', enabled: !config.enabled }))}>
                        {config.enabled ? <Pause size={14} /> : <Play size={14} />}{t(config.enabled ? 'automation.pause' : 'automation.resume')}</button>
                    <button className={btn} onClick={() => show(id)}><History size={15} />{t('automation.history')}</button>
                    <button className={btn + ' text-[var(--app-link)]'} disabled={busy || active(run)} onClick={() =>
                        mutation.mutate(() => api.automationAction(id, { action: 'run' }), { onSuccess: () => show(id) })}>
                        <CirclePlay size={16} />{t('automation.run')}</button>
                    <button aria-label={t('automation.delete')} className={btn + ' text-[var(--app-hint)] hover:text-[var(--app-badge-error-text)]'} disabled={busy || active(run)} onClick={() => { select({ id }); confirm(true) }}>
                        <Trash2 size={16} aria-hidden /></button>
                </div>
            </article>
        })}
    </div>
    return <>
        {growthOnly ? <div className="grid min-w-0 gap-2 px-3 pb-3">
            {!editor && !selected && alert}
            {list.isError ? loadError : list.isPending ? <ListSkeleton label={t('loading')} /> : <>
                <div className="grid grid-cols-2 gap-1">
                    {(['prompts', 'growth'] as const).map(kind =>
                        <button key={kind} className={btn} onClick={() => create(kind)}>
                            <Plus size={15} className="shrink-0" />{t('automation.' + kind)}
                        </button>)}
                </div>
                {items.length > 0 && cards}
            </>}
        </div> : scoped ? <BottomDrawer open={open} desktopDialog desktopClassName="max-w-lg"
            title={t('session.action.schedules')} onOpenChange={value => { if (!value) back() }}>
            <div className="grid min-w-0 gap-4 px-1 pb-3 sm:px-2">
                {!editor && !selected && alert}
                {list.isError ? loadError : list.isPending ? <ListSkeleton label={t('loading')} /> : <>
                    {current ? <button className={primary} onClick={() => create('session')}>
                        <Plus size={17} />{t('automation.new')}
                    </button> : <p role="alert" className={hint}>{t('automation.sourceChanged')}</p>}
                    {items.length > 0 && <section className="grid gap-2">
                        <h2 className="text-sm font-semibold">{t('automation.activePlans')}</h2>{cards}
                    </section>}
                    <RecentScheduledRuns items={items} show={show} />
                </>}
            </div>
        </BottomDrawer> : <>
            <SessionDetailHeader title={<h1 className="text-lg">{t('automation.title')}</h1>} onBack={back}
                actions={<button className={primary} onClick={() => create('yesterday')}><Plus size={17} />{t('automation.new')}</button>} />
            {tabs}
            <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--app-subtle-bg)]">
                <div className="mx-auto grid max-w-4xl gap-6 px-4 pt-5 pb-[max(2rem,var(--app-safe-area-bottom))] sm:p-6">
                    {!editor && !selected && alert}
                    {list.isError ? loadError : list.isPending ? <ListSkeleton label={t('loading')} /> : null}
                    <section className={items.length ? 'order-2' : ''}>
                        <h2 className="mb-3 text-sm font-semibold">{t('automation.templates')}</h2>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                            {kinds.map(kind => {
                                const Icon = icons[kind]
                                return <button key={kind} className={panel + ' flex min-w-0 flex-col items-start gap-2 p-3.5 text-left transition-colors hover:border-[var(--app-link)]'} onClick={() => create(kind)}>
                                    <Icon size={20} className="text-[var(--app-link)]" />
                                    <span className="text-sm font-semibold">{t('automation.' + kind)}</span>
                                    <span className={hint}>{times[kind]} · {t(kind === 'growth' || kind === 'weekly' ? 'automation.weeklyMode' : 'automation.daily')}</span>
                                </button>
                            })}
                        </div>
                    </section>
                    {items.length > 0 && <section>
                        <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">{t('automation.mine')}</h2>
                            <span className={hint}>{t('automation.active', { count: states.filter(state => state === 'enabled').length })}</span></div>
                        {cards}
                    </section>}
                </div>
            </main>
        </>}
        {editor && <BottomDrawer open inputDialog desktopDialog desktopClassName="max-w-lg" title={t(editor.id ? 'automation.edit' : 'automation.new')} onOpenChange={v => { if (!v) close() }}>
            <EditForm locked={scoped} editor={editor} sources={sources} busy={busy} error={alert}
                save={config => mutation.mutate(() => api.saveAutomation(config, editor.id), { onSuccess: close })} />
        </BottomDrawer>}
        {selected && <BottomDrawer open desktopDialog desktopClassName="max-w-lg" title={job?.config.name ?? t('automation.history')} onOpenChange={v => { if (!v) close() }}>
            <div className="grid min-w-0 gap-3 px-4 pb-5">
                {alert}
                {detail.isError ? loadError : !job ? (detail.isPending ? t('loading') : t('automation.sourceChanged')) : <>
                    {!selected.runId && <div className="flex items-center justify-between">
                        <h2 className="font-semibold">{t('automation.history')}</h2>
                        <button className={btn} disabled={busy || active(job.runs[0])} onClick={() => { close(); edit({ id: job.id, config: job.config }) }}><Pencil size={15} />{t('automation.edit')}</button>
                    </div>}
                    {!selected.runId && (job.config.maxRuns || job.config.stopWhen) && <div className="min-w-0 [overflow-wrap:anywhere]">
                        <ScheduleLimits {...job} full />
                    </div>}
                    <StatusDistribution label={t('automation.history')} statuses={runs.map(run => run.status)}
                        name={status => t('automation.' + status)} colors={{
                            done: 'bg-teal-500', failed: 'bg-rose-500', cancelled: 'bg-slate-400', approval: 'bg-amber-500',
                            retry: 'bg-orange-400', running: 'bg-sky-500', waiting: 'bg-indigo-400', empty: 'bg-zinc-400'
                        }} />
                    {!runs.length && <p className={hint}>{t('automation.none')}</p>}
                    {runs.map(run => <section key={run.id} className={panel + ' grid min-w-0 gap-2 p-3 text-sm'}>
                        <div className="flex flex-wrap items-center justify-between gap-1">
                            <RunStatus run={run} />
                            <span className={hint}>{date(run.at, locale, job.config.schedule.timeZone)} · {t(run.manual ? 'automation.manual' : 'automation.scheduled')}</span>
                        </div>
                        <p className={hint}>{t('automation.attempt', { n: run.attempt })}
                            {run.tokens != null && ' · ' + formatCompactTokenCount(run.tokens) + ' tokens' + costSuffix(run.nanoUsd)}
                            {run.missingUsage && ' · ' + t('automation.unknown')}
                            {run.saved > 0 && ' · ' + t('automation.saved', { count: run.saved })}
                            {run.retryAt && ' · ' + date(run.retryAt, locale, job.config.schedule.timeZone)}</p>
                        {run.error && <p className="text-[var(--app-badge-error-text)]">{errorText(run.error)}</p>}
                        {run.text && (runs.length > 1 && run.status === 'done' && run.text.length > 160
                            ? <details><summary className="cursor-pointer py-2 text-[var(--app-link)]">{t('workbench.team.result')}</summary>
                                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{run.text}</p>
                            </details>
                            : <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{run.text}</p>)}
                        {run.status === 'approval' && <>
                            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{job.config.prompt}</p>
                            <div className="flex gap-2">
                                <button className={primary} disabled={busy} onClick={() => mutation.mutate(() => api.automationAction(job.id, { action: 'approve', runId: run.id }))}>{t('automation.approve')}</button>
                                <button className={btn} disabled={busy} onClick={() => mutation.mutate(() => api.automationAction(job.id, { action: 'cancel', runId: run.id }))}>{t('automation.reject')}</button>
                            </div>
                        </>}
                        {run.status === 'waiting' && <button className={btn} disabled={busy} onClick={() =>
                            mutation.mutate(() => api.automationAction(job.id, { action: 'cancel', runId: run.id }))}>{t('automation.reject')}</button>}
                        {run.taskId && <button className={btn + ' justify-self-start text-[var(--app-link)]'} onClick={() => openTask(run.taskId!)}>{t('automation.task')} · {t('automation.fromTask')}</button>}
                        {run.proposals.map(item => <div key={item.content} className="border-t border-[var(--app-border)] pt-2">
                            <strong>{item.title}</strong><p className="my-2 [overflow-wrap:anywhere]">{item.content}</p>
                            <button disabled={busy} className={btn + ' text-[var(--app-link)]'} onClick={() =>
                                mutation.mutate(async () => {
                                    const result = await api.automationAction(job.id, { action: 'collect', runId: run.id, content: item.content })
                                    const saved = result.runs.find(r => r.id === run.id)?.saved
                                    if (settings.enabled && settings.learn && saved && saved > run.saved) {
                                        const project = item.projectPath ? JSON.stringify([job.config.machineId, item.projectPath]) : ''
                                        update(s => recordTemplateIntent(s, project, item.content))
                                    }
                                    return result
                                })}>
                                <Check size={16} />{t('automation.collect')}</button>
                        </div>)}
                    </section>)}
                    {!selected.runId && deleting && <p>{t('automation.confirmDelete')}</p>}
                    {!selected.runId && <div className="flex justify-end">
                        {deleting && <button className={btn} onClick={() => confirm(false)}>{t('automation.cancel')}</button>}
                        <button className={btn + ' text-[var(--app-badge-error-text)]'} disabled={busy || active(job.runs[0])} onClick={() =>
                            deleting ? mutation.mutate(() => api.deleteAutomation(job.id), { onSuccess: close }) : confirm(true)}>
                            <Trash2 size={15} />{t('automation.delete')}</button>
                    </div>}
                </>}
            </div>
        </BottomDrawer>}
    </>
}
