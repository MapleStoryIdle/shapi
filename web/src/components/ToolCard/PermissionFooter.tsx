import { useMemo, useState } from 'react'
import { CirclePause } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import type { SessionMetadataSummary } from '@/types/api'
import type { ChatToolCall } from '@/chat/types'
import { usePlatform } from '@/hooks/usePlatform'
import { Spinner } from '@/components/Spinner'
import { isCodexFamilyFlavor } from '@hapi/protocol'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

function isCodexSession(metadata: SessionMetadataSummary | null, toolName: string): boolean {
    return isCodexFamilyFlavor(metadata?.flavor)
        || metadata?.flavor === 'cursor'
        || toolName.startsWith('Codex')
        || toolName.startsWith('Gemini')
        || toolName.startsWith('OpenCode')
        || toolName.startsWith('Cursor')
}

function isClaudeSession(metadata: SessionMetadataSummary | null): boolean {
    return metadata?.flavor === 'claude'
}

export function PendingPermissionStatus() {
    const { t } = useTranslation()
    return (
        <div role="status" className="flex items-center gap-1.5 text-xs font-semibold text-[var(--app-badge-warning-text)]">
            <CirclePause size={15} aria-hidden="true" />
            {t('tool.waitingForApproval')}
        </div>
    )
}

function PermissionActionButton(props: {
    label: string
    variant: 'once' | 'decline' | 'broader'
    loading?: boolean
    disabled: boolean
    onClick: () => void
}) {
    return (
        <button
            type="button"
            className={cn(
                'relative flex min-h-11 min-w-0 items-center justify-center gap-2 break-words rounded-[var(--app-radius-control)] px-3 py-2 text-center text-sm font-semibold leading-tight transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-accent)] disabled:opacity-50',
                props.variant === 'once' && 'bg-[var(--app-accent)] text-[var(--app-on-accent)] hover:bg-[color-mix(in_srgb,var(--app-accent)_92%,var(--app-fg))]',
                props.variant === 'decline' && 'border border-[var(--app-border)] bg-[var(--app-bg)] text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]',
                props.variant === 'broader' && 'col-span-2 text-[var(--app-fg)] hover:bg-[var(--app-subtle-bg)]'
            )}
            disabled={props.disabled}
            aria-busy={props.loading === true}
            onClick={props.onClick}
        >
            <span className="min-w-0">{props.label}</span>
            {props.loading ? <Spinner size="sm" label={null} className="shrink-0 text-current" /> : null}
        </button>
    )
}

export function PermissionFooter(props: {
    api: Pick<ApiClient, 'approvePermission' | 'denyPermission'>
    onceOnly?: boolean
    sessionId: string
    metadata: SessionMetadataSummary | null
    tool: ChatToolCall
    disabled: boolean
    onDone: () => void
}) {
    const { t } = useTranslation()
    const { haptic } = usePlatform()
    const permission = props.tool.permission
    const [loading, setLoading] = useState<'allow' | 'deny' | 'abort' | null>(null)
    const [loadingAllEdits, setLoadingAllEdits] = useState(false)
    const [loadingForSession, setLoadingForSession] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const codex = useMemo(() => isCodexSession(props.metadata, props.tool.name), [props.metadata, props.tool.name])
    const claude = useMemo(() => isClaudeSession(props.metadata), [props.metadata])

    if (!permission) return null

    const isPending = permission.status === 'pending'

    const run = async (action: () => Promise<void>, hapticType: 'success' | 'error') => {
        if (props.disabled) return
        setError(null)
        try {
            await action()
            haptic.notification(hapticType)
            props.onDone()
        } catch (e) {
            haptic.notification('error')
            setError(e instanceof Error ? e.message : t('tool.requestFailed'))
        }
    }

    const toolName = props.tool.name
    const isEditTool = toolName === 'Edit'
        || toolName === 'MultiEdit'
        || toolName === 'Write'
        || toolName === 'NotebookEdit'
    const hideAllowForSession = toolName === 'Edit'
        || toolName === 'MultiEdit'
        || toolName === 'Write'
        || toolName === 'NotebookEdit'
        || toolName === 'exit_plan_mode'
        || toolName === 'ExitPlanMode'
        || toolName === 'CursorCreatePlan'

    const canAllowForSession = !codex && isPending && !hideAllowForSession
    const canAllowAllEdits = claude && isPending && isEditTool

    const approve = async () => {
        if (!isPending || loading || loadingAllEdits || loadingForSession) return
        setLoading('allow')
        await run(() => props.api.approvePermission(props.sessionId, permission.id), 'success')
        setLoading(null)
    }

    const approveAllEdits = async () => {
        if (!isPending || loading || loadingAllEdits || loadingForSession) return
        setLoadingAllEdits(true)
        await run(() => props.api.approvePermission(props.sessionId, permission.id, 'acceptEdits'), 'success')
        setLoadingAllEdits(false)
    }

    const approveForSession = async () => {
        if (!canAllowForSession || loading || loadingAllEdits || loadingForSession) return
        setLoadingForSession(true)
        if (claude) {
            const command = toolName === 'Bash' ? getInputStringAny(props.tool.input, ['command', 'cmd']) : null
            const toolIdentifier = toolName === 'Bash' && command ? `Bash(${command})` : toolName
            await run(() => props.api.approvePermission(props.sessionId, permission.id, { allowTools: [toolIdentifier] }), 'success')
        } else {
            await run(() => props.api.approvePermission(props.sessionId, permission.id, { decision: 'approved_for_session' }), 'success')
        }
        setLoadingForSession(false)
    }

    const deny = async () => {
        if (!isPending || loading || loadingAllEdits || loadingForSession) return
        setLoading('deny')
        await run(() => codex
            ? props.api.denyPermission(props.sessionId, permission.id, { decision: 'denied' })
            : props.api.denyPermission(props.sessionId, permission.id), 'success')
        setLoading(null)
    }

    const codexApprove = async (decision: 'approved' | 'approved_for_session') => {
        if (!isPending || loading || loadingForSession) return
        if (decision === 'approved_for_session') {
            setLoadingForSession(true)
            await run(() => props.api.approvePermission(props.sessionId, permission.id, { decision }), 'success')
            setLoadingForSession(false)
            return
        }
        setLoading('allow')
        await run(() => props.api.approvePermission(props.sessionId, permission.id, { decision }), 'success')
        setLoading(null)
    }

    const codexAbort = async () => {
        if (!isPending || loading || loadingForSession) return
        setLoading('abort')
        await run(() => props.api.denyPermission(props.sessionId, permission.id, { decision: 'abort' }), 'success')
        setLoading(null)
    }

    if (!isPending) {
        // Keep the thread minimal: approval is already reflected by tool state/icon.
        // Only surface a short message when the permission was denied/canceled and we have a reason.
        if (permission.status !== 'denied' && permission.status !== 'canceled') return null
        if (!permission.reason) return null

        return (
            <div className="mt-2 rounded-xl border border-[var(--app-badge-error-border)] bg-[var(--app-badge-error-bg)] px-3 py-2 text-xs text-[var(--app-badge-error-text)]">
                {permission.reason}
            </div>
        )
    }

    const abortOnDecline = codex && !props.onceOnly
    const disabled = props.disabled || loading !== null || loadingAllEdits || loadingForSession
    return (
        <>
            {error ? (
                <div role="alert" className="mb-3 rounded-xl border border-[var(--app-badge-error-border)] bg-[var(--app-badge-error-bg)] px-3 py-2 text-xs text-[var(--app-badge-error-text)]">
                    {error}
                </div>
            ) : null}

            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)] gap-x-2.5 gap-y-1">
                <PermissionActionButton
                    label={t(abortOnDecline ? 'tool.abortLabel' : 'tool.deny')}
                    variant="decline"
                    loading={loading === (abortOnDecline ? 'abort' : 'deny')}
                    disabled={disabled}
                    onClick={abortOnDecline ? codexAbort : deny}
                />
                <PermissionActionButton
                    label={t('tool.allowOnce')}
                    variant="once"
                    loading={loading === 'allow'}
                    disabled={disabled}
                    onClick={codex ? () => codexApprove('approved') : approve}
                />
                {!props.onceOnly && (codex || canAllowForSession) ? (
                    <PermissionActionButton
                        label={t(codex ? 'tool.yesForSession' : 'tool.allowForSession')}
                        variant="broader"
                        loading={loadingForSession}
                        disabled={disabled}
                        onClick={codex ? () => codexApprove('approved_for_session') : approveForSession}
                    />
                ) : null}
                {!props.onceOnly && canAllowAllEdits ? (
                    <PermissionActionButton
                        label={t('tool.allowAll')}
                        variant="broader"
                        loading={loadingAllEdits}
                        disabled={disabled}
                        onClick={approveAllEdits}
                    />
                ) : null}
            </div>
        </>
    )
}
