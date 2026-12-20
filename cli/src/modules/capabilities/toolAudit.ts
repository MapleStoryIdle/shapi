import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isObject } from '@hapi/protocol'
import { getCodexSessionIdFromTranscriptFilePath, type CodexTranscriptFileCandidate } from '@hapi/protocol/codexTranscript'
import type { ToolAuditReport } from '@hapi/protocol/schemas'
import { auditLabels, type Label } from './auditLabels'

export type AuditFiles = (since: number) => CodexTranscriptFileCandidate[]
const MiB = 1024 * 1024
const MAX_FILES = 128
const MAX_CALLS = 20000
const MAX_LINE = 256 * 1024
type Entry = { id: string; at: number; labels: Label[] }
type Snapshot = { inode: number; size: number; modified: number; resume: number; partial: boolean; entries: Entry[] }

function classify(line: Buffer, start: number, end: number, snapshot: Snapshot) {
    const prefix = line.toString('utf8', 0, 220)
    const stamp = /"timestamp"\s*:\s*"([^"]+)"/.exec(prefix)?.[1]
    const time = stamp ? Date.parse(stamp) : NaN
    if (time < start) return false
    if (time >= end || !/"type"\s*:\s*"response_item"/.test(prefix)
        || !/"type"\s*:\s*"(?:custom_tool_call|function_call|web_search_call)"/.test(prefix)) return true
    if (line.length > MAX_LINE) {
        snapshot.partial = true
        return true
    }
    try {
        const row: unknown = JSON.parse(line.toString('utf8'))
        if (!isObject(row) || row.type !== 'response_item' || !isObject(row.payload) || !Number.isFinite(time)) throw Error()
        const payload = row.payload
        if (!['function_call', 'custom_tool_call', 'web_search_call'].includes(String(payload.type))) return true
        const key = payload.call_id ?? payload.id
        const id = createHash('sha256').update(typeof key === 'string' && key ? key : line).digest('base64url').slice(0, 22)
        snapshot.entries.push({ id, at: time, labels: auditLabels(payload) })
    } catch {
        snapshot.partial = true
    }
    return true
}

// One sequential reverse reader, stopping at local midnight. Trim incomplete
// live tails and resume there on append. Cache only hashes, labels and times.
export function createToolAudit(files: AuditFiles) {
    const cache = new Map<string, Snapshot>()
    let cachedDay = ''
    let running: { day: string; result: Promise<ToolAuditReport> } | undefined

    async function read(day: string, start: number, end: number): Promise<ToolAuditReport> {
        if (cachedDay !== day) cache.clear()
        cachedDay = day
        const candidates = files(start).filter(f => f.modifiedAt >= start)
        const selected = candidates.slice(0, MAX_FILES)
        const keep = new Set(selected.map(f => f.file))
        for (const file of cache.keys()) if (!keep.has(file)) cache.delete(file)
        let partial = candidates.length > selected.length
        let remaining = 96 * MiB
        const seen = new Set<string>()
        const rows = new Map<string, ToolAuditReport['rows'][number]>()
        const sessions = new Map<string, Set<string>>()
        let processed = 0
        const deadline = Date.now() + 5000
        for (const { file } of selected) {
            if (Date.now() > deadline || processed >= MAX_CALLS || remaining <= 0) {
                partial = true
                break
            }
            const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
            if (!handle) {
                partial = true
                continue
            }
            try {
                const stat = await handle.stat()
                if (!stat.isFile() || stat.mtimeMs < start) continue
                const old = cache.get(file)
                const reuse = old?.inode === stat.ino && (stat.size > old.size
                    || stat.size === old.size && stat.mtimeMs === old.modified)
                const snap: Snapshot = reuse ? old : {
                    inode: stat.ino, size: 0, modified: 0, resume: 0, partial: false, entries: []
                }
                if (stat.size > snap.size) {
                    const min = snap.resume
                    let pos = stat.size
                    let carry: Buffer = Buffer.alloc(0)
                    let tail = true
                    let done = false
                    const floor = Math.max(min, pos - 32 * MiB, pos - remaining)
                    while (pos > floor && !done && Date.now() <= deadline) {
                        const length = Math.min(MiB, pos - floor)
                        pos -= length
                        remaining -= length
                        const block = Buffer.allocUnsafe(length)
                        if ((await handle.read(block, 0, length, pos)).bytesRead !== length) throw Error()
                        const buf = carry.length ? Buffer.concat([block, carry]) : block
                        let right = buf.length
                        if (tail) {
                            right = buf.lastIndexOf(10)
                            if (right < 0) continue
                            snap.resume = pos + right + 1
                            tail = false
                        }
                        while (right > 0) {
                            const left = buf.lastIndexOf(10, right - 1) + 1
                            if (!left && pos !== min) break
                            if (snap.entries.length >= MAX_CALLS - processed) {
                                snap.partial = true
                                done = true
                                break
                            }
                            if (!classify(buf.subarray(left, right), start, end, snap)) {
                                done = true
                                break
                            }
                            right = left - 1
                        }
                        // For multi-MiB result lines only the prefix is relevant.
                        carry = right > 0 ? buf.subarray(0, Math.min(right, MAX_LINE + 1)) : Buffer.alloc(0)
                    }
                    if (!done && pos > min) snap.partial = true
                    snap.size = stat.size
                    snap.modified = stat.mtimeMs
                    cache.set(file, snap)
                }
                partial ||= snap.partial
                const thread = getCodexSessionIdFromTranscriptFilePath(file) ?? file
                const touched = sessions.get(thread) ?? new Set<string>()
                const before = seen.size
                for (const entry of snap.entries) {
                    if (++processed > MAX_CALLS) {
                        partial = true
                        break
                    }
                    if (seen.has(entry.id)) continue
                    seen.add(entry.id)
                    for (const label of entry.labels) {
                        const key = label.route + ':' + label.name
                        if (!rows.has(key) && rows.size >= 256) {
                            partial = true
                            continue
                        }
                        const row = rows.get(key) ?? { ...label, count: 0, sessions: 0, last: 0 }
                        row.count++
                        row.last = Math.max(row.last, entry.at)
                        if (!touched.has(key)) row.sessions++
                        touched.add(key)
                        rows.set(key, row)
                    }
                }
                if (seen.size > before) sessions.set(thread, touched)
            } catch {
                cache.delete(file)
                partial = true
            } finally {
                await handle.close()
            }
        }
        return { day, sessions: sessions.size, calls: seen.size, partial, rows: [...rows.values()].sort((a, b) => b.count - a.count) }
    }

    return async (daysAgo: number): Promise<ToolAuditReport> => {
        const now = new Date()
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo)
        const day = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map(n => String(n).padStart(2, '0')).join('-')
        if (running) {
            if (running.day !== day) throw Error('Audit busy')
            return running.result
        }
        const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1)
        const result = read(day, start.getTime(), end.getTime())
        running = { day, result }
        try { return await result } finally { running = undefined }
    }
}
