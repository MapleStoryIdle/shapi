import type { CodexRuntimePolicy } from '@hapi/protocol/schemas'
import type { ThreadResumeParams } from './appServerTypes'
import type { CodexAppServerClient } from './codexAppServerClient'
import { parseRunningCodexVersion } from './codexRuntimePolicy'

export const managedClientInfo = {
    clientInfo: { name: 'hapi-codex-client', version: '1.0.0' },
    capabilities: { experimentalApi: true }
}

export function switchTarget(policy: CodexRuntimePolicy | null, running: string, startedAt: number, now: number): string | null {
    if (!policy?.installed || policy.checkedAt > now || now - policy.checkedAt > 180_000) return null
    const target = policy.installed
    if (target === running) return null
    // Never downgrade or enter a preview channel automatically. An explicit
    // request is tied to the exact install and already-running wrappers only.
    const manual = policy.requestedAt >= startedAt && policy.requestedVersion === target
    if (!manual && (!policy.automatic || target.includes('-'))) return null
    const parts = (value: string) => value.split(/[-+]/, 1)[0].split('.').map(Number)
    const a = parts(running)
    const b = parts(target)
    const first = a.findIndex((part, index) => part !== b[index])
    if (first >= 0) return b[first] > a[first] ? target : null
    return running.includes('-') && (!target.includes('-') || manual) ? target : null
}

type Transport = Pick<CodexAppServerClient, 'connect' | 'initialize' | 'setExperimentalFeatureEnablement'
    | 'readThread' | 'resumeThread' | 'isQuiescent' | 'disconnect'>

export type SwitchResult = 'switched' | 'waiting' | 'failed' | 'detached'

/** Caller owns the dequeue loop. No turn/start, replay, archive or new thread. */
export async function switchIdleCodex<T extends Transport>(options: {
    current: T
    detached?: boolean
    create: () => T
    target: string
    resume: ThreadResumeParams | null
    signal: AbortSignal
    idle: () => boolean
    exactIdle: (response: unknown, threadId: string, allowNotLoaded: boolean) => boolean
    commit: (next: T) => void
}): Promise<SwitchResult> {
    const { current, resume, target, idle } = options
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(25_000)])
    let candidate: T | null = null
    let released = options.detached === true
    const check = async (client: T, allowNotLoaded = false) => {
        if (!resume) return true
        // The unloaded candidate needs the full preflight. After resume the
        // connected server can prove idle without transferring every old turn.
        if (resume.excludeTurns && !allowNotLoaded) {
            const read = await client.readThread({ threadId: resume.threadId, includeTurns: false }, { signal, requireConnected: true })
            if (read && typeof read === 'object' && 'thread' in read && read.thread && typeof read.thread === 'object'
                && 'status' in read.thread) return options.exactIdle(read, resume.threadId, false)
        }
        const result = await client.readThread({ threadId: resume.threadId, includeTurns: true }, { signal, requireConnected: true })
        return options.exactIdle(result, resume.threadId, allowNotLoaded)
    }
    try {
        if (!idle() || (!released && (!current.isQuiescent() || !await check(current) || !idle()))) return 'waiting'
        candidate = options.create()
        await candidate.connect()
        const hello = await candidate.initialize(managedClientInfo, signal)
        if (parseRunningCodexVersion(hello.userAgent) !== target) throw new Error('Unexpected Codex version')
        await candidate.setExperimentalFeatureEnablement({ enablement: { goals: true } }, signal).catch(() => {})
        signal.throwIfAborted()
        // Codex enforces a single writer. Validate the rollout read-only before
        // closing the owned writer. A new prompt before this point cancels the
        // handoff; after it the sole queue reader must wait for an exact resume.
        if (!await check(candidate, true) || !candidate.isQuiescent()) throw new Error('Unverified candidate')
        signal.throwIfAborted()
        if (!idle() || (!released && !current.isQuiescent())) return 'waiting'
        if (!released) {
            released = true
            await current.disconnect()
        }
        signal.throwIfAborted()
        if (resume) {
            const restored = await candidate.resumeThread(resume, { signal, requireConnected: true })
            if (restored.thread?.id !== resume.threadId || !await check(candidate)) throw new Error('Unverified resume')
        }
        signal.throwIfAborted()
        if (!candidate.isQuiescent()) throw new Error('Candidate not idle')
        options.commit(candidate)
        candidate = null
        return 'switched'
    } catch {
        return released ? 'detached' : 'failed'
    } finally {
        if (candidate) await candidate.disconnect().catch(() => {})
    }
}

// No guessed PID or external thread: only the launcher's own connected client.
// Recheck both local work and the Hub queue after asynchronous probes.
export async function parkIdleCodex(options: {
    current: Pick<CodexAppServerClient, 'readThread' | 'getThreadGoal' | 'isQuiescent' | 'park'>
    threadId: string
    idle: () => boolean
    confirm: () => Promise<boolean>
    signal: AbortSignal
    exactIdle: (response: unknown, threadId: string) => boolean
}): Promise<boolean> {
    const { current, threadId, idle } = options
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(12_000)])
    const safe = () => !signal.aborted && idle() && current.isQuiescent()
    if (!safe() || !await options.confirm() || !safe()) return false
    const { goal } = await current.getThreadGoal({ threadId }, { signal })
    if (goal !== null && goal?.status !== 'complete' && goal?.status !== 'paused') return false
    if (!safe()) return false
    // A parking probe must not deserialize the whole transcript into the
    // wrapper we want to keep small. Require an explicit live idle status.
    const read = await current.readThread({ threadId, includeTurns: false }, { signal, requireConnected: true })
    if (!options.exactIdle(read, threadId) || !safe() || !await options.confirm() || !safe()) return false
    await current.park()
    return true
}
