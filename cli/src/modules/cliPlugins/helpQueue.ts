import { mkdtemp, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { execute, snapshot } from './process'

type Source = { path: string; sha256: string }

// One job per registered CLI/revision, one process per Runner. Coalesce bursts
// of registration, sync and file events without blocking an interactive call.
export function createHelpQueue(dir: string, source: (id: string, revision: number) => Source | undefined,
    allowed: () => Promise<boolean>, record: (id: string, revision: number, text: string) => void) {
    const pending = new Map<string, number>()
    const requested = new Map<string, number>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let active: { id: string; controller: AbortController } | undefined

    async function index(id: string, revision: number, signal: AbortSignal) {
        if (signal.aborted || !source(id, revision) || !await allowed()) return
        const file = source(id, revision)
        if (!file || signal.aborted) return
        // Never use the live executable, user login, project cwd, flags from a
        // manifest or names extracted from untrusted help to launch a command.
        const isolated = await mkdtemp(join(dir, '.help-'))
        try {
            const program = join(isolated, basename(file.path))
            await snapshot(file.path, program, file.sha256)
            if (signal.aborted || !source(id, revision)) return
            const output = await execute(program, ['--help'], signal, 2000)
            if (!signal.aborted && source(id, revision)) record(id, revision, output)
        } finally {
            await rm(isolated, { recursive: true, force: true })
        }
    }
    async function drain() {
        timer = undefined
        for (const [id, revision] of pending) {
            pending.delete(id)
            const controller = new AbortController()
            active = { id, controller }
            try { await index(id, revision, controller.signal) }
            catch { /* Missing or invalid help must not disable a usable CLI. */ }
            finally { active = undefined }
        }
    }
    function cancel(id: string) {
        pending.delete(id)
        requested.delete(id)
        if (active?.id === id) active.controller.abort()
    }
    return {
        enqueue(id: string, revision: number) {
            if (requested.get(id) === revision) return
            cancel(id)
            requested.set(id, revision)
            pending.set(id, revision)
            if (!active && !timer) {
                timer = setTimeout(drain, 350)
                timer.unref()
            }
        },
        cancel,
        stop() {
            clearTimeout(timer)
            timer = undefined
            pending.clear()
            requested.clear()
            active?.controller.abort()
        }
    }
}
