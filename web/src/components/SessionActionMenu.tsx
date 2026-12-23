import { useOpenRuntime } from './RuntimeFlow/Entry'
import { useWorkspaceSearch } from './WorkspaceSearch/Entry'
import { useOpenViewer } from './CodeViewer/Entry'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import {
    Activity, Bug, Archive, ArrowRightLeft, CalendarClock, Globe, ChevronRight, CodeXml, Database, FolderOpen, Gauge,
    GitBranch, GitFork, Plug, ListTree, LoaderCircle, MessageCircle, MessagesSquare, MonitorOff,
    PanelRightOpen, RefreshCw, RotateCcw, Route, Search, Shield, Trash2, Workflow, Zap, type LucideIcon
} from 'lucide-react'
import type { SessionDatabaseTarget } from './database/SessionDatabase'
import { SystemVpnMenu, type SystemVpnTarget } from '@/components/SystemVpnMenu'
import { useMachines } from '@/hooks/queries/useMachines'
import { useTranslation } from '@/lib/use-translation'

type SessionActionMenuProps = {
    usage?: { summary: string; description: string; show: () => void }
    onMcpStats?: () => void
    vpn?: SystemVpnTarget
    isOpen: boolean
    onClose: () => void
    sessionActive: boolean
    onArchive?: () => void
    onReleaseControl?: () => void
    releaseControlDisabled?: boolean
    onReopen?: () => void
    onDelete?: () => void
    onRefresh?: () => void
    refreshLabel?: string
    refreshPending?: boolean
    onGitBranches?: () => void
    database?: SessionDatabaseTarget
    onFork?: () => void
    forkLabel?: string
    forkPendingLabel?: string
    forkPending?: boolean
    forkDisabled?: boolean
    onToggleFiles?: () => void
    filesActive?: boolean
    onToggleOutline?: () => void
    outlineActive?: boolean
    onCreateSideSession?: () => void
    sideSessionPending?: boolean
    onResetContext?: () => void
    resetContextDisabled?: boolean
    onLinkZenTao?: () => void
    onOpenPipelines?: () => void
    onHandoff?: () => void
    onOpenSchedules?: () => void
    onOpenRules?: () => void
    onCreateMonitor?: () => void
    onConfigureDingTalk?: () => void
    onConfigureWechat?: () => void
    anchorPoint?: { x: number; y: number }
    anchorRef?: RefObject<HTMLButtonElement | null>
    menuId?: string
}

type Action = {
    label: string
    icon: LucideIcon
    run?: () => void
    panel?: 'vpn' | 'proxy'
    pending?: boolean
    disabled?: boolean
    destructive?: boolean
}

type Section = {
    key: string
    label: string
    rows: Action[][]
}

const SessionDatabase = lazy(() => import('./database/SessionDatabase'))
const ProxyNodesMenu = lazy(() => import('./ProxyNodesMenu'))
const showSideSessionAction = false
const enabledItem = '[role="menuitem"]:not(:disabled)'

function available(actions: Action[]) {
    return actions.filter(action => action.run)
}

function actionRows(actions: Action[], columns: number) {
    return Array.from({ length: Math.ceil(actions.length / columns) }, (_, i) =>
        actions.slice(i * columns, (i + 1) * columns))
}

export function SessionActionMenu(props: SessionActionMenuProps) {
    const [databaseOpen, setDatabaseOpen] = useState(false)
    if (databaseOpen && props.database) {
        return <Suspense fallback={null}>
            <SessionDatabase {...props.database} close={() => setDatabaseOpen(false)} />
        </Suspense>
    }
    if (!props.isOpen) return null
    const menu = { ...props, openDatabase: props.database ? () => setDatabaseOpen(true) : undefined }
    return props.vpn ? <MachineSessionMenu {...menu} vpn={props.vpn} /> : <OpenSessionMenu {...menu} />
}

type MenuProps = SessionActionMenuProps & { openDatabase?: () => void }

function MachineSessionMenu(props: MenuProps & { vpn: SystemVpnTarget }) {
    const { machines } = useMachines(props.vpn.api, true)
    const machine = machines.find(item => item.id === props.vpn.machineId)
    return <OpenSessionMenu {...props} key={props.vpn.machineId}
        vpn={machine?.metadata?.systemVpn ? props.vpn : undefined}
        proxy={machine?.metadata?.proxyNodes ? props.vpn : undefined} />
}

function OpenSessionMenu(props: MenuProps & { proxy?: SystemVpnTarget }) {
    const { t } = useTranslation()
    const { anchorPoint, anchorRef, onClose, sessionActive } = props
    const id = useId()
    const menu = useRef<HTMLDivElement>(null)
    const [panel, setPanel] = useState<Action['panel']>()
    const openViewer = useOpenViewer()
    const search = useWorkspaceSearch()
    const runtime = useOpenRuntime()

    const shortcuts = available([
        { label: props.filesActive ? t('session.view.returnToChat') : t('session.title'), icon: props.filesActive ? MessageCircle : FolderOpen, run: props.onToggleFiles },
        { label: t('plugins.viewer'), icon: CodeXml, run: openViewer && props.onToggleFiles ? () => openViewer() : undefined },
        { label: t('session.action.gitBranches'), icon: GitBranch, run: props.onGitBranches },
        { label: t('session.action.database'), icon: Database, run: props.openDatabase },
        { label: 'MCP', icon: Plug, run: props.onMcpStats },
        { label: t('session.action.globalSearch'), icon: Search, run: search },
        { label: t('session.action.runtimeFlow'), icon: Route, run: runtime }
    ])
    const conversation = available([
        { label: props.outlineActive ? t('session.outline.close') : t('session.outline.open'), icon: ListTree, run: props.onToggleOutline },
        { label: props.refreshLabel ?? t('recentCodex.refresh'), icon: RefreshCw, run: props.onRefresh, pending: props.refreshPending },
        {
            label: props.forkPending ? (props.forkPendingLabel ?? props.forkLabel ?? t('recentCodex.forking')) : (props.forkLabel ?? t('session.action.fork')),
            icon: GitFork, run: props.onFork, pending: props.forkPending, disabled: props.forkDisabled
        },
        { label: t('session.action.handoff'), icon: ArrowRightLeft, run: props.onHandoff }
    ])
    const monitor = { label: t('session.action.createMonitor'), icon: Activity, run: props.onCreateMonitor }
    const schedule = { label: t('session.action.schedules'), icon: CalendarClock, run: props.onOpenSchedules }
    const trigger = { label: t('session.action.rules'), icon: Zap, run: props.onOpenRules }
    const workflows = available([
        ...(props.onOpenRules ? [schedule, trigger] : []),
        { label: t('session.action.zenTao'), icon: Bug, run: props.onLinkZenTao },
        { label: t('pipelines.title'), icon: Workflow, run: props.onOpenPipelines },
        monitor,
        ...(!props.onOpenRules ? [schedule] : []),
        { label: t('session.action.sideSession'), icon: PanelRightOpen, run: showSideSessionAction ? props.onCreateSideSession : undefined, pending: props.sideSessionPending }
    ])
    const connections = available([
        { label: t('session.dingtalk.title'), icon: MessageCircle, run: props.onConfigureDingTalk },
        { label: t('settings.wechat.title'), icon: MessagesSquare, run: props.onConfigureWechat },
        { label: t('vpn.title'), icon: Shield, panel: 'vpn', run: props.vpn ? () => setPanel(panel === 'vpn' ? undefined : 'vpn') : undefined },
        { label: t('proxy.title'), icon: Globe, panel: 'proxy', run: props.proxy ? () => setPanel(panel === 'proxy' ? undefined : 'proxy') : undefined }
    ])
    const lifecycle = available([
        ...conversation,
        { label: t('session.action.reopen'), icon: RotateCcw, run: sessionActive ? undefined : props.onReopen },
        { label: t('session.action.resetContext'), icon: RotateCcw, run: props.onResetContext, disabled: props.resetContextDisabled },
        { label: t('session.action.releaseControl'), icon: MonitorOff, run: sessionActive ? props.onReleaseControl : undefined, disabled: props.releaseControlDisabled },
        sessionActive
            ? { label: t('session.action.archive'), icon: Archive, run: props.onArchive, destructive: true }
            : { label: t('session.action.delete'), icon: Trash2, run: props.onDelete, destructive: true }
    ])
    const simple = !!anchorPoint && !shortcuts.length && !workflows.length && !connections.length && !conversation.length
    const sections: Section[] = [
        { key: 'shortcuts', label: t('session.action.workspaceTools'), rows: actionRows(shortcuts, 2) },
        { key: 'workflows', label: t('session.action.workTools'), rows: actionRows(workflows, 2) },
        { key: 'connections', label: t('session.action.connections'), rows: actionRows(connections, 2) },
        { key: 'lifecycle', label: t('session.action.lifecycle'), rows: actionRows(lifecycle, simple ? 1 : 2) }
    ].filter(section => section.rows.length)

    useLayoutEffect(() => {
        const el = menu.current
        if (!el) return
        const viewport = window.visualViewport
        const position = () => {
            const width = viewport?.width ?? window.innerWidth
            const height = viewport?.height ?? window.innerHeight
            const left = viewport?.offsetLeft ?? 0
            const top = viewport?.offsetTop ?? 0
            const gap = 8
            const trigger = anchorRef?.current?.getBoundingClientRect()
            const y = trigger?.bottom ?? anchorPoint?.y ?? top
            const below = top + height - y
            const above = (trigger?.top ?? y) - top
            el.style.maxWidth = `${Math.max(0, width - 2 * gap)}px`
            // Keep the trigger reachable even when the phone is in landscape.
            const availableHeight = trigger ? Math.max(above, below) : height
            el.style.maxHeight = `${Math.max(0, availableHeight - 2 * gap)}px`
            const w = el.offsetWidth
            const h = el.offsetHeight
            const openAbove = below < h + 2 * gap && above > below
            const desiredTop = openAbove ? top + above - h - gap : y + gap
            const desiredLeft = trigger ? trigger.right - w : (anchorPoint?.x ?? left) - w / 2
            el.style.top = `${Math.max(top + gap, Math.min(desiredTop, top + height - h - gap))}px`
            el.style.left = `${Math.max(left + gap, Math.min(desiredLeft, left + width - w - gap))}px`
            el.style.transformOrigin = `${openAbove ? 'bottom' : 'top'} ${trigger ? 'right' : 'center'}`
        }
        position()
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null
        observer?.observe(el)
        window.addEventListener('resize', position)
        viewport?.addEventListener('resize', position)
        viewport?.addEventListener('scroll', position)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', position)
            viewport?.removeEventListener('resize', position)
            viewport?.removeEventListener('scroll', position)
        }
    }, [anchorPoint, anchorRef])

    useLayoutEffect(() => {
        const el = menu.current
        if (el) (el.querySelector<HTMLElement>(enabledItem) ?? el).focus({ preventScroll: true })
    }, [])

    useEffect(() => {
        const outside = (event: PointerEvent) => {
            const target = event.target as Node
            if (!menu.current?.contains(target) && !anchorRef?.current?.contains(target)) onClose()
        }
        const escape = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            onClose()
            anchorRef?.current?.focus({ preventScroll: true })
        }
        document.addEventListener('pointerdown', outside)
        document.addEventListener('keydown', escape)
        return () => {
            document.removeEventListener('pointerdown', outside)
            document.removeEventListener('keydown', escape)
        }
    }, [onClose, anchorRef])

    function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.target instanceof Element && event.target.closest('[data-proxy-panel]')) return
        if (panel === 'proxy' && event.target instanceof Element && event.target.matches('[aria-expanded=true]')
            && (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey))) {
            const first = menu.current?.querySelector<HTMLElement>('[data-proxy-panel] :is(select,button):not(:disabled)')
            if (first) {
                event.preventDefault()
                first.focus()
                return
            }
        }
        if (event.key === 'Tab') {
            onClose()
            anchorRef?.current?.focus({ preventScroll: true })
            return
        }
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        const enabled = buttons.filter(button => !button.disabled)
        const current = buttons.find(button => button === event.target)
        let target: HTMLButtonElement | undefined
        if (event.key === 'Home' || event.key === 'End') {
            target = event.key === 'Home' ? enabled[0] : enabled.at(-1)
        } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
            const rows: HTMLButtonElement[][] = []
            for (const button of buttons) {
                const row = button.closest('[data-menu-row]')
                const last = rows.at(-1)
                if (row && last && last[0].closest('[data-menu-row]') === row) last.push(button)
                else rows.push([button])
            }
            const rowIndex = current ? rows.findIndex(row => row.includes(current)) : -1
            if (!current || rowIndex === -1) {
                target = event.key === 'ArrowUp' ? enabled.at(-1) : enabled[0]
            } else {
                const row = rows[rowIndex]
                const column = row.indexOf(current)
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    const step = event.key === 'ArrowLeft' ? -1 : 1
                    for (let next = column + step; row[next]; next += step) {
                        if (!row[next].disabled) {
                            target = row[next]
                            break
                        }
                    }
                } else {
                    const step = event.key === 'ArrowUp' ? -1 : 1
                    for (let distance = 1; distance <= rows.length; distance++) {
                        const next = rows[(rowIndex + step * distance + rows.length) % rows.length]
                        const aligned = next[Math.min(column, next.length - 1)]
                        target = aligned.disabled ? next.find(button => !button.disabled) : aligned
                        if (target) break
                    }
                }
            }
        } else {
            return
        }
        event.preventDefault()
        target?.focus()
    }

    function item(action: Action) {
        const Icon = action.pending ? LoaderCircle : action.icon
        return (
            <button
                key={action.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-expanded={action.panel ? panel === action.panel : undefined}
                aria-busy={action.pending || undefined}
                disabled={action.disabled || action.pending}
                className={`flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors aria-expanded:bg-[var(--app-subtle-bg)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)] disabled:cursor-not-allowed disabled:opacity-45 ${action.destructive ? 'text-red-600 dark:text-red-400' : ''}`}
                onClick={() => {
                    if (!action.panel) onClose()
                    action.run?.()
                }}
            >
                <Icon size={18} strokeWidth={1.8} aria-hidden="true"
                    className={`shrink-0 ${action.pending ? 'motion-safe:animate-spin' : ''} ${action.destructive ? '' : 'text-[var(--app-hint)]'}`} />
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{action.label}</span>
            </button>
        )
    }

    return (
        <div
            id={props.menuId ?? id}
            ref={menu}
            role="menu"
            tabIndex={-1}
            aria-label={t('session.more')}
            onKeyDown={handleKeyDown}
            className={`fixed z-50 ${simple ? 'w-56' : 'w-[23rem]'} overflow-x-hidden overflow-y-auto overscroll-contain rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] p-2 shadow-xl outline-none motion-safe:animate-menu-pop`}
        >
            {props.usage && <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog"
                aria-label={props.usage.description}
                onClick={() => { onClose(); props.usage?.show() }}
                className="mb-1 flex min-h-11 w-full items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] px-2.5 text-sm font-medium hover:text-[var(--app-link)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]">
                <Gauge size={18} aria-hidden="true" className="shrink-0 text-[var(--app-link)]" />
                {t('session.header.codexLimits.title')}
                <span className="ml-auto text-[13px] tabular-nums text-[var(--app-hint)]">{props.usage.summary}</span>
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-[var(--app-hint)]" />
            </button>}
            {sections.map(section => (
                <div key={section.key} role="group" aria-label={section.label}
                    className="border-[var(--app-divider)] py-1 first:pt-0 last:pb-0 [&+div]:border-t">
                    {!simple && <div aria-hidden className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-[var(--app-hint)]">{section.label}</div>}
                    {section.rows.map((row, index) => (
                        <div key={index} data-menu-row className={`grid gap-1 ${simple ? 'grid-cols-1' : 'grid-cols-2'}`}>
                            {row.map(item)}
                        </div>
                    ))}
                    {section.key === 'connections' && panel === 'proxy' && props.proxy &&
                        <Suspense fallback={<div role="status" className="p-3 text-sm text-[var(--app-hint)]">{t('proxy.loading')}</div>}>
                            <ProxyNodesMenu {...props.proxy} />
                        </Suspense>}
                    {section.key === 'connections' && panel === 'vpn' && props.vpn &&
                        <div className="mt-1 rounded-xl bg-[var(--app-subtle-bg)]">
                            <SystemVpnMenu key={props.vpn.machineId} {...props.vpn} />
                        </div>}
                </div>
            ))}
        </div>
    )
}
