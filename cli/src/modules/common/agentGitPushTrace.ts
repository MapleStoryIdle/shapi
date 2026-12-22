import { rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { clearGitPushTraceEnv } from '@/agent/sessionProcessEnv'
import type { GitPushTraceEvidence } from './agentGitPush'
import { parsePipelineRemote } from './handlers/git'

type TraceState = {
    cwd?: string
    argv?: string[]
    startedAt?: number
    receivedAt?: number
    finishedAt?: number
    push?: boolean
    transport?: GitPushTraceEvidence['transport']
}
const MAX_STATES = 128
const MAX_SOCKETS = 32
const MAX_LINE = 32 * 1024

/** Consume only Git's per-process evidence, not an agent's command text or output. */
export function createGitPushTraceConsumer(onPush: (push: GitPushTraceEvidence) => void) {
    const states = new Map<string, TraceState>()
    function stateFor(sid: string): TraceState {
        const current = states.get(sid)
        if (current) return current
        if (states.size >= MAX_STATES) states.delete(states.keys().next().value!)
        const next: TraceState = {}
        states.set(sid, next)
        return next
    }
    function report(sid: string, state: TraceState) {
        const { push, cwd, argv, startedAt, receivedAt, finishedAt, transport } = state
        if (!push || !cwd || !argv || startedAt === undefined || receivedAt === undefined || finishedAt === undefined ||
            receivedAt < startedAt || receivedAt > finishedAt) return
        states.delete(sid)
        onPush({ cwd, argv, startedAt, receivedAt, finishedAt, ...(transport ? { transport } : {}) })
    }
    return (line: string): void => {
        let row: Record<string, unknown>
        try {
            const parsed: unknown = JSON.parse(line)
            if (!parsed || typeof parsed !== 'object') return
            row = parsed as Record<string, unknown>
        } catch { return }
        const sid = typeof row.sid === 'string' ? row.sid : ''
        if (!sid || sid.length > 1024) return
        const at = typeof row.time === 'string' ? Date.parse(row.time) : NaN
        if (row.event === 'region_leave' && row.category === 'send_pack' && row.label === 'receive_status' && Number.isFinite(at)) {
            // HTTPS delegates to a child helper. Its Trace2 session ID embeds
            // its ancestors, even when its socket is delivered before theirs.
            for (let owner = sid; owner; owner = owner.includes('/') ? owner.slice(0, owner.lastIndexOf('/')) : '') {
                const state = stateFor(owner)
                state.receivedAt = Math.max(state.receivedAt ?? 0, at)
                report(owner, state)
            }
        } else if (row.event === 'start' && Number.isFinite(at) && Array.isArray(row.argv) &&
            row.argv.every((arg): arg is string => typeof arg === 'string') && row.argv.includes('push')) {
            const state = stateFor(sid)
            state.argv = row.argv
            state.startedAt = at
        } else if (row.event === 'def_repo' && typeof row.worktree === 'string' && isAbsolute(row.worktree)) {
            const state = states.get(sid)
            if (state?.argv) state.cwd = row.worktree
        } else if (row.event === 'cmd_name') {
            const state = states.get(sid)
            if (state) state.push = row.name === 'push'
        } else if (row.event === 'child_start' && Array.isArray(row.argv)) {
            const state = states.get(sid)
            if (!state?.push) return
            const last = row.argv.at(-1)
            if (typeof last !== 'string') return
            if (row.child_class === 'remote-http' || row.child_class === 'remote-https') {
                state.transport = parsePipelineRemote(last) ?? undefined
            } else if (row.child_class === 'transport/ssh') {
                const target = row.argv.at(-2)
                const project = /^git-receive-pack '([^']+)'$/.exec(last)?.[1]
                if (typeof target === 'string' && project) state.transport = parsePipelineRemote(target + ':' + project) ?? undefined
            }
        } else if (row.event === 'exit') {
            const state = states.get(sid)
            if (!state?.push || row.code !== 0 || !Number.isFinite(at)) states.delete(sid)
            else {
                state.finishedAt = at
                report(sid, state)
                // Keep a short gap for HTTP helper events arriving on a different socket.
                if (states.get(sid) === state) {
                    setTimeout(() => { if (states.get(sid) === state) states.delete(sid) }, 1000).unref()
                }
            }
        }
    }
}

/** One private stream socket per managed agent process. Never create trace files. */
export async function startAgentGitPushTrace(
    onPush: (push: GitPushTraceEvidence) => void,
    env: NodeJS.ProcessEnv = process.env
): Promise<(() => void) | undefined> {
    // A nested CLI or an older Runner can still pass a live parent socket.
    // Detach before any await so even a failed bind cannot report to the parent.
    clearGitPushTraceEnv(env)
    if (process.platform === 'win32') return undefined
    const directory = await mkdtemp(join(tmpdir(), 'shapi-git-')).catch(() => null)
    if (!directory) return undefined
    const path = join(directory, 'trace')
    const target = 'af_unix:stream:' + path
    const consume = createGitPushTraceConsumer(onPush)
    const sockets = new Set<Socket>()
    const server = createServer(socket => {
        if (sockets.size >= MAX_SOCKETS) { socket.destroy(); return }
        sockets.add(socket)
        socket.unref()
        socket.setEncoding('utf8')
        let rest = ''
        socket.on('data', (chunk: string) => {
            const lines = (rest + chunk).split('\n')
            rest = lines.pop() ?? ''
            if (rest.length > MAX_LINE) socket.destroy()
            for (const line of lines) if (line.length <= MAX_LINE) consume(line)
        })
        socket.on('close', () => { sockets.delete(socket) })
        socket.on('error', () => { socket.destroy() })
    })
    server.maxConnections = MAX_SOCKETS
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(path, () => { server.off('error', reject); resolve() })
        })
    } catch {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
        return undefined
    }
    server.unref()
    env.GIT_TRACE2_EVENT = target
    env.GIT_TRACE2_EVENT_BRIEF = '0'
    env.GIT_TRACE2_EVENT_NESTING = '5'
    let stopped = false
    const stop = () => {
        if (stopped) return
        stopped = true
        if (env.GIT_TRACE2_EVENT === target) clearGitPushTraceEnv(env)
        for (const socket of sockets) socket.destroy()
        server.close()
        try { rmSync(directory, { recursive: true, force: true }) } catch { /* Temporary socket cleanup is best-effort. */ }
    }
    server.on('error', stop)
    return stop
}
