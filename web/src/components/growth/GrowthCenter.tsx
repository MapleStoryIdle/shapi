import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { RefreshCw, Sprout, Trash2 } from 'lucide-react'
import { GrowthTextSchema, type GrowthAction, type GrowthDay, type GrowthItem } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { fieldClass, hintClass, SectionPanel, panelLinkClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { useGrowth } from './useGrowth'

const states = ['pending', 'active', 'ignored'] as const
const projectKey = (item: GrowthItem) => JSON.stringify([item.project.machineId, item.project.path])

function GrowthReport({ days }: { days: GrowthDay[] }) {
    const { t } = useTranslation()
    const [selected, select] = useState('')
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
    const dates = [...new Set([today, ...days.map(d => d.date)])]
    const date = dates.includes(selected) ? selected : today
    const record = days.find(d => d.date === date)
    return <SectionPanel title={t('growth.daily')} action={
        <select aria-label={t('growth.daily')} className="min-h-10 bg-transparent text-sm tabular-nums"
            value={date} onChange={e => select(e.currentTarget.value)}>
            {dates.map(d => <option key={d} value={d}>{d} · UTC+8</option>)}
        </select>
    }>
        <dl className="grid grid-cols-4 py-4 text-center">
            {(['added', 'approved', 'ignored', 'quotes'] as const).map(metric =>
                <div key={metric} className="flex flex-col-reverse gap-1">
                    <dt className="text-xs text-[var(--app-hint)]">{t('growth.' + metric)}</dt>
                    <dd className="text-xl font-semibold tabular-nums">{record?.[metric] ?? 0}</dd>
                </div>)}
        </dl>
    </SectionPanel>
}

function Experience({ item, onAction, busy }: {
    item: GrowthItem; onAction: (action: GrowthAction) => void; busy: boolean
}) {
    const { t } = useTranslation()
    const [editing, edit] = useState(false)
    const [text, change] = useState(item.text)
    const target = { id: item.id, revision: item.revision }
    const valid = GrowthTextSchema.safeParse(text).success
    const origin = item.source === 'native' ? 'Codex' : 'SHAPI'
    return <li className="grid min-w-0 gap-2 p-4">
        <header className="flex min-w-0 items-center gap-2 text-xs text-[var(--app-hint)]">
            <strong className="shrink-0 font-medium text-[var(--app-link)]">{t('growth.' + item.kind)}</strong>
            <span dir="auto" title={item.project.path} className="min-w-0 flex-1 truncate">{item.project.path}</span>
            {item.source === 'native'
                ? <Link to="/sessions/codex/$codexSessionId" params={{ codexSessionId: item.sessionId }}
                    search={{ machineId: item.project.machineId }} className={panelLinkClass}>{origin} ↗</Link>
                : <Link to="/sessions/$sessionId" params={{ sessionId: item.sessionId }} className={panelLinkClass}>{origin} ↗</Link>}
        </header>
        {editing ? <>
            <textarea aria-label={t('growth.edit')} rows={3} maxLength={200} className={fieldClass}
                value={text} onChange={e => change(e.currentTarget.value)} />
            {!valid && <p role="alert" className={hintClass}>{t('growth.invalid')}</p>}
        </> : <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">{item.text}</p>}
        <p className="text-xs text-[var(--app-hint)]">{new Date(item.lastSeen).toLocaleDateString()} · {t('growth.evidence', { n: item.seen, count: item.quotes })}</p>
        <div className="flex flex-wrap items-center gap-2">
            {item.state === 'pending' ? <>
                <Button disabled={busy || !valid} onClick={() => onAction({ action: 'approve', ...target, text })}>
                    {t('growth.approve')}
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => { change(item.text); edit(!editing) }}>
                    {t(editing ? 'growth.cancel' : 'growth.edit')}
                </Button>
                <button type="button" className={hintClass + ' min-h-10 px-1'} disabled={busy}
                    onClick={() => onAction({ action: 'ignore', ...target })}>{t('growth.ignore')}</button>
            </> : <Button variant="outline" disabled={busy} onClick={() => onAction({
                action: item.state === 'active' ? 'revoke' : 'restore', ...target
            })}>{t(item.state === 'active' ? 'growth.revoke' : 'growth.restore')}</Button>}
            <button type="button" aria-label={t('growth.delete')} className="ml-auto grid size-10 place-items-center text-[var(--app-hint)]"
                disabled={busy} onClick={() => onAction({ action: 'delete', ...target })}><Trash2 size={16} /></button>
        </div>
    </li>
}

export function GrowthCenter() {
    const { t } = useTranslation()
    const { query, action } = useGrowth(false)
    const [tab, setTab] = useState<GrowthItem['state']>('pending')
    const [filter, setFilter] = useState('')
    const [confirm, setConfirm] = useState<GrowthAction>()
    const data = query.data
    const busy = action.isPending
    if (query.isError) return <Button variant="outline" onClick={() => void query.refetch()}>{t('growth.retry')}</Button>
    if (!data) return <p role="status" className={hintClass}>{t('growth.loading')}</p>
    const projects = new Map(data.items.map(item => [projectKey(item), item.project]))
    const project = projects.has(filter) ? filter : ''
    const items = data.items.filter(item => !project || projectKey(item) === project)
    const visible = items.filter(item => item.state === tab).sort((a, b) => b.lastSeen - a.lastSeen)
    const remove = confirm?.action === 'delete'
    const label = t(remove ? 'growth.delete' : 'growth.clear')
    return <>
        <SectionPanel title={<span className="inline-flex items-center gap-2"><Sprout size={18} />{t('growth.enable')}</span>}
            action={<input type="checkbox" role="switch" checked={data.enabled} aria-label={t('growth.enable')} disabled={busy}
                className="h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-[var(--app-hint)]/40 p-0.5 before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-[var(--app-link)] checked:before:translate-x-4"
                onChange={e => action.mutate({ action: 'enable', enabled: e.currentTarget.checked })} />}>
            <p className={hintClass + ' px-4 py-3 leading-relaxed'}>{t('growth.privacy')}</p>
        </SectionPanel>
        <GrowthReport days={data.days} />
        {action.isError && <p className={hintClass} role="alert">{t('growth.failed')}</p>}
        <SectionPanel title={t('growth.items')} action={<button type="button" aria-label={t('growth.refresh')} disabled={query.isFetching}
            className="grid size-10 place-items-center" onClick={() => void query.refetch()}><RefreshCw size={16} /></button>}>
            <div className="grid min-w-0 gap-3 p-3">
                {projects.size > 1 && <select aria-label={t('growth.project')} className={fieldClass}
                    value={project} onChange={e => setFilter(e.currentTarget.value)}>
                    <option value="">{t('growth.project')}</option>
                    {[...projects].map(([key, p]) => <option key={key} value={key}>{p.path} · {p.machineId.slice(0, 8)}</option>)}
                </select>}
                <ChatDetailTabs value={tab} onChange={setTab} idPrefix="growth" label={t('growth.items')}
                    tabs={states.map(value => ({ value, label: t('growth.' + value) + ' ' + items.filter(i => i.state === value).length }))} />
            </div>
            <div id={'growth-panel-' + tab} role="tabpanel" aria-labelledby={'growth-tab-' + tab}>
                {visible.length ? <ul className="divide-y divide-[var(--app-divider)]">
                    {visible.map(item => <Experience key={item.id + ':' + item.revision} item={item} busy={busy}
                        onAction={input => input.action === 'delete' ? setConfirm(input) : action.mutate(input)} />)}
                </ul> : <p className={hintClass + ' p-5 text-center'}>{t(data.enabled ? 'growth.empty' : 'growth.paused')}</p>}
            </div>
        </SectionPanel>
        {(data.items.length || data.days.length) ? <button type="button" className="mx-auto min-h-11 text-sm text-red-500"
            onClick={() => setConfirm({ action: 'clear' })}>{t('growth.clear')}</button> : null}
        <ConfirmDialog isOpen={!!confirm} title={label} confirmLabel={label} confirmingLabel={label} destructive
            description={t(remove ? 'growth.deleteBody' : 'growth.clearBody')} onClose={() => setConfirm(undefined)}
            isPending={busy} onConfirm={async () => { if (confirm) await action.mutateAsync(confirm) }} />
    </>
}
