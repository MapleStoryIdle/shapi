import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { MemoryContextSchema, MemoryPathSchema, type MemoryContext } from '@hapi/protocol/schemas'

const git = promisify(execFile)

// Do not forward raw URLs, userinfo, query strings, local paths or URL rewrite rules.
export function repositoryIdentity(remote: string): string | undefined {
    const scp = remote.match(/^(?:[^@/:\s]+@)?([\w.-]+):([^:/].*)$/)
    try {
        if (/^[a-z]:/i.test(remote) || /[\\\r\n]/.test(remote)) return
        const url = new URL(scp ? 'ssh://' + scp[1] + '/' + scp[2] : remote)
        if (!['https:', 'ssh:', 'git:', 'http:'].includes(url.protocol)) return
        const path = url.pathname.replace(/\/$/, '').replace(/\.git$/, '')
        const port = (url.protocol === 'ssh:' && url.port === '22') || (url.protocol === 'git:' && url.port === '9418')
            ? '' : url.port
        const value = url.hostname.toLowerCase() + (port ? ':' + port : '') + path
        return MemoryContextSchema.shape.repository.safeParse(value).data
    } catch {
        return
    }
}

export async function memoryContext(cwd: string): Promise<MemoryContext> {
    const path = await realpath(MemoryPathSchema.parse(cwd))
    if (!(await stat(path)).isDirectory()) throw new Error('memory_not_directory')
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const options = { cwd: path, env: { ...env, LC_ALL: 'C', LANG: 'C' }, timeout: 1200, maxBuffer: 8192, encoding: 'utf8' } as const
    const uncertain = MemoryContextSchema.parse({ path, uncertain: true })
    try {
        const gitRoot = await git('git', ['rev-parse', '--show-toplevel', '--git-common-dir'], options)
        const parts = gitRoot.stdout.trimEnd().split(/\r?\n/)
        if (parts.length !== 2 || !parts[0] || !parts[1]) return uncertain
        const root = await realpath(parts[0])
        const child = relative(root, path)
        if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) return uncertain
        const origin = await git('git', ['config', '--local', '--no-includes', '--get-all', 'remote.origin.url'], options)
            .then(result => repositoryIdentity(result.stdout.trim()), (error: unknown) => {
                if (error instanceof Error && 'code' in error && error.code === 1) return undefined
                throw error
            })
        // Linked worktrees share a Git common dir. Without a public identity
        // keep this key on the same Runner, never infer one from the folder name.
        if (!origin) {
            const common = await realpath(resolve(path, parts[1]))
            const commonRoot = basename(common) === '.git' ? dirname(common) : common
            return MemoryContextSchema.parse({ path, root, ...(commonRoot !== root && { commonRoot }) })
        }
        return MemoryContextSchema.parse({ path, root, repository: origin })
    } catch (error) {
        // A timeout, bad ownership, permission error or missing git binary does
        // not prove that this path is outside a nested repository.
        if (error instanceof Error && 'code' in error && error.code === 128 && 'stderr' in error
            && typeof error.stderr === 'string'
            && error.stderr.trim() === 'fatal: not a git repository (or any of the parent directories): .git') {
            return { path }
        }
        return uncertain
    }
}
