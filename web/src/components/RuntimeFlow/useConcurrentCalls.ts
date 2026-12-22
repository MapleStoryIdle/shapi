import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FlowEvent } from './flow'

const lingerMs = 2400

// Child agents can reuse the same call id. A running parent represents the
// child itself, not an additional tool alongside its own running children.
export const eventKey = (row: FlowEvent) => JSON.stringify([row.agent, row.id, row.op === 'agent'])
const running = (row: FlowEvent) => row.state === 'running' || row.state === 'pending'

export function useConcurrentCalls(events: FlowEvent[], scope: string, stale: boolean) {
    const [deadlines, setDeadlines] = useState(() => new Map<string, number>())
    const previous = useRef(new Set<string>())
    const active = useMemo(() => {
        const pending = events.filter(running)
        const children = new Set<string>()
        for (const row of events) {
            if (row.agent && row.op !== 'agent' && (running(row) || deadlines.has(eventKey(row)))) children.add(row.agent)
        }
        return pending.filter(row => row.op !== 'agent' || !children.has(row.agent))
    }, [events, deadlines])

    // Retain only transitions seen while the panel was open, never replay old
    // results on opening. Keep deadlines independent of streaming updates.
    useLayoutEffect(() => {
        const before = previous.current
        previous.current = new Set(active.map(eventKey))
        if (!deadlines.size && before.size < 2) return
        const next = new Map<string, number>()
        const now = Date.now()
        if (!stale) for (const row of events) {
            if (running(row) || row.state === 'unknown') continue
            const key = eventKey(row)
            const until = deadlines.get(key) ?? (before.size + deadlines.size > 1 && before.has(key) ? now + lingerMs : 0)
            if (until > now) next.set(key, until)
        }
        if (next.size !== deadlines.size || [...next].some(([key, time]) => deadlines.get(key) !== time)) setDeadlines(next)
    }, [active, events, stale, deadlines])

    // One wake-up per nearest expiry, even if all 200 bounded events finish together.
    useEffect(() => {
        if (!deadlines.size) return
        const timer = window.setTimeout(() => {
            const now = Date.now()
            setDeadlines(new Map([...deadlines].filter(([, time]) => time > now)))
        }, Math.max(0, Math.min(...deadlines.values()) - Date.now()))
        return () => window.clearTimeout(timer)
    }, [deadlines])

    const included = (row: FlowEvent) => scope === '*' || row.agent === scope
    const held = deadlines.size && !stale ? events.filter(row => included(row) && !running(row) && deadlines.has(eventKey(row))) : []
    return { active: active.filter(included), held }
}
