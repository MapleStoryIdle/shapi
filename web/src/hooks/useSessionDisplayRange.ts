import { useSyncExternalStore } from 'react'

export const SESSION_DISPLAY_DAY_OPTIONS = [3, 7, 14, 30] as const
export const DEFAULT_SESSION_DISPLAY_DAYS = SESSION_DISPLAY_DAY_OPTIONS[0]
const STORAGE_KEY = 'hapi-session-display-days'
const CHANGED_EVENT = 'hapi-session-display-days-changed'

type SessionDisplayDays = typeof SESSION_DISPLAY_DAY_OPTIONS[number]
let inMemoryDays: SessionDisplayDays = DEFAULT_SESSION_DISPLAY_DAYS

function normalizeDays(value: number): SessionDisplayDays {
    return SESSION_DISPLAY_DAY_OPTIONS.find((days) => days === value) ?? DEFAULT_SESSION_DISPLAY_DAYS
}

function getSnapshot(): SessionDisplayDays {
    try {
        return normalizeDays(Number(window.localStorage.getItem(STORAGE_KEY)))
    } catch {
        return inMemoryDays
    }
}

function subscribe(onChange: () => void): () => void {
    const onStorage = (event: StorageEvent) => {
        if (event.key === STORAGE_KEY || event.key === null) onChange()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(CHANGED_EVENT, onChange)
    return () => {
        window.removeEventListener('storage', onStorage)
        window.removeEventListener(CHANGED_EVENT, onChange)
    }
}

function setSessionDisplayDays(value: number): void {
    inMemoryDays = normalizeDays(value)
    try {
        window.localStorage.setItem(STORAGE_KEY, String(inMemoryDays))
    } catch {
        // Keep the preference for this page when storage is unavailable.
    }
    window.dispatchEvent(new Event(CHANGED_EVENT))
}

export function useSessionDisplayRange() {
    const sessionDisplayDays = useSyncExternalStore(subscribe, getSnapshot, () => DEFAULT_SESSION_DISPLAY_DAYS)
    return { sessionDisplayDays, setSessionDisplayDays }
}
