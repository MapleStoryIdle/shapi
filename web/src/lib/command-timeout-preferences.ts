import { useMemo, useSyncExternalStore } from 'react'
import { CommandTimeoutPolicySchema, type CommandTimeoutPolicy } from '@hapi/protocol/schemas'

const STORAGE_KEY = 'hapi-command-timeout-policy'
const SAVED_EVENT = 'hapi-command-timeout-policy-saved'

function getSnapshot(): string | null {
    try {
        return window.localStorage.getItem(STORAGE_KEY)
    } catch {
        return null
    }
}

function subscribe(listener: () => void): () => void {
    window.addEventListener(SAVED_EVENT, listener)
    return () => window.removeEventListener(SAVED_EVENT, listener)
}

export function useSavedCommandTimeoutPolicy(): CommandTimeoutPolicy | null {
    const raw = useSyncExternalStore(subscribe, getSnapshot, () => null)
    return useMemo(() => {
        if (raw === null) return null
        try {
            const result = CommandTimeoutPolicySchema.safeParse(JSON.parse(raw))
            return result.success ? result.data : null
        } catch {
            return null
        }
    }, [raw])
}

export function saveCommandTimeoutPolicy(policy: CommandTimeoutPolicy): boolean {
    const parsed = CommandTimeoutPolicySchema.safeParse(policy)
    if (!parsed.success) return false
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed.data))
        window.dispatchEvent(new Event(SAVED_EVENT))
        return true
    } catch {
        return false
    }
}
