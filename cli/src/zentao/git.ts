import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { ZenGit, ZenProof } from '@hapi/protocol/schemas'

const exec = promisify(execFile)
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

// Evidence only. No branch changes, commits or pushes in the RPC. All changes use the
// selected session's normal permission controls, never credentials supplied by the Bug.
export async function inspectZenGit(request: ZenGit): Promise<ZenProof> {
    if (!isAbsolute(request.cwd)) throw Error('Invalid session directory')
    const cwd = await realpath(request.cwd)
    const root = await realpath(resolve(cwd, request.repo))
    if (relative(cwd, root).startsWith('..') || relative(cwd, root).startsWith('/')) throw Error('Outside session')
    const git = async (...args: string[]) => (await exec('git', ['-c', 'core.fsmonitor=false', ...args], {
        cwd: root, timeout: 8000, maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh' }
    })).stdout.trimEnd()
    const { branch, testBranch, step } = request
    if (!testBranch || testBranch === branch) throw Error('Invalid test branch')
    if (await git('rev-parse', '--show-toplevel') !== root || await git('branch', '--show-current') !== branch) throw Error('Branch changed')
    const url = await git('remote', 'get-url', '--all', 'origin')
    if (!url || url.includes('\n') || await git('remote', 'get-url', '--push', '--all', 'origin') !== url) {
        throw Error('Ambiguous origin')
    }
    const origin = digest(url)
    if (request.origin && origin !== request.origin) throw Error('Origin changed')
    const status = await git('status', '--porcelain', '--untracked-files=normal')
    if (step !== 'staged' && status) throw Error('Uncommitted changes')
    const head = await git('rev-parse', 'HEAD')
    const base = request.base ?? head
    if (step !== 'verify' && head !== base) throw Error('HEAD changed')
    const refs = (await git('ls-remote', '--heads', 'origin', 'refs/heads/' + branch, 'refs/heads/' + testBranch)).split('\n')
    const tip = (name: string) => refs.find(line => line.endsWith('\trefs/heads/' + name))?.split('\t')[0]
    const test = tip(testBranch)
    if (!test || tip(branch) !== head || step !== 'verify' && request.testBase && test !== request.testBase) throw Error('Remote mismatch')
    const proof: ZenProof = { kind: 'git', testBranch, base, testBase: request.testBase ?? test, root, origin }
    if (step === 'prepare') {
        if (basename(root) !== 'bc-trace') await git('merge-base', '--is-ancestor', base, test)
        return proof
    }
    const diff = async (...refs: string[]) => digest(await git('diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', ...refs, '--'))
    if (step === 'staged') {
        if (!status || status.split('\n').some(line => !/^[AMDRCT] /.test(line))) throw Error('Expected a clean staged patch')
        await git('diff', '--cached', '--check')
        const staged = await diff('--cached', base)
        if (request.diff && staged !== request.diff) throw Error('Reviewed patch changed')
        return { ...proof, diff: staged }
    }
    if (!request.base || !request.diff || !request.testBase || test === request.testBase || head === base
        || await git('show', '-s', '--format=%P', head) !== base || await diff(base, head) !== request.diff) throw Error('Wrong fix')
    if (await diff(request.testBase, test) !== request.diff) throw Error('Unexpected test patch')
    const parents = await git('show', '-s', '--format=%P', test)
    if (basename(root) === 'bc-trace') {
        if (parents !== request.testBase) throw Error('Cherry-pick not verified')
    } else {
        if (parents !== request.testBase + ' ' + head) throw Error('Unexpected merge parents')
    }
    return { ...proof, diff: request.diff, commit: head, test }
}
