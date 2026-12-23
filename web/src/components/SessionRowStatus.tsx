import { CirclePause } from 'lucide-react'
import { isSessionWaiting } from '@hapi/protocol'
import { useSharedRelativeTime } from '@/hooks/useSharedNow'
import type { SessionSummary } from '@/types/api'
import { SessionOperation, useDisplayOperation } from '@/components/SessionOperation'

type TodoProgress = NonNullable<SessionSummary['todoProgress']>
type Translate = (key: string, params?: Record<string, string | number>) => string

type PrimaryStatus =
    | { kind: 'pending' }
    | { kind: 'processing'; progress: TodoProgress | null; operation?: SessionSummary['liveOperation'] }
    | { kind: 'time' }

export function getSessionRowStatus(state: {
    pending: boolean
    processing: boolean
    operation?: SessionSummary['liveOperation']
    progress?: TodoProgress | null
}): PrimaryStatus {
    if (state.pending) return { kind: 'pending' }

    const progress = state.progress
    const validProgress = progress
        && Number.isInteger(progress.total) && progress.total > 0
        && Number.isInteger(progress.completed) && progress.completed >= 0 && progress.completed <= progress.total
        ? progress
        : null
    if (state.processing) return { kind: 'processing', progress: validProgress, ...(state.operation !== undefined ? { operation: state.operation } : {}) }
    return { kind: 'time' }
}

export function getManagedSessionRowStatus(session: SessionSummary): PrimaryStatus {
    if (session.active && session.liveOperation && !isSessionWaiting(session)) {
        return { kind: 'processing', progress: null, operation: session.liveOperation }
    }
    return getSessionRowStatus({
        pending: isSessionWaiting(session),
        processing: session.active && (session.thinking || session.backgroundTaskCount > 0),
        operation: session.liveOperation,
        progress: session.todoProgress
    })
}

function StatusRing(props: { progress: TodoProgress | null }) {
    const fraction = props.progress ? props.progress.completed / props.progress.total : 0.28
    return (
        <svg viewBox="0 0 16 16" fill="none" className={`h-3.5 w-3.5 shrink-0 ${props.progress ? '' : 'motion-safe:animate-spin'}`} aria-hidden="true">
            <circle className="session-row-progress-track" cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.7" />
            {fraction > 0 ? (
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" pathLength="1" strokeDasharray={`${fraction} 1`} transform="rotate(-90 8 8)" />
            ) : null}
        </svg>
    )
}

export function SessionRowStatus(props: {
    id?: string
    status: PrimaryStatus
    updatedAt: number
    t: Translate
}) {
    const { id, status, updatedAt, t } = props
    const operation = useDisplayOperation(status.kind === 'processing' ? status.operation : null)
    const time = useSharedRelativeTime(status.kind === 'time' ? updatedAt : null, t)

    if (status.kind === 'time') {
        const timestamp = updatedAt < 1_000_000_000_000 ? updatedAt * 1000 : updatedAt
        if (!Number.isFinite(timestamp)) return null
        const date = new Date(timestamp)
        if (Number.isNaN(date.getTime())) return null

        return (
            <time
                id={id}
                className="session-row-primary"
                data-session-row-status="time"
                dateTime={date.toISOString()}
                title={date.toLocaleString()}
            >
                {time}
            </time>
        )
    }

    if (status.kind === 'pending') {
        return (
            <span id={id} className="session-row-primary" data-session-row-status="pending">
                <CirclePause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t('sessions.kanban.pending')}</span>
            </span>
        )
    }

    const progress = status.progress
    return (
        <span id={id} className="session-row-primary" data-session-row-status={status.kind} data-session-running-indicator>
            {operation ? <SessionOperation kind={operation} compact /> : (
                <>
                    <StatusRing progress={progress} />
                    {progress ? (
                        <>
                            <span className="sr-only">{t('workbench.tasks.state.running')} · {t('workbench.team.progress', { n: progress.completed, total: progress.total })}</span>
                            <span aria-hidden="true">{progress.completed} / {progress.total}</span>
                        </>
                    ) : <span>{t('workbench.tasks.state.running')}</span>}
                </>
            )}
        </span>
    )
}
