import { BottomDrawer } from './ui/BottomDrawer'
import { BriefUnread } from './workbench/useBrief'
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
    Activity, ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, ChevronRight, Clock3, FolderOpen, ListChecks,
    Mic, Newspaper, Plug, Plus, RefreshCw, Settings, Share2, ShieldCheck, SlidersHorizontal, Sprout, SquarePen, SquareTerminal, Table2, Workflow
} from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'

export const featureGroups = [
    {
        title: 'features.work',
        items: [
            { id: 'tasks', label: 'workbench.tab.tasks', icon: ListChecks, to: '/tasks' },
            { id: 'daily', label: 'workbench.tab.daily', icon: Newspaper, to: '/daily' },
            { id: 'growth', label: 'growth.title', icon: Sprout, to: '/growth' },
            { id: 'shares', label: 'features.shares', icon: Share2, to: '/shares' }
        ]
    },
    {
        title: 'automation.title',
        items: [
            { id: 'automations', label: 'session.action.schedules', icon: Clock3, to: '/automations' },
            { id: 'monitors', label: 'monitors.title', icon: Activity, to: '/monitors' }
        ]
    },
    {
        title: 'features.project',
        items: [
            { id: 'browse', label: 'features.browse', icon: FolderOpen, to: '/browse' },
            { id: 'pipelines', label: 'pipelines.title', icon: Workflow, to: null },
            { id: 'data', label: 'dataView.title', icon: Table2, to: '/plugins/data' },
            { id: 'skills', label: 'skills.nav', icon: BookOpen, to: '/skills' }
        ]
    },
    {
        title: 'features.tools',
        items: [
            { id: 'mfa', label: 'mfa.title', icon: ShieldCheck, to: '/plugins/mfa' },
            { id: 'voice', label: 'plugins.voice.title', icon: Mic, to: '/plugins/voice' },
            { id: 'terminal', label: 'plugins.terminal.title', icon: SquareTerminal, to: '/plugins/terminal' },
            { id: 'plugins', label: 'features.plugins', icon: Plug, to: '/plugins' }
        ]
    }
] as const

export const settingsEntry = { id: 'settings', label: 'settings.title', icon: Settings, to: '/settings' } as const
export type FeatureEntry = typeof featureGroups[number]['items'][number] | typeof settingsEntry
export const shortcuts = [
    { id: 'new', label: 'sessions.new', icon: SquarePen },
    ...featureGroups.flatMap<FeatureEntry>(group => group.items),
    settingsEntry,
    { id: 'refresh', label: 'sessions.refresh', icon: RefreshCw }
] as const
type Entry = typeof shortcuts[number]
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

function save(selected: readonly Entry[]) {
    const value = selected.map(entry => entry.id).join(',')
    try {
        localStorage.setItem(storageKey, value)
        fallback = undefined
    } catch {
        fallback = value
    }
    window.dispatchEvent(new Event(storageKey))
}

export function SessionShortcuts({ onAction }: { onAction: (id: Entry['id']) => void }) {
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
                        <Icon aria-hidden className={id === 'new' ? 'size-4' : 'size-4 text-[var(--app-link)]'} strokeWidth={1.8} />
                        <span className="group-data-[compact]/strip:hidden">{t(id === 'new' ? 'shortcuts.new' : label)}</span>
                    </span>
                </button>
            ))}
        </div>
    </nav>
}

export function SessionShortcutSettings({ home = false }: { home?: boolean }) {
    const { t } = useTranslation()
    const selected = useShortcuts()
    const [open, setOpen] = useState(false)
    function move(index: number, offset: number) {
        const next = [...selected]
        const [item] = next.splice(index, 1)
        next.splice(index + offset, 0, item)
        save(next)
    }
    const choices = [...selected, ...shortcuts.filter(item => !selected.includes(item))]
    const names = selected.map(item => t(item.label)).join(' · ') || t('shortcuts.hidden')
    const editor = (
        <div className="border-t border-[var(--app-divider)] px-3 py-1">
            <div className="px-1 pt-2 text-right text-xs tabular-nums text-[var(--app-hint)]">{selected.length} / {limit}</div>
            {choices.map(({ id, label, icon: Icon }, index) => {
                const enabled = index < selected.length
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
        </div>
    )
    if (home) return <>
        <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-[15px] hover:bg-[var(--app-subtle-bg)]"
            onClick={() => setOpen(true)} aria-haspopup="dialog">
            <SlidersHorizontal size={18} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
            <span className="shrink-0">{t('features.shortcuts')}</span>
            <span className="ml-auto truncate text-sm text-[var(--app-hint)]">{names}</span>
            <ChevronRight size={16} className="shrink-0 text-[var(--app-hint)]" aria-hidden />
        </button>
        <BottomDrawer open={open} onOpenChange={setOpen} title={t('features.shortcuts')} desktopDialog desktopClassName="max-w-md">
            {editor}
        </BottomDrawer>
    </>
    return <details className="group/shortcuts">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 px-4 py-2 hover:bg-[var(--app-subtle-bg)] [&::-webkit-details-marker]:hidden">
            <span className="shrink-0">{t('shortcuts.title')}</span>
            <span className="ml-auto truncate text-sm text-[var(--app-hint)]">{names}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0 text-[var(--app-hint)] group-open/shortcuts:rotate-180" />
        </summary>
        {editor}
    </details>
}
