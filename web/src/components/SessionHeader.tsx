import type { CodexResetRequest, CodexResetResult } from '@hapi/protocol/schemas'
import { SessionPipelineOverview } from '@/components/SessionPipelineOverview'
import { useZenTaoStatus } from '@/hooks/queries/useZenTao'
import type { SessionIdentity } from '@/components/session-details/types'
import { lazy, Suspense, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { CodexTokenUsage, CodexUsageAccount } from '@hapi/protocol/codexUsage'
import type { SessionQuickSwitch } from './RecentSessionSwitcher'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { CodexUsageDrawer } from './CodexUsageDrawer'
import { RefreshCw as RefreshIconNode, Wifi as WifiIconNode, WifiOff as WifiOffIconNode } from 'lucide'
import { Bot, ChevronRight, Clock3, Download, Folder, Hash, Pencil, Tag, UsersRound, X } from 'lucide-react'
import type { CodexSubscriptionLimits, CodexSubscriptionLimitWindow, Session } from '@/types/api'
import type { ApiClient } from '@/api/client'
import { isTelegramApp } from '@/hooks/useTelegram'
import { useSessionActions } from '@/hooks/mutations/useSessionActions'
import { useCodexSubscriptionLimits } from '@/hooks/queries/useCodexSubscriptionLimits'
import {
    useSessionConnection,
    type SessionConnectionContextValue,
    type SessionConnectionHealth
} from '@/lib/session-connection-context'
import { SessionActionMenu } from '@/components/SessionActionMenu'
import { SessionGroupDrawer } from '@/components/SessionGroupDrawer'
import { SessionLabelDialog } from '@/components/SessionLabelDialog'
import { WechatSetupDrawer } from '@/components/settings/WechatBotSettings'
import { DingTalkBindingDialog } from '@/components/DingTalkBindingDialog'
import { resolveSessionGroup, useSessionGroups } from '@/hooks/useSessionGroups'
import { resolveSessionLabel, useSessionLabels } from '@/hooks/useSessionLabels'
import type { SessionGroup } from '@hapi/protocol/sessionGroups'
import { GitBranchesDrawer } from '@/components/GitBranchesDrawer'
import { getGitRepositories, GitRepositoriesDrawer } from '@/components/GitRepositoriesDrawer'
import { SessionExportDialog } from '@/components/SessionExportDialog'
import { RenameSessionDialog } from '@/components/RenameSessionDialog'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { AgentFlavorStatusIcon } from '@/components/AgentFlavorIcon'
import { formatReopenError } from '@/lib/reopenError'
import { useTranslation } from '@/lib/use-translation'
import { MOBILE_LAYOUT_CONTRACT, mobileLayoutHeaderShellStyle } from '@/lib/mobileLayoutContract'
import type { StatusBarProps } from '@/components/AssistantChat/StatusBar'
import { CheckIcon, CopyIcon } from '@/components/icons'
import { MotionIcon, toMotionIcon } from '@/components/MotionIcon'
import { SESSION_DETAIL_HEADER_ROW_CLASS, SESSION_DETAIL_HEADER_SAFE_AREA_CLASS, SESSION_HEADER_RAIL_CLASS } from '@/components/SessionDetailHeader'
import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { getSessionDisplayTitle } from '@/lib/session-title'

type Translator = (key: string, params?: Record<string, string | number>) => string

function getSessionProjectPath(session: Session): string | null {
    return session.metadata?.worktree?.basePath ?? session.metadata?.path ?? null
}

export function SessionHeaderDetailRow(props: {
    detail: SessionHeaderDetail
    copied: boolean
    onCopy: () => void
    divided?: boolean
}) {
    const { t } = useTranslation()
    const { detail } = props
    const agentParts = detail.isAgentInfo
        ? detail.value.split(' · ').map((part) => part.trim()).filter(Boolean)
        : []
    const Icon = detail.key === 'export' ? Download : detail.key === 'group'
        ? UsersRound
        : detail.key === 'label'
            ? Tag
            : detail.key === 'path'
                ? Folder
                : detail.key === 'last-activity'
                    ? Clock3
                    : detail.key === 'agent'
                        ? Bot
                        : Hash

    const content = (
        <>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[var(--app-subtle-bg)] text-[var(--app-hint)]">
                <Icon className="h-[17px] w-[17px]" strokeWidth={1.8} aria-hidden="true" />
            </span>
            {detail.value === '' && detail.onSelect ? (
                <span className="min-w-0 flex-1 py-2.5 text-sm font-medium text-[var(--app-fg)]">{detail.label}</span>
            ) : <span className="min-w-0 flex-1 py-2.5">
                <span className="block text-[11px] font-medium leading-4 text-[var(--app-hint)]">{detail.label}</span>
                {agentParts.length > 0 ? (
                    <span className="mt-0.5 block">
                        <span className="block truncate text-sm font-semibold leading-5 text-[var(--app-fg)]">{agentParts[0]}</span>
                        {agentParts.length > 1 ? (
                            <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                                {agentParts.slice(1).map((part, index) => {
                                    const [rawKey, ...rest] = part.split(':')
                                    const hasValue = rest.length > 0
                                    return (
                                        <span key={`${part}-${index}`} className="min-w-0 text-xs leading-4 text-[var(--app-hint)]">
                                            {hasValue ? <><span>{rawKey.trim()}:</span> <span className="font-medium text-[var(--app-fg)]">{rest.join(':').trim()}</span></> : <span className="font-medium text-[var(--app-fg)]">{part}</span>}
                                        </span>
                                    )
                                })}
                            </span>
                        ) : null}
                    </span>
                ) : (
                    <span className={`mt-0.5 block text-sm font-medium leading-5 text-[var(--app-fg)] ${detail.key === 'session-id' || detail.key === 'codex-session-id' ? 'break-all font-mono text-xs' : 'line-clamp-2 break-words'}`} title={detail.value}>{detail.value}</span>
                )}
            </span>}
        </>
    )

    if (detail.onSelect) return (
        <button
            type="button"
            aria-label={detail.value || detail.label}
            onClick={detail.onSelect}
            className={`flex min-h-[58px] w-full items-center gap-3 px-3 text-left transition-colors active:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)] ${props.divided ? 'border-t border-[var(--app-divider)]' : ''}`}
        >
            {content}
            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--app-hint)]" strokeWidth={1.8} aria-hidden="true" />
        </button>
    )

    return (
        <div className={`flex min-h-[58px] items-center gap-3 px-3 ${props.divided ? 'border-t border-[var(--app-divider)]' : ''}`}>
            {content}
            <button
                type="button"
                onClick={props.onCopy}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors active:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                aria-label={t('session.header.details.copy', { label: detail.label })}
                title={t('session.header.details.copy', { label: detail.label })}
            >
                {props.copied
                    ? <CheckIcon className="h-4 w-4 text-green-500" />
                    : <CopyIcon className="h-4 w-4" />}
            </button>
        </div>
    )
}

export type SessionHeaderDetail = {
    key: string
    label: string
    value: string
    isAgentInfo?: boolean
    onSelect?: () => void
}

type SessionHeaderDetailsRef = {
    current: readonly SessionHeaderDetail[]
}

const EMPTY_SESSION_HEADER_DETAILS: readonly SessionHeaderDetail[] = []

type CodexVersionInfo = {
    codexCliVersion?: string | null
    codexSwitchState?: NonNullable<Session['metadata']>['codexSwitchState']
    recordedVersion?: boolean
}

export function codexVersionDetail(input: CodexVersionInfo, t: Translator): SessionHeaderDetail {
    return {
        key: 'codex-cli-version',
        label: t(input.recordedVersion ? 'session.header.details.recordedCliVersion' : 'session.header.details.cliVersion'),
        value: [
            input.codexCliVersion || (!input.codexSwitchState && t('session.header.details.unavailable')),
            input.codexSwitchState && t('session.header.details.runtime.' + input.codexSwitchState)
        ].filter(Boolean).join(' · ')
    }
}

/**
 * Keep the title details dialog consistent across SHAPI-backed and native
 * Codex detail pages.  The transports provide different records, but the
 * operator should see the same rows in the same order.
 */
export function buildSessionHeaderDetails(input: CodexVersionInfo & {
    group?: SessionGroup
    onSetGroup?: () => void
    label?: string
    onSetLabel?: () => void
    onExport?: () => void
    title: string
    sessionId: string
    codexSessionId?: string | null
    projectPath?: string | null
    lastActivityAt?: number | null
    agentFlavor?: string | null
    model?: string | null
    reasoning?: string | null
    effort?: string | null
    serviceTier?: string | null
    permissionMode?: string | null
    collaborationMode?: string | null
}, t: Translator): SessionHeaderDetail[] {
    const agentInfo = [
        input.agentFlavor?.trim() || t('session.header.agent.unknown'),
        input.model ? `${t('session.header.agent.model')}: ${input.model}` : null,
        input.reasoning ? `${t('session.header.agent.reasoning')}: ${input.reasoning}` : null,
        input.effort ? `${t('session.header.agent.effort')}: ${input.effort}` : null,
        input.serviceTier ? `${t('session.header.agent.tier')}: ${input.serviceTier}` : null,
        input.permissionMode ? `${t('session.header.agent.permission')}: ${input.permissionMode}` : null,
        input.collaborationMode ? `${t('session.header.agent.collaboration')}: ${input.collaborationMode}` : null
    ].filter((part): part is string => Boolean(part)).join(' · ')

    const lastActivity = input.lastActivityAt === undefined || input.lastActivityAt === null
        ? t('session.header.details.unavailable')
        : formatHeaderDateTime(input.lastActivityAt)

    return [
        { key: 'title', label: t('session.header.details.fullName'), value: input.title },
        ...(input.onSetGroup ? [{ key: 'group', label: t('session.groups.title'), value: input.group ? `${input.group.emoji} ${input.group.name}` : t('session.groups.none'), onSelect: input.onSetGroup }] : []),
        ...(input.onSetLabel ? [{ key: 'label', label: t('session.labels.title'), value: input.label ?? t('session.labels.none'), onSelect: input.onSetLabel }] : []),
        ...(input.agentFlavor === 'codex' ? [codexVersionDetail(input, t)] : []),
        { key: 'session-id', label: t('session.header.details.sessionId'), value: input.sessionId },
        ...(input.codexSessionId && input.codexSessionId !== input.sessionId
            ? [{ key: 'codex-session-id', label: t('session.header.details.codexSessionId'), value: input.codexSessionId }]
            : []),
        {
            key: 'path',
            label: t('session.header.details.projectPath'),
            value: input.projectPath?.trim() || t('session.header.details.unavailable')
        },
        {
            key: 'last-activity',
            label: t('session.header.details.lastActivity'),
            value: lastActivity
        },
        {
            key: 'agent',
            label: t('session.header.details.agentInfo'),
            value: agentInfo || t('session.header.details.unavailable'),
            isAgentInfo: true
        },
        ...(input.onExport ? [{ key: 'export', label: t('session.action.export'), value: '', onSelect: input.onExport }] : [])
    ]
}

function formatHeaderDateTime(value: number): string {
    const milliseconds = value < 1_000_000_000_000 ? value * 1_000 : value
    const date = new Date(milliseconds)
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}

/** The shared title trigger and details popover used by all session chat pages. */
export const SessionTitleDetails = memo(function SessionTitleDetails(props: {
    title: string
    onInspect?: (identity: SessionIdentity, trigger: HTMLButtonElement) => void
    inspecting?: boolean
    inspectorId?: string
    sessionId?: string
    onRename?: () => void
    details?: readonly SessionHeaderDetail[]
    /**
     * Normal SHAPI chats keep their latest details in this stable ref. A token
     * stream can update it without invalidating the title control; opening
     * the popover reads the newest snapshot.
     */
    detailsRef?: SessionHeaderDetailsRef
    /** Changes only for meaningful title-detail fields, never updatedAt. */
    detailsRevision?: string
}) {
    const { t } = useTranslation()
    const [detailsOpen, setDetailsOpen] = useState(false)
    const [detailsTab, setDetailsTab] = useState<'overview' | 'technical'>('overview')
    const detailsId = useId()
    const titleDetailsRef = useRef<HTMLDivElement | null>(null)
    const copyResetTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
    const [copiedDetailKey, setCopiedDetailKey] = useState<string | null>(null)
    const details = props.detailsRef?.current ?? props.details ?? EMPTY_SESSION_HEADER_DETAILS

    const toggleDetails = useCallback(() => {
        setDetailsOpen((open) => !open)
    }, [])

    const copyDetail = async (key: string, value: string) => {
        try {
            await navigator.clipboard.writeText(value)
            setCopiedDetailKey(key)
            clearTimeout(copyResetTimerRef.current)
            copyResetTimerRef.current = setTimeout(() => setCopiedDetailKey(null), 1400)
        } catch {
            // Clipboard may be unavailable in insecure/local browser contexts.
        }
    }

    useEffect(() => {
        if (!detailsOpen) return

        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node
            if (titleDetailsRef.current?.contains(target)) return
            setDetailsOpen(false)
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setDetailsOpen(false)
            }
        }

        document.addEventListener('pointerdown', handlePointerDown)
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [detailsOpen])

    useEffect(() => () => clearTimeout(copyResetTimerRef.current), [])

    useEffect(() => {
        if (!detailsOpen) setDetailsTab('overview')
    }, [detailsOpen])

    useEffect(() => {
        setDetailsOpen(false)
        setDetailsTab('overview')
        setCopiedDetailKey(null)
    }, [props.sessionId])

    const titleDetail = details.find((detail) => detail.key === 'title')
    const detailGroups = detailsTab === 'overview'
        ? [
            details.filter((detail) => detail.key === 'group' || detail.key === 'label'),
            details.filter((detail) => detail.key === 'path'),
            details.filter((detail) => detail.key === 'agent' || detail.key === 'codex-cli-version')
        ].filter((group) => group.length > 0)
        : [
            details.filter((detail) => detail.key === 'last-activity'),
            details.filter((detail) => detail.key === 'session-id' || detail.key === 'codex-session-id'),
            details.filter((detail) => detail.key === 'export')
        ].filter((group) => group.length > 0)

    return (
        <div ref={titleDetailsRef} className="relative min-w-11 max-w-[28rem]">
            <button
                type="button"
                onClick={props.onInspect ? event => props.onInspect?.({
                    title: props.title, details: props.detailsRef?.current ?? details, onRename: props.onRename
                }, event.currentTarget) : toggleDetails}
                onKeyDown={event => {
                    if (event.key !== 'Escape' || !props.inspecting || !props.onInspect) return
                    event.preventDefault()
                    event.stopPropagation()
                    props.onInspect({ title: props.title, details }, event.currentTarget)
                }}
                className="group pointer-events-auto touch-manipulation flex h-11 w-full min-w-0 items-center gap-2 rounded-full px-1 text-left text-[15px] font-semibold leading-5 tracking-[-0.01em] text-[var(--app-fg)] transition-colors hover:text-[var(--app-link)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] aria-expanded:text-[var(--app-accent)]"
                aria-haspopup="dialog"
                aria-expanded={props.onInspect ? Boolean(props.inspecting) : detailsOpen}
                aria-controls={props.inspecting ? props.inspectorId : detailsOpen ? detailsId : undefined}
                title={props.title}
            >
                <span className="min-w-0 flex-1 truncate">{props.title}</span>
            </button>

            {detailsOpen ? (
                <div
                    id={detailsId}
                    role="dialog"
                    aria-label={t('session.header.details.title')}
                    data-testid="session-title-details-popover"
                    className="session-title-popover pointer-events-auto fixed z-50 overflow-y-auto overscroll-contain rounded-[22px] border border-[var(--app-border)] bg-[var(--app-secondary-bg)] p-2.5 text-left shadow-[0_20px_56px_rgba(15,23,42,0.2)]"
                >
                    <div className="flex min-h-11 items-center justify-between gap-3 px-1.5">
                        <div className="min-w-0 text-[13px] font-semibold text-[var(--app-hint)]">{t('session.header.details.title')}</div>
                        <button
                            type="button"
                            onClick={() => setDetailsOpen(false)}
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors active:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                            aria-label={t('button.close')}
                        >
                            <X className="h-[18px] w-[18px]" strokeWidth={2} aria-hidden="true" />
                        </button>
                    </div>

                    <div role="tablist" aria-label={t('session.header.details.title')} className="mb-2.5 grid grid-cols-2 rounded-xl bg-[var(--app-subtle-bg)] p-1">
                        {(['overview', 'technical'] as const).map((tab) => (
                            <button
                                key={tab}
                                type="button"
                                role="tab"
                                aria-selected={detailsTab === tab}
                                onClick={() => setDetailsTab(tab)}
                                className={`min-h-9 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] ${detailsTab === tab ? 'bg-[var(--app-bg)] text-[var(--app-fg)] shadow-sm' : 'text-[var(--app-hint)]'}`}
                            >
                                {t(tab === 'overview' ? 'session.header.details.overview' : 'session.header.details.technical')}
                            </button>
                        ))}
                    </div>

                    <div className="flex flex-col gap-2.5">
                        <div className="flex min-h-[68px] items-center gap-3 rounded-[16px] border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2.5" data-session-detail-group="title">
                            <span className="min-w-0 flex-1">
                                <span className="block text-[11px] font-medium leading-4 text-[var(--app-hint)]">{titleDetail?.label ?? t('session.header.details.fullName')}</span>
                                <span className="mt-0.5 line-clamp-3 block break-words text-[15px] font-semibold leading-5 text-[var(--app-fg)]" title={titleDetail?.value ?? props.title}>
                                    {titleDetail?.value ?? props.title}
                                </span>
                            </span>
                            {props.onRename ? <button
                                type="button"
                                onClick={() => { setDetailsOpen(false); props.onRename?.() }}
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors active:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                aria-label={t('session.action.rename')}
                            >
                                <Pencil className="h-4 w-4" aria-hidden="true" />
                            </button> : null}
                        </div>

                        {detailGroups.map((group, groupIndex) => (
                            <div
                                key={group.map((detail) => detail.key).join('-')}
                                data-session-detail-group={`${detailsTab}-${groupIndex}`}
                                className="overflow-hidden rounded-[16px] border border-[var(--app-border)] bg-[var(--app-bg)]"
                            >
                                {group.map((detail, rowIndex) => (
                                    <SessionHeaderDetailRow
                                        key={detail.key}
                                        detail={detail.onSelect
                                            ? { ...detail, onSelect: () => { setDetailsOpen(false); detail.onSelect?.() } }
                                            : detail}
                                        copied={copiedDetailKey === detail.key}
                                        onCopy={() => copyDetail(detail.key, detail.value)}
                                        divided={rowIndex > 0}
                                    />
                                ))}
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
        </div>
    )
})

export function SessionHeaderBackButton(props: { onBack: () => void; label?: string; quickSwitch?: SessionQuickSwitch }) {
    const { t } = useTranslation()
    const hold = useRef<{ timer: number; x: number; y: number } | null>(null)
    const consumed = useRef(false)
    const cancel = useCallback(() => {
        if (hold.current) window.clearTimeout(hold.current.timer)
        hold.current = null
    }, [])
    useEffect(() => cancel, [cancel, props.quickSwitch?.open])
    const showRecent = () => {
        cancel()
        if (!consumed.current) props.quickSwitch?.open()
        consumed.current = true
    }

    return (
        <button
            type="button"
            ref={props.quickSwitch?.anchor}
            onPointerDown={event => {
                cancel()
                consumed.current = false
                if (!props.quickSwitch || event.button !== 0 || event.isPrimary === false) return
                hold.current = { timer: window.setTimeout(showRecent, 500), x: event.clientX, y: event.clientY }
            }}
            onPointerMove={event => {
                const point = hold.current
                if (point && Math.hypot(event.clientX - point.x, event.clientY - point.y) > 10) cancel()
            }}
            onPointerUp={cancel}
            onPointerLeave={cancel}
            onPointerCancel={cancel}
            // Touch browsers synthesize a mouse press on release. Keep focus in
            // the already-open picker without intercepting ordinary taps or pans.
            onMouseDown={event => { if (consumed.current) event.preventDefault() }}
            onContextMenu={event => {
                if (!props.quickSwitch) return
                event.preventDefault()
                showRecent()
            }}
            onKeyDown={event => {
                if (event.key !== 'ArrowDown' || !props.quickSwitch) return
                event.preventDefault()
                props.quickSwitch.open()
            }}
            onClick={event => {
                if (!consumed.current || event.detail === 0) props.onBack()
                consumed.current = false
            }}
            aria-description={props.quickSwitch ? t('session.switch.hold') : undefined}
            data-testid="session-header-back"
            aria-label={props.label ?? t('session.back')}
            title={props.quickSwitch ? t('session.switch.hold') : props.label ?? t('session.back')}
            className="pointer-events-auto touch-manipulation select-none [-webkit-touch-callout:none] flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
        >
            <svg
                xmlns="http://www.w3.org/2000/svg"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                <polyline points="15 18 9 12 15 6" />
            </svg>
        </button>
    )
}

function SessionConnectionIcon(props: { health: SessionConnectionHealth }) {
    const icon = props.health === 'offline'
        ? WifiOffIconNode
        : props.health === 'recovering'
            ? RefreshIconNode
            : WifiIconNode
    const state = props.health === 'offline'
        ? 'wifi-off'
        : props.health === 'recovering'
            ? 'refresh'
            : 'wifi'

    return (
        <MotionIcon
            icon={toMotionIcon(icon)}
            className={props.health === 'recovering' ? 'h-5 w-5 motion-safe:animate-spin' : 'h-5 w-5'}
            data-motion-icon={state}
            strokeWidth={2.25}
            aria-hidden="true"
        />
    )
}

function formatConnectionLastUpdated(value: number | null | undefined): string | null {
    if (value === null || value === undefined || !Number.isFinite(value)) {
        return null
    }
    const milliseconds = value < 1_000_000_000_000 ? value * 1_000 : value
    const date = new Date(milliseconds)
    if (Number.isNaN(date.getTime())) {
        return null
    }
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/**
 * Shared visual control for a detail page whose live data connection needs
 * attention. SHAPI sessions obtain the value from the SSE provider; native
 * Codex sessions can supply the same shape from their runner queries.
 */
export type SessionConnectionStatusLabels = {
    degraded: string
    recovering: string
    offline: string
    recover: string
}

export function SessionConnectionStatusControl(props: {
    connection: SessionConnectionContextValue | null
    testId?: string
    labels?: Partial<SessionConnectionStatusLabels>
}) {
    const connection = props.connection
    const { t } = useTranslation()
    const labels: SessionConnectionStatusLabels = {
        degraded: props.labels?.degraded ?? t('session.connection.degraded'),
        recovering: props.labels?.recovering ?? t('session.connection.recovering'),
        offline: props.labels?.offline ?? t('session.connection.offline'),
        recover: props.labels?.recover ?? t('session.connection.recover')
    }
    const [initialRecoveryGraceElapsed, setInitialRecoveryGraceElapsed] = useState(
        () => connection?.health !== 'recovering'
    )
    useEffect(() => {
        if (initialRecoveryGraceElapsed) return
        if (connection?.health !== 'recovering') {
            setInitialRecoveryGraceElapsed(true)
            return
        }
        const timer = window.setTimeout(() => setInitialRecoveryGraceElapsed(true), 3_000)
        return () => window.clearTimeout(timer)
    }, [connection?.health, initialRecoveryGraceElapsed])
    const recover = useCallback(() => {
        if (!connection || connection.health === 'recovering') {
            return
        }
        void connection.recover()
    }, [connection])
    if (
        !connection
        || connection.health === 'connected'
        || (connection.health === 'recovering' && !initialRecoveryGraceElapsed)
    ) {
        return null
    }

    const presentation = connection.health === 'degraded'
        ? {
            label: labels.degraded,
            icon: <SessionConnectionIcon health={connection.health} />,
            iconClass: 'text-amber-500'
        }
        : connection.health === 'recovering'
            ? {
                label: labels.recovering,
                icon: <SessionConnectionIcon health={connection.health} />,
                iconClass: 'text-amber-500'
            }
            : {
                label: labels.offline,
                icon: <SessionConnectionIcon health={connection.health} />,
                iconClass: 'text-red-500'
            }
    const lastUpdated = formatConnectionLastUpdated(connection.lastUpdatedAt)
    const updatedLabel = lastUpdated ? t('session.connection.lastUpdated', { time: lastUpdated }) : null
    const actionLabel = connection.health === 'recovering'
        ? presentation.label
        : `${presentation.label} · ${labels.recover}${updatedLabel ? ` · ${updatedLabel}` : ''}`

    const testId = props.testId ?? 'session-connection-recovery'

    return (
        <div
            data-testid={`${testId}-float`}
            data-last-updated-at={connection.lastUpdatedAt ?? undefined}
            className={`pointer-events-none absolute inset-x-0 top-[calc(var(--app-safe-area-top)+4.75rem)] z-30 flex justify-end ${SESSION_HEADER_RAIL_CLASS}`}
        >
            <button
                type="button"
                onClick={recover}
                disabled={connection.health === 'recovering'}
                data-testid={testId}
                className="pointer-events-auto touch-manipulation relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--app-fg)_14%,var(--app-bg))] bg-[var(--app-bg)] shadow-[0_3px_12px_rgba(15,23,42,0.05)] transition-colors hover:border-[var(--app-hint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] disabled:cursor-wait dark:shadow-[0_3px_12px_rgba(0,0,0,0.20)]"
                aria-label={actionLabel}
                title={actionLabel}
                aria-busy={connection.health === 'recovering' || undefined}
            >
                <span className={presentation.iconClass}>{presentation.icon}</span>
            </button>
        </div>
    )
}

/** SHAPI-session adapter for the shared detail-page connection control. */
export function SessionConnectionRecoveryControl(props: {
    labels?: Partial<SessionConnectionStatusLabels>
    testId?: string
} = {}) {
    const connection = useSessionConnection()
    return <SessionConnectionStatusControl connection={connection} labels={props.labels} testId={props.testId} />
}

/** Shared floating header shell for normal and external Codex session details. */
export function FloatingSessionHeader(props: {
    onBack: () => void
    backLabel?: string
    title: string
    onInspect?: (identity: SessionIdentity, trigger: HTMLButtonElement) => void
    inspecting?: boolean
    inspectorId?: string
    sessionId?: string
    details?: readonly SessionHeaderDetail[]
    detailsRef?: SessionHeaderDetailsRef
    detailsRevision?: string
    onRename?: () => void
    quickSwitch?: SessionQuickSwitch
    actions?: ReactNode
    floating?: boolean
}) {
    // In Telegram, don't render header (Telegram provides its own).
    if (isTelegramApp()) {
        return null
    }

    // A small visual minimum keeps the title clear of the top edge when a
    // standalone WebKit viewport reports a zero inset. On notched devices the
    // browser-provided inset remains the source of truth.
    const headerTopInsetClass = SESSION_DETAIL_HEADER_SAFE_AREA_CLASS
    // The message viewport intentionally scrolls under this transparent
    // shell. Only visible controls receive hits: the empty transparent area
    // must continue sending a vertical pan to the conversation below.
    const headerShellClass = props.floating
        ? `pointer-events-none absolute inset-x-0 top-0 z-40 isolate ${headerTopInsetClass}`
        : headerTopInsetClass
    // The full-width title-bar shell is transparent. Its compact controls
    // deliberately keep their own solid surface for legibility.
    const headerSurfaceClass = 'border-[color-mix(in_srgb,var(--app-fg)_14%,var(--app-bg))] bg-[var(--app-bg)]'
    const headerElevationClass = 'shadow-[0_3px_12px_rgba(15,23,42,0.05)] dark:shadow-[0_3px_12px_rgba(0,0,0,0.20)]'

    return (
        <div
            className={`${headerShellClass} session-header-shell`}
            style={mobileLayoutHeaderShellStyle}
            data-testid={MOBILE_LAYOUT_CONTRACT.header.testId}
            data-mobile-layout-contract={MOBILE_LAYOUT_CONTRACT.header.state}
        >
            <div className={SESSION_DETAIL_HEADER_ROW_CLASS} data-testid="session-header-row">
                <div
                    data-testid="session-header-controls"
                    className={`pointer-events-auto flex h-11 min-w-0 items-center gap-0 rounded-full border pl-1 pr-5 ${headerSurfaceClass} ${headerElevationClass}`}
                >
                    <SessionHeaderBackButton onBack={props.onBack} label={props.backLabel} quickSwitch={props.quickSwitch} />
                    <SessionTitleDetails
                        title={props.title}
                        onInspect={props.onInspect}
                        inspecting={props.inspecting}
                        inspectorId={props.inspectorId}
                        sessionId={props.sessionId}
                        details={props.details}
                        detailsRef={props.detailsRef}
                        detailsRevision={props.detailsRevision}
                        onRename={props.onRename}
                    />
                    {props.quickSwitch?.menu}
                </div>

                {props.actions ? (
                    <div className="relative ml-auto flex shrink-0 items-center gap-1">
                        {props.actions}
                    </div>
                ) : null}
            </div>
        </div>
    )
}

/**
 * The floating header only needs connection state. Keeping this deliberately
 * narrow means a streaming token/usage update cannot invalidate the memoized
 * header just because the chat body has new derived metadata.
 */
export type SessionHeaderStatus = Pick<
    StatusBarProps,
    'active' | 'thinking' | 'agentState' | 'backgroundTaskCount' | 'voiceStatus'
>

function getStatusDotClass(status?: SessionHeaderStatus): string {
    if (!status) return 'hidden'
    const hasPermissions = status.agentState?.requests && Object.keys(status.agentState.requests).length > 0
    if (!status.active) return 'bg-[#999]'
    if (status.voiceStatus === 'connecting' || status.thinking || (status.backgroundTaskCount ?? 0) > 0) return 'bg-[#007AFF] animate-pulse'
    if (hasPermissions) return 'bg-[#FF9500] animate-pulse'
    return 'bg-[#34C759]'
}

function clampPercent(value: number): number {
    return Math.max(0, Math.min(100, value))
}

function formatLimitDuration(window: CodexSubscriptionLimitWindow | null, t: Translator): string {
    const duration = window?.windowDurationMins
    if (!duration || duration <= 0) {
        return t('session.header.codexLimits.limit')
    }
    if (duration === 300) {
        return t('session.header.codexLimits.duration.fiveHours')
    }
    if (duration >= 7 * 24 * 60) {
        const days = Math.round(duration / (24 * 60))
        return t('session.header.codexLimits.duration.days', { value: days })
    }
    if (duration >= 60) {
        const hours = duration / 60
        return t('session.header.codexLimits.duration.hours', {
            value: Number.isInteger(hours) ? hours : hours.toFixed(1)
        })
    }
    return t('session.header.codexLimits.duration.minutes', { value: duration })
}

function formatLimitWindow(window: CodexSubscriptionLimitWindow | null, t: Translator): string | null {
    if (!window) {
        return null
    }
    return `${formatLimitDuration(window, t)} ${Math.round(100 - clampPercent(window.usedPercent))}%`
}

function formatLimitUpdatedAt(updatedAt: number | null | undefined, locale: string): string | null {
    if (!updatedAt) {
        return null
    }
    const timestamp = updatedAt > 1_000_000_000_000 ? updatedAt : updatedAt * 1000
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) {
        return null
    }
    return date.toLocaleTimeString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit'
    })
}

function getRemainingPercent(window: CodexSubscriptionLimitWindow): number {
    return Math.round(100 - clampPercent(window.usedPercent))
}

function getLimitPercentClass(remainingPercent: number | null): string {
    if (remainingPercent === null) {
        return 'text-[var(--app-hint)]'
    }
    if (remainingPercent <= 10) {
        return 'text-red-500'
    }
    if (remainingPercent <= 25) {
        return 'text-orange-500'
    }
    return 'text-[var(--app-hint)]'
}

function isDisplayableLimitWindow(window: CodexSubscriptionLimitWindow | null | undefined): window is CodexSubscriptionLimitWindow {
    return window != null && Number.isFinite(window.usedPercent)
}

function getDisplayLimitWindows(limits: CodexSubscriptionLimits | null): CodexSubscriptionLimitWindow[] {
    const windows = [limits?.primary, limits?.secondary]
        .filter(isDisplayableLimitWindow)

    const fiveHourWindow = windows.find((window) => window.windowDurationMins === 300)
    const weeklyWindow = windows.find((window) => (window.windowDurationMins ?? 0) >= 7 * 24 * 60)
    if (fiveHourWindow || weeklyWindow) {
        return [fiveHourWindow, weeklyWindow]
            .filter((window): window is CodexSubscriptionLimitWindow => Boolean(window))
    }

    return windows.sort((a, b) => (a.windowDurationMins ?? Number.MAX_SAFE_INTEGER) - (b.windowDurationMins ?? Number.MAX_SAFE_INTEGER))
}

function formatResetAt(resetsAt: number | null, locale: string): string | null {
    if (!resetsAt) {
        return null
    }
    const timestamp = resetsAt > 1_000_000_000_000 ? resetsAt : resetsAt * 1000
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) {
        return null
    }
    return date.toLocaleString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}


export function useSessionHeaderQuota(props: {
    sessionKey: string
    enabled?: boolean
    limits: CodexSubscriptionLimits | null
    isFetching: boolean
    error: string | null
    account?: CodexUsageAccount | null
    usage?: CodexTokenUsage | null
    model?: string | null
    onOpen?: () => void
    onReset?: (request: CodexResetRequest) => Promise<CodexResetResult>
    onRefresh?: () => void
}) {
    const { t, locale } = useTranslation()
    const mobile = useMobileSheet()
    const [openedFor, setOpenedFor] = useState<string | null>(null)
    const open = openedFor === props.sessionKey
    useEffect(() => { setOpenedFor(null) }, [props.sessionKey])
    const setOpen = (value: boolean) => setOpenedFor(value ? props.sessionKey : null)
    const show = () => {
        if (!props.isFetching) props.onOpen?.()
        setOpen(true)
    }
    if (props.enabled === false || (!props.limits && !props.usage && !props.account && !props.error && !open)) return null
    const windows = getDisplayLimitWindows(props.limits)
    const text = windows.map((window) => formatLimitWindow(window, t)).filter(Boolean).join(' · ')
    const rows = windows.map((window) => ({
        label: formatLimitDuration(window, t),
        remaining: getRemainingPercent(window),
        resetAt: formatResetAt(window.resetsAt, locale)
    }))
    const resetDetails = windows
        .map((window) => {
            const resetAt = formatResetAt(window.resetsAt, locale)
            const used = Math.round(clampPercent(window.usedPercent))
            const remaining = getRemainingPercent(window)
            const summary = t('session.header.codexLimits.summary', {
                window: formatLimitDuration(window, t),
                remaining,
                used
            })
            return resetAt
                ? t('session.header.codexLimits.summaryWithReset', { summary, time: resetAt })
                : summary
        })
        .filter(Boolean)
        .join('\n')
    const title = props.error
        ? t('usage.refreshFailed')
        : resetDetails || t('session.header.codexLimits.title')
    const updatedAt = formatLimitUpdatedAt(props.limits?.updatedAt, locale)

    const description = text ? t('session.header.codexLimits.aria', { summary: text }) : t('session.header.codexLimits.title')
    // Whichever quota runs out first blocks the next request.
    const remaining = mobile && rows.length ? Math.min(...rows.map(row => row.remaining)) : null
    const badge = <>
        {!mobile && <div className="pointer-events-auto relative shrink-0">
            <button
                type="button"
                onClick={show}
                className={[
                    'flex h-11 min-w-[50px] flex-col items-start justify-center gap-1 rounded-full border border-[var(--app-border)] bg-[var(--app-bg)] px-2 text-[11px] font-semibold leading-none tabular-nums text-[var(--app-hint)] transition-colors hover:border-[var(--app-hint)] hover:text-[var(--app-fg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]',
                    props.isFetching ? 'opacity-60' : ''
                ].filter(Boolean).join(' ')}
                title={title}
                aria-label={description}
                aria-haspopup="dialog"
                aria-expanded={open}
            >
                {rows.length === 0 ? <span>{t('session.header.codexLimits.title')}</span> : null}
                {rows.map((row) => (
                    <span key={row.label} className="grid grid-cols-[auto_auto] items-center gap-x-1.5">
                        <span className="text-[var(--app-fg)]">{row.label}</span>
                        <span className={getLimitPercentClass(row.remaining)}>
                            {row.remaining === null ? '--' : `${row.remaining}%`}
                        </span>
                    </span>
                ))}
            </button>
        </div>}
        <CodexUsageDrawer key={props.sessionKey} open={open} onOpenChange={setOpen} account={props.account} usage={props.usage} model={props.model}
            rows={rows} updatedAt={updatedAt} isFetching={props.isFetching} error={props.error}
            resetBank={props.limits?.resetBank} onReset={props.onReset} onRefresh={props.onRefresh} />
    </>
    return { badge, remaining, menu: mobile ? { summary: text, description, show } : undefined }
}

export function SessionHeaderActions(props: {
    memory?: ReactNode
    quota: ReturnType<typeof useSessionHeaderQuota>
    menuRef: React.RefObject<HTMLButtonElement | null>
    menuId: string
    open: boolean
    toggle: () => void
    testId?: string
    children: ReactNode
}) {
    const { t } = useTranslation()
    const remaining = props.quota?.remaining ?? null
    const critical = remaining !== null && remaining <= 10
    const tone = critical ? 'text-red-500' : remaining !== null && remaining <= 20 ? 'text-orange-500' : 'text-[var(--app-link)]'
    return <>
        {props.quota?.badge}
        <button type="button" ref={props.menuRef} onClick={props.toggle} data-testid={props.testId}
            aria-haspopup="menu" aria-expanded={props.open} aria-controls={props.open ? props.menuId : undefined}
            aria-label={t('session.more')} aria-description={props.quota?.menu?.description}
            title={t('session.more')}
            className="pointer-events-auto relative flex h-11 min-w-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-[var(--app-bg)] text-[var(--app-hint)] shadow-[0_3px_12px_rgba(15,23,42,0.05)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--app-fg)_14%,var(--app-bg))] transition-colors hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] dark:shadow-[0_3px_12px_rgba(0,0,0,0.20)]">
            {critical && <span aria-hidden className="pl-3 text-xs font-semibold tabular-nums text-red-500">{remaining}%</span>}
            <span className="relative grid size-11 place-items-center">
                {remaining !== null && <svg aria-hidden="true" viewBox="0 0 40 40" data-testid="session-quota-ring"
                    className={`pointer-events-none absolute size-10 -rotate-90 ${tone}`} fill="none" strokeWidth="2.5">
                    <circle cx="20" cy="20" r="17" stroke="var(--app-hint)" opacity=".18" />
                    <circle cx="20" cy="20" r="17" stroke="currentColor" pathLength="100"
                        strokeDasharray="100" strokeDashoffset={100 - remaining} strokeLinecap={remaining ? 'round' : 'butt'}
                        className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300" />
                </svg>}
                {props.children}
            </span>
        </button>
        {props.memory && <div hidden={props.open} className="pointer-events-none absolute right-0 top-full w-11">
            {props.memory}
        </div>}
    </>
}

export const SessionHeader = memo(function SessionHeader(props: {
    memory?: ReactNode
    onMcpStats?: () => void
    onPipelineShown?: () => void
    quickSwitch?: SessionQuickSwitch
    session: Session
    onBack: () => void
    onRefresh?: () => void
    refreshPending?: boolean
    onToggleFiles?: () => void
    filesActive?: boolean
    onToggleOutline?: () => void
    outlineActive?: boolean
    api: ApiClient | null
    onSessionDeleted?: () => void
    onSessionReopened?: (newSessionId: string) => void
    onCreateSideSession?: () => void
    sideSessionPending?: boolean
    onSendSlashCommand?: (command: string) => Promise<void>
    resetContextDisabled?: boolean
    onCreateMonitor?: () => void
    onHandoff?: () => void
    onOpenSchedules?: () => void
    onOpenRules?: () => void
    onInspect?: (identity: SessionIdentity, trigger: HTMLButtonElement) => void
    inspecting?: boolean
    inspectorId?: string
    status?: SessionHeaderStatus
    floating?: boolean
}) {
    const { t } = useTranslation()
    const { session, api, onSessionDeleted, onSessionReopened } = props
    const groupsQuery = useSessionGroups(api)
    const labelsQuery = useSessionLabels(api)
    const groupSource = useMemo(() => ({ type: 'managed' as const, sessionId: session.id }), [session.id])
    const nativeGroupAlias = useMemo(() => session.metadata?.machineId && session.metadata?.codexSessionId
        ? { type: 'native-codex' as const, machineId: session.metadata.machineId, codexSessionId: session.metadata.codexSessionId }
        : null, [session.metadata?.machineId, session.metadata?.codexSessionId])
    const sessionGroup = resolveSessionGroup(groupsQuery.data, groupSource, nativeGroupAlias)
    const sessionLabel = resolveSessionLabel(labelsQuery.data, groupSource, nativeGroupAlias)
    const [groupOpen, setGroupOpen] = useState(false)
    const [labelOpen, setLabelOpen] = useState(false)
    const [dingTalkOpen, setDingTalkOpen] = useState(false)
    const [pipelinesOpen, setPipelinesOpen] = useState(false)
    const [zenOpen, setZenOpen] = useState(false)
    const [wechatOpen, setWechatOpen] = useState(false)
    const openGroup = useCallback(() => setGroupOpen(true), [])
    const openLabel = useCallback(() => setLabelOpen(true), [])
    const [exportOpen, setExportOpen] = useState(false)
    const openExport = useCallback(() => setExportOpen(true), [])
    const title = useMemo(() => getSessionDisplayTitle(session), [session])
    const projectPath = useMemo(() => getSessionProjectPath(session), [session])
    // A worktree session must act on its actual checkout, while the title
    // details may still show the stable project base path.
    const gitProjectPath = session.metadata?.path ?? projectPath
    const machineId = session.metadata?.machineId ?? null
    const git = useMachineGitBranch(
        api,
        machineId,
        gitProjectPath,
        true,
        { refetchInterval: false }
    )
    const sessionDetails = useMemo(() => buildSessionHeaderDetails({
        group: sessionGroup,
        onSetGroup: api ? openGroup : undefined,
        label: sessionLabel,
        onSetLabel: api ? openLabel : undefined,
        onExport: api ? openExport : undefined,
        title,
        sessionId: session.id,
        codexSessionId: session.metadata?.codexSessionId,
        codexCliVersion: session.metadata?.codexCliVersion,
        codexSwitchState: session.active ? session.metadata?.codexSwitchState : null,
        recordedVersion: !session.active,
        projectPath,
        lastActivityAt: session.updatedAt,
        agentFlavor: session.metadata?.flavor,
        model: session.model,
        reasoning: session.modelReasoningEffort,
        effort: session.effort,
        serviceTier: session.serviceTier,
        permissionMode: session.permissionMode,
        collaborationMode: session.collaborationMode
    }, t), [
        sessionGroup, sessionLabel, api, openGroup, openLabel, openExport,
        projectPath,
        session.collaborationMode,
        session.effort,
        session.id,
        session.metadata?.codexSessionId,
        session.metadata?.codexCliVersion,
        session.metadata?.codexSwitchState,
        session.active,
        session.metadata?.flavor,
        session.model,
        session.modelReasoningEffort,
        session.permissionMode,
        session.serviceTier,
        session.updatedAt,
        t,
        title
    ])
    // The parent must still react to normal session state for menus/status,
    // but the high-frequency `updatedAt` snapshot stays behind this stable
    // ref. SessionTitleDetails only renders when the person opens it or a
    // meaningful title/detail field changes.
    const sessionDetailsRef = useRef<readonly SessionHeaderDetail[]>(sessionDetails)
    sessionDetailsRef.current = sessionDetails
    const sessionDetailsRevision = [
        sessionGroup?.id ?? '', sessionGroup?.name ?? '', sessionGroup?.emoji ?? '', sessionLabel ?? '',
        session.id,
        session.metadata?.codexSessionId ?? '',
        session.metadata?.codexCliVersion ?? '',
        session.metadata?.codexSwitchState ?? '',
        session.active,
        projectPath ?? '',
        session.metadata?.flavor ?? '',
        session.model ?? '',
        session.modelReasoningEffort ?? '',
        session.effort ?? '',
        session.serviceTier ?? '',
        session.permissionMode ?? '',
        session.collaborationMode ?? '',
        api ? 'export' : ''
    ].join('\u0000')


    const [menuOpen, setMenuOpen] = useState(false)
    const zenCandidate = !!api && session.metadata?.flavor === 'codex' && session.metadata.controlOwner !== 'external'
        && !session.metadata.monitorSession && session.metadata.lifecycleState !== 'imported' && session.metadata.lifecycleState !== 'archived'
    const zenStatus = useZenTaoStatus(api, menuOpen && zenCandidate)
    const canLinkZenTao = zenCandidate && zenStatus.isSuccess && !zenStatus.isFetching
        && zenStatus.data.configured && zenStatus.data.enabled
    const menuId = useId()
    const menuAnchorRef = useRef<HTMLButtonElement | null>(null)
    const [renameOpen, setRenameOpen] = useState(false)
    const [archiveOpen, setArchiveOpen] = useState(false)
    const [releaseControlOpen, setReleaseControlOpen] = useState(false)
    const [resetContextOpen, setResetContextOpen] = useState(false)
    const [resetContextPending, setResetContextPending] = useState(false)
    const [deleteOpen, setDeleteOpen] = useState(false)
    const sendResetContext = async () => {
        if (!props.onSendSlashCommand || props.resetContextDisabled) throw new Error(t('dialog.resetContext.unavailable'))
        setResetContextPending(true)
        try {
            await props.onSendSlashCommand('/clear')
        } catch {
            throw new Error(t('dialog.resetContext.sendFailed'))
        } finally {
            setResetContextPending(false)
        }
    }
    const repositories = getGitRepositories(gitProjectPath, git)
    const [gitChooserSessionId, setGitChooserSessionId] = useState<string | null>(null)
    // CLI handoffs only open the existing owner panels; never pre-confirm a mutation.
    useEffect(() => {
        const url = new URL(window.location.href)
        if (!url.pathname.endsWith('/sessions/' + encodeURIComponent(session.id))) return
        const panel = url.searchParams.get('cliPanel')
        if (panel === 'pipeline') setPipelinesOpen(true)
        else if (panel === 'repo') setGitChooserSessionId(session.id)
        else return
        url.searchParams.delete('cliPanel')
        window.history.replaceState(window.history.state, '', url)
    }, [session.id])
    const [selectedGit, setSelectedGit] = useState<{ sessionId: string; cwd: string } | null>(null)
    const openGitBranches = (cwd: string) => {
        setGitChooserSessionId(null)
        setSelectedGit({ sessionId: session.id, cwd })
    }
    const openGit = () => {
        if (repositories.length === 1) openGitBranches(repositories[0].cwd)
        else setGitChooserSessionId(session.id)
    }

    const { archiveSession, releaseSessionControl, reopenSession, renameSession, deleteSession, isPending } = useSessionActions(
        api,
        session.id,
        session.metadata?.flavor ?? null
    )
    const codexLimitsState = useCodexSubscriptionLimits({
        api,
        sessionId: session.id,
        model: session.model ?? null,
        provider: session.metadata?.codexModelProvider,
        enabled: session.active && session.metadata?.flavor === 'codex',
        thinking: props.status?.thinking ?? session.thinking
    })
    const quota = useSessionHeaderQuota({
        sessionKey: session.id,
        enabled: session.metadata?.flavor === 'codex',
        ...codexLimitsState,
        usage: session.metadata?.codexTokenUsage,
        model: session.model,
        onReset: session.active ? codexLimitsState.reset : undefined,
        onOpen: codexLimitsState.refresh,
        onRefresh: () => { codexLimitsState.refresh(); props.onRefresh?.() }
    })
    const [reopenError, setReopenError] = useState<string | null>(null)

    const handleDelete = async () => {
        await deleteSession()
        onSessionDeleted?.()
    }

    const handleReopen = async () => {
        setReopenError(null)
        try {
            const result = await reopenSession()
            if (result.sessionId && result.sessionId !== session.id) {
                onSessionReopened?.(result.sessionId)
            }
        } catch (error) {
            setReopenError(formatReopenError(error))
        }
    }

    const canReleaseControl = session.active
        && session.metadata?.flavor === 'codex'
        && session.metadata.startedFromRunner === true
        && session.metadata.controlOwner !== 'external'
        && session.agentState?.controlledByUser !== true

    // Keep the normal-session Telegram behavior unchanged: Telegram provides
    // its own header and must not receive the normal action menu either.
    if (isTelegramApp()) {
        return null
    }

    return (
        <>
            <FloatingSessionHeader
                onBack={props.onBack}
                onInspect={props.onInspect}
                inspecting={props.inspecting}
                inspectorId={props.inspectorId}
                title={title}
                sessionId={session.id}
                detailsRef={sessionDetailsRef}
                detailsRevision={sessionDetailsRevision}
                onRename={() => setRenameOpen(true)}
                quickSwitch={props.quickSwitch}
                floating={props.floating}
                actions={(
                    <SessionHeaderActions quota={quota} menuRef={menuAnchorRef} menuId={menuId} open={menuOpen}
                        memory={props.memory}
                        toggle={() => setMenuOpen(open => !open)}>
                        <AgentFlavorStatusIcon flavor={session.metadata?.flavor ?? 'claude'} className="h-5 w-5 shrink-0"
                            showStatus={Boolean(props.status)} statusClassName={getStatusDotClass(props.status)} />
                    </SessionHeaderActions>
                )}
            />

            <SessionGroupDrawer key={session.id} api={api} source={groupSource} nativeAlias={nativeGroupAlias} open={groupOpen} onOpenChange={setGroupOpen} />
            <SessionLabelDialog api={api} source={groupSource} nativeAlias={nativeGroupAlias} currentLabel={sessionLabel} open={labelOpen} onOpenChange={setLabelOpen} />
            {api && zenOpen && <Suspense fallback={null}><SessionBinding key={session.id} sessionId={session.id} close={() => setZenOpen(false)} /></Suspense>}
            {api && wechatOpen ? <WechatSetupDrawer key={session.id} api={api} sessionId={session.id} close={() => setWechatOpen(false)} /> : null}
            {api && dingTalkOpen ? <DingTalkBindingDialog key={session.id} api={api} sessionId={session.id} close={() => setDingTalkOpen(false)} /> : null}
            <SessionActionMenu
                key={JSON.stringify([session.id, machineId, session.metadata?.path])}
                database={api && machineId && session.metadata?.path ? { api, machineId, cwd: session.metadata.path } : undefined}
                usage={quota?.menu}
                onMcpStats={props.onMcpStats}
                vpn={api && machineId ? { api, machineId } : undefined}
                isOpen={menuOpen}
                onClose={() => setMenuOpen(false)}
                sessionActive={session.active}
                onGitBranches={machineId && repositories.length > 0 ? openGit : undefined}
                onArchive={() => setArchiveOpen(true)}
                onReleaseControl={canReleaseControl ? () => setReleaseControlOpen(true) : undefined}
                releaseControlDisabled={isPending || (props.status?.thinking ?? session.thinking)}
                onReopen={handleReopen}
                onDelete={() => setDeleteOpen(true)}
                onToggleFiles={props.onToggleFiles}
                filesActive={props.filesActive}
                onCreateSideSession={props.onCreateSideSession}
                sideSessionPending={props.sideSessionPending}
                onResetContext={props.onSendSlashCommand || props.resetContextDisabled ? () => setResetContextOpen(true) : undefined}
                resetContextDisabled={resetContextPending || props.resetContextDisabled}
                onLinkZenTao={canLinkZenTao ? () => setZenOpen(true) : undefined}
                onOpenPipelines={api && machineId && gitProjectPath ? () => setPipelinesOpen(true) : undefined}
                onHandoff={props.onHandoff}
                onOpenSchedules={props.onOpenSchedules}
                onOpenRules={props.onOpenRules}
                onCreateMonitor={props.onCreateMonitor}
                onConfigureDingTalk={api && props.onCreateMonitor ? () => setDingTalkOpen(true) : undefined}
                onConfigureWechat={api && session.active && session.metadata?.flavor === 'codex' && session.metadata.controlOwner !== 'external'
                    && session.agentState?.controlledByUser === false ? () => setWechatOpen(true) : undefined}
                anchorRef={menuAnchorRef}
                menuId={menuId}
            />

            {api && pipelinesOpen ? <SessionPipelineOverview key={session.id} project={session.metadata}
                api={api} sessionId={session.id} close={() => setPipelinesOpen(false)} onShown={props.onPipelineShown} /> : null}

            <GitRepositoriesDrawer api={api} machineId={machineId} cwd={gitProjectPath} git={git}
                repositories={repositories} open={gitChooserSessionId === session.id}
                onOpenChange={(open) => setGitChooserSessionId(open ? session.id : null)} onSelect={openGitBranches}
            />
            {selectedGit?.sessionId === session.id ? (
                <GitBranchesDrawer
                    api={api}
                    machineId={machineId}
                    cwd={selectedGit.cwd}
                    pipelineSessionId={session.id}
                    open
                    onOpenChange={(open) => { if (!open) setSelectedGit(null) }}
                />
            ) : null}

            {reopenError ? (
                <ConfirmDialog
                    isOpen={true}
                    onClose={() => setReopenError(null)}
                    title={t('dialog.reopen.errorTitle')}
                    description={reopenError}
                    confirmLabel={t('dialog.reopen.dismiss')}
                    confirmingLabel={t('dialog.reopen.dismiss')}
                    onConfirm={async () => setReopenError(null)}
                    isPending={false}
                />
            ) : null}

            <RenameSessionDialog
                isOpen={renameOpen}
                onClose={() => setRenameOpen(false)}
                currentName={title}
                onRename={renameSession}
                isPending={isPending}
            />

            <SessionExportDialog
                isOpen={exportOpen}
                onClose={() => setExportOpen(false)}
                session={session}
                api={api}
            />

            <ConfirmDialog
                isOpen={archiveOpen}
                onClose={() => setArchiveOpen(false)}
                title={t('dialog.archive.title')}
                description={t('dialog.archive.description', { name: title })}
                confirmLabel={t('dialog.archive.confirm')}
                confirmingLabel={t('dialog.archive.confirming')}
                onConfirm={archiveSession}
                isPending={isPending}
                destructive
            />

            <ConfirmDialog
                isOpen={releaseControlOpen}
                onClose={() => setReleaseControlOpen(false)}
                title={t('dialog.releaseControl.title')}
                description={t('dialog.releaseControl.description')}
                confirmLabel={t('dialog.releaseControl.confirm')}
                confirmingLabel={t('dialog.releaseControl.confirming')}
                onConfirm={releaseSessionControl}
                isPending={isPending}
            />

            <ConfirmDialog
                isOpen={resetContextOpen}
                onClose={() => { if (!resetContextPending) setResetContextOpen(false) }}
                title={t('dialog.resetContext.title')}
                description={t('dialog.resetContext.description')}
                confirmLabel={t('dialog.resetContext.confirm')}
                confirmingLabel={t('dialog.resetContext.confirming')}
                onConfirm={sendResetContext}
                isPending={resetContextPending}
            />

            <ConfirmDialog
                isOpen={deleteOpen}
                onClose={() => setDeleteOpen(false)}
                title={t('dialog.delete.title')}
                description={t('dialog.delete.description', { name: title })}
                confirmLabel={t('dialog.delete.confirm')}
                confirmingLabel={t('dialog.delete.confirming')}
                onConfirm={handleDelete}
                isPending={isPending}
                destructive
            />
        </>
    )
})

const SessionBinding = lazy(() => import('@/components/zentao/SessionBinding'))
