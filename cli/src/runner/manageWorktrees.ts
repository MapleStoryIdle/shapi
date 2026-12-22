import { createHmac, randomBytes } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { GitWorktree, GitWorktreeRequest, GitWorktreeResult, GitWorktreeRpcRequest } from '@hapi/protocol/schemas'
import { createWorktree, readWorktrees, removeWorktree, runWorktreeGit } from './worktree'

const reviewKey = randomBytes(32)
const mutations = new Set<string>()
type TargetRequest = Exclude<GitWorktreeRequest, { action: 'list' | 'create' }>
type Failure = Extract<GitWorktreeResult, { success: false }>

function failure(code: NonNullable<Failure['code']>): Failure {
    return { success: false, code, error: 'Worktree operation blocked: ' + code }
}

function contains(parent: string, child: string): boolean {
    const part = relative(parent, child)
    return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}

async function missing(path: string): Promise<boolean> {
    try {
        await lstat(path)
        return false
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
}

async function retainingBranch(cwd: string, head: string, timeout: number): Promise<string | null> {
    const { stdout, stderr } = await runWorktreeGit([
        '--no-replace-objects', 'for-each-ref', '--count=1', '--format=%(refname:lstrip=2)',
        '--contains=' + head, 'refs/heads/'
    ], cwd, timeout)
    if (stderr.trim()) throw new Error('Unable to verify detached commit')
    return stdout.trim() || null
}

// Bind explicit force confirmation to this checkout and its dirty snapshot. Never send file names or contents.
async function reviewChanges(tree: GitWorktree, raw: string, deadline: number): Promise<void> {
    const entries = raw.split('\0').filter(Boolean)
    const ignored = entries.filter(entry => entry.startsWith('!! ')).length
    const digest = createHmac('sha256', reviewKey).update(JSON.stringify([tree.path, tree.head, tree.branch, raw]))
    const root = await lstat(tree.path, { bigint: true })
    digest.update(`${root.dev}:${root.ino}:${root.ctimeNs};`)
    for (let i = 0; i < entries.length; i += 32) {
        if (Date.now() >= deadline) throw new Error('Status timed out')
        const stats = await Promise.all(entries.slice(i, i + 32).map(async entry => {
            const file = resolve(tree.path, entry.slice(3))
            if (!contains(tree.path, file)) throw new Error('Invalid status path')
            try {
                const info = await lstat(file, { bigint: true })
                return `${info.ino}:${info.size}:${info.ctimeNs}:${info.mtimeNs}`
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'deleted'
                throw error
            }
        }))
        digest.update(stats.join(';') + ';')
    }
    tree.changes = { modified: entries.length - ignored, ignored, review: digest.digest('hex') }
}

async function inspect(tree: GitWorktree, cwd: string, deadline: number): Promise<void> {
    const remaining = () => {
        const timeout = deadline - Date.now()
        if (timeout <= 0) throw new Error('Worktree check timed out')
        return timeout
    }
    try {
        if (tree.bare || !tree.head || deadline <= Date.now()) return
        if (!tree.branch) tree.retainedBy = await retainingBranch(cwd, tree.head, remaining())
        if (tree.prunable) {
            tree.missing = await missing(tree.path)
            return
        }
        const { stdout, stderr } = await runWorktreeGit([
            '--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames',
            '--untracked-files=normal', '--ignored=matching', '--ignore-submodules=none'
        ], tree.path, remaining())
        if (stderr.trim()) return
        if (!stdout) {
            tree.status = 'clean'
            return
        }
        tree.status = stdout.split('\0').some(field => field && !field.startsWith('!! ')) ? 'modified' : 'ignored'
        if (!tree.primary && !tree.current && !tree.inUse && !tree.locked && !tree.nested) {
            await reviewChanges(tree, stdout, deadline)
        }
    } catch {
        tree.status = 'unavailable'
    }
}

// A registered directory might now contain a different checkout, a symlink or an unrelated project.
async function matchesCheckout(cwd: string, tree: GitWorktree): Promise<boolean> {
    try {
        const dotGit = join(tree.path, '.git')
        if (!(await lstat(dotGit)).isFile() || (await realpath(tree.path)) !== tree.path) return false
        const [common, local] = await Promise.all([
            runWorktreeGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd),
            runWorktreeGit(['rev-parse', '--absolute-git-dir'], tree.path)
        ])
        const gitDir = await realpath(local.stdout.replace(/\r?\n$/, ''))
        if (dirname(gitDir) !== await realpath(join(common.stdout.replace(/\r?\n$/, ''), 'worktrees'))) return false
        const pointer = (await readFile(join(gitDir, 'gitdir'), 'utf8')).replace(/\r?\n$/, '')
        return resolve(gitDir, pointer) === dotGit
    } catch {
        return false
    }
}

async function saveBranch(tree: GitWorktree, request: Extract<TargetRequest, { action: 'saveBranch' }>): Promise<GitWorktreeResult> {
    if (tree.branch || tree.bare) return failure('protected')
    const { cwd, branch, head, attach } = request
    if (attach && (tree.inUse || tree.locked || tree.prunable || tree.nested || tree.primary || tree.current)) {
        return failure(tree.inUse ? 'inUse' : 'protected')
    }
    const checked = await runWorktreeGit(['check-ref-format', '--branch', branch], cwd)
    if (checked.stdout.trim() !== branch) return failure('protected')
    const existing = await runWorktreeGit(['branch', '--list', '--format=%(refname)', '--', branch], cwd)
    if (existing.stdout.trim()) return failure('branchExists')
    if (attach) {
        if (!await matchesCheckout(cwd, tree)) return failure('protected')
        await runWorktreeGit(['switch', '--no-track', '-c', branch, head], tree.path, 15_000)
    } else {
        // A missing checkout or a session in use can still have its commit pinned without changing HEAD.
        await runWorktreeGit(['branch', '--no-track', '--', branch, head], cwd)
    }
    return { success: true, path: tree.path }
}

async function mutate(request: TargetRequest, activePaths: string[]): Promise<GitWorktreeResult> {
    const { cwd, path, head } = request
    const trees = await readWorktrees(cwd)
    const tree = trees.find(item => item.path === path)
    if (!tree || tree.head !== head || tree.bare) return failure('protected')
    tree.inUse = activePaths.some(dir => contains(tree.path, dir))
    tree.nested = trees.some(other => other !== tree && contains(tree.path, other.path))
    if (request.action === 'saveBranch') return saveBranch(tree, request)
    if (tree.primary || tree.current || tree.locked || tree.branch !== request.branch
        || tree.prunable !== (request.action === 'prune')) return failure('protected')
    if (tree.inUse) return failure('inUse')
    if (tree.nested) return failure('nested')
    if (!tree.prunable && !await matchesCheckout(cwd, tree)) return failure('protected')
    await inspect(tree, cwd, Date.now() + 5_000)
    if (!tree.branch && !tree.retainedBy) return failure(tree.retainedBy === null ? 'unretained' : 'unavailable')
    if (request.action === 'prune') {
        // Only prune this missing path, never all stale entries via a repository-wide prune.
        if (!tree.missing) return failure('protected')
    } else if (request.action === 'forceRemove') {
        if (!tree.changes || tree.changes.review !== request.review) return failure('reviewChanged')
    } else if (tree.status !== 'clean') {
        return failure(tree.status === 'modified' ? 'changed' : tree.status)
    }
    // Recheck identity after the potentially slow status probe.
    const latest = await readWorktrees(cwd)
    const target = latest.find(item => item.path === path)
    if (!target || target.primary || target.current || target.locked || target.bare || target.head !== head
        || target.branch !== tree.branch || target.prunable !== tree.prunable
        || latest.some(item => item !== target && contains(path, item.path))) return failure('protected')
    if (tree.prunable && !await missing(path)) return failure('protected')
    const result = await removeWorktree({ repoRoot: cwd, worktreePath: tree.path, force: request.action === 'forceRemove' })
    return result.ok ? { success: true, path: tree.path } : { success: false, error: result.error }
}

export async function manageWorktrees(input: GitWorktreeRpcRequest): Promise<GitWorktreeResult> {
    const { request, activeDirectories } = input
    const { cwd } = request
    try {
        if (request.action === 'create') {
            const result = await createWorktree({ basePath: cwd, branch: request.branch })
            return result.ok ? { success: true, path: result.info.worktreePath } : { success: false, error: result.error }
        }

        const activePaths = await Promise.all(activeDirectories.map(async path => await realpath(path).catch(() => resolve(path))))
        if (request.action !== 'list') {
            if (mutations.has(request.path)) return failure('protected')
            mutations.add(request.path)
            try {
                return await mutate(request, activePaths)
            } finally {
                mutations.delete(request.path)
            }
        }
        const trees = await readWorktrees(cwd)
        const deadline = Date.now() + 8_000
        let cursor = 0
        const worker = async () => {
            while (cursor < trees.length) {
                const tree = trees[cursor++]
                tree.inUse = activePaths.some(dir => contains(tree.path, dir))
                tree.nested = trees.some(other => other !== tree && contains(tree.path, other.path))
                await inspect(tree, cwd, Math.min(Date.now() + 3_000, deadline))
            }
        }
        await Promise.all([worker(), worker(), worker()])
        return { success: true, worktrees: trees }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Git worktree operation failed' }
    }
}
