import { useMemo, useSyncExternalStore } from 'react'
import { SessionMessageJumpTargetSchema } from '@hapi/protocol/schemas'
import type { JumpTarget, SessionDetailSource } from './types'

const MARK_LIMIT = 64
const PREVIEW_LIMIT = 512
const STORAGE_LIMIT = 512_000
const CHANGE_EVENT = 'hapi:message-marks'
const EMPTY_MARKS: MessageMarks = { saved: [], pinned: [] }

type MessageMarks = { saved: JumpTarget[]; pinned: JumpTarget[] }

export function getMessageMarksKey(source: Pick<SessionDetailSource, 'scope' | 'kind' | 'sessionId' | 'machineId'>): string {
    return `hapi.message-marks.v1:${JSON.stringify([source.scope, source.kind, source.machineId ?? null, source.sessionId])}`
}

export function isSameMarkedMessage(left: JumpTarget, right: JumpTarget): boolean {
    if (left.streamId && right.streamId) return left.streamId === right.streamId
    return left.anchor && right.anchor ? left.anchor === right.anchor : left.id === right.id
}

function parseMessageMarks(raw: string | null): MessageMarks {
    if (!raw || raw.length > STORAGE_LIMIT) return EMPTY_MARKS
    try {
        const parsed: unknown = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object') return EMPTY_MARKS
        function readTargets(items: unknown): JumpTarget[] {
            if (!Array.isArray(items)) return []
            const targets: JumpTarget[] = []
            for (const item of items.slice(0, MARK_LIMIT)) {
                const result = SessionMessageJumpTargetSchema.safeParse(item)
                if (result.success && !targets.some((target) => isSameMarkedMessage(target, result.data))) {
                    targets.push(result.data)
                }
            }
            return targets
        }
        return {
            saved: readTargets('saved' in parsed ? parsed.saved : undefined),
            pinned: readTargets('pinned' in parsed ? parsed.pinned : undefined)
        }
    } catch {
        return EMPTY_MARKS
    }
}

function createMessageMarksStore(key: string) {
    let previousRaw: string | null = null
    let previousMarks = EMPTY_MARKS
    function getSnapshot(): MessageMarks {
        try {
            const raw = window.localStorage.getItem(key)
            if (raw !== previousRaw) {
                previousRaw = raw
                previousMarks = parseMessageMarks(raw)
            }
        } catch {
            return EMPTY_MARKS
        }
        return previousMarks
    }
    function subscribe(listener: () => void) {
        const onStorage = (event: StorageEvent) => {
            if (event.key === key || event.key === null) listener()
        }
        const onChange = (event: Event) => {
            if (event instanceof CustomEvent && event.detail === key) listener()
        }
        window.addEventListener('storage', onStorage)
        window.addEventListener(CHANGE_EVENT, onChange)
        return () => {
            window.removeEventListener('storage', onStorage)
            window.removeEventListener(CHANGE_EVENT, onChange)
        }
    }
    function toggle(list: keyof MessageMarks, target: JumpTarget): boolean {
        const preview = SessionMessageJumpTargetSchema.safeParse({
            ...target,
            text: target.text?.slice(0, PREVIEW_LIMIT)
        })
        if (!preview.success) return false
        try {
            const current = getSnapshot()
            const existing = current[list].some((item) => isSameMarkedMessage(item, target))
            const next = existing
                ? current[list].filter((item) => !isSameMarkedMessage(item, target))
                : [preview.data, ...current[list]].slice(0, MARK_LIMIT)
            const raw = JSON.stringify({ ...current, [list]: next })
            if (raw.length > STORAGE_LIMIT) return false
            window.localStorage.setItem(key, raw)
            window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: key }))
            return true
        } catch {
            return false
        }
    }
    return {
        getSnapshot,
        subscribe,
        toggleSaved: (target: JumpTarget) => toggle('saved', target),
        togglePinned: (target: JumpTarget) => toggle('pinned', target)
    }
}

export function useMessageMarksByKey(key: string) {
    const store = useMemo(() => createMessageMarksStore(key), [key])
    const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_MARKS)
    return { ...snapshot, toggleSaved: store.toggleSaved, togglePinned: store.togglePinned }
}

export function useMessageMarks(source: SessionDetailSource) {
    return useMessageMarksByKey(getMessageMarksKey(source))
}
