import { ArrowUpRight, ChevronDown, Workflow } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pipelineIsFinal, type PipelinePush, type PipelineRun, type PipelineStatus } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { ChatBlock } from '@/chat/types'
import { PipelineDetails, PipelineLabel, PipelineSummary, PipelineRowSummary } from '@/components/PipelineRunView'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { usePipelinePageVisible, usePipelinePolling, useSessionPipelines } from '@/hooks/queries/useSessionPipelines'
import { useTranslation } from '@/lib/use-translation'
import { previewableWebUrl, useChatPreview } from '@/components/ChatPreviewContext'
import { pipelineGroups, pipelineRows, pipelineTurnStarts, selectPipelineEvents } from '@/lib/pipeline-groups'

const empty: PipelinePush[] = []

const RESULT_GRACE_MS = 10 * 60_000

// Each sent message hides results that were already final when it was sent.
// Retain only the latest elapsed cutoff and sends still inside the grace period,
// even when paging backwards evicts the newest messages.
function useElapsedSendTime(sessionId: string, turns: number[]) {
    const seen = useRef({ sessionId, cutoff: -Infinity, pending: new Set<number>() })
    const [tick, setTick] = useState(0)
    const sends = useMemo(() => {
        const previous = seen.current.sessionId === sessionId ? seen.current : null
        const now = Date.now()
        let cutoff = previous?.cutoff ?? -Infinity
        const pending = new Set<number>()
        let next = Infinity
        const record = (at: number) => {
            const expires = at + RESULT_GRACE_MS
            if (expires <= now) cutoff = Math.max(cutoff, at)
            else {
                pending.add(at)
                next = Math.min(next, expires)
            }
        }
        previous?.pending.forEach(record)
        for (const at of turns) {
            if (at > cutoff && !pending.has(at)) record(at)
        }
        return { sessionId, cutoff, pending, next }
    }, [sessionId, turns, tick])
    useEffect(() => { seen.current = sends }, [sends])
    const next = sends.next
    useEffect(() => {
        if (!Number.isFinite(next)) return
        const wake = () => setTick(value => value + 1)
        const timer = setTimeout(wake, Math.max(0, next - Date.now()))
        const resume = () => {
            if (document.visibilityState === 'visible' && Date.now() >= next) wake()
        }
        document.addEventListener('visibilitychange', resume)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', resume)
        }
    }, [next, tick])
    return sends.cutoff
}

export function useSessionPipelineEvents(
    api: ApiClient, sessionId: string, blocks: readonly ChatBlock[], from: number, through: number
) {
    const turns = useMemo(() => pipelineTurnStarts(blocks), [blocks])
    const elapsedSendAt = useElapsedSendTime(sessionId, turns)
    const select = useCallback((pushes: PipelinePush[]) =>
        selectPipelineEvents(pushes, from, through, elapsedSendAt, turns), [from, through, elapsedSendAt, turns])
    return useSessionPipelines(api, sessionId, select).data
}

type SessionProps = { api: ApiClient; sessionId: string }

export function SessionPipelineMessage({ api, sessionId, pushIds }: SessionProps & { pushIds: string[] }) {
    const { data = empty } = useSessionPipelines(api, sessionId)
    const byId = new Map(data.map(push => [push.id, push]))
    const pushes = pushIds.flatMap(id => byId.get(id) ?? [])
    return pushes.length ? <PipelineGroup api={api} sessionId={sessionId} pushes={pushes} /> : null
}

export function InspectorPipeline({ api, sessionId, blocks }: SessionProps & { blocks: readonly ChatBlock[] }) {
    const { data = empty } = useSessionPipelines(api, sessionId)
    const turns = useMemo(() => pipelineTurnStarts(blocks), [blocks])
    const groups = pipelineGroups(data, turns)
    return groups.filter((group, index) => index === groups.length - 1 ||
        pipelineRows(group).some(({ run }) => !pipelineIsFinal(run.status))).map(group =>
        <PipelineGroup key={group[0].id} api={api} sessionId={sessionId} pushes={group} inspector />)
}

function RunPoller({ api, sessionId, push, visible }: SessionProps & { push: PipelinePush; visible: boolean }) {
    usePipelinePolling(api, sessionId, push, visible)
    return null
}

const statusOrder: PipelineStatus[] = ['failed', 'running', 'waiting', 'queued', 'unknown', 'canceled', 'skipped', 'success']

function PipelineGroup({ api, sessionId, pushes, inspector }: SessionProps & { pushes: PipelinePush[]; inspector?: boolean }) {
    const { t, locale } = useTranslation()
    const element = useRef<HTMLDivElement>(null)
    const [intersecting, setIntersecting] = useState(typeof IntersectionObserver === 'undefined')
    const [selected, select] = useState<string>()
    const [expanded, expand] = useState(false)
    const foreground = usePipelinePageVisible()
    const rows = pipelineRows(pushes)
    const detail = rows.find(row => row.key === selected)
    const visible = foreground && (intersecting || !!detail)
    useEffect(() => {
        if (!element.current || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(([entry]) => setIntersecting(entry?.isIntersecting === true))
        observer.observe(element.current)
        return () => observer.disconnect()
    }, [])
    if (!rows.length) return null

    const active = rows.filter(({ run }) => !pipelineIsFinal(run.status))
    // Never fold failures or unfinished work. Keep push order stable as statuses change.
    const completed = rows.filter(({ run }) => pipelineIsFinal(run.status) && run.status !== 'failed')
    const allPassed = rows.length > 1 && rows.every(row => row.run.status === 'success')
    const hidden = new Set(allPassed ? completed : completed.slice(5))
    const grouped = inspector || rows.length > 1
    const counts = statusOrder.flatMap(status => {
        const count = rows.filter(({ run }) => run.status === status).length
        return count ? [count + (locale === 'zh-CN' ? ' 个' : ' ') + t('pipelines.status.' + status)] : []
    })
    const headerClass = 'flex min-h-11 w-full items-center gap-2 bg-[var(--app-subtle-bg)] px-3 py-2'
    const heading = <>
        <Workflow size={16} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
        <span className="shrink-0 text-sm font-semibold">{t('pipelines.title')}</span>
        <span className="ml-auto text-right text-xs tabular-nums text-[var(--app-hint)]">
            {allPassed ? t('pipelines.allPassed', { count: rows.length }) : counts.join(' · ')}
        </span>
    </>
    return <div ref={element} data-testid={inspector ? 'inspector-pipeline' : 'session-pipeline-group'}
        className={inspector ? 'min-w-0 overflow-hidden rounded-xl border border-[var(--app-divider)]'
            : 'mx-auto w-full min-w-0 max-w-[35rem] overflow-hidden rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'}>
        {pushes.map(push => <RunPoller key={push.id} api={api} sessionId={sessionId} push={push} visible={visible} />)}
        {grouped && (allPassed
            ? <button type="button" className={headerClass} aria-expanded={expanded} onClick={() => expand(!expanded)}>
                {heading}<ChevronDown size={16} className={expanded ? 'rotate-180' : ''} aria-hidden />
            </button>
            : <div className={headerClass}>{heading}</div>)}
        <div className="divide-y divide-[var(--app-divider)]">
            {rows.map(row => {
                if (!expanded && hidden.has(row)) return null
                const { key, push, run } = row
                const full = !inspector && (rows.length === 1 || (active.length === 1 && active[0] === row))
                const live = visible && !push.blockedProviders.includes(run.provider)
                const name = push.git.project.split('/').at(-1)
                const crossHost = rows.some(other => other.push.git.host !== push.git.host && other.push.git.project === push.git.project)
                const project = crossHost ? push.git.host + '/' + push.git.project
                    : rows.some(other => other.push.git.project !== push.git.project &&
                        other.push.git.project.split('/').at(-1) === name) ? push.git.project : name ?? push.git.project
                const multiple = rows.some(other => other !== row && other.push.git.project === push.git.project &&
                    other.push.git.branch === push.git.branch)
                return <button key={key} type="button" onClick={() => select(key)} aria-haspopup="dialog"
                    data-testid={inspector ? 'inspector-pipeline-run' : 'session-pipeline-card'}
                    data-layout={full ? 'full' : pipelineIsFinal(run.status) ? 'result' : 'compact'}
                    className="block min-h-11 w-full min-w-0 px-3 py-2.5 text-left text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--app-link)]">
                    {full ? <PipelineSummary run={run} live={live} metadata={metadata(push, project, t('pipelines.scanSource'))} />
                        : <PipelineRowSummary run={run} live={live} project={project} branch={push.git.branch}
                            multiple={multiple} scan={push.origin === 'scan'} />}
                </button>
            })}
            {!allPassed && !!hidden.size && <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}
                className="min-h-11 w-full text-sm text-[var(--app-link)]">
                {t(expanded ? 'pipelines.hideCompleted' : 'pipelines.moreCompleted', { count: hidden.size })}
            </button>}
        </div>
        {detail && <RunDrawer push={detail.push} run={detail.run} visible={visible} close={() => select(undefined)} />}
    </div>
}

function metadata(push: PipelinePush, project: string, scan: string) {
    return [push.origin === 'scan' && scan, project, push.git.branch, push.git.sha.slice(0, 7)].filter(Boolean).join(' · ')
}

function RunDrawer({ push, run, visible, close }: { push: PipelinePush; run: PipelineRun; visible: boolean; close: () => void }) {
    const { t } = useTranslation()
    const preview = useChatPreview()
    const paused = push.blockedProviders.includes(run.provider)
    return <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={run.name}
        subtitle={metadata(push, push.git.project, t('pipelines.scanSource'))} density="compact" desktopDialog>
        <section className="space-y-2 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words text-sm font-semibold">
                    {t(`pipelines.provider.${run.provider}`)}
                    <span className="ml-1.5 text-xs font-normal text-[var(--app-hint)]">#{run.id}</span>
                </span>
                <PipelineLabel status={run.status} />
            </div>
            <PipelineDetails run={run} live={visible && !paused} paused={paused} />
            {run.url ? <a className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--app-markdown-link)]" href={run.url}
                target="_blank" rel="noreferrer" onClick={event => {
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    const url = previewableWebUrl(event.currentTarget.href)
                    if (url && preview?.({ type: 'url', url })) event.preventDefault()
                }}>{t('pipelines.openRun')}<ArrowUpRight className="h-4 w-4" aria-hidden="true" /></a> : null}
        </section>
    </BottomDrawer>
}
