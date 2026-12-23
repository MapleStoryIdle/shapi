import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import {
    ChevronDown, LayoutGrid, MessagesSquare, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, type LucideIcon
} from 'lucide-react'
import { useAppContext } from '@/lib/app-context'
import { readWorkspaceSession } from '@/lib/recent-session-switch'
import { useTranslation } from '@/lib/use-translation'
import { SessionShortcutSettings, shortcuts, useShortcuts, type Shortcut } from './SessionShortcuts'
import { useFeatureLauncher } from './useFeatureLauncher'

const modeKey = 'shapi.desktop.sidebar'
const groups = [
    { label: 'features.work', ids: ['projects', 'tasks', 'automations', 'monitors'] },
    { label: 'desktopNav.capabilities', ids: ['growth', 'skills', 'plugins', 'capabilities'] }
] as const
const entries = new Map<Shortcut['id'], Shortcut>(shortcuts.map(item => [item.id, item]))
const destinations = new Set(['/features', '/boss', '/local-service',
    ...shortcuts.flatMap(item => 'to' in item && item.to ? [item.to] : [])])

function screenMode() {
    if (!window.matchMedia?.('(min-width: 1024px)').matches) return 'mobile'
    return window.matchMedia('(min-width: 1280px)').matches ? 'expanded' : 'compact'
}
function subscribe(notify: () => void) {
    const media = [1024, 1280].map(width => window.matchMedia?.('(min-width: ' + width + 'px)'))
    media.forEach(m => m?.addEventListener('change', notify))
    return () => media.forEach(m => m?.removeEventListener('change', notify))
}

function readMode() {
    try {
        const mode = localStorage.getItem(modeKey)
        if (mode === 'compact' || mode === 'expanded') return mode
    } catch { /* Use the viewport default when storage is unavailable. */ }
    return undefined
}

function activeEntry(path: string, launch: string | undefined, items: Shortcut[]) {
    if (launch && items.some(item => item.id === launch && 'to' in item && item.to === path)) return launch
    let selected = 'features'
    let length = 0
    for (const item of items) {
        if (!('to' in item) || !item.to || ['resources', 'library', 'prediction'].includes(item.id)) continue
        if (item.to.length > length && (path === item.to || path.startsWith(item.to + '/'))) {
            selected = item.id
            length = item.to.length
        }
    }
    return selected
}

function Sidebar({ pathname, wide }: { pathname: string; wide: boolean }) {
    const { t } = useTranslation()
    const { baseUrl, user } = useAppContext()
    const navigate = useNavigate()
    const launch = useLocation({ select: location => location.state.launch })
    const { open, dialog } = useFeatureLauncher()
    const [mode, setMode] = useState(readMode)
    const [folded, setFolded] = useState<string[]>([])
    const expanded = mode ? mode === 'expanded' : wide
    const toggle = t(expanded ? 'desktopNav.collapse' : 'desktopNav.expand')
    const favorites = useShortcuts().filter(item => !['new', 'runner', 'settings'].includes(item.id))
    const pinned = new Set(favorites.map(item => item.id))
    const sections = groups.map(group => ({
        label: group.label,
        items: group.ids.filter(id => !pinned.has(id)).map(id => entries.get(id)!)
    }))
    const footer = [entries.get('runner')!, entries.get('settings')!]
    const current = activeEntry(pathname, launch, [...favorites, ...sections.flatMap(s => s.items), ...footer])

    function toggleWidth() {
        const next = expanded ? 'compact' : 'expanded'
        setMode(next)
        try { localStorage.setItem(modeKey, next) } catch { /* Keep the in-memory choice. */ }
    }

    function resume() {
        const recent = user && readWorkspaceSession(baseUrl, user)
        if (!recent) return void navigate({ to: '/sessions' })
        if (recent.type === 'native-codex') {
            void navigate({ to: '/sessions/codex/$codexSessionId', params: { codexSessionId: recent.sessionId },
                search: { machineId: recent.machineId } })
        } else {
            void navigate({ to: '/sessions/$sessionId', params: { sessionId: recent.sessionId }, search: {} })
        }
    }

    function row(id: string, Icon: LucideIcon, label: string, action: () => void) {
        const color = id === 'new' ? 'bg-[var(--app-button)] text-[var(--app-button-text)] hover:opacity-90'
            : id === current ? 'bg-[var(--app-link)]/10 font-semibold text-[var(--app-link)]'
                : 'hover:bg-[var(--app-subtle-bg)]'
        return <button type="button" key={id} aria-label={label} title={label} onClick={action}
            aria-current={id === current ? 'page' : undefined}
            className={'flex h-10 w-full shrink-0 items-center gap-3 rounded-xl text-sm [@media(max-height:850px)]:h-9 ' + color +
                (expanded ? ' px-3' : ' justify-center')}>
            <Icon aria-hidden size={18} strokeWidth={1.8} className="shrink-0" />
            {expanded && <span className="truncate">{label}</span>}
        </button>
    }
    const shortcut = (item: Shortcut) => row(item.id, item.icon, t(item.label), () => open(item))
    const editLabel = t('features.edit') + ' · ' + t('features.favorites')
    return <>
        <nav aria-label={t('desktopNav.title')} className={'hidden min-h-0 shrink-0 flex-col lg:flex border-r border-[var(--app-divider)] bg-[var(--app-bg)] ' +
            (expanded ? 'w-[220px]' : 'w-[60px]')}>
            <div className={'flex h-[68px] shrink-0 items-center ' + (expanded ? 'justify-between pl-4 pr-2' : 'justify-center')}>
                {expanded && <div className="flex items-center gap-2 font-semibold tracking-wide">
                    <img src="/pwa-64x64.png" alt="" className="size-7" />SHAPI
                </div>}
                <button type="button" onClick={toggleWidth} aria-label={toggle} title={toggle} aria-expanded={expanded}
                    className="grid size-10 place-items-center rounded-xl text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]">
                    {expanded ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
                </button>
            </div>
            <div className="space-y-1 px-2.5 pb-2">
                {shortcut(entries.get('new')!)}
                {row('sessions', MessagesSquare, t('desktopNav.sessions'), resume)}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 [scrollbar-width:thin]">
                <div className="border-t border-[var(--app-divider)] py-2 [@media(max-height:780px)]:py-0.5">
                    <div className={'flex items-center ' + (expanded ? 'justify-between pl-3' : 'justify-center')}>
                        {expanded && <span className="text-xs font-medium text-[var(--app-hint)]">{t('features.favorites')}</span>}
                        <SessionShortcutSettings>{edit => <button type="button" onClick={edit} aria-haspopup="dialog"
                            title={editLabel} aria-label={editLabel}
                            className="grid size-8 place-items-center rounded-lg text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)]">
                            <SlidersHorizontal size={15} aria-hidden />
                        </button>}</SessionShortcutSettings>
                    </div>
                    {favorites.map(shortcut)}
                </div>
                {sections.map(({ label, items }) => {
                    if (!items.length) return null
                    const closed = expanded && folded.includes(label)
                    return <div key={label} className="border-t border-[var(--app-divider)] py-2 [@media(max-height:780px)]:py-0.5">
                        {expanded && <button type="button" aria-expanded={!closed}
                            className="flex h-8 w-full items-center justify-between px-3 text-xs font-medium text-[var(--app-hint)] hover:text-[var(--app-fg)]"
                            onClick={() => setFolded(closed ? folded.filter(k => k !== label) : [...folded, label])}>
                            {t(label)}<ChevronDown size={14} className={closed ? '-rotate-90' : ''} aria-hidden />
                        </button>}
                        {items.filter(item => !closed || item.id === current).map(shortcut)}
                    </div>
                })}
            </div>
            <div className="border-t border-[var(--app-divider)] px-2.5 py-2">
                {row('features', LayoutGrid, t('features.all'), () => void navigate({ to: '/features' }))}
                {footer.map(shortcut)}
            </div>
        </nav>
        {dialog}
    </>
}

function WorkspacePages({ pathname, children }: { pathname: string; children: ReactNode }) {
    const mode = useSyncExternalStore(subscribe, screenMode, () => 'mobile')
    // Keep the same outlet mounted when a window crosses either breakpoint.
    return <div className="contents lg:flex lg:min-h-0 lg:flex-1">
        {mode !== 'mobile' && <Sidebar pathname={pathname} wide={mode === 'expanded'} />}
        <div className="contents lg:flex lg:min-h-0 lg:min-w-0 lg:flex-1 lg:flex-col">{children}</div>
    </div>
}

export function DesktopWorkspace({ pathname, children }: { pathname: string; children: ReactNode }) {
    if (!destinations.has('/' + pathname.split('/')[1])) return children
    return <WorkspacePages pathname={pathname}>{children}</WorkspacePages>
}
