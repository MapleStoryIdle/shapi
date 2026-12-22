import { readCodexTokenUsage, type CodexTokenUsage } from '@hapi/protocol/codexUsage'
import type { NormalizedMessage } from './types'

const RECENT_USAGE_MS = 10_000
const COUNTERS = ['input', 'output'] as const

type CodexTokenCounts = Pick<CodexTokenUsage, 'input' | 'output'>

export type CodexUsageSource = {
    messages: readonly NormalizedMessage[]
    threadId?: string | null
}

function readSnapshot(message: NormalizedMessage, threadId?: string | null): CodexTokenUsage | null {
    if (message.role !== 'event' || message.content.type !== 'token-count' || message.isSidechain) return null
    const sourceThreadId = message.usage?.thread_id ?? message.content.threadId
    if (message.usage?.scope_role === 'child' || message.content.scopeRole === 'child'
        || (threadId && typeof sourceThreadId === 'string' && sourceThreadId !== threadId)) return null
    return readCodexTokenUsage(message.content.info, message.createdAt)
        ?? readCodexTokenUsage({ last: message.content.info }, message.createdAt)
}

/** Sum reported increments in the trailing window; older totals only supply a baseline. */
export function getRecentCodexUsage(source: CodexUsageSource, now: number): CodexTokenCounts | null {
    const cutoff = now - RECENT_USAGE_MS
    const recent: CodexTokenUsage[] = []
    let previous: CodexTokenUsage | null = null
    let older: CodexTokenUsage | null = null
    for (let index = source.messages.length - 1; index >= 0; index--) {
        const message = source.messages[index]
        if (message.createdAt > now) continue
        const snapshot = readSnapshot(message, source.threadId)
        if (!snapshot) continue
        if (message.createdAt > cutoff) {
            recent.push(snapshot)
        } else {
            older ??= snapshot
            if (snapshot.scope === 'session') {
                previous = snapshot
                break
            }
        }
    }

    const usage: CodexTokenCounts = { input: null, output: null }
    let latestRequest: CodexTokenCounts | null = null
    for (const snapshot of recent.reverse()) {
        if (snapshot.scope === 'lastTurn') {
            // No cumulative baseline or request ID: repeated reports cannot be safely summed.
            latestRequest = snapshot
            continue
        }
        const base = previous
        const reset = base && COUNTERS.some((key) => (
            snapshot[key] !== null && base[key] !== null && snapshot[key] < base[key]
        ))
        for (const key of COUNTERS) {
            const count = snapshot[key]
            if (count === null) continue
            const before = base?.[key]
            const added = reset ? count : before != null ? count - before
                : snapshot.lastTurn?.[key] ?? latestRequest?.[key] ?? null
            if (added !== null) usage[key] = (usage[key] ?? 0) + added
        }
        previous = snapshot
        latestRequest = null
    }

    const input = usage.input ?? latestRequest?.input ?? (older?.input != null ? 0 : null)
    const output = usage.output ?? latestRequest?.output ?? (older?.output != null ? 0 : null)
    return input === null && output === null ? null : { input, output }
}
