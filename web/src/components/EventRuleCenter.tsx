import { StatusDistribution } from '@/components/ui/MetricCharts'
import { useEvolution } from '@/lib/evolution'
import { useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Bell, GitPullRequest, Workflow, CheckCircle2, ChevronRight, CircleAlert, CircleHelp, History, Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { RuleEventSchema, type EventRule, type EventRuleConfig } from '@hapi/protocol/schemas'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { useEventRules, useRuleHistory, useRuleOptions } from '@/hooks/queries/useEventRules'
import { usePreviewRule, useRuleError, useRuleMutation } from '@/hooks/mutations/useRuleMutation'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'
import { BottomDrawer } from '@/components/ui/BottomDrawer'

const panel = 'min-w-0 rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'
const button = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2 text-sm font-medium hover:bg-[var(--app-subtle-bg)] disabled:opacity-40'
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--app-button)] px-4 text-sm font-semibold text-[var(--app-button-text)] disabled:opacity-40'
const label = 'grid min-w-0 gap-1.5 text-sm font-medium'
const field = 'min-h-11 w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-base text-[var(--app-fg)]'
const hint = 'text-xs leading-relaxed text-[var(--app-hint)]'
const icons = { 'task.failed': CircleAlert, 'task.completed': CheckCircle2, 'task.uncertain': CircleHelp, 'pipeline.failed': Workflow }
const events = ['task.failed', 'task.uncertain', 'task.completed', 'pipeline.failed'] as const
const templates = ['review', 'pipeline.failed', 'task.failed', 'task.uncertain', 'task.completed'] as const
function initialAction(event: EventRuleConfig['event'], review = false): EventRuleConfig['action'] {
    if (event === 'pipeline.failed') return { kind: 'diagnose', consent: true }
    return review ? { kind: 'review', consent: true } : { kind: 'notify' }
}
type Editor = { id?: string; config: EventRuleConfig }

function RuleEditor({ editor, save, busy, error, sessionId }: {
    sessionId?: string
    editor: Editor; save: (config: EventRuleConfig) => void; busy: boolean; error: string | null
}) {
    const { t, locale } = useTranslation()
    const options = useRuleOptions(sessionId)
    const preview = usePreviewRule()
    const [draft, set] = useState(editor.config)
    const [sample, select] = useState('')
    const [consent, authorize] = useState(false)
    const quickCreate = !!sessionId && !editor.id
    const ai = draft.action.kind !== 'notify'
    const pipeline = draft.event === 'pipeline.failed'
    const sources = options.data?.sources ?? []
    const sourceId = sessionId ?? (draft.scope.sourceSessionId || sources[0]?.id || '')
    const hasSource = sources.some(s => s.id === sourceId)
    const valid = hasSource && !!draft.name.trim()
    const canSave = valid && !busy && (!ai || consent)
    const config: EventRuleConfig = { ...draft, scope: {
        kind: sessionId ? 'session' : draft.scope.kind, sourceSessionId: sourceId
    } }
    const previewError = useRuleError(preview.error)
    function patch(change: Partial<EventRuleConfig>) {
        preview.reset()
        if (change.scope || change.action || change.event) authorize(false)
        set({ ...draft, ...change })
    }
    const settings = <>
        <label className={label}>{t('rules.name')}
            <input required maxLength={80} className={field} value={draft.name} onChange={e => patch({ name: e.target.value })} />
        </label>
        {!pipeline && <label className={label}>{t('rules.node')}
            <input className={field} maxLength={64} placeholder={t('rules.any')} list="rule-nodes"
                value={config.conditions.nodeKey ?? ''} onChange={e => patch({ conditions: { ...config.conditions, nodeKey: e.target.value || undefined } })} />
            <datalist id="rule-nodes">{[...new Set(options.data?.samples.map(s => s.nodeKey))].map(key => <option key={key} value={key} />)}</datalist>
        </label>}
        {config.event === 'task.completed' && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={config.conditions.hasResult} onChange={e => patch({ conditions: { ...config.conditions, hasResult: e.target.checked } })} />
            {t('rules.result')}
        </label>}
        {config.action.kind !== 'notify' && <label className={label}>{t('automation.model')}
            <input className={field} value={config.action.model ?? ''} placeholder={t('rules.model')} maxLength={128}
                pattern="[A-Za-z0-9][A-Za-z0-9._:\/\-]{0,127}" onChange={e => {
                    if (config.action.kind !== 'notify') patch({ action: { ...config.action, model: e.target.value || undefined } })
                }} />
        </label>}
        <div className="flex min-w-0 gap-2">
            <select className={field} value={sample} aria-label={t('rules.sample')} onChange={e => { preview.reset(); select(e.target.value) }}>
                <option value="">{t('rules.example')}</option>
                {!pipeline && options.data?.samples.map(s => <option key={s.id} value={s.id}>{s.nodeKey} · {t('rules.' + s.event)} · {new Date(s.at).toLocaleString(locale)}</option>)}
            </select>
            <button type="button" className={button + ' shrink-0 text-[var(--app-link)]'} disabled={!valid || preview.isPending}
                onClick={() => preview.mutate([config, sample || undefined, editor.id])}>{t('rules.preview')}</button>
        </div>
        {preview.data && <div role="status" className="break-words text-sm">
            {preview.data.reason === 'match' ? t('rules.match', { action: t('rules.' + config.action.kind) }) : t('rules.miss.' + preview.data.reason)}
            {!!preview.data.overlaps.length && <p className={hint}>{t('rules.overlaps', { names: preview.data.overlaps.join(', ') })}</p>}
        </div>}
    </>
    return <form className={'grid min-w-0 gap-4 pb-5' + (sessionId ? '' : ' px-4')} onSubmit={e => {
        e.preventDefault()
        if (!canSave) return
        const submitter = (e.nativeEvent as SubmitEvent).submitter
        save(quickCreate && submitter?.getAttribute('value') === 'enable' ? { ...config, enabled: true } : config)
    }}>
        {!sessionId && <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-1.5 text-sm font-medium">{t('rules.scope')}</legend>
            <div className="flex gap-1 rounded-xl bg-[var(--app-subtle-bg)] p-1">
                {(['project', 'session'] as const).map(kind => <button key={kind} type="button"
                    className={button + ' flex-1 aria-pressed:bg-[var(--app-bg)] aria-pressed:shadow-sm'}
                    aria-pressed={config.scope.kind === kind} onClick={() => patch({ scope: { ...config.scope, kind } })}>
                    {t('rules.' + kind)}
                </button>)}
            </div>
            <select aria-label={t('automation.source')} className={field} value={sourceId}
                onChange={e => patch({ scope: { ...config.scope, sourceSessionId: e.target.value } })}>
                {!hasSource && <option value={sourceId} disabled>{t('automation.select')}</option>}
                {sources.map(s => <option key={s.id} value={s.id}>{s.title} · {s.path} · {s.machineId}</option>)}
            </select>
        </fieldset>}
        {options.isError ? <button type="button" className={button} onClick={() => void options.refetch()}>{t('automation.retryLoad')}</button>
            : !options.isPending && !hasSource && <p className={hint}>{t(editor.id || sessionId ? 'automation.sourceChanged' : 'automation.noSource')}</p>}
        <label className={label}>{t('rules.when')}
            <select className={field} value={config.event} onChange={e => {
                const event = RuleEventSchema.parse(e.target.value)
                select('')
                patch({ event, action: initialAction(event), name: draft.name === t('rules.' + draft.event) || draft.name === t('rules.review')
                    ? t('rules.' + event) : draft.name, conditions: { hasResult: false } })
            }}>
                {events.map(event => <option key={event} value={event}>{t('rules.' + event)}</option>)}
            </select>
        </label>
        {config.event === 'task.completed' ? <label className={label}>{t('rules.action')}
            <select className={field} value={config.action.kind} onChange={e => {
                const review = e.target.value === 'review'
                patch({ action: initialAction(config.event, review), name: [t('rules.review'), t('rules.task.completed')].includes(config.name)
                    ? t(review ? 'rules.review' : 'rules.task.completed') : config.name })
            }}>
                <option value="notify">{t('rules.notify')}</option>
                <option value="review">{t('rules.review')}</option>
            </select>
        </label> : <div className="flex items-center gap-2 text-sm font-medium"><Bell size={16} />{t('rules.' + config.action.kind)}</div>}
        {config.action.kind === 'notify' ? <p className={hint}>{t('rules.window')}</p> :
            <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={consent} onChange={e => authorize(e.target.checked)} />
                {t(pipeline ? 'rules.diagnoseConsent' : 'rules.reviewConsent')}
            </label>}
        {quickCreate ? <details className="min-w-0">
            <summary className="cursor-pointer py-2 text-sm text-[var(--app-link)]">{t('rules.more')}</summary>
            <div className="grid min-w-0 gap-3 pt-2">{settings}</div>
        </details> : settings}
        {!quickCreate && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={config.enabled} onChange={e => patch({ enabled: e.target.checked })} />{t('rules.enable')}
        </label>}
        {(error || previewError) && <p role="alert" className="text-sm text-[var(--app-danger)]">{error || previewError}</p>}
        {quickCreate ? <div className="flex gap-3">
            <button type="submit" className={button} disabled={!canSave}>{t('rules.saveOnly')}</button>
            <button type="submit" value="enable" className={primary + ' flex-1'} disabled={!canSave}>
                {t('rules.enable')}
            </button>
        </div> : <button className={primary} disabled={!canSave}>{t(config.enabled ? 'rules.enable' : 'rules.save')}</button>}
    </form>
}

function RuleHistory({ id }: { id: string }) {
    const { t, locale } = useTranslation()
    const [before, setBefore] = useState<number>()
    const history = useRuleHistory(id, before)
    const navigate = useNavigate()
    const rows = history.data ?? []
    return <div className="grid gap-2 px-4 pb-5">
        {history.isError ? <button className={button} onClick={() => void history.refetch()}>{t('automation.retryLoad')}</button>
            : !rows.length && <p className={hint}>{t(history.isPending ? 'loading' : 'automation.none')}</p>}
        <StatusDistribution label={t('automation.history')} statuses={rows.map(run => run.status)}
            name={status => t('rules.' + status)} colors={{
                queued: 'bg-indigo-400', sending: 'bg-sky-500', attempted: 'bg-blue-500', unconfigured: 'bg-zinc-400',
                failed: 'bg-rose-500', uncertain: 'bg-amber-500', skipped: 'bg-slate-400', done: 'bg-teal-500', empty: 'bg-stone-400'
            }} />
        {rows.map(run => <article key={run.id} className={panel + ' grid gap-2 p-3 text-sm'}>
            <button className="flex items-center justify-between gap-2 text-left"
                onClick={() => run.pushId && run.sessionId
                    ? void navigate({ to: '/sessions/$sessionId', params: { sessionId: run.sessionId } })
                    : void navigate({ to: '/tasks', search: { task: run.taskId } })}>
                <span>{t('rules.' + run.event)} · v{run.version}{run.hits > 1 && ' × ' + run.hits}
                    <span className={'block ' + hint}>{new Date(run.at).toLocaleString(locale)}</span></span>
                <span className="flex items-center gap-1">{t('rules.' + run.status)}<ChevronRight size={15} /></span>
            </button>
            {run.output && (run.status === 'done' && run.output.length > 160
                ? <details><summary className="cursor-pointer py-2 text-[var(--app-link)]">{t('workbench.team.result')}</summary>
                    <p className="whitespace-pre-wrap break-words">{run.output}</p>
                </details>
                : <p className="whitespace-pre-wrap break-words border-t border-[var(--app-border)] pt-2">{run.output}</p>)}
        </article>)}
        <div className="flex justify-between">
            <button className={button} onClick={() => before ? setBefore(undefined) : void history.refetch()}>{t(before ? 'rules.newest' : 'rules.refresh')}</button>
            {rows.length === 50 && <button className={button} onClick={() => setBefore(rows.at(-1)?.id)}>{t('rules.older')}</button>}
        </div>
    </div>
}

type Props = { back: () => void } & (
    | { sessionId: string; title: string; tabs?: never }
    | { sessionId?: never; title?: never; tabs: ReactNode }
)

export default function EventRuleCenter({ sessionId, title, back, tabs }: Props) {
    const best = useEvolution().rules.find(r => r.domain === 'automation' && r.slot === 'event')?.choice
    const ranked = [...templates].sort((a, b) => Number(b === best) - Number(a === best))
    const { api } = useAppContext()
    const { t, locale } = useTranslation()
    const { key, list } = useEventRules()
    const mutation = useRuleMutation(key)
    const error = useRuleError(mutation.error)
    const [editor, edit] = useState<Editor>()
    const [history, show] = useState<EventRule>()
    const [deleting, remove] = useState<string>()
    const close = () => { mutation.reset(); edit(undefined); show(undefined); remove(undefined) }
    function create(template: typeof templates[number]) {
        close()
        const event = template === 'review' ? 'task.completed' : template
        edit({ config: { event, locale, name: t('rules.' + template), enabled: false,
            scope: sessionId ? { kind: 'session', sourceSessionId: sessionId } : { kind: 'project', sourceSessionId: '' },
            conditions: { hasResult: false }, action: initialAction(event, template === 'review') } })
    }
    const busy = mutation.isPending
    const all = list.data?.rules ?? []
    const rules = sessionId ? all.filter(({ config }) =>
        config.scope.kind === 'session' && config.scope.sourceSessionId === sessionId) : all
    const latest = new Map(list.data?.latest.map(run => [run.ruleId, run]))
    const content = <div className={sessionId ? 'grid min-w-0 gap-4 pb-3' : 'mx-auto grid max-w-3xl gap-4 px-4 py-5'}>
        {!editor && error && <p role="alert" className="text-sm text-[var(--app-danger)]">{error}</p>}
        {list.isError ? <button className={button} onClick={() => void list.refetch()}>{t('automation.retryLoad')}</button>
            : list.isPending ? <p>{t('loading')}</p> : null}
        {!!rules.length && <section className="grid min-w-0 gap-3">
            <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">{t('automation.mine')}</h2>
                <button className={button} aria-label={t('rules.refresh')} onClick={() => void list.refetch()}><RefreshCw size={16} /></button>
            </div>
            {rules.map(rule => {
                const { id, config } = rule
                const run = latest.get(id)
                const event = t('rules.' + config.event)
                const action = t('rules.' + config.action.kind)
                const compact = !!sessionId && (config.name === event || config.name === action)
                const summary = [event, config.conditions.nodeKey, config.conditions.hasResult && t('rules.result')]
                    .filter(Boolean).join(' · ') + ' → ' + action
                return <article className={panel + ' grid gap-2 p-4'} key={id}>
                    <div className="flex items-start justify-between gap-2">
                        <h3 className="break-all font-semibold">{compact ? summary : config.name}</h3>
                        <span className={hint + ' shrink-0'}>{!config.enabled ? t('automation.paused') : run && t('rules.' + run.status) + (run.hits > 1 ? ' × ' + run.hits : '')}</span>
                    </div>
                    {!compact && <p className="break-all text-sm">{summary}</p>}
                    {!sessionId && <p className={hint + ' break-all'}>{config.scope.kind === 'session' ? rule.title : rule.path} · {rule.machineId}</p>}
                    <div className="flex flex-wrap items-center gap-1">
                        <button className={button} disabled={busy} onClick={() => mutation.mutate(() => api.toggleRule(id, !config.enabled))}>
                            {config.enabled ? <Pause size={15} /> : <Play size={15} />}{t(config.enabled ? 'automation.pause' : 'automation.resume')}
                        </button>
                        <button className={button} onClick={() => show(rule)}><History size={15} />{t('automation.history')}</button>
                        <button className={button} aria-label={t('rules.edit')} onClick={() => { close(); edit({ id, config }) }}><Pencil size={15} /></button>
                        <button className={button + ' ml-auto'} aria-label={t('rules.delete')} onClick={() => remove(id)}><Trash2 size={15} /></button>
                    </div>
                    {deleting === id && <div className="flex flex-wrap items-center gap-2 text-sm">{t('rules.confirm')}
                        <button className={button} onClick={() => remove(undefined)}>{t('automation.cancel')}</button>
                        <button className={button + ' text-[var(--app-danger)]'} disabled={busy}
                            onClick={() => mutation.mutate(() => api.deleteRule(id), { onSuccess: close })}>{t('rules.delete')}</button>
                    </div>}
                </article>
            })}
        </section>}
        <section className="grid gap-3">
            <h2 className="text-sm font-semibold">{t('automation.templates')}</h2>
            <div className={sessionId ? 'grid divide-y divide-[var(--app-divider)]' : 'grid gap-2 sm:grid-cols-3'}>
                {ranked.map(event => {
                    const Icon = event === 'review' ? GitPullRequest : icons[event]
                    return <button key={event} disabled={busy} className={sessionId
                        ? 'flex min-h-12 items-center gap-3 text-left text-sm font-medium hover:text-[var(--app-link)]'
                        : panel + ' flex items-center gap-3 p-4 text-left text-sm font-medium hover:border-[var(--app-link)]'}
                        onClick={() => create(event)}><Icon size={18} className="text-[var(--app-link)]" />
                        {t('rules.' + event)}<Plus size={16} className="ml-auto" />
                    </button>
                })}
            </div>
        </section>
    </div>
    return <>
        {sessionId && !editor && !history && <BottomDrawer open desktopDialog density="compact" desktopClassName="max-w-lg"
            title={t('session.action.rules')} subtitle={<span className="block truncate">{title}</span>}
            onOpenChange={open => { if (!open) back() }}>{content}</BottomDrawer>}
        {!sessionId && <>
            <SessionDetailHeader title={<h1 className="text-lg">{t('automation.title')}</h1>} onBack={back}
                actions={<button className={primary} onClick={() => create('task.failed')}><Plus size={17} />{t('rules.new')}</button>} />
            {tabs}
            <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--app-subtle-bg)]">
                {content}
            </main>
        </>}
        {editor && <BottomDrawer open inputDialog desktopDialog desktopClassName="max-w-lg" title={t(editor.id ? 'rules.edit' : 'rules.new')}
            subtitle={sessionId && <span className="block truncate">{title}</span>}
            onOpenChange={open => { if (!open && !busy) close() }}>
            <RuleEditor editor={editor} busy={busy} error={error} sessionId={sessionId}
                save={config => mutation.mutate(() => api.saveRule(config, editor.id), { onSuccess: close })} />
        </BottomDrawer>}
        {history && <BottomDrawer open desktopDialog desktopClassName="max-w-lg" title={history.config.name}
            onOpenChange={open => { if (!open) close() }}><RuleHistory id={history.id} /></BottomDrawer>}
    </>
}
