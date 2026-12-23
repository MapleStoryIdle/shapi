import { StatusLabel } from './ui/StatusLabel'
import { linkButton } from './ui/FormControls'
import { ExternalLink, Ban, Check, ChevronRight, Circle, CircleHelp, Boxes, Cloud, Github, Gitlab, LoaderCircle, Pause, SkipForward, X, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { parseGithubRunLink, pipelineIsFinal, type PipelineRun, type PipelineStatus, type PipelineStep } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'
import './pipeline-card.css'

const colors: Partial<Record<PipelineStatus, string>> = {
    success: 'text-emerald-700 dark:text-emerald-400',
    failed: 'text-red-700 dark:text-red-400',
    waiting: 'text-amber-700 dark:text-amber-400',
    running: 'text-[var(--app-markdown-link)]'
}
const color = (state: PipelineStatus) => colors[state] ?? 'text-[var(--app-hint)]'
const hint = 'text-xs tabular-nums text-[var(--app-hint)]'
const active = (state: PipelineStatus) => state === 'running' || state === 'waiting'

export function PipelineIcon({ provider }: { provider: PipelineRun['provider'] }) {
    const { t } = useTranslation()
    const Icon = { github: Github, gitlab: Gitlab, cnb: Boxes, yunxiao: Cloud }[provider]
    return <Icon className="size-4 shrink-0 text-[var(--app-hint)]" role="img" aria-label={t('pipelines.provider.' + provider)} />
}

export function PipelineLabel({ status }: { status: PipelineStatus }) {
    const { t } = useTranslation()
    const tone = status === 'failed' ? 'error' : status === 'waiting' ? 'warning'
        : status === 'running' || status === 'queued' ? 'active' : status === 'success' ? 'default' : 'muted'
    return <StatusLabel tone={tone}>{t('pipelines.status.' + status)}</StatusLabel>
}

// One local clock per visible run, shared by all its parallel tasks. Never poll the provider to animate time.
function useRunClock(run: PipelineRun, live: boolean) {
    const [now, setNow] = useState(Date.now)
    const ticking = live && active(run.status) && (run.startedAt != null || run.stages.some(stage =>
        (stage.startedAt != null && active(stage.status)) || stage.jobs?.some(job => job.startedAt != null && active(job.status))))
    useEffect(() => {
        if (!ticking) return
        setNow(Date.now())
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [ticking])
    return ticking ? now : null
}

function elapsed(step: PipelineRun | PipelineStep, now: number | null) {
    if (step.status === 'queued') return null
    if (now !== null && active(step.status) && step.startedAt != null) return Math.max(0, now - step.startedAt)
    return step.durationMs ?? null
}

type Translate = ReturnType<typeof useTranslation>['t']

function duration(ms: number, t: Translate) {
    const seconds = Math.floor(ms / 1000)
    if (seconds < 60) return t('pipelines.seconds', { seconds })
    return t('pipelines.minutesSeconds', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
}

function Timing({ run, now }: { run: PipelineRun; now: number | null }) {
    const { t, locale } = useTranslation()
    const ms = elapsed(run, now)
    const parts: string[] = []
    if (run.startedAt != null && run.status !== 'queued') {
        const time = new Intl.DateTimeFormat(locale, {
            ...(new Date(run.startedAt).toDateString() === new Date().toDateString() ? {} : { month: 'numeric', day: 'numeric' }),
            hour: '2-digit', minute: '2-digit'
        }).format(run.startedAt)
        parts.push(t('pipelines.startedAt', { time }))
    }
    if (ms !== null) parts.push(t('pipelines.duration', { duration: duration(ms, t) }))
    return parts.length ? <span className={'block max-w-full ' + hint}>{parts.join(' · ')}</span> : null
}

export function PipelineTiming({ run, live }: { run: PipelineRun; live: boolean }) {
    const now = useRunClock(run, live)
    return <Timing run={run} now={now} />
}

// GitHub can fail a workflow when a hosted worker never picked up a job.
// Keep the job's actual cancelled status, but surface it in failure details.
function failedStep(run: PipelineRun, step: PipelineStep) {
    return step.status === 'failed' || (run.provider === 'github' && run.status === 'failed' && step.status === 'canceled')
}

function focusStages(run: PipelineRun) {
    const matches = run.stages.filter(stage => stage.status === run.status)
    if (!matches.length && run.status === 'failed') return run.stages.filter(stage => failedStep(run, stage))
    if (run.status === 'success') return matches.slice(-1)
    if (run.status === 'unknown' || run.status === 'skipped') return []
    if (run.status === 'queued') return matches.slice(0, 1)
    if (!matches.length && active(run.status)) return run.stages.filter(stage => active(stage.status))
    return matches
}

const stageIcons: Record<PipelineStatus, LucideIcon> = {
    success: Check, failed: X, running: LoaderCircle, waiting: Pause,
    queued: Circle, canceled: Ban, skipped: SkipForward, unknown: CircleHelp
}

function StageMark({ status, label }: { status: PipelineStatus; label?: string }) {
    const Icon = stageIcons[status]
    return <span className={'pipeline-mark ' + color(status)} data-state={status}
        role={label ? 'img' : undefined} aria-label={label} aria-hidden={!label}>
        <Icon className={status === 'running' ? 'motion-safe:animate-spin' : undefined} />
    </span>
}

const maxNodes = 6

function StageGraph({ run, now, focus }: {
    run: PipelineRun; now: number | null; focus: PipelineStep | undefined
}) {
    const { t } = useTranslation()
    const graph = useRef<HTMLSpanElement>(null)
    const [capacity, setCapacity] = useState(maxNodes)
    const total = run.stages.length
    useEffect(() => {
        if (!graph.current || total <= 3 || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(([entry]) => {
            const unit = parseFloat(getComputedStyle(document.documentElement).fontSize)
            setCapacity(Math.max(3, Math.min(maxNodes, Math.floor(entry.contentRect.width / (4 * unit)))))
        })
        observer.observe(graph.current)
        return () => observer.disconnect()
    }, [total])

    // Keep the current stage in the window even if a long pipeline has no room
    // for its start or end. The card's intrinsic width never depends on this slice.
    const index = focus ? run.stages.indexOf(focus) : 0
    const start = Math.max(0, Math.min(index - Math.floor(capacity / 2), total - capacity))
    const end = Math.min(start + capacity, total)
    const passed = run.stages.filter(stage => stage.status === 'success').length
    return <span ref={graph} className="pipeline-graph" style={{ width: Math.min(total, maxNodes) * 5.25 + 'rem' }}>
        <span className="sr-only">{t('pipelines.passedCount', { passed, total })}</span>
        {start > 0 && <span className="pipeline-omitted" title={run.stages.slice(0, start).map(s => s.name).join(' · ')}>+{start}</span>}
        <span className="pipeline-track">
            {run.stages.slice(start, end).map((stage, i) => {
                const ms = elapsed(stage, now)
                const current = stage === focus
                const label = t('pipelines.status.' + stage.status)
                return <span key={start + i} className="pipeline-node" data-state={stage.status}
                    data-focus={current || undefined} title={stage.name + ' · ' + label}>
                    <StageMark status={stage.status} />
                    <span className="sr-only">{current ? t('pipelines.focus.' + stage.status) : label}</span>
                    <span className={'pipeline-node-name ' + (current || stage.status !== 'success' ? color(stage.status) : '')}>
                        {stage.name}
                    </span>
                    {ms !== null && <span className={'pipeline-node-time ' + (current ? color(stage.status) : hint)}>{duration(ms, t)}</span>}
                </span>
            })}
        </span>
        {end < total && <span className="pipeline-omitted" title={run.stages.slice(end).map(s => s.name).join(' · ')}>+{total - end}</span>}
    </span>
}

export function PipelineRowSummary({ run, live, project, branch, multiple, scan }: {
    run: PipelineRun; live: boolean; project: string; branch: string; multiple: boolean; scan: boolean
}) {
    const { t } = useTranslation()
    const now = useRunClock(run, live)
    const ms = elapsed(run, now)
    const [stage] = focusStages(run)
    const final = pipelineIsFinal(run.status)
    const failed = run.status === 'failed'
    const identity = multiple ? [project, run.name, !run.name.endsWith('#' + run.id) && '#' + run.id].filter(Boolean).join(' · ') : project
    const label = [scan && t('pipelines.scanSource'), identity].filter(Boolean).join(' · ')
    const context = (failed ? [stage?.name, branch] : [branch, !final && stage?.name]).filter(Boolean).join(' · ')
    return <span className="flex min-w-0 items-center gap-2">
        <PipelineIcon provider={run.provider} />
        <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
                <span className="min-w-0 truncate text-sm font-medium" title={label}>{label}</span>
                {final && <span title={context} className={'min-w-0 truncate text-xs ' + (failed ? color(run.status) : 'text-[var(--app-hint)]')}>{context}</span>}
            </span>
            {!final && <span className={'mt-0.5 flex items-center gap-1.5 ' + hint}>
                <span className="truncate" title={context}>{context}</span>
                {stage && <span className="shrink-0">{run.stages.indexOf(stage) + 1}/{run.stages.length}</span>}
            </span>}
        </span>
        {ms !== null && <span className={'shrink-0 ' + hint}>{duration(ms, t)}</span>}
        <PipelineLabel status={run.status} />
        <ChevronRight size={15} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
    </span>
}

export function PipelineSummary({ run, live, metadata }: {
    run: PipelineRun; live: boolean; metadata?: string
}) {
    const { t } = useTranslation()
    const now = useRunClock(run, live)
    const [stage] = focusStages(run)
    const jobs = stage?.jobs?.filter(item => item.status === stage.status) ?? []
    const job = jobs.length && (jobs.length > 1 || jobs[0].name !== stage.name)
        && (active(stage.status) || stage.status === 'failed') ? jobs[0].name : null
    return <span className="block min-w-0 space-y-2.5">
        <span className="flex min-w-0 items-center gap-2">
            <PipelineIcon provider={run.provider} />
            <span className="flex min-w-0 flex-auto flex-wrap items-baseline gap-x-1.5 [overflow-wrap:anywhere]">
                <span className="min-w-0 text-sm font-semibold" title={run.name}>{run.name}</span>
                {!run.name.endsWith('#' + run.id) && <span className={'min-w-0 ' + hint}>#{run.id}</span>}
            </span>
            <PipelineLabel status={run.status} />
            <ChevronRight className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
        </span>
        {run.stages.length > 0 && <StageGraph run={run} now={now} focus={stage} />}
        <span className="pipeline-meta">
            {job && <span className={'flex min-w-0 items-center gap-1 text-xs font-medium ' + color(stage.status)}>
                <span className="min-w-0" title={job}>{job}</span>
                {jobs.length > 1 && <span>+{jobs.length - 1}</span>}
            </span>}
            {metadata && <span className={'flex items-baseline justify-between gap-2 ' + hint}>
                <span className="min-w-0" title={metadata}>{metadata}</span>
                {pipelineIsFinal(run.status) && run.durationMs != null &&
                    <span className="shrink-0">{duration(run.durationMs, t)}</span>}
            </span>}
        </span>
    </span>
}

function githubUrl(run: PipelineRun) {
    const link = run.provider === 'github' && run.url && parseGithubRunLink(run.url)
    return link && link.runId === run.id ? 'https://github.com/' + link.project : undefined
}

// Only link to a failed job on the validated repository of this run.
function jobLog(run: PipelineRun, step: PipelineStep) {
    if (!run.url || !failedStep(run, step) || !step.failedJobId
        || !/^\d{1,24}$/.test(step.failedJobId) || !URL.canParse(run.url)) return
    const github = githubUrl(run)
    if (github) return github + '/actions/runs/' + run.id + '/job/' + step.failedJobId
    if (run.provider !== 'gitlab') return
    const url = new URL(run.url)
    const match = url.pathname.match(/^(.+)\/-\/pipelines\/(\d+)\/?$/)
    if (!match || match[2] !== run.id || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
    return url.origin + match[1] + '/-/jobs/' + step.failedJobId
}

function StepRow({ step, now, nested, headingOnly, log }: {
    log?: string
    step: PipelineStep; now: number | null; nested?: boolean; headingOnly?: boolean
}) {
    const { t } = useTranslation()
    const time = headingOnly ? null : elapsed(step, now)
    const passed = step.status === 'success'
    const linkLabel = t(step.status === 'canceled' ? 'pipelines.openRun' : 'pipelines.jobLog')
    return <div className={`flex items-center gap-2 ${nested ? 'pl-4 py-1 text-xs text-[var(--app-hint)]' : 'min-h-8 text-sm font-medium'}`}>
        {nested && passed && <Check role="img" aria-label={t('pipelines.status.success')}
            className={'size-3.5 shrink-0 ' + color('success')} strokeWidth={2.5} />}
        <span className={'min-w-0 flex-1 [overflow-wrap:anywhere]' + (step.status === 'failed' ? ' font-semibold text-[var(--app-badge-error-text)]' : '')}>{step.name}</span>
        {log && <a className={linkButton + ' px-1 text-xs'} href={log} target="_blank" rel="noopener noreferrer"
            aria-label={linkLabel + ' · ' + step.name}>{linkLabel}<ExternalLink size={13} aria-hidden /></a>}
        {time !== null && <span className={'shrink-0 ' + hint}>{duration(time, t)}</span>}
        {!headingOnly && !passed && (nested ? <PipelineLabel status={step.status} /> : <span className={'shrink-0 text-xs ' + color(step.status)}>{t('pipelines.status.' + step.status)}</span>)}
    </div>
}

export function PipelineDetails({ run, live, showStatus, paused }: {
    run: PipelineRun; live: boolean; showStatus?: boolean; paused?: boolean
}) {
    const { t } = useTranslation()
    const now = useRunClock(run, live && !paused)
    const [failedRun, setFailedRun] = useState<string>()
    const failed = run.stages.filter(stage => failedStep(run, stage) || stage.jobs?.some(j => failedStep(run, j)))
    const runKey = JSON.stringify([run.provider, run.connectionId, run.id])
    const releases = run.status === 'success' && githubUrl(run)
    const onlyFailed = !!failed.length && failedRun === runKey
    return <>
        <div className="flex flex-wrap items-center gap-3 empty:hidden">
            {showStatus && <PipelineLabel status={run.status} />}
            {releases && <a className={linkButton} href={releases + '/releases'} target="_blank" rel="noopener noreferrer">
                {t('pipelines.githubReleases')}<ExternalLink size={13} aria-hidden />
            </a>}
            <Timing run={run} now={now} />
        </div>
        {paused && !pipelineIsFinal(run.status) && <p className={hint}>{t('pipelines.accessPaused')}</p>}
        {!!failed.length && <button type="button" aria-pressed={onlyFailed} onClick={() => setFailedRun(onlyFailed ? undefined : runKey)}
            className={linkButton + ' text-[var(--app-badge-error-text)] aria-pressed:bg-[var(--app-badge-error-bg)]'}>
            {t('pipelines.onlyFailed')} · {failed.length}
        </button>}
        {run.stages.length > 0 && <ol>
            {(onlyFailed ? failed : run.stages).map((stage, i) => {
                const jobs = stage.jobs ?? []
                const first = jobs[0]
                const duplicate = jobs.length === 1 && first.name === stage.name && first.status === stage.status
                    && first.durationMs === stage.durationMs && first.startedAt === stage.startedAt
                const visible = onlyFailed ? jobs.filter(job => failedStep(run, job)) : jobs
                const showJobs = visible.length > 0 && !duplicate
                return <li key={i} className="pipeline-detail-step py-1.5" data-state={stage.status}>
                    <StageMark status={stage.status} label={showJobs || stage.status === 'success' ? t('pipelines.status.' + stage.status) : undefined} />
                    <StepRow step={stage} now={now} headingOnly={showJobs} log={jobLog(run, duplicate ? first : stage)} />
                    {showJobs && visible.map((job, j) => <StepRow key={j} step={job} now={now} nested log={jobLog(run, job)} />)}
                </li>
            })}
        </ol>}
    </>
}
