import { execFile } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { GitPushReceiptSchema, parseGithubRunLink, type AgentPipelinePush, type GithubRunLink } from '@hapi/protocol/schemas'
import { parsePipelineRemote } from './handlers/git'

const exec = promisify(execFile)
const MAX_TRACKED_COMMANDS = 32
const MAX_COMMAND_MS = 15 * 60_000
export type GitRead = (cwd: string, args: string[]) => Promise<string>
type PushCommand = { cwd: string; startedAt: number; dispatch?: boolean }

// A successful gh dispatch prints the run permalink. Never infer it from a
// later list, a shell argument, a logged payload or another repository.
function dispatchedRun(output: string) {
    let result: GithubRunLink | undefined
    for (const line of output.slice(-65536).split(/\r?\n/)) {
        if (!line.includes('https://github.com/')) continue
        const run = parseGithubRunLink(line)
        if (!run) continue
        if (result) return
        result = run
    }
    return result
}

type PushDestination = NonNullable<ReturnType<typeof parsePipelineRemote>> & { branch: string; prefix?: string }

async function readGit(cwd: string, args: string[]): Promise<string> {
    try {
        const { stdout } = await exec('git', args, { cwd, timeout: 1500, maxBuffer: 64 * 1024, env: { ...process.env, GIT_TRACE2_EVENT: '0' } })
        return stdout
    } catch {
        return ''
    }
}

// Only standard tool calls are observed. Never execute or parse arbitrary shell
// fragments to infer a working directory; ambiguous commands cannot create cards.
function pushWorkingDirectory(command: string, cwd: string): string | null {
    const invocation = /(?:^|[\s;&|('"])(?:[\w./-]+\/)?git(?:[ \t]+-C[ \t]+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|$'`"]+)))?[ \t]+push(?=$|[\s;&|'"()])/
        .exec(command)
    if (!invocation) return null
    const args = command.slice(invocation.index + invocation[0].length).split(/[;&|\r\n]/, 1)[0]
    if (/(?:^|[\s'"])(?:--dry-run|-n)(?=$|[\s'"])/.test(args)) return null
    if (cwd.startsWith('file:')) {
        try { cwd = fileURLToPath(cwd) } catch { return null }
    }
    if (!isAbsolute(cwd)) return null
    const moved = invocation[1] ?? invocation[2] ?? invocation[3]
    return moved ? resolve(cwd, moved) : cwd
}

function pushedDestinations(output: string): PushDestination[] {
    const destinations: PushDestination[] = []
    let remote: ReturnType<typeof parsePipelineRemote> = null
    for (const line of output.slice(-64 * 1024).split(/\r?\n/)) {
        if (line.startsWith('To ')) {
            remote = parsePipelineRemote(line.slice(3).trim())
            continue
        }
        if (!remote) continue
        const porcelain = /^[ +*]\t[^:\t]+:refs\/heads\/([^\s]+)\t(.+)$/.exec(line)
        const human = /^\s*[+*]?\s*(\[new branch\]|[a-f0-9]{7,64}\.{2,3}[a-f0-9]{7,64})\s+\S+\s+->\s+(\S+)/.exec(line)
        const summary = porcelain?.[2] ?? human?.[1]
        if (!summary) continue
        const prefix = /\.{2,3}([a-f0-9]{7,64})(?:\s|$)/.exec(summary)?.[1]
        if (!prefix && !summary.startsWith('[new branch]')) continue
        const ref = porcelain?.[1] ?? human?.[2]
        const branch = ref?.replace(/^refs\/heads\//, '')
        if (branch && !branch.startsWith('refs/') && !/[\s\x00-\x1f~^:?*\[\\]/.test(branch)) {
            destinations.push({ ...remote, branch, prefix })
        }
        if (destinations.length >= 10) break
    }
    return destinations
}

export type GitPushTraceEvidence = {
    cwd: string
    startedAt: number
    receivedAt: number
    finishedAt: number
    argv: string[]
    transport?: NonNullable<ReturnType<typeof parsePipelineRemote>>
}

function tracePushSelection(argv: string[]): { remote?: string; refspecs: string[]; all: boolean; branches: boolean } {
    const operands: string[] = []
    let remote: string | undefined
    let all = false
    let positional = false
    let branches = true
    let tags = false
    let command = 1
    for (; command < argv.length && argv[command].startsWith('-'); command++) {
        if (['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(argv[command])) command++
    }
    if (argv[command] !== 'push') return { refspecs: [], all: false, branches: false }
    const options = argv.slice(command + 1)
    for (let i = 0; i < options.length; i++) {
        const arg = options[i]
        if (!positional && arg === '--') positional = true
        else if (!positional && arg === '--repo') remote = options[++i]
        else if (!positional && arg.startsWith('--repo=')) remote = arg.slice(7)
        else if (!positional && ['--exec', '--receive-pack', '--push-option', '-o'].includes(arg)) i++
        else if (!positional && ['--delete', '-d', '--dry-run', '-n'].includes(arg)) branches = false
        else if (!positional && arg === '--tags') tags = true
        else if (!positional && (arg === '--all' || arg === '--branches' || arg === '--mirror')) all = true
        else if (positional || !arg.startsWith('-')) operands.push(arg)
    }
    remote ??= operands.shift()
    return { remote, refspecs: operands, all, branches: branches && (!tags || all || operands.length > 0) }
}

async function tracedPushReceipts({ cwd, argv, startedAt, receivedAt, finishedAt, transport }: GitPushTraceEvidence, git: GitRead) {
    const { remote, refspecs, all, branches } = tracePushSelection(argv)
    if (!branches) return []
    const remotes = (await git(cwd, ['remote'])).split(/\r?\n/).filter(name => /^[\w./][\w./-]*$/.test(name))
        .sort((a, b) => b.length - a.length).slice(0, 32)
    const explicitUrl = remote ? parsePipelineRemote(remote) : null
    if (remote && !explicitUrl && !remotes.includes(remote)) return []
    const targets = new Set<string>()
    let inferredTarget = false
    for (let i = 0; i < refspecs.length; i++) {
        const spec = refspecs[i].replace(/^\+/, '')
        if (spec === 'tag') { i++; continue }
        if (spec.startsWith(':') || spec.endsWith(':')) continue
        if (spec === 'HEAD' || spec.includes('*')) { inferredTarget = true; continue }
        const to = spec.split(':').at(-1)!
        if (!to.startsWith('refs/') || to.startsWith('refs/heads/')) targets.add(to.replace(/^refs\/heads\//, ''))
    }
    if (refspecs.length && !targets.size && !inferredTarget && !all) return []
    const configuredRef = !all && !targets.size && (!refspecs.length || refspecs[0] === 'HEAD')
        ? (await git(cwd, ['rev-parse', '--symbolic-full-name', '@{push}'])).trim() : ''
    const constrainConfiguredRef = configuredRef.startsWith('refs/remotes/') &&
        (!remote || configuredRef.startsWith('refs/remotes/' + remote + '/'))
    const min = Math.floor(Math.max(startedAt, receivedAt) / 1000) * 1000
    const log = await git(cwd, ['reflog', 'show', '--remotes', '--grep-reflog=^update by push$', '-n', '64',
        '--date=unix', '--format=%H%x09%gD%x09%gs'])

    const byRef = new Map<string, Map<string, AgentPipelinePush['refs'][number]>>()
    const remoteUrls = new Map<string, ReturnType<typeof parsePipelineRemote>>()
    async function getPushUrl(alias: string) {
        const urls = (await git(cwd, ['remote', 'get-url', '--push', '--all', alias])).trim().split(/\r?\n/)
            .map(parsePipelineRemote)
        const origin = urls[0]
        return origin && urls.every(url => url?.host === origin.host && url.project === origin.project) ? origin : null
    }

    for (const line of log.split(/\r?\n/)) {
        const [sha, selector, action] = line.split('\t', 3)
        const ref = /^refs\/remotes\/(.+)@\{(\d+)\}$/.exec(selector ?? '')
        if (!ref || action !== 'update by push') continue
        const pushedAt = Number(ref[2]) * 1000
        if (pushedAt < min || pushedAt > finishedAt) continue
        const alias = remotes.find(name => ref[1].startsWith(name + '/'))
        if (!alias || (remote && !explicitUrl && alias !== remote)) continue
        const branch = ref[1].slice(alias.length + 1)
        if (targets.size && !targets.has(branch)) continue
        if (constrainConfiguredRef && configuredRef !== 'refs/remotes/' + ref[1]) continue
        if (!remoteUrls.has(alias)) remoteUrls.set(alias, await getPushUrl(alias))
        const origin = remoteUrls.get(alias)
        if (!origin || (explicitUrl && (explicitUrl.host !== origin.host || explicitUrl.project !== origin.project)) ||
            (transport && (transport.host !== origin.host || transport.project !== origin.project))) continue
        const receipt = GitPushReceiptSchema.safeParse({ ...origin, branch, sha })
        if (!receipt.success) continue
        const key = JSON.stringify([origin.host, origin.project, branch])
        const candidates = byRef.get(key) ?? new Map<string, AgentPipelinePush['refs'][number]>()
        candidates.set(sha + ':' + pushedAt, { git: receipt.data, pushedAt })
        byRef.set(key, candidates)
    }

    // Without explicit destinations, multiple matching reflogs can be from a
    // different session using the same repository. Don't guess.
    if (!all && !targets.size && byRef.size > 1) return []
    return [...byRef.values()].flatMap(candidates => candidates.size === 1 ? [candidates.values().next().value!] : []).slice(0, 10)
}

export class AgentGitPushObserver {
    private readonly active = new Map<string, PushCommand>()
    private readonly reportedRuns = new Set<string>()

    constructor(
        private readonly report: (refs: AgentPipelinePush['refs'], github?: AgentPipelinePush['github']) => void,
        private readonly git: GitRead = readGit
    ) {}

    // A native command event and a custom tool receipt can describe the same run.
    githubDispatch(link: GithubRunLink, startedAt: number): void {
        const key = link.project.toLowerCase() + ':' + link.runId
        if (this.reportedRuns.has(key)) return
        if (this.reportedRuns.size >= MAX_TRACKED_COMMANDS) this.reportedRuns.delete(this.reportedRuns.values().next().value!)
        this.reportedRuns.add(key)
        this.report([], { ...link, startedAt })
    }

    async tracedPush(evidence: GitPushTraceEvidence): Promise<void> {
        if (evidence.finishedAt - evidence.startedAt > MAX_COMMAND_MS) return
        const refs = await tracedPushReceipts(evidence, this.git)
        if (refs.length) this.report(refs)
    }

    begin(id: string, command: string, cwd: string, now = Date.now()): void {
        if (this.active.has(id)) return
        const dispatch = /(?:^|[;&|\n'"])\s*(?:[\w./-]+\/)?gh\s+(?:(?:-R|--repo)\s+[\w./-]+\s+)?workflow\s+run\s+/.test(command)
        const workdir = pushWorkingDirectory(command, cwd) ?? (dispatch ? cwd : null)
        if (!workdir) return
        if (this.active.size >= MAX_TRACKED_COMMANDS) this.active.delete(this.active.keys().next().value!)
        this.active.set(id, { cwd: workdir, startedAt: now, dispatch })
    }

    async end(id: string, output: string, success: boolean, now = Date.now()): Promise<void> {
        const cmd = this.active.get(id)
        this.active.delete(id)
        if (!cmd || !success || now - cmd.startedAt > MAX_COMMAND_MS) return
        if (cmd.dispatch) {
            const run = dispatchedRun(output)
            if (run) this.githubDispatch(run, cmd.startedAt)
        }
        const destinations = pushedDestinations(output)
        if (!destinations.length) return

        const remotes = (await this.git(cmd.cwd, ['remote'])).split(/\r?\n/).filter(name => /^[\w./][\w./-]*$/.test(name)).slice(0, 16)
        const aliases = await Promise.all(remotes.map(async name => {
            const pushUrls = (await this.git(cmd.cwd, ['remote', 'get-url', '--push', '--all', name]))
                .trim().split(/\r?\n/).map(parsePipelineRemote)
            return { name, pushUrls }
        }))

        const refs: AgentPipelinePush['refs'] = []
        for (const { host, project, branch, prefix } of destinations) {
            const matches = aliases.filter(alias => alias.pushUrls.some(url => url?.host === host && url.project === project))
            const evidence = new Map<string, AgentPipelinePush['refs'][number]>()
            for (const alias of matches) {
                // The local remote-tracking reflog is Git's proof of a ref
                // actually updated by this push. Read it; never fetch or replay.
                const log = await this.git(cmd.cwd, [
                    'reflog', 'show', '-n', '8', '--date=unix', '--format=%H%x09%gD%x09%gs',
                    'refs/remotes/' + alias.name + '/' + branch
                ])
                for (const line of log.split(/\r?\n/)) {
                    const [sha, ref, action] = line.split('\t', 3)
                    if (action !== 'update by push' || !ref || (prefix && !sha.startsWith(prefix))) continue
                    const seconds = /@\{(\d+)\}$/.exec(ref)?.[1]
                    if (!seconds) continue
                    const pushedAt = Number(seconds) * 1000
                    if (pushedAt < Math.floor(cmd.startedAt / 1000) * 1000 || pushedAt > now) continue
                    const git = GitPushReceiptSchema.safeParse({ host, project, branch, sha })
                    if (git.success) evidence.set(sha + ':' + pushedAt, { git: git.data, pushedAt })
                }
            }
            // In a shared checkout, more than one candidate is ambiguous.
            if (evidence.size === 1) refs.push(evidence.values().next().value!)
        }
        if (refs.length) this.report(refs.slice(0, 10))
    }
}
