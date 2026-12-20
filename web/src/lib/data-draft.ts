import type { ApiClient } from '@/api/client'

export type DataDraft = { label: string; json: string }

// In-memory only, scoped to the mounted composer. Never put selected data in
// route parameters, browser draft storage or a global DOM event.
const receivers = new Map<string, (draft: DataDraft) => boolean>()
const transfers = new WeakMap<ApiClient, { id: string; draft: DataDraft }>()

export function transferData(api: ApiClient, id: string, draft: DataDraft) {
    const transfer = { id, draft }
    transfers.set(api, transfer)
    window.setTimeout(() => {
        if (transfers.get(api) === transfer) transfers.delete(api)
    }, 30_000)
}

export function listenForData(sessionId: string, receive: (draft: DataDraft) => boolean, api?: ApiClient) {
    receivers.set(sessionId, receive)
    if (api) {
        const pending = transfers.get(api)
        if (pending?.id === sessionId && receive(pending.draft)) transfers.delete(api)
    }
    return () => {
        if (receivers.get(sessionId) === receive) receivers.delete(sessionId)
    }
}

export function attachData(sessionId: string, draft: DataDraft): boolean {
    const target = sessionId.replace(/^codex-context-/, 'codex-native-')
    return receivers.get(target)?.(draft) ?? false
}
