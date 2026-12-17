import { useMemo, useState } from 'react'
import type { TurnFile } from '@/components/session-details/turnChanges'

// Keep a bounded set of fingerprints, not paths, patches or snippets.
function fingerprint(text: string, hash = 2166136261) {
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
    return hash >>> 0
}

function fileKey(file: TurnFile) {
    let hash = fingerprint(file.path)
    for (const change of file.changes) {
        hash = fingerprint(change.kind + ':' + change.from, hash)
        for (const diff of change.diffs) hash = fingerprint(diff, hash)
    }
    return hash
}

function load(key?: string): Set<number> {
    if (key) {
        try {
            const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
            if (Array.isArray(data)) return new Set(data.filter(Number.isInteger).slice(-500))
        } catch { /* Memory only */ }
    }
    return new Set()
}

export function useReview(files: TurnFile[], turn?: string) {
    const key = turn ? 'shapi:review:' + fingerprint(turn) : undefined
    const [done, setDone] = useState(() => load(key))
    const ids = useMemo(() => files.map(fileKey), [files])
    const checked = (index: number) => done.has(ids[index])
    function toggle(index: number) {
        const next = new Set(done)
        if (!next.delete(ids[index])) next.add(ids[index])
        setDone(next)
        if (key) {
            try { localStorage.setItem(key, JSON.stringify([...next].slice(-500))) } catch { /* Memory only */ }
        }
    }
    function next(index: number) {
        for (let i = 1; i <= files.length; i++) {
            const candidate = (index + i) % files.length
            if (candidate !== index && !checked(candidate)) return files[candidate]
        }
        return undefined
    }
    return { checked, toggle, next, count: ids.filter(id => done.has(id)).length }
}
