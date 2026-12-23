import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
import { ApiError, type ApiClient } from '@/api/client'
import { AgentFlavorIcon } from '@/components/AgentFlavorIcon'
import { ToolbarMenu } from '@/components/AssistantChat/ComposerButtons'
import { useOptionalAppContext } from '@/lib/app-context'
import {
    forgetRecentSession, prepareRecentSessionSwitch, readRecentSessions,
    recentSessionKey, recentSessionScope, rememberRecentSession, rememberWorkspaceSession,
    type NativeReadingWindow, type QuickSwitchReadingPosition, type ReadingPosition, type RecentSession
} from '@/lib/recent-session-switch'
import { useTranslation } from '@/lib/use-translation'

export type OpenRecentSession = (target: RecentSession) => Promise<void>

export function useSessionQuickSwitch(
    session: RecentSession | null,
    api: ApiClient,
    navigate?: OpenRecentSession,
    nativeWindow?: NativeReadingWindow
) {
    const app = useOptionalAppContext()
    const sessionId = session?.sessionId
    const type = session?.type
    const machineId = session?.machineId ?? null
    const title = session?.title ?? ''
    const flavor = session?.flavor ?? null
    const current = useMemo((): RecentSession | null => {
        if (!sessionId) return null
        if (type === 'native-codex') return machineId ? { type, sessionId, machineId, title, flavor } : null
        return { type: 'managed', sessionId, machineId, title, flavor }
    }, [sessionId, type, machineId, title, flavor])
    const scope = current && app?.user && navigate
        ? recentSessionScope(app.baseUrl, app.user, machineId) : null
    const key = scope && current ? recentSessionKey(scope, current) : null
    const capture = useRef<(() => ReadingPosition | null) | null>(null)

    const baseUrl = app?.baseUrl
    const user = app?.user
    useEffect(() => {
        if (scope && current && user && baseUrl !== undefined) {
            rememberRecentSession(scope, current)
            rememberWorkspaceSession(baseUrl, user, current)
        }
    }, [scope, current, baseUrl, user])

    const reading = useMemo(() => key ? { key, capture } : undefined, [key])
    const anchor = useRef<HTMLButtonElement>(null)
    const show = useRef<(() => void) | null>(null)
    const open = useCallback(() => show.current?.(), [])
    const switcher = useMemo(() => scope && current && reading && navigate ? {
        anchor,
        open,
        menu: <RecentSessionSwitcher key={reading.key} scope={scope} current={current} anchor={anchor} show={show}
            api={api} navigate={navigate} reading={reading} nativeWindow={nativeWindow} />
    } : undefined, [scope, current, reading, api, navigate, nativeWindow, open])
    return { switcher, reading }
}

export type SessionQuickSwitch = ReturnType<typeof useSessionQuickSwitch>['switcher']

// A deleted/inaccessible entry is discarded, while an offline Runner or
// transport error keeps the shortcut available for another try.
async function validateRecentSession(api: ApiClient, target: RecentSession): Promise<boolean> {
    try {
        if (target.type === 'native-codex') {
            await api.getCodexSessionSnapshot(target.sessionId, target.machineId, { limit: 1 })
            return true
        }
        const { session } = await api.getSession(target.sessionId)
        return (session.metadata?.machineId ?? null) === target.machineId
    } catch (error) {
        if (error instanceof ApiError && [403, 404, 410].includes(error.status)) return false
        throw error
    }
}

function RecentSessionSwitcher(props: {
    anchor: React.RefObject<HTMLButtonElement | null>
    show: React.RefObject<(() => void) | null>
    scope: string
    current: RecentSession
    api: ApiClient
    navigate: OpenRecentSession
    reading: QuickSwitchReadingPosition
    nativeWindow?: NativeReadingWindow
}) {
    const { t } = useTranslation()
    const { anchor } = props
    const list = useRef<HTMLDivElement>(null)
    const id = useId()
    const [entries, setEntries] = useState<RecentSession[] | null>(null)
    const [busyKey, setBusyKey] = useState<string | null>(null)
    const [unavailable, setUnavailable] = useState(false)
    const request = useRef(0)
    const open = entries !== null
    useImperativeHandle(props.show, () => () => setEntries(rememberRecentSession(props.scope, props.current)),
        [props.scope, props.current])
    const close = useCallback(() => {
        request.current++
        setEntries(null)
        setBusyKey(null)
        setUnavailable(false)
    }, [])
    useEffect(() => () => { request.current++ }, [])
    useEffect(() => {
        if (!open) return
        const frame = window.requestAnimationFrame(() => {
            const first = list.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')
            const target = first ?? list.current
            target?.focus({ preventScroll: true })
        })
        return () => window.cancelAnimationFrame(frame)
    }, [open])

    async function select(target: RecentSession) {
        if (busyKey || target.machineId !== props.current.machineId) return
        const key = recentSessionKey(props.scope, target)
        if (key === props.reading.key) {
            close()
            anchor.current?.focus({ preventScroll: true })
            return
        }
        const attempt = ++request.current
        setBusyKey(key)
        setUnavailable(false)
        try {
            const valid = await validateRecentSession(props.api, target)
            if (request.current !== attempt) return
            if (!valid) {
                setEntries(forgetRecentSession(props.scope, target))
                setUnavailable(true)
                list.current?.focus({ preventScroll: true })
                return
            }
            prepareRecentSessionSwitch(props.reading.key, key, props.reading.capture.current?.() ?? null, props.nativeWindow)
            await props.navigate(target)
            if (request.current === attempt) close()
        } catch {
            if (request.current === attempt) setUnavailable(true)
        } finally {
            if (request.current === attempt) setBusyKey(null)
        }
    }

    return (
        <>
            {entries ? <ToolbarMenu anchorRef={anchor} align="left" onClose={close} preferBelow width={300} maxHeight={290}>
                <div
                    id={id}
                    ref={list}
                    role="menu"
                    tabIndex={-1}
                    aria-label={t('session.switch.title')}
                    className="p-1 outline-none"
                    onKeyDown={event => {
                        if (event.key === 'Escape' || event.key === 'Tab') {
                            if (event.key === 'Escape') {
                                event.preventDefault()
                                event.stopPropagation()
                            }
                            close()
                            anchor.current?.focus({ preventScroll: true })
                            return
                        }
                        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                        event.preventDefault()
                        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
                        if (!items.length) return
                        const index = items.findIndex(item => item === event.target)
                        const target = event.key === 'Home' ? items[0] : event.key === 'End' ? items.at(-1)
                            : event.key === 'ArrowUp' ? items[index === -1 ? items.length - 1 : (index - 1 + items.length) % items.length]
                                : items[(index + 1) % items.length]
                        target?.focus()
                    }}
                >
                    {entries.filter(item => item.machineId === props.current.machineId).map(item => {
                        const key = recentSessionKey(props.scope, item)
                        const selected = key === props.reading.key
                        return (
                            <button key={key} type="button" role="menuitem" tabIndex={-1}
                                aria-current={selected || undefined} aria-busy={key === busyKey || undefined}
                                onClick={() => void select(item)}
                                className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]"
                            >
                                <AgentFlavorIcon flavor={item.flavor} className="size-4 shrink-0" />
                                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                                {key === busyKey ? <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                                    : selected ? <Check className="size-4 shrink-0 text-[var(--app-link)]" aria-hidden="true" /> : null}
                            </button>
                        )
                    })}
                </div>
                {unavailable ? <div role="status" className="border-t border-[var(--app-divider)] px-3 py-2 text-xs text-[var(--app-hint)]">
                    {t('session.switch.unavailable')}
                </div> : null}
            </ToolbarMenu> : null}
        </>
    )
}
