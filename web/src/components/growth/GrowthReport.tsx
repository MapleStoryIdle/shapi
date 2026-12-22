import { costSuffix } from '@/lib/format-cost'
import { formatCompactTokenCount } from '@/lib/format-token-count'
import { lazy, Suspense, useState } from 'react'
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react'
import { CountBars } from '@/components/ui/MetricCharts'
import { FeedbackChart, metrics, RecallChart } from './GrowthCharts'
import { memoryReasons, writeLabels } from './memoryReasons'
import { MemoryMissReasonSchema, type GrowthView, type GrowthSaveResult, type MemoryFigures, type MemoryWriteMetric } from '@hapi/protocol/schemas'
import { SectionPanel, hintClass, panelClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { SearchAudit } from './SearchAudit'

const TestRecall = lazy(() => import('./MemoryCatalog').then(module => ({ default: module.TestRecall })))
const dayMs = 86_400_000
const actionClass = 'inline-flex min-h-11 items-center justify-center gap-1 text-sm font-medium text-[var(--app-link)]'
// These three reasons have their own outcome buckets rather than miss.
const formalMisses = MemoryMissReasonSchema.options.filter(reason => reason !== 'skipped' && reason !== 'duplicate' && reason !== 'budget')
const hitFraction = (hits: number, total: number) => total ? `${hits}/${total}` : '—'
const leadLabel = (zh: boolean, count: number) => zh ? `仅返回线索 ${count}` : `Review only ${count}`

function WriteBreakdown({ writes }: Pick<MemoryFigures, 'writes'>) {
    const { t, locale } = useTranslation()
    if (!writes) return null
    const zh = locale === 'zh-CN'
    const labels = writeLabels(locale)
    const { created = 0, existing = 0, replayed = 0, unconfirmed = 0, ...rest } = writes
    const reasons = (Object.entries(rest) as [MemoryWriteMetric, number][]).sort((a, b) => b[1] - a[1])
    let pending = 0, rejected = 0
    for (const [key, n] of reasons) {
        if (key.startsWith('memory_')) rejected += n
        else pending += n
    }
    const confirmed = existing + replayed
    return <details className="border-t border-[var(--app-divider)] text-sm">
        <summary className="min-h-11 cursor-pointer py-3">{t('growth.writesTitle')}</summary>
        <p className="pb-2">
            {zh ? `记忆写入 · 新增 ${created} · 已有 ${confirmed} · 待审 ${pending} · 失败 ${rejected}`
                : `Writes · New ${created} · Existing ${confirmed} · Pending ${pending} · Failed ${rejected}`}
        </p>
        <div className={'space-y-1 pb-3 ' + hintClass}>
            {!!existing && <p>{labels.existing} {existing}</p>}
            {!!replayed && <p>{labels.replayed} {replayed}</p>}
            {reasons.map(([key, n]) => <p key={key}>{labels[key]} {n}</p>)}
            {!!unconfirmed && <p>{labels.unconfirmed} {unconfirmed}</p>}
            {!confirmed && !reasons.length && !unconfirmed && <p>{labels.created} {created}</p>}
        </div>
    </details>
}

function Breakdown({ figures }: { figures: MemoryFigures }) {
    const { t, locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const labels = memoryReasons(locale)
    const reasons = MemoryMissReasonSchema.options.map(reason => [reason, figures.reasons?.[reason] ?? 0] as const)
        .filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
    const { outcomes, auto, mcp, delivered, replies, overlap, gaps, fallback } = figures
    const { resolved = 0, partial = 0, unresolved = 0, unknown = 0 } = figures.feedback ?? {}
    const { candidates = 0, used = 0, irrelevant = 0, skipped = 0, corrected = 0 } = figures.decisions ?? {}
    const combined = reasons.some(([key, n]) => n > (figures.channels?.mcp?.[key] ?? 0) + (figures.channels?.auto?.[key] ?? 0))
    const { hits, total } = metrics(figures)
    const ungroupedLeads = (outcomes.lead ?? 0) - (figures.channels?.mcp?.lead ?? 0) - (figures.channels?.auto?.lead ?? 0)
    const top = Object.entries(gaps).sort((a, b) => b[1] - a[1]).slice(0, 3)
    const failures = (['context', 'timeout', 'interrupted', 'failure'] as const).filter(key => outcomes[key])
    return <details className="border-t border-[var(--app-divider)] text-sm">
        <summary className="min-h-11 cursor-pointer py-3">{t('growth.searchDetails')}</summary>
        <p className="pb-2">
            {total ? t('growth.quality.details', { hits, total, delivered })
                : (zh ? `正式命中 — · ${delivered} 条消息带有记忆` : `Formal hits — · ${delivered} messages with references`)}
            {ungroupedLeads > 0 && ' · ' + leadLabel(zh, ungroupedLeads)}
        </p>
        {!!failures.length && <p className="pb-2 text-sm text-amber-700 dark:text-amber-400">
            {failures.map(key => t('growth.issue.' + key) + ' ' + outcomes[key]).join(' · ')}
        </p>}
        {(['mcp', 'auto'] as const).map(mode => {
            const counts = figures.channels?.[mode]
            if (!counts) return null
            const channel = mode === 'mcp' ? (zh ? '主动搜索' : 'Explicit search') : (zh ? '自动注入检索' : 'Automatic lookup')
            const { hit = 0, lead = 0, error = 0, empty = 0 } = counts
            const reasons = MemoryMissReasonSchema.options.map(reason => [reason, counts[reason] ?? 0] as const)
                .filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
            const total = hit + empty + formalMisses.reduce((sum, reason) => sum + (counts[reason] ?? 0), 0)
            return <p key={mode} className="pb-2">
                {channel} · {zh ? '正式命中 ' : 'Formal hits '}{hitFraction(hit, total)}
                {!!lead && ' · ' + leadLabel(zh, lead)}
                {!!error && (zh ? ` · 异常 ${error}` : ` · Errors ${error}`)}
                {!!empty && (zh ? ` · 未说明 ${empty}` : ` · Unspecified ${empty}`)}
                {reasons.map(([reason, n]) => ' · ' + labels[reason] + ' ' + n)}
            </p>
        })}
        {combined && <p className="pb-2 text-sm">
            {locale === 'zh-CN' ? '空结果原因' : 'Empty results'} · {reasons.map(([key, n]) => labels[key] + ' ' + n).join(' · ')}
        </p>}
        {!!top.length && <p className="pb-2 text-sm">{t('growth.quality.gaps')} · {top.map(([key, n]) =>
            t('growth.gap.' + key) + ' ' + n).join(' · ')}</p>}
        <div className={'space-y-2 pb-3 ' + hintClass}>
            <p>{t('growth.quality.explainer', { auto, mcp, fallback })}
                {zh ? ' 线索不计入命中率。' : ' Review-only searches do not affect hit rate.'}</p>
            <p>{t('growth.quality.breakdown', {
                skipped: outcomes.skipped ?? 0, duplicate: outcomes.duplicate ?? 0, budget: outcomes.budget ?? 0
            })}</p>
            {!!candidates && <p>{zh ? '正式候选' : 'Formal candidates'} {candidates}</p>}
            {used + irrelevant + skipped + corrected > 0 && <p>{zh
                ? `候选反馈（含线索）· 采用 ${used} · 不相关 ${irrelevant} · 跳过 ${skipped} · 修订 ${corrected}`
                : `Candidate feedback (includes leads) · Used ${used} · Irrelevant ${irrelevant} · Skipped ${skipped} · Edited ${corrected}`}</p>}
            {figures.feedback && <p>{zh
                ? `Agent 反馈（每次检索，含线索）· 已解决 ${resolved} · 部分解决 ${partial} · 未解决 ${unresolved} · 未说明 ${unknown}`
                : `Agent reports per search (includes leads) · Resolved ${resolved} · Partial ${partial} · Unresolved ${unresolved} · Unspecified ${unknown}`}</p>}
            {!!replies && <p>{t('growth.quality.echo', { overlap, replies })}</p>}
        </div>
    </details>
}

type Props = {
    data: GrowthView
    undo: (id: string, revision: number) => Promise<GrowthSaveResult>
    refreshing: boolean
    refresh: () => void
    open: () => void
}

function AutomaticNotes({ notes, undo }: { notes: NonNullable<GrowthView['automatic']>; undo: Props['undo'] }) {
    const { t } = useTranslation()
    const [busy, setBusy] = useState('')
    const [expanded, expand] = useState(false)
    const [status, setStatus] = useState<'failed' | 'undone'>()
    if (!notes.length && !status) return null
    const remove = async (id: string, revision: number) => {
        if (busy) return
        setBusy(id)
        try {
            const result = await undo(id, revision)
            setStatus(result.ok ? 'undone' : 'failed')
        } catch {
            setStatus('failed')
        } finally { setBusy('') }
    }
    return <div className="border-t border-[var(--app-divider)] py-2">
        {status && <p role="status" className={hintClass}>{t('growth.auto.' + status)}</p>}
        {!!notes.length && <details>
            <summary className="cursor-pointer py-1 text-sm font-medium">{t('growth.auto.title', { n: notes.length })}</summary>
            <ul className="divide-y divide-[var(--app-divider)]">
                {(expanded ? notes : notes.slice(0, 3)).map(note => <li key={note.id} className="flex items-center gap-2 py-1.5">
                    <div className="min-w-0 flex-1">
                        <p className="text-sm [overflow-wrap:anywhere]">{note.text}</p>
                        <p className="truncate text-xs text-[var(--app-hint)]" title={note.project.path}>
                            {note.project.path.split(/[\\/]/).filter(Boolean).at(-1) || note.project.path}
                            {note.approvedAt && ' · ' + new Date(note.approvedAt + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ')}
                        </p>
                    </div>
                    <button type="button" className={actionClass + ' min-w-11 shrink-0 disabled:opacity-50'} disabled={!!busy}
                        onClick={() => void remove(note.id, note.revision)}>{t('growth.auto.undo')}</button>
                </li>)}
            </ul>
            {!expanded && notes.length > 3 && <button type="button" className={actionClass} onClick={() => expand(true)}>
                {t('growth.auto.more', { n: notes.length - 3 })}
            </button>}
        </details>}
    </div>
}

export default function GrowthReport({ data, refreshing, refresh, open, undo }: Props) {
    const { t, locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const [date, select] = useState('')
    const [testing, test] = useState(false)
    const retrieving = data.searchEnabled || data.retrieval?.auto
    const quality = retrieving ? data.quality : undefined
    const week = quality?.daily ?? []
    const today = week.at(-1)?.date ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
    const dates = [...new Set([today, ...week.map(d => d.date), ...data.days.map(d => d.date)])].sort().reverse()
    const focus = week.find(d => d.date === date)
    const selected = dates.includes(date) ? date : today
    const activity = data.days.find(d => d.date === selected)
    const nightly = data.refinementUsage?.find(d => d.date === selected)
    const audit = quality?.audit
    const reports = data.dailyReviews?.filter(row => !focus || row.date === focus.date)
    const figures = focus ?? quality
    const summary = figures && metrics(figures)
    const hasSearch = figures && summary && (figures.auto || figures.mcp || figures.delivered || summary.total || summary.errors || figures.outcomes.lead)
    const night = data.night
    const nightDate = night ? new Date(night.day * dayMs).toISOString().slice(0, 10) : ''
    const dayReviewed = night ? new Date((night.day - 1) * dayMs).toISOString().slice(0, 10) : ''
    const usage = quality?.daily.find(d => d.date === dayReviewed)
    const verify = data.mcpEligible && data.searchEnabled
    const automatic = (data.automatic ?? []).filter(note => !focus ||
        (note.approvedAt && new Date(note.approvedAt + 8 * 3600_000).toISOString().slice(0, 10) === focus.date))
    const showNight = !focus || nightDate === focus.date
    const writes = figures?.writes ?? (!retrieving ? data.quality?.writes : undefined)
    const hasAudit = audit && audit.tested + audit.stale + audit.expiring + audit.conflicts > 0
    const alerts = reports?.filter(row => row.alert).length ?? 0
    return <>
        <SectionPanel title={focus ? t('growth.quality.day', { date: focus.date.slice(5) }) : t('growth.quality')}
            action={<div className="flex items-center gap-2">
                {focus && <button type="button" className={actionClass} onClick={() => select('')}>{t('growth.quality.week')}</button>}
                <button type="button" className="grid size-11 place-items-center text-[var(--app-hint)]"
                    aria-label={t('growth.quality.refresh')} disabled={refreshing} onClick={refresh}>
                    <RefreshCw size={16} className={refreshing ? 'animate-spin motion-reduce:animate-none' : ''} />
                </button>
            </div>}>
            <div className="px-3 tabular-nums sm:px-4">
                {summary ? <>
                    <RecallChart summary={summary} week={week} focus={focus?.date} select={select} />
                    {!hasSearch && <p className={hintClass + ' pb-3 text-center'}>{t('growth.quality.empty')}</p>}
                </> : <div className="flex flex-wrap items-center justify-center gap-3 py-6">
                    <ChartNoAxesCombined aria-hidden size={20} className="text-[var(--app-hint)]" />
                    <p className={hintClass}>{t(retrieving ? 'growth.quality.empty' : 'growth.quality.paused')}</p>
                    {!retrieving && <button className={actionClass} onClick={() => open()}>{t('growth.quality.settings')}</button>}
                </div>}
            </div>
        </SectionPanel>
        <div className={night && showNight ? 'grid min-w-0 gap-4 sm:grid-cols-2' : 'grid min-w-0'}>
            <SectionPanel title={t('growth.daily')} action={
                <select aria-label={t('growth.daily')} className="min-h-10 max-w-full truncate bg-transparent text-xs tabular-nums text-[var(--app-hint)]"
                    title="UTC+8" value={selected} onChange={e => select(e.currentTarget.value)}>
                    {dates.map(d => <option key={d} value={d}>{d}</option>)}
                </select>
            }>
                <CountBars rows={[
                    [t('growth.added'), activity?.added ?? 0, 'bg-sky-500'],
                    [t('growth.approved'), activity?.approved ?? 0, 'bg-teal-500'],
                    [t('growth.ignored'), activity?.ignored ?? 0, 'bg-slate-400'],
                    [t('growth.quotes'), activity?.quotes ?? 0, 'bg-indigo-400']
                ]} />
                {nightly && <p className={hintClass + ' px-4 pb-3'}>{t('growth.processed', { n: nightly.samples, edits: nightly.updated })} · {
                    !nightly.model ? t('prediction.rulesOnly') : nightly.usage ? t('growth.modelTokens', { n: formatCompactTokenCount(nightly.usage.total) }) + costSuffix(nightly.nanoUsd)
                        : t('prediction.unknownTokens')
                }</p>}
            </SectionPanel>
            {night && showNight && <SectionPanel title={t('growth.dailyReview')}
                action={<time dateTime={nightDate} className="py-3 text-xs tabular-nums text-[var(--app-hint)]">{nightDate}</time>}>
                <CountBars rows={[
                    [t('growth.reviewed'), night.reviewed, 'bg-sky-500'],
                    [t('growth.accepted'), night.accepted, 'bg-teal-500'],
                    [t('growth.filtered'), night.discarded, 'bg-slate-400'],
                    [t('growth.retired'), night.retired, 'bg-amber-500']
                ]} />
            </SectionPanel>}
        </div>
        {night && showNight && (usage || night.tested > 0 || night.evolution) &&
            <section className={panelClass + ' px-4 text-sm'}>
                {night.evolution && <FeedbackChart stats={night.evolution.stats} date={dayReviewed} />}
                <details className="border-t border-[var(--app-divider)] first:border-0">
                    <summary className="cursor-pointer py-3 font-medium">{t('growth.learningDetails')}</summary>
                    <div className="grid gap-2 pb-3">
                        {usage && <p className={hintClass}>{t('growth.nightSignals', { date: usage.date, mcp: usage.mcp, auto: usage.auto,
                            used: usage.decisions?.used ?? 0, unrelated: usage.decisions?.irrelevant ?? 0, skipped: usage.decisions?.skipped ?? 0 })}
                            {zh ? '（反馈含线索）' : ' (feedback includes leads)'}</p>}
                        {night.tested > 0 && <p className={hintClass}>{t('growth.nightProbe', {
                            total: night.tested, auto: night.autoHits, search: night.searchHits })}</p>}
                        {(night.candidateAdded || night.candidatePromoted || night.candidateRetired) &&
                            <p className={hintClass}>{t('growth.nightCandidates', {
                                added: night.candidateAdded ?? 0, promoted: night.candidatePromoted ?? 0,
                                retired: night.candidateRetired ?? 0 })}</p>}
                        {night.evolution && <div className="mt-2 space-y-1.5">
                            {night.evolution.stats.map(row => <div key={row.domain} className="flex flex-wrap justify-between gap-x-3">
                                <span>{t('growth.area.' + row.domain)}</span>
                                <span className={hintClass}>
                                    {!row.positive && !row.negative ? t('growth.noSamples')
                                        : t(row.domain === 'habit' ? 'growth.habitCount' : 'growth.signals', {
                                            good: row.positive, bad: row.negative })}
                                    {row.tested ? ' · ' + t('growth.checked', { passed: row.passed, n: row.tested })
                                        : !row.active && row.positive + row.negative > 0 && !row.rolledBack ? ' · ' + t('growth.insufficient') : ''}
                                    {(row.active > 0 || row.rolledBack > 0 || row.retired > 0) &&
                                        ' · ' + t('growth.changes', { active: row.active, added: row.promoted, reverted: row.rolledBack, removed: row.retired })}
                                </span>
                            </div>)}
                            {night.evolution.evidence && <p className={hintClass}>{t('growth.receipts', {
                                verified: night.evolution.evidence.verified, reported: night.evolution.evidence.reported })}</p>}
                            {!!night.evolution.improvements?.length && <details>
                                <summary className="cursor-pointer py-2 font-medium">{t('growth.experiments', {
                                    count: night.evolution.improvements.length,
                                    passed: night.evolution.improvements.filter(row => row.state === 'applied').length })}</summary>
                                {night.evolution.improvements.map((row, i) => <div key={i} className="py-1">
                                    <p>{t('growth.area.' + row.domain)} · {t('growth.reason.' + row.category)}
                                        {' · '}{t('growth.failureDays', { days: row.days, count: row.failures })}</p>
                                    <p className={hintClass}>{t('growth.proposal.' + row.proposal)} · {t('growth.proposal.' + row.state)}
                                        {row.sample > 0 && ' · ' + t('growth.proposal.score', {
                                            n: row.sample, before: row.baseline, after: row.trial })}</p>
                                </div>)}
                            </details>}
                            <p className={hintClass}>{t('growth.replayHint')}</p>
                        </div>}
                    </div>
                </details>
            </section>}
        {!!reports?.length && <details className={panelClass + ' px-4 text-sm'}>
            <summary className="cursor-pointer py-4 font-semibold">
                {t('growth.projectsReview')} · {reports.length}
                {!!alerts && <span className="ml-3 text-xs font-medium text-amber-700 dark:text-amber-400">{t('growth.reviewAlert')} {alerts}</span>}
            </summary>
            <div className="divide-y divide-[var(--app-divider)] border-t border-[var(--app-divider)]">
                {reports?.map(row => {
                    const c = row.counts
                    const autoHits = hitFraction(c.autoHit ?? 0, (c.autoHit ?? 0) + (c.autoMiss ?? 0))
                    const mcpHits = hitFraction(c.mcpHit ?? 0, (c.mcpHit ?? 0) + (c.mcpMiss ?? 0))
                    const label = row.project.startsWith('unresolved:') ? t('growth.review.unresolved') + ' · ' + row.project.slice(11)
                        : row.project === 'global' ? t('growth.review.global') : row.project
                    return <details className="py-2" key={row.date + ':' + row.project}>
                        <summary className="cursor-pointer py-1">
                            <time className={hintClass}>{row.date.slice(5)}</time>{' '}
                            <span className="break-all font-medium">{label}</span>
                            {row.alert && <span className="ml-2 text-amber-600">{t('growth.reviewAlert')}</span>}
                        </summary>
                        <div className="grid gap-1 py-2">
                            <p>{t('growth.review.' + row.advice)}</p>
                            <p className={hintClass}>{t('growth.reviewCapture', { added: c.added ?? 0, approved: c.approved ?? 0,
                                ignored: c.ignored ?? 0, duplicate: c.duplicate ?? 0, rejected: c.rejected ?? 0, corrected: c.corrected ?? 0 })}</p>
                            {!!c.directives && <p className={hintClass}>{t('growth.reviewDirectives', {
                                total: c.directives, unconfirmed: c.unconfirmed ?? 0 })}</p>}
                            <p className={hintClass}>
                                {zh ? `正式命中：自动 ${autoHits} · 主动 ${mcpHits}` : `Formal hits: automatic ${autoHits} · explicit ${mcpHits}`}
                                {!!c.error && (zh ? ` · 异常 ${c.error}` : ` · Errors ${c.error}`)}
                                {!!c.mcpLead && ' · ' + leadLabel(zh, c.mcpLead)}</p>
                            <p className={hintClass}>{t('growth.reviewFilter', { scope: c.scope ?? 0, weak: c.weak ?? 0, mismatch: c.mismatch ?? 0 })}</p>
                            <p className={hintClass}>{t('growth.reviewFeedback', { used: c.used ?? 0, irrelevant: c.irrelevant ?? 0, skipped: c.skipped ?? 0 })}
                                {zh ? '（含线索）' : ' (includes leads)'}</p>
                            {row.tested > 0 && <p className={hintClass}>{t('growth.reviewProbe', { before: row.before, after: row.after,
                                total: row.tested, improved: row.improved, stale: row.stale, expiring: row.expiring })}</p>}
                            {row.tuning && <p className={hintClass}>
                                {t('growth.tune.' + row.tuning.active)} · {t('growth.tune.' + row.tuning.status)}
                                {row.tuning.status !== 'insufficient' && (row.tuning.candidate !== 'default' || row.tuning.from !== 'default')
                                    && ' · ' + t('growth.tune.results', { positive: row.tuning.positive, negative: row.tuning.negative,
                                        before: row.tuning.baseline.hits, after: row.tuning.trial.hits,
                                        errors: row.tuning.baseline.wrong, next: row.tuning.trial.wrong })}
                            </p>}
                            {row.benchmark && <p className={hintClass}>{t('growth.reviewBenchmark', {
                                positive: row.benchmark.positive, negative: row.benchmark.negative,
                                auto: row.benchmark.before.auto, autoAfter: row.benchmark.after.auto,
                                search: row.benchmark.before.search, searchAfter: row.benchmark.after.search,
                                falseAuto: row.benchmark.after.falseAuto, falseSearch: row.benchmark.after.falseSearch
                            })}{row.benchmark.learned && t('growth.reviewLearned')}</p>}
                            {row.model && <p>{t('growth.reviewModel')} · {t('growth.review.' + (row.assessment ?? row.model))}</p>}
                        </div>
                    </details>
                })}
            </div>
        </details>}
        <section className={panelClass + ' px-4 text-sm empty:hidden [&>:first-child]:border-t-0'}>
            {!!hasSearch && figures && <Breakdown figures={figures} />}
            <WriteBreakdown writes={writes} />
            {!focus && hasAudit && <details className="border-t border-[var(--app-divider)] pb-2 text-sm">
                <summary className="cursor-pointer py-3">{t('growth.auditTitle')}</summary>
                {audit.tested > 0 && <p>{t('growth.quality.probe', {
                    date: new Date(audit.day * dayMs).toISOString().slice(5, 10), n: audit.passed, total: audit.tested
                })}{audit.previous != null && t('growth.quality.previous', { n: audit.previous })}</p>}
                {(audit.stale + audit.expiring + audit.conflicts > 0) && <p className={hintClass}>
                    {t('growth.quality.audit', { stale: audit.stale, expiring: audit.expiring, conflicts: audit.conflicts })}
                </p>}
            </details>}
            <AutomaticNotes key={focus?.date ?? 'week'} notes={automatic} undo={undo} />
            {verify && <SearchAudit />}
            {verify && <div className="flex items-center justify-between gap-2 border-t border-[var(--app-divider)]">
                <button type="button" className={actionClass} aria-expanded={testing} onClick={() => test(!testing)}>
                    {t(testing ? 'button.cancel' : 'growth.quality.test')}
                </button>
            </div>}
            {verify && testing && <div className="pb-3"><Suspense fallback={<p>{t('growth.loading')}</p>}><TestRecall /></Suspense></div>}
        </section>
    </>
}
