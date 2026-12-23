import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { randomId } from '@/lib/randomId'

export type ToastKind = 'success' | 'info' | 'warning' | 'error'
/** Semantic event state used to give the four high-value notifications a stable visual treatment. */
export type ToastState = 'waiting' | 'permission' | 'failure' | 'complete'
export type ToastPhase = 'enter' | 'idle' | 'exit'

export type Toast = {
    id: string
    title: string
    body: string
    sessionId: string
    url: string
    kind: ToastKind
    durationMs: number | null
    /** Stable event identity used to suppress repeated SSE/API notifications. */
    dedupeKey: string
    state?: ToastState
    phase?: ToastPhase
}

export type ToastInput = Omit<Toast, 'id' | 'body' | 'sessionId' | 'url' | 'kind' | 'durationMs' | 'dedupeKey'> & {
    body?: string
    sessionId?: string
    url?: string
    kind?: ToastKind
    durationMs?: number | null
    dedupeKey?: string
    state?: ToastState
}

export type ToastContextValue = {
    toasts: Toast[]
    addToast: (toast: ToastInput) => void
    removeToast: (id: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)
const TOAST_DURATION_MS: Record<ToastKind, number | null> = {
    success: 3000,
    info: 4000,
    warning: 6000,
    error: null
}
const TOAST_EXIT_MS = 180

function createToastId(): string {
    return randomId()
}

function getDedupeKey(input: ToastInput): string {
    return input.dedupeKey ?? [input.kind ?? 'info', input.title, input.body ?? '', input.sessionId ?? '', input.url ?? ''].join('|')
}

function inferToastState(input: ToastInput): ToastState | undefined {
    if (input.state) return input.state
    const title = input.title.toLowerCase()
    if (title.includes('permission')) return 'permission'
    if (title.includes('ready') || title.includes('waiting')) return 'waiting'
    if (input.kind === 'error' || title.includes('failed') || title.includes('failure')) return 'failure'
    if (input.kind === 'success' || title.includes('complete') || title.includes('success')) return 'complete'
    return undefined
}

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<Toast[]>([])
    const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
    const dedupeKeysRef = useRef<Map<string, string>>(new Map())

    const clearTimers = useCallback(() => {
        for (const timer of timersRef.current.values()) {
            clearTimeout(timer)
        }
        timersRef.current.clear()
    }, [])

    useEffect(() => {
        return () => {
            clearTimers()
        }
    }, [clearTimers])

    const removeToast = useCallback((id: string) => {
        // Keep the node mounted briefly so the exit transition can complete.
        setToasts((prev) => prev.map((toast) => toast.id === id ? { ...toast, phase: 'exit' } : toast))
        const timer = timersRef.current.get(id)
        if (timer) clearTimeout(timer)
        const exitTimer = setTimeout(() => {
            setToasts((prev) => prev.filter((toast) => toast.id !== id))
            timersRef.current.delete(id)
            dedupeKeysRef.current.delete(id)
        }, TOAST_EXIT_MS)
        timersRef.current.set(id, exitTimer)
    }, [])

    const addToast = useCallback((input: ToastInput) => {
        const dedupeKey = getDedupeKey(input)
        if ([...dedupeKeysRef.current.values()].includes(dedupeKey)) {
            return
        }
        const id = createToastId()
        const kind = input.kind ?? 'info'
        const durationMs = input.durationMs === undefined ? TOAST_DURATION_MS[kind] : input.durationMs
        const toast: Toast = {
            id,
            title: input.title,
            body: input.body ?? '',
            sessionId: input.sessionId ?? '',
            url: input.url ?? '',
            kind,
            durationMs,
            state: inferToastState(input),
            dedupeKey
        }

        // Toast is a single contextual surface, not a notification history.
        // Replacing the old card prevents repeated SSE/API events from piling
        // up over the session header on a phone.
        // A new event replaces the current card. Duplicate events remain a no-op above;
        // replacing synchronously avoids stacking multiple live announcements.
        clearTimers()
        dedupeKeysRef.current.clear()
        dedupeKeysRef.current.set(id, dedupeKey)
        setToasts([{ ...toast, phase: 'enter' }])
        if (durationMs !== null) {
            timersRef.current.set(id, setTimeout(() => {
                // Timed expiry happens off-screen from the user's perspective; remove
                // immediately while explicit dismissal gets the exit affordance.
                setToasts((prev) => prev.filter((item) => item.id !== id))
                timersRef.current.delete(id)
                dedupeKeysRef.current.delete(id)
            }, durationMs))
        }
    }, [clearTimers, removeToast])

    const value = useMemo<ToastContextValue>(() => ({
        toasts,
        addToast,
        removeToast
    }), [toasts, addToast, removeToast])

    return (
        <ToastContext.Provider value={value}>
            {children}
        </ToastContext.Provider>
    )
}

export function useToast(): ToastContextValue {
    const ctx = useContext(ToastContext)
    if (!ctx) {
        throw new Error('useToast must be used within ToastProvider')
    }
    return ctx
}

export function useOptionalToast(): ToastContextValue | null {
    return useContext(ToastContext)
}
