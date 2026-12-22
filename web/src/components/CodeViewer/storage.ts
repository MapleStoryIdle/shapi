import { z } from 'zod'
import type { Location } from './navigation'

const path = z.string().min(1).max(4096)
const position = z.number().nonnegative().finite()
const record = z.object({
    tabs: z.array(path).max(12),
    recent: z.array(path).max(30),
    favorites: z.array(path).max(100),
    positions: z.record(path, z.object({ top: position, left: position, line: position.optional(), column: position.optional() }))
})
export type Reading = z.infer<typeof record>

export function loadReading(key: string): Reading {
    try {
        return record.parse(JSON.parse(localStorage.getItem(key) ?? 'null'))
    } catch {
        return { tabs: [], recent: [], favorites: [], positions: {} }
    }
}

export function saveReading(key: string, reading: Reading, current?: Location) {
    try {
        const positions = Object.fromEntries(reading.recent.map(path => [path, reading.positions[path]]))
        if (current && !current.diff && !current.commit) positions[current.path] = { line: current.line, column: current.column, top: current.top ?? 0, left: current.left ?? 0 }
        localStorage.setItem(key, JSON.stringify({ ...reading, positions }))
    } catch { /* Session-only state when storage is unavailable. */ }
}
