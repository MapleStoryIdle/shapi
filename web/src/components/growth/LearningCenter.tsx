import { lazy, Suspense, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { LearningPolicyChange } from '@hapi/protocol/schemas'
import { PluginSwitch } from '@/components/PluginSwitch'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { hintClass, panelClass, panelLinkClass } from '@/components/ui/SectionPanel'
import { useAppContext } from '@/lib/app-context'
import { usePredictionPreferences } from '@/lib/prompt-prediction'
import { useTranslation } from '@/lib/use-translation'
import { growthOwnerKey, useGrowth } from './useGrowth'
import { amount, groups, learningCards, type Card, type Label } from './learningCards'

const LearningDetail = lazy(() => import('./LearningDetail'))
const Costs = lazy(() => import('./Costs'))
const GrowthCenter = lazy(() => import('./GrowthCenter').then(m => ({ default: m.GrowthCenter })))
const LearningBudget = lazy(() => import('./LearningBudget').then(m => ({ default: m.LearningBudget })))
const sections = ['board', 'results', 'review', 'costs'] as const
const filters = ['all', 'local', 'ai', 'off'] as const
const tones = ['bg-teal-500/10 text-teal-600', 'bg-sky-500/10 text-sky-600', 'bg-violet-500/10 text-violet-500', 'bg-amber-500/10 text-amber-600']

function Tile({ card, busy, change, l, detail }: {
    card: Card; busy: boolean; change: (enabled: boolean) => void; l: Label; detail: boolean
}) {
    const { id, icon: Icon, title, metrics, series, kind, reason, enabled } = card
    const max = Math.max(1, ...(series ?? []))
    const type = kind === 'ai' ? 'AI' : kind === 'local' ? l('本地', 'Local') : l('混合', 'Hybrid')
    return <article className={panelClass + ' relative grid content-start gap-4 p-4 transition-colors ' +
        (!detail ? 'hover:border-[var(--app-link)] ' : '') + (!enabled ? 'opacity-70' : '')}>
        <div className="flex min-w-0 items-center gap-3">
            <span className={'grid size-10 shrink-0 place-items-center rounded-xl ' + tones[card.group]}><Icon size={21} aria-hidden /></span>
            <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-semibold leading-5">{detail ? title :
                    <Link to="/growth/learning/$ability" params={{ ability: id }}
                        className="after:absolute after:inset-0 after:rounded-[var(--app-radius-panel)]">{title}</Link>}</h3>
                <div className="mt-1 text-xs text-[var(--app-hint)]">{[type, reason ?? card.status].filter(Boolean).join(' · ')}</div>
            </div>
            <PluginSwitch checked={enabled} label={title} disabled={busy || !!reason} onChange={change} />
        </div>
        <div className="flex items-end gap-2">
            <dl className="grid min-w-0 flex-1 grid-cols-[2fr_3fr] gap-2">
                {metrics.map(([label, value]) => <div key={label}>
                    <dt className="text-xs text-[var(--app-hint)]">{label}</dt>
                    <dd className="mt-1 break-words text-base font-semibold tabular-nums">{value}</dd>
                </div>)}
            </dl>
            {series?.some(Boolean) ? <div className="flex h-8 shrink-0 items-end gap-1 text-[var(--app-link)]"
                aria-label={l('近七天', 'Last 7 days') + ': ' + series.join(', ')} role="img">
                {series.map((v, i) => <span key={i} className="w-1.5 rounded-full bg-current"
                    style={{ height: Math.max(2, v / max * 32), opacity: v ? 0.8 : 0.15 }} />)}
            </div> : !detail && <ChevronRight size={17} className="text-[var(--app-hint)]" aria-hidden />}
        </div>
        {detail && <p className={hintClass}>{card.source}</p>}
    </article>
}

export function LearningCenter({ settings, ability }: { settings: boolean; ability?: string }) {
    const app = useAppContext()
    const client = useQueryClient()
    const { t, locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const [tab, setTab] = useState<typeof sections[number]>('board')
    const [filter, setFilter] = useState<typeof filters[number]>('all')
    const prefs = usePredictionPreferences()
    const { action } = useGrowth(false, false)
    const key = ['learning-board', growthOwnerKey(app)]
    const query = useQuery({
        queryKey: key, queryFn: ({ signal }) => app.api.getLearningBoard(signal),
        retry: false, gcTime: 0, refetchOnWindowFocus: false
    })
    const board = query.data
    const mutation = useMutation({
        mutationFn: async (change: LearningPolicyChange | { card: Card; enabled: boolean }) => {
            if ('policy' in change) return app.api.saveLearningPolicy(change)
            if (!board) throw Error('Board unavailable')
            const { card: { id }, enabled } = change
            if (id === 'scene' && board.scenes) {
                await app.api.changeScenario({ action: 'settings', enabled, cross: false, epoch: board.scenes.epoch })
                await client.invalidateQueries({ queryKey: ['growth-scenes', key[1]] })
            } else if (id === 'habit') prefs.update({ learn: enabled })
            else if (id === 'learning' || id === 'toolStats' || id === 'nightReview' || id === 'auto' || id === 'search') {
                const result = await action.mutateAsync({ action: 'enable', feature: id, enabled })
                if (!result.ok) throw Error('Not saved')
            } else if (id !== 'scene') {
                const scope = id === 'prompts' || id === 'growth' ? 'workspace' : 'personal'
                const entry = board[scope]
                if (!entry) throw Error('Workspace unavailable')
                const { policy, revision } = entry
                const device = id === 'draft' || id === 'prefetch'
                if (!device || (enabled && policy.disabled.includes(id))) {
                    const disabled = policy.disabled.filter(v => v !== id)
                    if (!enabled) disabled.push(id)
                    await app.api.saveLearningPolicy({ scope, policy: { ...policy, disabled }, revision })
                }
                if (device) prefs.update(id === 'draft' ? { enabled } : { prefetch: enabled })
            }
            return { ok: true }
        },
        onSettled: (_, error, change) => {
            if (!error && 'card' in change && ['learning', 'search', 'auto', 'toolStats', 'nightReview', 'habit', 'draft', 'prefetch'].includes(change.card.id)) return
            return client.invalidateQueries({ queryKey: key })
        }
    })
    const loading = <p role="status" className={hintClass}>{t('growth.loading')}</p>
    if (!board) return query.isError ? <button onClick={() => void query.refetch()}>{t('growth.retry')}</button> : loading
    const cards = learningCards(board, prefs.settings, l)
    const selected = cards.find(c => c.id === ability)
    const busy = mutation.isPending || query.isFetching
    const tile = (card: Card) => <Tile card={card} key={card.id} detail={!!ability} busy={busy} l={l} change={enabled => {
        if (enabled && card.id === 'draft' && !window.confirm(t('prediction.consent'))) return
        if (enabled && (card.id === 'auto' || card.id === 'prefetch') && !window.confirm(card.source)) return
        if (card.id === 'scene' && !enabled && !window.confirm(l('关闭会清除场景评估样本并暂停规则，保留规则记录。继续吗？',
            'Clear evaluation samples and pause rules? Rule records are retained.'))) return
        mutation.mutate({ card, enabled })
    }} />
    const pending = board.memory.pending + (board.scenes?.pending ?? 0) + (board.jobs?.pending ?? 0)
    const labels = { board: l('学习能力', 'Learning'), results: l('学习成果', 'Results'), review: l('待审核', 'Review') + (pending ? ' ' + pending : ''), costs: t('growth.costs') }
    const choices = { all: l('全部', 'All'), local: l('本地学习', 'Local'), ai: l('AI 学习', 'AI'), off: l('已关闭', 'Off') }
    const visible = cards.filter(c => filter === 'all' || (filter === 'off' ? !c.enabled : filter === 'ai' ? c.kind !== 'local' : c.kind !== 'ai'))
    const today = board.costs.rows.filter(r => r.start === board.costs.starts.at(-1) && r.feature !== 'brief' && r.feature !== 'habit')
    const totals = [
        [l('已开启', 'Enabled'), cards.filter(c => c.enabled).length + ' / ' + cards.length],
        [l('今日 AI 调用', 'AI calls today'), today.reduce((n, row) => n + row.calls, 0)]
    ]
    const cost = amount(today)
    if (cost) totals.push([l('今日预估', 'Today’s cost'), cost])
    return <Suspense fallback={loading}>
        {(mutation.isError || query.isError) && <p className={hintClass} role="alert">{t('growth.failed')}</p>}
        {settings ? <>
            {(['personal', 'workspace'] as const).map(scope => {
                const entry = board[scope]
                return entry && <LearningBudget key={scope + entry.revision} entry={entry} scope={scope}
                    busy={busy} save={change => mutation.mutate(change)} l={l} />
            })}
            <GrowthCenter settings embedded />
        </> : ability ? selected ? <>
            {tile(selected)}
            <LearningDetail card={selected} board={board} l={l} />
        </> : <Link to="/growth" className={panelLinkClass}>{l('返回学习能力', 'Back to learning')}</Link> : <>
            <div className="min-w-0 max-[460px]:[&_.chat-segment]:px-0! max-[460px]:[&_.chat-segment]:text-xs!">
                <ChatDetailTabs idPrefix="learning" value={tab} label={t('growth.title')} onChange={setTab}
                    tabs={sections.map(value => ({ value, label: labels[value] }))} />
            </div>
            <div role="tabpanel" id={'learning-panel-' + tab} aria-labelledby={'learning-tab-' + tab}
                className={'grid min-w-0 gap-4 ' + (tab === 'board' ? '' : 'mx-auto w-full max-w-3xl')}>
                <Suspense fallback={loading}>
                {tab === 'board' ? <>
                    <dl className={panelClass + ' grid grid-flow-col auto-cols-fr divide-x divide-[var(--app-divider)] py-4 text-center'}>
                        {totals.map(([label, value]) => <div key={label} className="px-1">
                            <dt className="text-xs text-[var(--app-hint)]">{label}</dt>
                            <dd className="mt-1 break-words text-lg font-semibold tabular-nums sm:text-2xl">{value}</dd>
                        </div>)}
                    </dl>
                    {(board.personal.limited || board.workspace?.limited) && <Link to="/growth/settings" className={panelLinkClass}>
                        {l('部分 AI 调用已因预算暂停，查看设置', 'Some AI calls paused by budget. View settings')}</Link>}
                    <div className="flex flex-wrap items-center gap-1">
                        {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}
                            className={'min-h-10 rounded-full px-2.5 text-[13px] font-medium sm:px-4 ' + (filter === f
                                ? 'bg-[var(--app-fg)] text-[var(--app-bg)]' : 'text-[var(--app-hint)]')}>{choices[f]}</button>)}
                        <button className="ml-auto grid size-10 place-items-center text-[var(--app-hint)]" disabled={busy}
                            aria-label={l('刷新概览', 'Refresh overview')} onClick={() => void query.refetch()}><RefreshCw size={17} /></button>
                    </div>
                    {!visible.length && <p className={hintClass}>{l('没有符合条件的能力', 'No matching abilities')}</p>}
                    {groups(l).map((title, i) => {
                        const items = visible.filter(c => c.group === i)
                        return items.length ? <section className="grid min-w-0 gap-2 lg:@container/learning" key={title}>
                            <h2 className="text-sm font-semibold">{title}</h2>
                            <div className="grid min-w-0 gap-3 sm:grid-cols-2 @min-[900px]/learning:grid-cols-3">{items.map(tile)}</div>
                        </section> : null
                    })}
                </> : tab === 'costs' ? <Costs learningOnly /> : <>
                    <div className="flex flex-wrap gap-4 text-sm">
                        {cards.filter(c => tab === 'review'
                            ? (c.id === 'scene' && board.scenes?.pending) || (c.id === 'prompts' && board.jobs?.pending)
                            : ['scene', 'prompts', 'growth', 'habit', 'toolStats'].includes(c.id)).map(c =>
                            <Link key={c.id} className={panelLinkClass} to="/growth/learning/$ability" params={{ ability: c.id }}>
                                {c.title}{tab === 'review' && ' · ' + (c.id === 'scene' ? board.scenes?.pending : board.jobs?.pending)} ›
                            </Link>)}
                    </div>
                    <GrowthCenter key={tab} embedded initialPage="memories" initialTab={tab === 'review' ? 'pending' : 'active'} />
                </>}
                </Suspense>
            </div>
        </>}
    </Suspense>
}
