import { useSyncExternalStore } from 'react'

export type CodexFollowUpMode = 'queue' | 'steer'

const storageKey = 'hapi-codex-follow-up-mode'
const updateEvent = 'hapi-codex-follow-up-mode-changed'
const getDefault = (): CodexFollowUpMode => 'queue'

function getSnapshot(): CodexFollowUpMode {
    try {
        return window.localStorage.getItem(storageKey) === 'steer' ? 'steer' : 'queue'
    } catch {
        return getDefault()
    }
}

function subscribe(listener: () => void): () => void {
    const onStorage = (event: StorageEvent) => {
        if (event.key === storageKey || event.key === null) listener()
    }
    window.addEventListener(updateEvent, listener)
    window.addEventListener('storage', onStorage)
    return () => {
        window.removeEventListener(updateEvent, listener)
        window.removeEventListener('storage', onStorage)
    }
}

export function setCodexFollowUpMode(mode: CodexFollowUpMode): void {
    try {
        if (mode === 'queue') window.localStorage.removeItem(storageKey)
        else window.localStorage.setItem(storageKey, mode)
    } catch {
        return
    }
    window.dispatchEvent(new Event(updateEvent))
}

export function useCodexFollowUpMode(): CodexFollowUpMode {
    return useSyncExternalStore(subscribe, getSnapshot, getDefault)
}
