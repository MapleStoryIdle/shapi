import { execFile, type ExecFileOptions } from 'child_process'
import { lstat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'util'
import type {
    CommandResponse,
    GitBranchOption,
    GitBranchResponse,
    GitBranchesResponse,
    MachineGitBranchCreateRequest,
    MachineGitBranchCommitRequest,
    MachineGitBranchSwitchRequest
} from '@hapi/protocol/apiTypes'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import { GitPushReceiptSchema, PIPELINE_RECENT_WINDOW_MS, PipelineBranchSchema, PipelineGitTargetSchema, type GitPushReceipt, type PipelineGitProbe, type PipelineGitProbeResult, type PipelineGitTarget } from '@hapi/protocol/schemas'
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { validatePath } from '../pathSecurity'
import { rpcError } from '../rpcResponses'
import { runnerGitChildRepositoryCache, scanDirectChildRepositories } from '../gitChildRepositories'
import { ProjectRepositorySchema, type ProjectRepository } from '@hapi/protocol/schemas'

const execFileAsync = promisify(execFile)

interface GitStatusRequest {
    cwd?: string
    timeout?: number
}

interface GitDiffNumstatRequest {
    cwd?: string
    staged?: boolean
    timeout?: number
}

interface GitDiffFileRequest {
    cwd?: string
    filePath: string
    staged?: boolean
    timeout?: number
}

type GitCommandResponse = CommandResponse

const GIT_BRANCH_FETCH_TIMEOUT_MS = 30_000
const GIT_BRANCH_REMOTE_TIMEOUT_MS = 60_000

function resolveCwd(requestedCwd: string | undefined, workingDirectory: string): { cwd: string; error?: string } {
    const cwd = requestedCwd ?? workingDirectory
    const validation = validatePath(cwd, workingDirectory)
    if (!validation.valid) {
        return { cwd, error: validation.error ?? 'Invalid working directory' }
    }
    return { cwd }
}

function validateFilePath(filePath: string, workingDirectory: string): string | null {
    const validation = validatePath(filePath, workingDirectory)
    if (!validation.valid) {
        return validation.error ?? 'Invalid file path'
    }
    return null
}

async function runGitCommand(
    args: string[],
    cwd: string,
    timeout?: number,
    noPrompt = false
): Promise<GitCommandResponse> {
    try {
        const options: ExecFileOptions = {
            cwd,
            ...(args[0] === 'ls-remote' ? { maxBuffer: 8 * 1024 * 1024 } : {}),
            env: { ...process.env, LC_ALL: 'C', LANG: 'C', ...(noPrompt ? { GIT_TERMINAL_PROMPT: '0' } : {}) },
            timeout: timeout ?? 10_000
        }
        const { stdout, stderr } = await execFileAsync('git', args, options)
        return {
            success: true,
            stdout: stdout ? stdout.toString() : '',
            stderr: stderr ? stderr.toString() : '',
            exitCode: 0
        }
    } catch (error) {
        const execError = error as NodeJS.ErrnoException & {
            stdout?: string
            stderr?: string
            code?: number | string
            killed?: boolean
        }

        if (execError.code === 'ETIMEDOUT' || execError.killed) {
            return rpcError('Command timed out', {
                stdout: execError.stdout ? execError.stdout.toString() : '',
                stderr: execError.stderr ? execError.stderr.toString() : '',
                exitCode: typeof execError.code === 'number' ? execError.code : -1
            })
        }

        return rpcError(execError.message || 'Command failed', {
            stdout: execError.stdout ? execError.stdout.toString() : '',
            stderr: execError.stderr ? execError.stderr.toString() : execError.message || 'Command failed',
            exitCode: typeof execError.code === 'number' ? execError.code : 1
        })
    }
}

/** Return complete status for the Files view. */
export async function getGitStatusForCwd(cwd: string, timeout?: number): Promise<GitCommandResponse> {
    return await runGitCommand(
        ['status', '--porcelain=v2', '--branch', '--untracked-files=all'],
        cwd,
        timeout
    )
}

/**
 * `git rev-parse --git-dir --git-common-dir` uses different directories for
 * a linked worktree. The primary checkout reports the same directory twice.
 */
export function isLinkedGitWorktree(gitDirectoriesOutput: string, cwd: string): boolean {
    const [rawGitDir = '', rawCommonDir = ''] = gitDirectoriesOutput
        .split(/\r?\n/)
        .map((value) => value.trim())
    if (!rawGitDir || !rawCommonDir) {
        return false
    }

    const normalize = (path: string) => {
        const resolved = isAbsolute(path) ? path : resolve(cwd, path)
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved
    }
    return normalize(rawGitDir) !== normalize(rawCommonDir)
}

export function hasGitWorktreeChanges(statusOutput: string): boolean {
    return statusOutput
        .split(/\r?\n/)
        .some((line) => line.length > 0 && !line.startsWith('# '))
}

/**
 * Read the checked-out branch and dirty state for a project-list subtitle.
 * The web caches this result by machine + directory, so multiple session cards
 * for one project share a single probe.
 */
export async function getGitBranchStatusForCwd(cwd: string, timeout?: number): Promise<GitBranchResponse> {
    const gitDirectories = await runGitCommand(['rev-parse', '--git-dir', '--git-common-dir'], cwd, timeout)
    if (!gitDirectories.success) {
        if (isConfirmedNonGitDirectory(gitDirectories)) {
            return { success: true, repositoryState: 'non-git', ...await runnerGitChildRepositoryCache.get(cwd) }
        }
        return { ...gitDirectories, repositoryState: 'error' }
    }
    const status = await runGitCommand(['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], cwd, timeout)
    if (!status.success) return { ...status, repositoryState: 'error' }

    return {
        ...status,
        repositoryState: 'git',
        isWorktree: isLinkedGitWorktree(gitDirectories.stdout ?? '', cwd),
        isDirty: hasGitWorktreeChanges(status.stdout ?? ''),
        ...await runnerGitChildRepositoryCache.get(cwd)
    }
}

export function isConfirmedNonGitDirectory(result: GitCommandResponse): boolean {
    return !result.success && result.exitCode === 128
        && /^fatal: not a git repository \(or any (?:of the parent directories|parent up to mount point [^\r\n]+)\)(?:: \.git)?\r?$/m.test(result.stderr ?? '')
}

function gitBranchFailure(
    result: GitCommandResponse,
    code?: GitBranchesResponse['code']
): GitBranchesResponse {
    return {
        success: false,
        error: result.error ?? result.stderr ?? 'Git command failed',
        ...(code ? { code } : {})
    }
}

function splitGitLines(output: string | undefined): string[] {
    return (output ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
}

function parseGitNumstat(output: string | undefined): { additions: number; deletions: number } {
    let additions = 0
    let deletions = 0

    for (const line of splitGitLines(output)) {
        const [added, removed] = line.split('\t')
        const addedCount = Number.parseInt(added ?? '', 10)
        const removedCount = Number.parseInt(removed ?? '', 10)
        if (Number.isFinite(addedCount)) additions += addedCount
        if (Number.isFinite(removedCount)) deletions += removedCount
    }

    return { additions, deletions }
}

function getRemoteBranchOption(ref: string): GitBranchOption | null {
    const separator = ref.indexOf('/')
    if (separator <= 0 || separator === ref.length - 1) return null

    const name = ref.slice(separator + 1)
    if (name === 'HEAD') return null

    // `ref` is retained for the RPC mutation. The UI intentionally only
    // receives `name`, so a conventional `origin/` prefix never leaks into
    // the branch list.
    return { ref, name }
}

function countChangedFiles(statusOutput: string | undefined): number {
    return splitGitLines(statusOutput).length
}

function getDefaultPushRemote(output: string | undefined): string | null {
    const remotes = splitGitLines(output)
    if (remotes.includes('origin')) return 'origin'
    return remotes.length === 1 ? remotes[0] ?? null : null
}

function getRemoteNameFromUpstream(upstream: string | null | undefined): string | null {
    if (!upstream) return null
    const separator = upstream.indexOf('/')
    return separator > 0 ? upstream.slice(0, separator) : null
}

function isNotGitRepository(result: GitCommandResponse): boolean {
    return /not a git repository/i.test(`${result.error ?? ''}\n${result.stderr ?? ''}`)
}

/**
 * Read the complete branch picker payload in a bounded number of lightweight
 * Git calls. This is a machine-level helper so original Codex and SHAPI
 * sessions can share exactly the same branch controls.
 */
export async function getGitBranchesForCwd(cwd: string): Promise<GitBranchesResponse> {
    const repository = await runGitCommand(['rev-parse', '--is-inside-work-tree'], cwd)
    if (!repository.success || repository.stdout?.trim() !== 'true') {
        return gitBranchFailure(repository, isNotGitRepository(repository) ? 'not_git_repository' : undefined)
    }

    const [current, status, numstat, local, remote, remoteNames, upstream] = await Promise.all([
        runGitCommand(['branch', '--show-current'], cwd),
        runGitCommand(['status', '--porcelain=v1', '--untracked-files=all'], cwd),
        // Comparing with HEAD covers staged and unstaged tracked changes in
        // one pass. An unborn repository simply has no line totals yet.
        runGitCommand(['diff', '--numstat', 'HEAD'], cwd),
        runGitCommand(['for-each-ref', '--format=%(refname:short)', '--sort=refname', 'refs/heads'], cwd),
        runGitCommand(['for-each-ref', '--format=%(refname:short)', '--sort=refname', 'refs/remotes'], cwd),
        runGitCommand(['remote'], cwd),
        runGitCommand(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], cwd)
    ])

    if (!status.success) return gitBranchFailure(status)
    if (!local.success) return gitBranchFailure(local)
    if (!remote.success) return gitBranchFailure(remote)

    const { additions, deletions } = numstat.success
        ? parseGitNumstat(numstat.stdout)
        : { additions: 0, deletions: 0 }
    const currentBranch = current.success && current.stdout?.trim()
        ? current.stdout.trim()
        : null
    const upstreamBranch = upstream.success && upstream.stdout?.trim()
        ? upstream.stdout.trim()
        : null
    const changedFileCount = countChangedFiles(status.stdout)
    const isDirty = changedFileCount > 0

    return {
        success: true,
        currentBranch,
        pushRemote: remoteNames.success ? getDefaultPushRemote(remoteNames.stdout) : null,
        upstream: upstreamBranch,
        canUpdate: Boolean(currentBranch && upstreamBranch && !isDirty),
        isDirty,
        changedFileCount,
        additions,
        deletions,
        localBranches: splitGitLines(local.stdout).map((name) => ({ ref: name, name })),
        remoteBranches: splitGitLines(remote.stdout)
            .map(getRemoteBranchOption)
            .filter((branch): branch is GitBranchOption => branch !== null)
    }
}

async function validateGitBranchName(cwd: string, name: string): Promise<GitCommandResponse> {
    return await runGitCommand(['check-ref-format', '--branch', name], cwd)
}

function branchOperationFailure(result: GitCommandResponse): GitBranchesResponse {
    return {
        success: false,
        error: result.error ?? result.stderr ?? 'Git branch operation failed'
    }
}

async function switchToLocalBranch(cwd: string, branch: GitBranchOption): Promise<GitBranchesResponse> {
    const valid = await validateGitBranchName(cwd, branch.ref)
    if (!valid.success) return branchOperationFailure(valid)

    const switched = await runGitCommand(['switch', branch.ref], cwd)
    if (!switched.success) return branchOperationFailure(switched)
    return await getGitBranchesForCwd(cwd)
}

/**
 * Switch without force, reset, or stash. A dirty worktree must be explicitly
 * confirmed by the browser and is checked here again to prevent a race.
 */
export async function switchGitBranchForCwd(
    cwd: string,
    request: Pick<MachineGitBranchSwitchRequest, 'target' | 'confirmDirty'>
): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches

    const localBranches = branches.localBranches ?? []
    const remoteBranches = branches.remoteBranches ?? []
    const target = request.target.kind === 'local'
        ? localBranches.find((branch) => branch.ref === request.target.ref)
        : remoteBranches.find((branch) => branch.ref === request.target.ref)
    if (!target) {
        return { ...branches, success: false, code: 'branch_not_found', error: 'Git branch was not found' }
    }
    const existingLocalBranch = request.target.kind === 'remote'
        ? localBranches.find((branch) => branch.name === target.name)
        : null
    if (
        (request.target.kind === 'local' && target.ref === branches.currentBranch)
        || existingLocalBranch?.ref === branches.currentBranch
    ) {
        return branches
    }
    if (branches.isDirty && request.confirmDirty !== true) {
        return {
            ...branches,
            success: false,
            code: 'dirty_confirmation_required',
            error: 'Working tree has uncommitted changes'
        }
    }

    if (request.target.kind === 'local') {
        return await switchToLocalBranch(cwd, target)
    }

    // A matching local branch is the already-pulled version requested by the
    // UI contract. Prefer it before hitting the network.
    if (existingLocalBranch) {
        return await switchToLocalBranch(cwd, existingLocalBranch)
    }

    const remoteSeparator = target.ref.indexOf('/')
    const remoteName = target.ref.slice(0, remoteSeparator)
    const remoteBranchName = target.ref.slice(remoteSeparator + 1)
    const fetched = await runGitCommand(['fetch', '--prune', remoteName], cwd, GIT_BRANCH_FETCH_TIMEOUT_MS)
    if (!fetched.success) return branchOperationFailure(fetched)

    const refreshed = await getGitBranchesForCwd(cwd)
    if (!refreshed.success) return refreshed
    const refreshedRemote = (refreshed.remoteBranches ?? []).find((branch) => branch.ref === target.ref)
    if (!refreshedRemote) {
        return {
            ...refreshed,
            success: false,
            code: 'branch_not_found',
            error: 'Git branch was not found after fetch'
        }
    }

    const racedLocalBranch = (refreshed.localBranches ?? []).find((branch) => branch.name === remoteBranchName)
    if (racedLocalBranch) {
        return await switchToLocalBranch(cwd, racedLocalBranch)
    }

    const valid = await validateGitBranchName(cwd, remoteBranchName)
    if (!valid.success) return branchOperationFailure(valid)
    const switched = await runGitCommand(['switch', '--track', '-c', remoteBranchName, refreshedRemote.ref], cwd)
    if (!switched.success) return branchOperationFailure(switched)
    return await getGitBranchesForCwd(cwd)
}

/** Create and check out a new branch from the current HEAD without touching
 * the worktree contents. */
export async function createGitBranchForCwd(
    cwd: string,
    request: Pick<MachineGitBranchCreateRequest, 'name'>
): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches

    if ((branches.localBranches ?? []).some((branch) => branch.name === request.name)) {
        return { ...branches, success: false, code: 'branch_exists', error: 'Git branch already exists' }
    }

    const valid = await validateGitBranchName(cwd, request.name)
    if (!valid.success) return branchOperationFailure(valid)
    const created = await runGitCommand(['switch', '-c', request.name], cwd)
    if (!created.success) return branchOperationFailure(created)
    return await getGitBranchesForCwd(cwd)
}

/**
 * Commit the full current worktree intentionally, without bypassing Git hooks.
 * The runner receives a typed request, and every command is passed as an
 * `execFile` argument so a commit message cannot become shell syntax.
 */
export async function commitGitChangesForCwd(
    cwd: string,
    request: Pick<MachineGitBranchCommitRequest, 'message'>
): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches
    if (!branches.isDirty) {
        return {
            ...branches,
            success: false,
            code: 'nothing_to_commit',
            error: 'There are no local changes to commit'
        }
    }

    const staged = await runGitCommand(['add', '--all'], cwd)
    if (!staged.success) return branchOperationFailure(staged)

    const committed = await runGitCommand(['commit', '-m', request.message], cwd, GIT_BRANCH_REMOTE_TIMEOUT_MS)
    if (!committed.success) return branchOperationFailure(committed)
    return await getGitBranchesForCwd(cwd)
}

/**
 * Push a branch only through an existing upstream. For a newly created local
 * branch, use `origin` when it exists, otherwise use the single configured
 * remote. Ambiguous remote configurations are left for the user to configure.
 */
export async function pushGitBranchForCwd(
    cwd: string,
    trackPipeline = false
): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches
    if (!branches.currentBranch) {
        return {
            ...branches,
            success: false,
            code: 'detached_head',
            error: 'Cannot push while HEAD is detached'
        }
    }

    const upstream = await runGitCommand(
        ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'],
        cwd
    )
    const pushArgs = upstream.success
        ? ['push']
        : branches.pushRemote
            ? ['push', '--set-upstream', branches.pushRemote, branches.currentBranch]
            : null
    if (!pushArgs) {
        return {
            ...branches,
            success: false,
            code: 'push_remote_unavailable',
            error: 'No default Git remote is available for this branch'
        }
    }

    const before = trackPipeline ? await runGitCommand(['rev-parse', '--verify', 'HEAD'], cwd) : null
    const pushed = await runGitCommand(trackPipeline ? ['-c', 'core.abbrev=40', ...pushArgs, '--porcelain'] : pushArgs, cwd, GIT_BRANCH_REMOTE_TIMEOUT_MS)
    if (!pushed.success) return branchOperationFailure(pushed)
    const result = await getGitBranchesForCwd(cwd)
    if (!before?.success) return result
    const after = await runGitCommand(['rev-parse', '--verify', 'HEAD'], cwd)
    const sha = before.stdout?.trim()
    if (!sha || after.stdout?.trim() !== sha || result.currentBranch !== branches.currentBranch) return result
    return { ...result, pushedRefs: parsePipelinePushReceipts(pushed.stdout ?? '', branches.currentBranch, sha) }
}

export function parsePipelineRemote(remote: string): Pick<GitPushReceipt, 'host' | 'project'> | null {
    try {
        const scp = /^([^@/:\s]+@)?([^:/\s]+):([^/].*)$/.exec(remote)
        const url = new URL(scp && !remote.includes('://') ? 'ssh://' + scp[2] + '/' + scp[3] : remote)
        if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null
        const parts = decodeURIComponent(url.pathname).replace(/^\/|\/$/g, '').replace(/\.git$/, '').split('/')
        if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) return null
        return { host: (url.protocol === 'ssh:' ? url.hostname : url.host).toLowerCase(), project: parts.join('/') }
    } catch {
        return null
    }
}

type RecentRef = NonNullable<PipelineGitProbeResult['recentRefs']>[number]

// A merge often ends with checkout back to the feature branch. Use the changed
// ref's reflog time and SHA, never HEAD, commit timestamps or the latest fetch.
async function recentRepositoryRefs(cwd: string, now: number): Promise<RecentRef[]> {
    const marker = await lstat(resolve(cwd, '.git')).catch(() => null)
    if (!marker?.isDirectory() && !marker?.isFile()) return []
    const log = await runGitCommand([
        'reflog', 'show', '--all', '--date=unix', '--format=%H%x09%gD%x09%gs', '-n', '256',
        '--grep-reflog=^update by push$', '--grep-reflog=^merge ', '--grep-reflog=^commit (merge):',
        '--grep-reflog=^pull .*: Merge made'
    ], cwd, 2000)
    if (!log.success) return []
    const entries = splitGitLines(log.stdout).flatMap(line => {
        const [sha, selector, action] = line.split('\t')
        const match = /^refs\/(heads|remotes)\/(.+)@\{(\d+)\}$/.exec(selector ?? '')
        if (!match) return []
        const pushedAt = Number(match[3]) * 1000
        if (pushedAt < now - PIPELINE_RECENT_WINDOW_MS || pushedAt > now) return []
        const push = match[1] === 'remotes'
        if (push ? action !== 'update by push' : !/^(merge .+:|commit \(merge\):|pull .*: Merge made)/.test(action ?? '')) return []
        return [{ sha, ref: match[2], push, pushedAt }]
    })
    if (!entries.length) return []
    const remotes = await runGitCommand(['remote'], cwd, 2000)
    if (!remotes.success) return []
    const names = splitGitLines(remotes.stdout).filter(name => /^[\w][\w./-]*$/.test(name)).sort((a, b) => b.length - a.length)
    const tracking = new Map<string, { remote: string; branch: string }>()
    if (entries.some(entry => !entry.push)) {
        const refs = await runGitCommand(['for-each-ref', '--format=%(refname:strip=2)%09%(upstream:remotename)%09%(upstream:remoteref)', 'refs/heads'], cwd, 2000)
        if (!refs.success) return []
        for (const line of splitGitLines(refs.stdout)) {
            const [local, remote, ref] = line.split('\t')
            if (remote && ref?.startsWith('refs/heads/')) tracking.set(local, { remote, branch: ref.slice(11) })
        }
    }
    const selected = entries.flatMap(({ sha, ref, push, pushedAt }) => {
        const upstream = tracking.get(ref)
        const remote = push ? names.find(name => ref.startsWith(name + '/'))
            : upstream?.remote ?? (names.length === 1 ? names[0] : undefined)
        if (!remote || !names.includes(remote)) return []
        const branch = push ? ref.slice(remote.length + 1) : upstream?.branch ?? ref
        return [{ remote, branch, sha, pushedAt }]
    })
    const identities = new Map<string, ReturnType<typeof parsePipelineRemote>>()
    await Promise.all([...new Set(selected.map(entry => entry.remote))].slice(0, 8).map(async remote => {
        const urls = await runGitCommand(['remote', 'get-url', '--push', '--all', remote], cwd, 2000)
        const repos = splitGitLines(urls.stdout).map(parsePipelineRemote)
        const repo = repos[0]
        if (urls.success && repo && repos.every(item => item?.host === repo.host && item.project === repo.project)) {
            identities.set(remote, repo)
        }
    }))
    return selected.flatMap(({ remote, branch, sha, pushedAt }) => {
        const git = GitPushReceiptSchema.safeParse({ ...identities.get(remote), branch, sha })
        return git.success ? [{ git: git.data, pushedAt }] : []
    })
}

async function recentPipelineRefs(directories: string[]): Promise<RecentRef[]> {
    const now = Date.now()
    const unique = new Map<string, RecentRef>()
    for (let i = 0; i < directories.length; i += 4) {
        const batch = await Promise.all(directories.slice(i, i + 4).map(cwd => recentRepositoryRefs(cwd, now)))
        for (const entry of batch.flat()) {
            const { host, project, branch, sha } = entry.git
            const key = JSON.stringify([host, project, branch, sha])
            if ((unique.get(key)?.pushedAt ?? 0) < entry.pushedAt) unique.set(key, entry)
        }
    }
    return [...unique.values()].sort((a, b) => b.pushedAt - a.pushedAt).slice(0, 10)
}

// Project association needs local-only repositories too. No status, fetch, or network access.
// Refresh at human workflow boundaries, never per card or on a board poll.
async function projectInventory(cwd: string): Promise<PipelineGitProbeResult> {
    // Never associate an ancestor checkout just because the workspace is a subdirectory.
    const root = await runGitCommand(['rev-parse', '--show-prefix'], cwd, 2000)
    if (!root.success && !isConfirmedNonGitDirectory(root)) return { targets: [] }
    const scan = await scanDirectChildRepositories(cwd)
    if (scan.childRepositoriesError || scan.childRepositoriesTruncated) return { targets: [] }
    const entries = root.success && !root.stdout?.trim()
        ? [{ name: '.', cwd }, ...scan.childRepositories] : scan.childRepositories
    const repositories: ProjectRepository[] = []
    for (let i = 0; i < entries.length; i += 4) {
        const batch = await Promise.all(entries.slice(i, i + 4).map(async entry => {
            const head = await runGitCommand(['branch', '--show-current'], entry.cwd, 2000)
            if (!head.success) return null
            const urls = await runGitCommand(['remote', 'get-url', '--all', 'origin'], entry.cwd, 2000)
            const identities = urls.success ? splitGitLines(urls.stdout).map(parsePipelineRemote) : []
            const first = identities[0]
            const origin = first && identities.every(r => r?.host === first.host && r.project === first.project) ? first : undefined
            return ProjectRepositorySchema.safeParse({ dir: entry.name, branch: head.stdout?.trim() || undefined, origin }).data
        }))
        for (const repo of batch) {
            if (!repo) return { targets: [] }
            repositories.push(repo)
        }
    }
    return { targets: [], repositories }
}

export async function probePipelineGit(input: PipelineGitProbe): Promise<PipelineGitProbeResult> {
    if (input.inventory) return projectInventory(input.cwd)
    const children = await (input.target || input.recent ? scanDirectChildRepositories(input.cwd) : runnerGitChildRepositoryCache.get(input.cwd))
    const directories = [input.cwd, ...children.childRepositories.map(child => child.cwd)]
    if (input.recent) return { targets: [], recentRefs: await recentPipelineRefs(directories) }
    const candidates = input.target ? directories.filter(cwd => cwd === input.target?.cwd) : directories
    const targets: PipelineGitTarget[] = []
    for (let offset = 0; offset < candidates.length && targets.length < 64; offset += 4) {
        const batch = await Promise.all(candidates.slice(offset, offset + 4).map(async cwd => {
            const [head, remotes] = await Promise.all([
                runGitCommand(['branch', '--show-current'], cwd, 2000),
                runGitCommand(['remote'], cwd, 2000)
            ])
            const localBranch = head.stdout?.trim()
            if (!head.success || !localBranch || !remotes.success) return []
            const [trackingRemote, trackingRef] = await Promise.all([
                runGitCommand(['config', '--get', 'branch.' + localBranch + '.remote'], cwd, 2000),
                runGitCommand(['config', '--get', 'branch.' + localBranch + '.merge'], cwd, 2000)
            ])
            const aliases = splitGitLines(remotes.stdout).filter(name => /^[\w][\w./-]*$/.test(name))
                .filter(remote => !input.target || input.target.remote === remote).slice(0, 8)
            return (await Promise.all(aliases.map(async remote => {
                const urls = await runGitCommand(['remote', 'get-url', '--push', '--all', remote], cwd, 2000)
                const identities = splitGitLines(urls.stdout).map(parsePipelineRemote)
                const repo = identities[0]
                if (!urls.success || !repo || !identities.every(item => item?.host === repo.host && item.project === repo.project)) return null
                const ref = trackingRemote.stdout?.trim() === remote ? trackingRef.stdout?.trim() : null
                const parsed = PipelineGitTargetSchema.safeParse({ ...repo, cwd, remote, localBranch,
                    branch: ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : localBranch })
                return parsed.success ? parsed.data : null
            }))).filter((value): value is PipelineGitTarget => value !== null)
        }))
        targets.push(...batch.flat())
    }
    if (!input.target) return { targets: targets.slice(0, 64) }
    const wanted = input.target
    const match = targets.find(target => target.cwd === wanted.cwd && target.host === wanted.host && target.project === wanted.project &&
        target.remote === wanted.remote && target.branch === wanted.branch && target.localBranch === wanted.localBranch)
    if (!match) return { targets: [], remoteSha: null }
    // ls-remote resolves the fetch URL. Never attest a push target with a
    // different repository's refs, or put a credential-bearing URL in argv.
    const fetch = await runGitCommand(['remote', 'get-url', match.remote], match.cwd, 2000)
    const source = fetch.success && parsePipelineRemote(fetch.stdout?.trim() ?? '')
    if (!source || source.host !== match.host || source.project !== match.project) return { targets: [match], remoteSha: null }
    if (input.branchSearch !== undefined) {
        // Query the verified remote, never fetch, checkout or interpolate search text into a refspec.
        const refs = await runGitCommand(['ls-remote', '--refs', '--heads', '--', match.remote], match.cwd, 10_000, true)
        if (!refs.success) throw new Error('Cannot list remote branches')
        const search = input.branchSearch.trim().toLowerCase()
        const branches: string[] = []
        for (const line of splitGitLines(refs.stdout)) {
            const name = line.match(/^[a-f0-9]{40,64}\trefs\/heads\/(.+)$/)?.[1]
            if (!name || !name.toLowerCase().includes(search) || !PipelineBranchSchema.safeParse(name).success) continue
            if (name === (input.branchSearch || match.branch)) branches.unshift(name)
            else if (branches.length <= 100) branches.push(name)
        }
        return { targets: [match], branches: branches.slice(0, 100), hasMore: branches.length > 100 }
    }
    const ref = 'refs/heads/' + (input.verifyBranch ?? match.branch)
    const verified = await runGitCommand(['ls-remote', '--exit-code', '--refs', '--', match.remote, ref], match.cwd, 6000, true)
    const sha = splitGitLines(verified.stdout).map(line => line.split('\t'))
        .find(([hash, name]) => name === ref && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash ?? ''))?.[0]
    return { targets: [match], remoteSha: verified.success ? sha ?? null : null }
}

/** Only successful, changed remote branch refs for the checkout we just pushed. */
export function parsePipelinePushReceipts(output: string, branch: string, sha: string): GitPushReceipt[] {
    let repository: { host: string; project: string } | null = null
    const results: GitPushReceipt[] = []
    for (const line of output.split(/\r?\n/)) {
        if (line.startsWith('To ')) {
            repository = parsePipelineRemote(line.slice(3))
            continue
        }
        if (!repository) continue
        const [flag, refs, summary] = line.split('\t')
        if (!refs || !summary || ![' ', '+', '*'].includes(flag)) continue
        const [from, to] = refs.split(':')
        if (from !== 'refs/heads/' + branch || !to?.startsWith('refs/heads/')) continue
        const updatedTo = /\.\.\.?([a-f0-9]{7,64})(?:\s|$)/.exec(summary)?.[1]
        if (updatedTo && !sha.startsWith(updatedTo)) continue
        const receipt = GitPushReceiptSchema.safeParse({ ...repository, branch: to.slice('refs/heads/'.length), sha })
        if (receipt.success) results.push(receipt.data)
    }
    return results
}

/**
 * Fetch only the remote that backs the checked-out branch when known. This
 * updates remote refs but intentionally leaves the user's worktree untouched.
 */
export async function fetchGitBranchesForCwd(cwd: string): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches

    const remote = getRemoteNameFromUpstream(branches.upstream) ?? branches.pushRemote
    if (!remote) {
        return {
            ...branches,
            success: false,
            code: 'fetch_remote_unavailable',
            error: 'No Git remote is available to fetch'
        }
    }

    const fetched = await runGitCommand(['fetch', '--prune', remote], cwd, GIT_BRANCH_REMOTE_TIMEOUT_MS)
    if (!fetched.success) return branchOperationFailure(fetched)
    return await getGitBranchesForCwd(cwd)
}

/**
 * Update only via a fast-forward pull. Dirty worktrees and branches without
 * an upstream are rejected before Git can modify checked-out files.
 */
export async function updateGitBranchForCwd(cwd: string): Promise<GitBranchesResponse> {
    const branches = await getGitBranchesForCwd(cwd)
    if (!branches.success) return branches
    if (!branches.currentBranch) {
        return {
            ...branches,
            success: false,
            code: 'detached_head',
            error: 'Cannot update while HEAD is detached'
        }
    }
    if (branches.isDirty) {
        return {
            ...branches,
            success: false,
            code: 'dirty_update_blocked',
            error: 'Commit or stash local changes before updating this branch'
        }
    }
    if (!branches.upstream) {
        return {
            ...branches,
            success: false,
            code: 'upstream_unavailable',
            error: 'The current branch does not have an upstream'
        }
    }

    const updated = await runGitCommand(['pull', '--ff-only'], cwd, GIT_BRANCH_REMOTE_TIMEOUT_MS)
    if (!updated.success) return branchOperationFailure(updated)
    return await getGitBranchesForCwd(cwd)
}

export function registerGitHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string): void {
    rpcHandlerManager.registerHandler<GitStatusRequest, GitCommandResponse>(RPC_METHODS.GitStatus, async (data) => {
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        return await getGitStatusForCwd(resolved.cwd, data.timeout)
    })

    rpcHandlerManager.registerHandler<GitDiffNumstatRequest, GitCommandResponse>(RPC_METHODS.GitDiffNumstat, async (data) => {
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        const args = data.staged
            ? ['diff', '--cached', '--numstat']
            : ['diff', '--numstat']
        return await runGitCommand(args, resolved.cwd, data.timeout)
    })

    rpcHandlerManager.registerHandler<GitDiffFileRequest, GitCommandResponse>(RPC_METHODS.GitDiffFile, async (data) => {
        const resolved = resolveCwd(data.cwd, workingDirectory)
        if (resolved.error) {
            return rpcError(resolved.error)
        }
        const fileError = validateFilePath(data.filePath, workingDirectory)
        if (fileError) {
            return rpcError(fileError)
        }

        const args = data.staged
            ? ['diff', '--cached', '--no-ext-diff', '--', data.filePath]
            : ['diff', '--no-ext-diff', '--', data.filePath]
        return await runGitCommand(args, resolved.cwd, data.timeout)
    })
}
