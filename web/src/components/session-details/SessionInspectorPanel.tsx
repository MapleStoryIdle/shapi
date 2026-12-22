import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'

const desktopQuery = '(min-width: 1024px) and (hover: hover) and (pointer: fine)'
// Keep at least 560px of usable chat (including its composer) beside the rail.
const minimumStageWidth = 560 + 320

export const SessionInspectorPanelHost = createContext<HTMLDivElement | null | undefined>(undefined)

function fitsPanel(host?: HTMLDivElement | null): boolean {
    const stage = host?.parentElement
    return Boolean(stage && typeof window.matchMedia === 'function' && window.matchMedia(desktopQuery).matches
        && stage.clientWidth >= minimumStageWidth)
}

export function useSessionInspectorPanel(): HTMLDivElement | null | undefined {
    const host = useContext(SessionInspectorPanelHost)
    const [fits, setFits] = useState(() => fitsPanel(host))

    useLayoutEffect(() => {
        const stage = host?.parentElement
        if (!stage || typeof window.matchMedia !== 'function') return
        const media = window.matchMedia(desktopQuery)
        const measure = () => setFits(media.matches && stage.clientWidth >= minimumStageWidth)
        measure()
        media.addEventListener('change', measure)
        window.addEventListener('resize', measure)
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
        observer?.observe(stage)
        return () => {
            observer?.disconnect()
            media.removeEventListener('change', measure)
            window.removeEventListener('resize', measure)
        }
    }, [host])

    // Null is the initial ref of an attached surface, not a narrow viewport.
    // Wait for measurement instead of mounting and immediately unmounting a modal.
    return host === null ? undefined : fits && host ? host : null
}

export function SessionInspectorPanel(props: {
    host: HTMLDivElement
    title: string
    id: string
    header: ReactNode
    children: ReactNode
    close: () => void
    trigger: HTMLButtonElement | null
}) {
    const { t } = useTranslation()
    const closeButton = useRef<HTMLButtonElement>(null)
    const header = useRef<HTMLDivElement>(null)
    const previousTitle = useRef<string | undefined>(undefined)
    const panelRef = useRef<HTMLElement>(null)

    useLayoutEffect(() => {
        if (previousTitle.current === undefined) closeButton.current?.focus({ preventScroll: true })
        else if (previousTitle.current !== props.title) header.current?.focus({ preventScroll: true })
        previousTitle.current = props.title
    }, [props.title])

    const close = () => {
        if (panelRef.current?.contains(document.activeElement)) {
            props.trigger?.focus({ preventScroll: true })
        }
        props.close()
    }

    return createPortal(
        <aside
            ref={panelRef}
            id={props.id}
            role="dialog"
            aria-label={props.title}
            data-testid="session-inspector-panel"
            className="flex min-h-0 w-full flex-col border-l border-[var(--app-divider)] bg-[var(--app-bg)] pt-[var(--app-safe-area-top)] pr-[var(--app-safe-area-right)]"
            onKeyDown={event => {
                if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
                // React portal events also bubble through parent components.
                if (!event.currentTarget.contains(event.target as Node)) return
                event.preventDefault()
                event.stopPropagation()
                close()
            }}
        >
            <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--app-divider)] px-4">
                <div ref={header} tabIndex={-1} className="min-w-0 focus:outline-none">{props.header}</div>
                <button
                    ref={closeButton}
                    type="button"
                    aria-label={t('button.close')}
                    onClick={close}
                    className="grid size-10 shrink-0 place-items-center rounded-[var(--app-radius-control)] text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-2 focus-visible:outline-[var(--app-accent)]"
                >
                    <X size={18} aria-hidden="true" />
                </button>
            </div>
            <div data-inspector-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(1rem,var(--app-safe-area-bottom))]">
                {props.children}
            </div>
        </aside>,
        props.host
    )
}
