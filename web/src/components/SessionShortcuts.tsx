import { BottomDrawer } from './ui/BottomDrawer'
import { BriefUnread } from './workbench/useBrief'
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
    Activity, ArrowDown, ArrowUp, Bell, BookOpen, Bug, Cable, Check, ChevronDown, Clock3, Cpu, Database,
    FolderOpen, Globe, Kanban, KeyRound, Laptop, LayoutDashboard, ListChecks, MessageSquareText, Mic, Newspaper,
    Plug, Plus, Puzzle, RefreshCw, Settings, Share2, ShieldCheck, Sparkles, Sprout, SquarePen, SquareTerminal, Network,
    Table2, WandSparkles, Workflow
} from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'

export const settingsEntry = { id: 'settings', label: 'settings.title', icon: Settings, to: '/settings' } as const
export const featureGroups = [
    {
        title: 'features.work', icon: LayoutDashboard, color: 'text-[var(--app-link)]',
        items: [
            { id: 'projects', label: 'projects.title', icon: Kanban, to: '/projects' },
            { id: 'tasks', label: 'features.tasks', icon: ListChecks, to: '/tasks' },
            { id: 'daily', label: 'workbench.tab.daily', icon: Newspaper, to: '/daily' },
            { id: 'shares', label: 'features.shares', icon: Share2, to: '/shares' }
        ]
    },
    {
        title: 'features.project', icon: SquareTerminal, color: 'text-teal-700 dark:text-teal-300',
        items: [
            { id: 'browse', label: 'features.browse', icon: FolderOpen, to: '/browse' },
            { id: 'terminal', label: 'plugins.terminal.title', icon: SquareTerminal, to: '/plugins/terminal' },
            { id: 'pipelines', label: 'pipelines.title', icon: Workflow, to: null },
            { id: 'data', label: 'dataView.title', icon: Table2, to: '/plugins/data' }
        ]
    },
    {
        title: 'features.ai', icon: Sparkles, color: 'text-violet-600 dark:text-violet-300',
        items: [
            { id: 'growth', label: 'growth.title', icon: Sprout, to: '/growth' },
            { id: 'skills', label: 'skills.nav', icon: BookOpen, to: '/skills' },
            { id: 'library', label: 'promptLibrary.title', icon: MessageSquareText, to: '/settings' },
            { id: 'prediction', label: 'prediction.title', icon: WandSparkles, to: '/settings' },
            { id: 'voice', label: 'plugins.voice.title', icon: Mic, to: '/plugins/voice' }
        ]
    },
    {
        title: 'automation.title', icon: Clock3, color: 'text-orange-700 dark:text-orange-300',
        items: [
            { id: 'automations', label: 'session.action.schedules', icon: Clock3, to: '/automations' },
            { id: 'rules', label: 'rules.title', icon: Bell, to: '/event-rules' },
            { id: 'monitors', label: 'monitors.title', icon: Activity, to: '/monitors' }
        ]
    },
    {
        title: 'features.tools', icon: Puzzle, color: 'text-cyan-700 dark:text-cyan-300',
        items: [
            { id: 'capabilities', label: 'capabilities.title', icon: Network, to: '/capabilities' },
            { id: 'plugins', label: 'features.plugins', icon: Plug, to: '/plugins' },
            { id: 'cli', label: 'plugins.cli', icon: SquareTerminal, to: '/plugins/cli' },
            { id: 'mcp', label: 'plugins.mcp', icon: Cable, to: '/plugins/mcp' },
            { id: 'api', label: 'features.api', icon: Globe, to: '/plugins/api' },
            { id: 'database', label: 'plugins.database', icon: Database, to: '/plugins/database' },
            { id: 'zentao', label: 'plugins.zentao', icon: Bug, to: '/plugins/zentao' }
        ]
    },
    {
        title: 'features.system', icon: Settings, color: 'text-slate-600 dark:text-slate-300',
        items: [
            { id: 'runner', label: 'features.runner', icon: Laptop, to: '/devices' },
            { id: 'resources', label: 'features.resources', icon: Cpu, to: '/devices' },
            { id: 'credentials', label: 'plugins.credentials', icon: KeyRound, to: '/settings/credentials' },
            { id: 'mfa', label: 'mfa.title', icon: ShieldCheck, to: '/plugins/mfa' },
            settingsEntry
        ]
    }
] as const

export type FeatureEntry = typeof featureGroups[number]['items'][number]
export const shortcuts = [
    { id: 'new', label: 'sessions.new', icon: SquarePen },
    ...featureGroups.flatMap<FeatureEntry>(group => group.items),
    { id: 'refresh', label: 'sessions.refresh', icon: RefreshCw }
] as const
export type Shortcut = typeof shortcuts[number]
const colors = new Map<string, string>(featureGroups.flatMap(group => group.items.map(item => [item.id, group.color] as const)))

export function featureTarget(item: Exclude<FeatureEntry, { to: null }>, featureOrigin: '/sessions' | '/features') {
    const launch = item.id === 'library' || item.id === 'prediction' || item.id === 'resources' ? item.id : undefined
    return { to: item.to, state: { featureOrigin, launch } }
}
const defaults = 'new,daily,pipelines'
const limit = 6
const storageKey = 'shapi.session-shortcuts'
let fallback: string | undefined

function read() {
    if (fallback !== undefined) return fallback
    try {
        return localStorage.getItem(storageKey) ?? defaults
    } catch {
        return defaults
    }
}

function subscribe(onChange: () => void) {
    const storage = (event: StorageEvent) => {
        if (event.key === storageKey || event.key === null) onChange()
    }
    window.addEventListener('storage', storage)
    window.addEventListener(storageKey, onChange)
    return () => {
        window.removeEventListener('storage', storage)
        window.removeEventListener(storageKey, onChange)
    }
}

export function useShortcuts() {
    const keys = useSyncExternalStore(subscribe, read, () => defaults)
    return [...new Set(keys.split(','))].flatMap(id => shortcuts.find(entry => entry.id === id) ?? []).slice(0, limit)
}

function save(selected: readonly Shortcut[]) {
    const value = selected.map(entry => entry.id).join(',')
    try {
        localStorage.setItem(storageKey, value)
        fallback = undefined
    } catch {
        fallback = value
    }
    window.dispatchEvent(new Event(storageKey))
}

export function SessionShortcuts({ onAction }: { onAction: (id: Shortcut['id']) => void }) {
    const { t } = useTranslation()
    const selected = useShortcuts()
    const unread = useContext(BriefUnread)
    const stripRef = useRef<HTMLDivElement>(null)
    const selection = selected.map(entry => entry.id).join(',')

    useLayoutEffect(() => {
        const strip = stripRef.current
        if (!strip) return
        const updateEdges = () => {
            const left = strip.scrollLeft > 1
            const right = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1
            strip.style.maskImage = left || right
                ? `linear-gradient(to right, ${left ? 'transparent, black 20px' : 'black'}, ${right ? 'black calc(100% - 20px), transparent' : 'black'})`
                : ''
        }
        const measure = () => {
            // Always measure the full row, even when only the icons are visible.
            strip.removeAttribute('data-compact')
            strip.toggleAttribute('data-compact', strip.scrollWidth > strip.clientWidth)
            updateEdges()
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(strip)
        strip.addEventListener('scroll', updateEdges, { passive: true })
        document.fonts?.addEventListener('loadingdone', measure)
        return () => {
            observer.disconnect()
            strip.removeEventListener('scroll', updateEdges)
            document.fonts?.removeEventListener('loadingdone', measure)
        }
    }, [selection, t])

    if (!selected.length) return null
    return <nav aria-label={t('shortcuts.title')} data-testid="session-shortcuts"
        className="mx-auto w-full max-w-[680px] px-4">
        <div ref={stripRef} className="group/strip flex flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain [scrollbar-width:none] data-[compact]:gap-0 [&::-webkit-scrollbar]:hidden">
            {selected.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" onClick={() => onAction(id)} aria-label={t(label)} title={t(label)}
                    className="flex h-11 shrink-0 items-center justify-center rounded-full outline-offset-[-2px] hover:opacity-80 active:opacity-65 group-data-[compact]/strip:w-11 group-data-[compact]/strip:grow">
                    <span className={`relative inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-medium group-data-[compact]/strip:px-2 ${id === 'new'
                        ? 'bg-[var(--app-button)] text-[var(--app-button-text)]'
                        : 'bg-[var(--app-subtle-bg)] text-[var(--app-fg)]'}`}>
                        {id === 'daily' && unread && <span aria-hidden className="absolute right-0 top-0 size-2 rounded-full bg-red-500" />}
                        <Icon aria-hidden className={`size-4 group-data-[compact]/strip:size-[18px] ${id === 'new' ? '' : colors.get(id) ?? 'text-[var(--app-link)]'}`} strokeWidth={1.8} />
                        <span className="group-data-[compact]/strip:hidden">{t(id === 'new' ? 'shortcuts.new' : label)}</span>
                    </span>
                </button>
            ))}
        </div>
    </nav>
}

export function SessionShortcutSettings({ children }: { children?: (edit: () => void, canAdd: boolean) => ReactNode }) {
    const { t } = useTranslation()
    const selected = useShortcuts()
    const [open, setOpen] = useState(false)
    function move(index: number, offset: number) {
        const next = [...selected]
        const [item] = next.splice(index, 1)
        next.splice(index + offset, 0, item)
        save(next)
    }
    const groups = [
        { title: 'features.favorites', items: selected },
        { title: 'settings.group.sessions', items: shortcuts.filter(item => !('to' in item)) },
        ...featureGroups
    ]
    const names = selected.map(item => t(item.label)).join(' · ') || t('shortcuts.hidden')
    const editor = open && (
        <div className="border-t border-[var(--app-divider)] px-3 py-1">
            {groups.map(({ title, items }) => {
                const enabled = items === selected
                const choices = enabled ? selected : items.filter(item => !selected.includes(item))
                if (!enabled && !choices.length) return null
                return <section key={title} className="pt-3">
                    <h3 className="flex justify-between px-1 text-xs font-semibold text-[var(--app-hint)]">
                        {t(title)}{enabled && <span className="tabular-nums">{selected.length} / {limit}</span>}
                    </h3>
                    {choices.map(({ id, label, icon: Icon }, index) => {
                        const Mark = enabled ? Check : Plus
                        return <div key={id} className="flex items-center">
                            <button type="button" aria-pressed={enabled} disabled={!enabled && selected.length >= limit}
                                onClick={() => save(enabled ? selected.filter(entry => entry.id !== id) : [...selected, choices[index]])}
                                className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 px-1 text-left text-sm disabled:opacity-45">
                                <Mark aria-hidden className={enabled ? 'size-4 text-[var(--app-link)]' : 'size-4 text-[var(--app-hint)]'} />
                                <Icon className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden />
                                {t(label)}
                            </button>
                            {enabled && selected.length > 1 && <>
                                <button type="button" disabled={!index} aria-label={t('shortcuts.up', { name: t(label) })}
                                    className="grid size-11 place-items-center text-[var(--app-hint)] disabled:opacity-20" onClick={() => move(index, -1)}>
                                    <ArrowUp className="size-4" />
                                </button>
                                <button type="button" disabled={index === selected.length - 1} aria-label={t('shortcuts.down', { name: t(label) })}
                                    className="grid size-11 place-items-center text-[var(--app-hint)] disabled:opacity-20" onClick={() => move(index, 1)}>
                                    <ArrowDown className="size-4" />
                                </button>
                            </>}
                        </div>
                    })}
                </section>
            })}
        </div>
    )
    if (children) return <>
        {children(() => setOpen(true), selected.length < limit)}
        <BottomDrawer open={open} onOpenChange={setOpen} title={t('features.shortcuts')} desktopDialog desktopClassName="max-w-md">
            {editor}
        </BottomDrawer>
    </>
    return <div>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="flex min-h-11 w-full items-center gap-3 px-4 py-2 hover:bg-[var(--app-subtle-bg)]">
            <span className="shrink-0">{t('shortcuts.title')}</span>
            <span className="ml-auto truncate text-sm text-[var(--app-hint)]">{names}</span>
            <ChevronDown aria-hidden className={`size-4 shrink-0 text-[var(--app-hint)] ${open ? 'rotate-180' : ''}`} />
        </button>
        {editor}
    </div>
}
