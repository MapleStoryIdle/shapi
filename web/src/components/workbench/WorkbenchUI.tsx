import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ApiError } from '@/api/client'
import { workbenchErrorSessionId } from '@/lib/workbench'
import type { SessionSummary } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import { getSessionDisplayTitle } from '@/lib/session-title'
import { fieldClass, panelLinkClass as workLinkClass } from '@/components/ui/SectionPanel'

export { SectionPanel as WorkSection, fieldClass, hintClass, panelClass, panelLinkClass as workLinkClass } from '@/components/ui/SectionPanel'

export type WorkSession = SessionSummary & { machineLabel: string }

export function SessionJump({ id, children, className = '' }: { id: string; children: ReactNode; className?: string }) {
    return <Link to="/sessions/$sessionId" state={{ returnToTool: true }} params={{ sessionId: id }} className={`${workLinkClass} ${className}`}>{children}</Link>
}

export function WorkSessionSelect(props: {
    label: string
    options: WorkSession[]
    value: string
    onChange: (id: string) => void
    disabled?: boolean
}) {
    const { t } = useTranslation()
    const missing = props.value && !props.options.some((option) => option.id === props.value)
    return (
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
            {props.label}
            <select className={fieldClass} value={props.value} onChange={(event) => props.onChange(event.currentTarget.value)} disabled={props.disabled}>
                <option value="">{t('workbench.selectSession')}</option>
                {missing ? <option value={props.value} disabled>{t('workbench.sessionUnavailable')}</option> : null}
                {props.options.map((session) => (
                    <option key={session.id} value={session.id}>
                        {getSessionDisplayTitle(session)} · {session.machineLabel} · {session.metadata?.path}
                    </option>
                ))}
            </select>
        </label>
    )
}

type WorkOperation = 'tasks' | 'conflicts' | 'day' | 'sessions' | 'links' | 'schedule' | 'saveSchedule'
    | 'plan' | 'launch' | 'approve' | 'retry' | 'cancel' | 'summary' | 'handoff' | 'coordinate' | 'step'

const mayHaveSubmitted = new Set<WorkOperation>([
    'saveSchedule', 'plan', 'launch', 'approve', 'retry', 'cancel', 'summary', 'handoff', 'coordinate'
])

// Only display known, translated explanations; never render an arbitrary API
// error message or response body. The helper session link is separate.
const safeDetails = new Map([
    ['Handoff destination unavailable', 'workbench.sessionUnavailable'],
    ['Runner offline', 'workbench.error.runnerOffline'],
    ['runner_offline', 'workbench.error.runnerOffline'],
    ['runner_update_required', 'promptAssist.runner_update_required'],
    ['optimizer_busy', 'workbench.error.summaryBusy'],
    ['optimizer_timeout', 'workbench.error.apiTimeout'],
    ['text_api_config', 'promptAssist.text_api_config'],
    ['text_api_auth', 'promptAssist.text_api_auth'],
    ['text_api_unavailable', 'promptAssist.text_api_unavailable'],
    ['text_api_rate_limit', 'promptAssist.text_api_rate_limit'],
    ['text_api_response', 'promptAssist.text_api_response'],
    ['Managed Codex session unavailable', 'workbench.sessionUnavailable'],
    ['Session no longer available', 'workbench.sessionUnavailable'],
    ['Work task session unavailable', 'workbench.sessionUnavailable'],
    ['Source session is no longer managed', 'workbench.sessionUnavailable'],
    ['Wait for the source session to finish', 'workbench.handoff.busy'],
    ['No activity to summarize', 'workbench.day.empty'],
    ['No messages to summarize', 'workbench.error.noMessages'],
    ['Another summary is running', 'workbench.error.summaryBusy'],
    ['Conflict no longer active', 'workbench.error.conflictGone'],
    ['Immediate coordination unavailable', 'workbench.error.immediateUnavailable'],
    ['Check coordination delivery before retrying', 'workbench.error.checkBeforeRetry'],
    ['Approval no longer available', 'workbench.error.actionGone'],
    ['Task not waiting', 'workbench.error.actionGone'],
    ['Task cannot be retried', 'workbench.error.actionGone'],
    ['Invalid plan. Use the editable template instead.', 'workbench.error.useTemplate'],
    ['The selected model or effort is unavailable on this Runner', 'workbench.team.unavailableModel'],
    ['Check the existing handoff before retrying', 'workbench.error.checkBeforeRetry'],
    ['Check delivery in the new session before retrying', 'workbench.error.checkBeforeRetry'],
    ['Handoff already requested', 'workbench.error.checkBeforeRetry']
])

export function WorkError({ operation, error, sessionId, onRetry, retrying }: {
    operation: WorkOperation
    error?: unknown
    sessionId?: string | null
    onRetry?: () => void
    retrying?: boolean
}) {
    const { t } = useTranslation()
    const details = error instanceof ApiError && error.status < 500
        ? safeDetails.get(error.message)
        : operation === 'step' && typeof error === 'string' ? safeDetails.get(error) : undefined
    const source = sessionId ?? workbenchErrorSessionId(error)
    const unconfirmed = mayHaveSubmitted.has(operation) && (!(error instanceof ApiError) || error.status >= 500)
    return (
        <div className="grid min-w-0 gap-1 rounded-[var(--app-radius-control)] bg-[var(--app-badge-error-bg)] px-3 py-2 text-sm text-[var(--app-badge-error-text)]">
            <div role="alert" className="grid gap-1">
                <p>{t('workbench.error.' + operation)}</p>
                {details ? <p>{t(details)}</p> : null}
                {unconfirmed ? <p>{t('workbench.error.checkBeforeRetry')}</p> : null}
            </div>
            {source ?
                <SessionJump id={source} className="inline-flex min-h-11 items-center justify-self-start">{t('workbench.openSession')}</SessionJump> : null}
            {onRetry ? <button type="button" className={`${workLinkClass} min-h-11 justify-self-start px-2 disabled:opacity-60`}
                onClick={onRetry} disabled={retrying}>{t(retrying ? 'workbench.loading' : 'workbench.retry')}</button> : null}
        </div>
    )
}
