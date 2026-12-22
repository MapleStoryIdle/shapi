import { useRef, useState } from 'react'
import type { WorkDraftInput } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { workbenchErrorSessionId } from '@/lib/workbench'

type Draft = {
    text: string
    generated: boolean
    errorSessionId: string | null
    error: unknown
}
const emptyDraft: Draft = { text: '', generated: false, errorSessionId: null, error: null }

export function useWorkbenchDraft(api: ApiClient, key: string, initialText?: string) {
    const [drafts, setDrafts] = useState<Record<string, Draft>>(() => initialText
        ? { [key]: { ...emptyDraft, text: initialText } } : {})
    const [pendingKey, setPendingKey] = useState<string | null>(null)
    const busy = useRef(false)

    const edit = (text: string) => {
        setDrafts((previous) => ({ ...previous, [key]: { ...(previous[key] ?? emptyDraft), text } }))
    }

    async function generate(input: WorkDraftInput) {
        if (busy.current) return
        busy.current = true
        setPendingKey(key)
        setDrafts((previous) => ({
            ...previous,
            [key]: { ...(previous[key] ?? emptyDraft), error: null, errorSessionId: null }
        }))
        try {
            const result = await api.draftWorkSummary(input)
            setDrafts((previous) => ({
                ...previous,
                [key]: { ...emptyDraft, text: result.text, generated: true }
            }))
        } catch (error) {
            setDrafts((previous) => ({
                ...previous,
                [key]: { ...(previous[key] ?? emptyDraft), error, errorSessionId: workbenchErrorSessionId(error) }
            }))
        } finally {
            busy.current = false
            setPendingKey(null)
        }
    }

    return { draft: drafts[key] ?? emptyDraft, edit, generate, pending: pendingKey === key, busy: pendingKey !== null }
}
