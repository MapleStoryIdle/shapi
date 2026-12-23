import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'

// One watcher per approved directory. Coalesce rename/write bursts across all sessions.
// Missed events are safe: help and run always verify the current source independently.
export function watchPlugins(onChange: (id: string) => Promise<void>, dirty: (id: string) => void) {
    const watched = new Map<string, FSWatcher>()
    const targets = new Map<string, string[]>()
    const byFile = new Map<string, Set<string>>()
    const changed = new Set<string>()
    const checking = new Map<string, Promise<void>>()
    function verify(id: string) {
        const prior = checking.get(id)
        if (prior) return prior
        if (!changed.delete(id) || !targets.has(id)) return
        const task = onChange(id).catch(() => {}).finally(() => checking.delete(id))
        checking.set(id, task)
        return task
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    function enqueue(id: string) {
        dirty(id)
        changed.add(id)
        if (timer || running) return
        timer = setTimeout(async () => {
            timer = undefined
            running = true
            try {
                for (const key of changed) {
                    await verify(key)
                }
            } finally { running = false }
        }, 350)
        timer.unref()
    }
    function set(id: string, ...files: string[]) {
        const prior = targets.get(id) ?? []
        if (prior.length === files.length && prior.every((file, i) => file === files[i])) return
        for (const file of prior) {
            const owners = byFile.get(file)
            owners?.delete(id)
            if (!owners?.size) byFile.delete(file)
        }
        if (files.length) {
            targets.set(id, files)
            for (const file of files) {
                const owners = byFile.get(file) ?? new Set<string>()
                owners.add(id)
                byFile.set(file, owners)
            }
        } else { targets.delete(id); changed.delete(id) }
        const dirs = new Set([...byFile.keys()].map(p => dirname(p)))
        for (const [dir, watcher] of watched) {
            if (dirs.has(dir)) continue
            watcher.close()
            watched.delete(dir)
        }
        for (const dir of dirs) {
            if (watched.size >= 2 * (128 + 64)) break
            if (!watched.has(dir)) observe(dir)
        }
    }
    function affected(dir: string, notify: (id: string) => void) {
        for (const [file, owners] of byFile) {
            if (dirname(file) === dir) for (const id of owners) notify(id)
        }
    }
    function observe(dir: string) {
        try {
            const watcher = watch(dir, { persistent: false }, (_, name) => {
                if (!name) return affected(dir, enqueue)
                const changedPath = join(dir, name)
                for (const id of byFile.get(changedPath) ?? []) enqueue(id)
            })
            watcher.on('error', () => {
                watcher.close()
                watched.delete(dir)
                affected(dir, dirty)
            })
            watched.set(dir, watcher)
        } catch { affected(dir, dirty) }
    }
    return {
        set,
        // Share in-flight work across searches. Never scan/re-open every skill
        // on a hot path; promote at most one bounded batch of queued validations.
        async verifyPending(matches: (id: string) => boolean) {
            const tasks = new Set<Promise<void>>()
            for (const [id, task] of checking) if (matches(id)) tasks.add(task)
            for (const id of changed) {
                if (checking.size >= AGENT_REQUEST_LIMIT || tasks.size >= AGENT_REQUEST_LIMIT) break
                if (!matches(id)) continue
                const task = verify(id)
                if (task) tasks.add(task)
            }
            if (tasks.size) await Promise.all(tasks)
        },
        close() {
            clearTimeout(timer)
            timer = undefined
            for (const w of watched.values()) w.close()
            watched.clear()
            targets.clear()
            byFile.clear()
            changed.clear()
        }
    }
}
