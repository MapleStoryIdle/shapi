import { costSuffix } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { StatusDistribution } from '@/components/ui/MetricCharts'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookMarked, CalendarDays, Check, CirclePlay, Clock3, FileText, History, ListChecks, MessageSquare, Pause, Pencil, Play, Plus, Sparkles, Trash2 } from 'lucide-react'
import { AutomationKindSchema, type Automation, type AutomationConfig, type AutomationIndex, type AutomationRun } from '@hapi/protocol/schemas'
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
const btn = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium hover:bg-[var(--app-subtle-bg)] disabled:opacity-40'
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--app-button)] px-4 text-sm font-semibold text-[var(--app-button-text)] disabled:opacity-40'
const panel = 'rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'
const field = 'block min-h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-base text-[var(--app-fg)]'
const hint = 'text-xs leading-relaxed text-[var(--app-hint)]'
const label = 'grid min-w-0 gap-1.5 text-sm font-medium'
const active = (run?: AutomationRun) => !!run && ['running', 'retry', 'waiting', 'approval'].includes(run.status)

function initial(kind: Kind, name: string, locale: AutomationConfig['locale'], source?: Source): AutomationConfig {
    return {
        name, kind, locale, enabled: true, retries: 1, notify: true, prompt: '', autoSave: false,
        newSession: false, autoSend: false, projectOnly: false,
        sourceSessionId: source?.id ?? '', machineId: source?.machineId ?? '', path: source?.path ?? '',
        schedule: { time: times[kind], mode: kind === 'weekly' || kind === 'growth' ? 'weekly' : 'daily',
            dayOfWeek: kind === 'growth' ? 0 : 5, cron: '0 9 * * 1-5', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    }
}

function date(time: number, locale: string, zone: string) {
    return new Date(time).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: zone })
}

function CheckRow({ children, value, set }: { children: ReactNode; value: boolean; set: (v: boolean) => void }) {
    return <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
        {children}<input type="checkbox" className="size-5 shrink-0 accent-[var(--app-link)]" checked={value} onChange={e => set(e.target.checked)} />
    </label>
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
    const { templates } = usePromptTemplates(api, c.path, session, '')
    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (source && !busy) save({ ...c, model: session && !c.newSession ? undefined : c.model?.trim() || undefined })
    }
    return <form onSubmit={submit} className="grid min-w-0 gap-4 px-4 pb-5">
        {!locked && <>
            <label className={label}>{t('automation.type')}
                <select className={field} value={c.kind} disabled={!!editor.id} onChange={e => {
                    const kind = AutomationKindSchema.parse(e.target.value)
                    set(initial(kind, t('automation.' + kind), locale, source))
                }}>
                    {AutomationKindSchema.options.map(kind => <option key={kind} value={kind}>{t('automation.' + kind)}</option>)}
                </select>
            </label>
            <p className={hint}>{t('automation.hint.' + c.kind)}</p>
        </>}
        <label className={label}>{t('automation.name')}<input className={field} value={c.name} maxLength={80} required onChange={e => patch({ name: e.target.value })} /></label>
        {!locked && <label className={label}>{t('automation.source')}
            <select className={field} required value={source?.id ?? ''} onChange={e => {
                const item = sources.find(value => value.id === e.target.value)
                if (item) patch({ sourceSessionId: item.id, path: item.path, machineId: item.machineId })
            }}>
                <option value="" disabled>{t('automation.select')}</option>
                {sources.map(item => <option key={item.id} value={item.id}>{item.title} · {item.path} · {item.machineId}{item.online ? '' : ' · Offline'}</option>)}
            </select>
        </label>}
        {!source && <p role="alert" className={hint}>{t(locked ? 'automation.sourceChanged' : 'automation.noSource')}</p>}
        {session ? <>
            {!locked && <CheckRow value={c.newSession} set={v => patch({ newSession: v, model: v ? source?.model ?? undefined : undefined })}>{t('automation.newSession')}</CheckRow>}
            <label className={label}>{t('automation.library')}
                <select className={field} value="" onChange={e => patch({ prompt: templates.find(v => v.id === e.target.value)?.content ?? c.prompt })}>
                    <option value="" disabled>{t('promptLibrary.title')}</option>
                    {templates.map(template => <option value={template.id} key={template.id}>{template.title}</option>)}
                </select>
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
                <select className={field} value={s.mode} onChange={e => change({ mode: e.target.value as typeof s.mode })}>
                    <option value="daily">{t('automation.daily')}</option><option value="weekly">{t('automation.weeklyMode')}</option><option value="cron">Cron</option>
                </select>
            </label>
            {s.mode === 'cron' ? <label className={label}>{t('automation.cron')}<input className={field} value={s.cron} required onChange={e => change({ cron: e.target.value })} /></label>
                : <label className={label}>{t('automation.time')}<input className={field} type="time" required value={s.time} onChange={e => change({ time: e.target.value })} /></label>}
            {s.mode === 'weekly' && <label className={label}>{t('automation.weekday')}
                <select className={field} value={s.dayOfWeek} onChange={e => change({ dayOfWeek: Number(e.target.value) })}>
                    {Array.from({ length: 7 }, (_, i) => <option key={i} value={i}>
                        {new Date(2026, 0, 4 + i).toLocaleDateString(locale, { weekday: 'long' })}
                    </option>)}
                </select>
            </label>}
            <label className={label}>{t('automation.zone')}<input className={field} required value={s.timeZone} onChange={e => change({ timeZone: e.target.value })} /></label>
            <label className={label}>{t('automation.retries')}<select className={field} value={c.retries} onChange={e => patch({ retries: Number(e.target.value) })}>
                {[0, 1, 2, 3].map(i => <option key={i}>{i}</option>)}
            </select></label>
        </div>
        <div>
            <CheckRow value={c.notify} set={notify => patch({ notify })}>{t('automation.notify')}</CheckRow>
            <CheckRow value={c.enabled} set={enabled => patch({ enabled })}>{t('automation.enabled')}</CheckRow>
        </div>
        {!session && <p className={hint}>{t('automation.consent')}</p>}
        {error}
        <button className={primary} disabled={busy || !source || !c.name.trim() || (session && !c.prompt.trim())}>{t('automation.save')}</button>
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
            <span className={run.error ? 'shrink-0 text-[var(--app-danger)]' : 'shrink-0 text-[var(--app-link)]'}>
                {t('automation.' + run.status)}
            </span>
        </button>)}
    </section>
}

type AutomationCenterProps = {
    tabs?: ReactNode
    back: () => void
    openTask: (id: string) => void
    sessionId?: string
    open?: boolean
    growthOnly?: boolean
}

export default function AutomationCenter({ back, tabs, openTask, sessionId, open = true, growthOnly = false }: AutomationCenterProps) {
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
    const items = scoped ? allItems.filter(matchesSession) : growthOnly
        ? allItems.filter(item => item.config.kind === 'prompts' || item.config.kind === 'growth') : allItems
    const sources = list.data?.sources ?? []
    const current = sources.find(source => source.id === sessionId)
    const job = scoped && detail.data && !matchesSession(detail.data) ? undefined : detail.data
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
    const alert = mutation.isError ? <p className="text-sm text-[var(--app-danger)]" role="alert">{errorText(error)}</p> : null
    const loadError = <button className={btn} onClick={() => void client.invalidateQueries({ queryKey: key })}>{t('automation.retryLoad')}</button>
    const cards = <div className="grid min-w-0 gap-3">{items.map(({ id, config, runs, nextAt }) => {
        const Icon = icons[config.kind]
        const run = runs[0]
        return <article key={id} className={panel + ' min-w-0 overflow-hidden'}>
            <button className="flex w-full items-start gap-3 px-4 pt-4 pb-3 text-left" onClick={() => show(id)}>
                <Icon size={20} className="mt-0.5 shrink-0 text-[var(--app-link)]" />
                <div className="min-w-0 flex-1">
                    <div className="truncate font-semibold">{config.name}</div>
                    {scoped && <div className="mt-1 truncate text-sm">{config.prompt}</div>}
                    <div className={hint + ' mt-1 flex flex-wrap items-center gap-1'}><Clock3 size={13} />
                        {nextAt ? t('automation.next') + ' ' + date(nextAt, locale, config.schedule.timeZone) + ' · ' + config.schedule.timeZone : t('automation.paused')}
                    </div>
                </div>
                {run && <span className={run.status === 'failed' ? 'text-xs text-[var(--app-danger)]' : 'text-xs text-[var(--app-link)]'}>{t('automation.' + run.status)}</span>}
            </button>
            <div className="flex flex-wrap justify-end gap-1 border-t border-[var(--app-border)] px-1">
                <button className={btn} disabled={busy} onClick={() => mutation.mutate(() => api.automationAction(id, { action: 'toggle', enabled: !config.enabled }))}>
                    {config.enabled ? <Pause size={14} /> : <Play size={14} />}{t(config.enabled ? 'automation.pause' : 'automation.resume')}</button>
                <button className={btn} onClick={() => show(id)}><History size={15} />{t('automation.history')}</button>
                <button className={btn + ' text-[var(--app-link)]'} disabled={busy || active(run)} onClick={() =>
                    mutation.mutate(() => api.automationAction(id, { action: 'run' }), { onSuccess: () => show(id) })}>
                    <CirclePlay size={16} />{t('automation.run')}</button>
            </div>
        </article>
    })}</div>
    return <>
        {growthOnly ? <div className="grid min-w-0 gap-2 px-3 pb-3">
            {!editor && !selected && alert}
            {list.isError ? loadError : list.isPending ? <p className={hint}>{t('loading')}</p> : <>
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
            <div className="grid min-w-0 gap-4 px-4 pb-5">
                {!editor && !selected && alert}
                {list.isError ? loadError : list.isPending ? <p>{t('loading')}</p> : <>
                    {current ? <button className={primary} onClick={() => create('session')}>
                        <Plus size={17} />{t('automation.new')}
                    </button> : <p role="alert" className={hint}>{t('automation.sourceChanged')}</p>}
                    {items.length > 0 && cards}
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
                    {list.isError ? loadError : list.isPending ? <p>{t('loading')}</p> : null}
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
                            <span className={hint}>{t('automation.active', { count: items.filter(i => i.config.enabled).length })}</span></div>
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
            <div className="grid gap-3 px-4 pb-5">
                {alert}
                {detail.isError ? loadError : !job ? (detail.isPending ? t('loading') : t('automation.sourceChanged')) : <>
                    {!selected.runId && <div className="flex items-center justify-between">
                        <h2 className="font-semibold">{t('automation.history')}</h2>
                        <button className={btn} disabled={busy || active(job.runs[0])} onClick={() => { close(); edit({ id: job.id, config: job.config }) }}><Pencil size={15} />{t('automation.edit')}</button>
                    </div>}
                    <StatusDistribution label={t('automation.history')} statuses={runs.map(run => run.status)}
                        name={status => t('automation.' + status)} colors={{
                            done: 'bg-teal-500', failed: 'bg-rose-500', cancelled: 'bg-slate-400', approval: 'bg-amber-500',
                            retry: 'bg-orange-400', running: 'bg-sky-500', waiting: 'bg-indigo-400', empty: 'bg-zinc-400'
                        }} />
                    {!runs.length && <p className={hint}>{t('automation.none')}</p>}
                    {runs.map(run => <section key={run.id} className={panel + ' grid min-w-0 gap-2 p-3 text-sm'}>
                        <div className="flex flex-wrap items-center justify-between gap-1">
                            <strong>{t('automation.' + run.status)}</strong>
                            <span className={hint}>{date(run.at, locale, job.config.schedule.timeZone)} · {t(run.manual ? 'automation.manual' : 'automation.scheduled')}</span>
                        </div>
                        <p className={hint}>{t('automation.attempt', { n: run.attempt })}
                            {run.tokens != null && ' · ' + formatCompactTokenCount(run.tokens) + ' tokens' + costSuffix(run.nanoUsd)}
                            {run.missingUsage && ' · ' + t('automation.unknown')}
                            {run.saved > 0 && ' · ' + t('automation.saved', { count: run.saved })}
                            {run.retryAt && ' · ' + date(run.retryAt, locale, job.config.schedule.timeZone)}</p>
                        {run.error && <p className="text-[var(--app-danger)]">{errorText(run.error)}</p>}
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
                        <button className={btn + ' text-[var(--app-danger)]'} disabled={busy || active(job.runs[0])} onClick={() =>
                            deleting ? mutation.mutate(() => api.deleteAutomation(job.id), { onSuccess: close }) : confirm(true)}>
                            <Trash2 size={15} />{t('automation.delete')}</button>
                    </div>}
                </>}
            </div>
        </BottomDrawer>}
    </>
}
