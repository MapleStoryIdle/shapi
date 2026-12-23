import { posix } from 'node:path'
import type { CodeNavigation, SessionFileBrowserRequest } from '@hapi/protocol/schemas'
import { readSourceFile } from '../sourceFile'
import { candidateFiles } from './candidates'
import { tokenize, type Point, type Unit } from './syntax'

export type Request = Extract<SessionFileBrowserRequest, { action: 'navigate' }>

// Request-local only: no cross-session state, polling, background builds or project writes.
export class Query {
    readonly files = new Map<string, Unit>()
    readonly scanned = new Set<string>()
    readonly targets = new Map<string, CodeNavigation['targets'][number]>()
    private readonly deadline = performance.now() + 1000
    private remaining = 4 * 1024 * 1024
    private tokens = 75000
    private probes = 64
    partial = false
    uncertain = false

    constructor(readonly root: string, readonly request: Request) {}

    async load(path: string, optional = false): Promise<Unit | undefined> {
        const known = this.files.get(path)
        if (known) return known
        if (this.files.size >= 16 || --this.probes < 0 || performance.now() >= this.deadline
            || path.length > 4096 || path.startsWith('../') || path.startsWith('/') || path.includes('\\')) {
            this.partial = true
            return
        }
        try {
            const { content, version } = await readSourceFile(this.root, path)
            if ((this.remaining -= Buffer.byteLength(content)) < 0 || this.tokens <= 0) {
                this.partial = true
                return
            }
            const unit = tokenize(path, content, version)
            this.tokens -= unit.tokens.length
            if (unit.incomplete || this.tokens < 0) this.partial = true
            this.files.set(path, unit)
            return unit
        } catch (error) {
            if (!optional || (error as NodeJS.ErrnoException).code !== 'ENOENT') this.partial = true
            return
        }
    }

    async scan(name: string) {
        if (this.scanned.has(name)) return
        const time = Math.floor(this.deadline - performance.now())
        if (time <= 0 || this.scanned.size >= 6) {
            this.partial = true
            return
        }
        this.scanned.add(name)
        const result = await candidateFiles(this.root, name, time)
        if (result.incomplete) this.partial = true
        const rank = (path: string) => posix.basename(path) === name + '.java' ? 0 : path.includes('/test/') ? 2 : 1
        result.paths.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
        for (const path of result.paths) {
            if (this.files.has(path)) continue
            if (this.files.size >= 16 || performance.now() >= this.deadline) {
                this.partial = true
                break
            }
            await this.load(path)
        }
    }

    add({ unit, at }: Point, label?: string) {
        const { line, column, word } = unit.tokens[at]
        const key = JSON.stringify([unit.path, line, column])
        if (this.targets.has(key)) return
        if (this.targets.size >= 20) {
            this.partial = true
            return
        }
        const target = { path: unit.path, version: unit.version, line, column, text: (label ?? word).slice(0, 240) }
        if (Buffer.byteLength(JSON.stringify([...this.targets.values(), target])) > 31000) {
            this.partial = true
            return
        }
        this.targets.set(key, target)
    }

    result(): CodeNavigation {
        const targets = [...this.targets.values()]
        return { targets, resolution: this.partial ? 'partial' : !targets.length ? 'notFound'
            : targets.length === 1 && !this.uncertain ? 'exact' : 'candidates' }
    }
}
