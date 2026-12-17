import { ArrowUpRight, ChevronRight, Workflow } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pipelineIsFinal, type PipelinePush, type PipelineStatus } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { ChatBlock } from '@/chat/types'
import { PipelineDetails, PipelineLabel, PipelineSummary } from '@/components/PipelineRunView'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { usePipelinePageVisible, usePipelinePolling, useSessionPipelines } from '@/hooks/queries/useSessionPipelines'
import { useTranslation } from '@/lib/use-translation'
import { previewableWebUrl, useChatPreview } from '@/components/ChatPreviewContext'

const empty: PipelinePush[] = []

const RESULT_GRACE_MS = 10 * 60_000

// Each sent message hides results that were already final when it was sent.
// Retain only the latest elapsed cutoff and sends still inside the grace period,
// even when paging backwards evicts the newest messages.
function useElapsedSendTime(sessionId: string, blocks: readonly ChatBlock[]) {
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
        for (let i = blocks.length - 1; i >= 0; i--) {
            const block = blocks[i]
            if (block.kind !== 'user-text' || (block.status && block.status !== 'sent') || block.invokedAt === null) continue
            const at = block.invokedAt ?? block.createdAt
            if (at > cutoff && !pending.has(at) && (block.attachments?.length || block.text.trim())) record(at)
        }
        return { sessionId, cutoff, pending, next }
    }, [sessionId, blocks, tick])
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

// The API returns the session's pushes, not a page of messages. Only let
// events extend past a loaded edge when the thread has reached that end.
export function selectPipelineEvents(pushes: PipelinePush[], from = -Infinity, through = Infinity, elapsedSendAt = -Infinity) {
    return pushes.filter(push => {
        if (push.pushedAt < from || push.pushedAt > through) return false
        // A send only counts if every run for this push had already finished.
        return push.runs.some(run => {
            if (!pipelineIsFinal(run.status)) return true
            const finishedAt = run.finishedAt ?? (run.startedAt !== null && run.durationMs !== null
                ? run.startedAt + run.durationMs : push.checkedAt ?? push.pushedAt)
            return elapsedSendAt <= Math.max(push.pushedAt, finishedAt)
        })
    }).map(push => ({ id: push.id, pushedAt: push.pushedAt }))
}

export function useSessionPipelineEvents(
    api: ApiClient, sessionId: string, blocks: readonly ChatBlock[], from: number, through: number
) {
    const elapsedSendAt = useElapsedSendTime(sessionId, blocks)
    const select = useCallback((pushes: PipelinePush[]) =>
        selectPipelineEvents(pushes, from, through, elapsedSendAt), [from, through, elapsedSendAt])
    return useSessionPipelines(api, sessionId, select).data
}

export function PipelineDiscovery(props: { api: ApiClient; sessionId: string }) {
    const { data = empty } = useSessionPipelines(props.api, props.sessionId)
    const foreground = usePipelinePageVisible()
    return foreground ? data.filter(push => push.discovering && !push.runs.length).map(push => (
        <PipelineProbe key={push.id} {...props} push={push} />
    )) : null
}

function PipelineProbe(props: { api: ApiClient; sessionId: string; push: PipelinePush }) {
    usePipelinePolling(props.api, props.sessionId, props.push, true, 'discover')
    return null
}

const priority: PipelineStatus[] = ['running', 'waiting', 'failed', 'queued', 'unknown', 'canceled', 'skipped', 'success']

export function SessionPipelineMessage(props: { api: ApiClient; sessionId: string; pushId: string }) {
    const { data = empty } = useSessionPipelines(props.api, props.sessionId)
    const push = data.find(item => item.id === props.pushId)
    return push?.runs.length ? <PipelineCard api={props.api} sessionId={props.sessionId} push={push} /> : null
}

function latestWithRuns(pushes: PipelinePush[]) {
    return pushes.reduce<PipelinePush | undefined>((latest, push) =>
        push.runs.length && (!latest || push.pushedAt > latest.pushedAt) ? push : latest, undefined)
}

export function InspectorPipeline({ api, sessionId }: { api: ApiClient; sessionId: string }) {
    const { data: push } = useSessionPipelines(api, sessionId, latestWithRuns)
    return push ? <PipelineCard key={push.id} api={api} sessionId={sessionId} push={push} compact /> : null
}

function PipelineCard({ api, sessionId, push, compact }: { api: ApiClient; sessionId: string; push: PipelinePush; compact?: boolean }) {
    const { t } = useTranslation()
    const preview = useChatPreview()
    const element = useRef<HTMLButtonElement | null>(null)
    const [intersecting, setIntersecting] = useState(typeof IntersectionObserver === 'undefined')
    const [open, setOpen] = useState(false)
    const foreground = usePipelinePageVisible()
    const visible = foreground && (intersecting || open)
    useEffect(() => {
        if (!element.current || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(([entry]) => setIntersecting(entry?.isIntersecting === true), { threshold: 0.1 })
        observer.observe(element.current)
        return () => observer.disconnect()
    }, [])
    usePipelinePolling(api, sessionId, push, visible, 'visible')

    const attention = compact && (push.runs.find(run => run.status === 'failed') ?? push.runs.find(run => run.status === 'waiting'))
    const primary = attention || push.runs.reduce((picked, run) => priority.indexOf(run.status) < priority.indexOf(picked.status) ? run : picked)
    const metadata = [push.git.project.split('/').at(-1), push.git.branch, push.git.sha.slice(0, 7)].filter(Boolean).join(' · ')
    return <>
        <button
            ref={element}
            type="button"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            className={compact ? 'flex min-h-14 w-full min-w-0 items-center gap-2 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--app-subtle-bg)]' : 'pipeline-card'}
            data-testid={compact ? 'inspector-pipeline' : 'session-pipeline-card'}
        >
            {compact ? <>
                <Workflow className="shrink-0 text-[var(--app-hint)]" size={17} aria-hidden />
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{t('inspector.pipeline')}</span>
                    <span className="block truncate text-xs text-[var(--app-hint)]" title={metadata}>
                        {push.origin === 'scan' ? t('pipelines.scanSource') + ' · ' : ''}{metadata}
                    </span>
                </span>
                <PipelineLabel status={primary.status} />
                <ChevronRight size={15} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
            </> : <PipelineSummary run={primary} live={visible && !push.blockedProviders.includes(primary.provider)} metadata={metadata} count={push.runs.length} />}
        </button>
        <BottomDrawer open={open} onOpenChange={setOpen} title={push.runs.length === 1 ? primary.name : t('pipelines.title')}
            subtitle={push.origin === 'scan' ? t('pipelines.scanSource') + ' · ' + metadata : metadata} density="compact" desktopDialog bodyClassName="space-y-3">
            {open ? push.runs.map(run => (
                <section key={run.provider + ':' + run.pipelineId + ':' + run.id} className="space-y-2 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words text-sm font-semibold">
                            {push.runs.length === 1 ? t(`pipelines.provider.${run.provider}`) : run.name}
                            {(push.runs.length === 1 || !run.name.endsWith('#' + run.id)) &&
                                <span className="ml-1.5 text-xs font-normal text-[var(--app-hint)]">#{run.id}</span>}
                        </span>
                        <PipelineLabel status={run.status} />
                    </div>
                    <PipelineDetails run={run} live={visible} paused={push.blockedProviders.includes(run.provider)} />
                    {run.url ? <a className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--app-markdown-link)]" href={run.url}
                        target="_blank" rel="noreferrer" onClick={(event) => {
                            if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                            const url = previewableWebUrl(event.currentTarget.href)
                            if (url && preview?.({ type: 'url', url })) event.preventDefault()
                        }}>{t('pipelines.openRun')}<ArrowUpRight className="h-4 w-4" aria-hidden="true" /></a> : null}
                </section>
            )) : null}
        </BottomDrawer>
    </>
}
