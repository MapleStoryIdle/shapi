import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, rmdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { getManagedSkillStatus, managedSkillsRoot } from '@/managedSkills'
import { independentBundle } from '@/managedRoutes'
import { getInvokedCwd } from '@/utils/invokedCwd'
import { printHapiCliCapabilities } from './capabilities'
import type { CommandDefinition } from './types'

const id = 'git-merge-current-to-target'
const scripts = {
    merge: 'merge_current_to_target.sh',
    continue: 'continue_merge_current_to_target_after_confirmation.sh',
    confirm: 'push_target_after_confirmation.sh',
    cancel: 'cancel_target_merge_after_review.sh'
} as const
const target = z.string().min(1).refine(s => !s.startsWith('-') && !s.includes('\0'))
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const argsSchema = z.union([
    z.tuple([z.literal('status')]),
    z.tuple([z.literal('merge'), target, z.string().trim().min(1)]),
    z.tuple([z.literal('continue'), target]),
    z.tuple([z.enum(['confirm', 'cancel']), target, sha])
])
const help = `shapi git status
shapi git merge TARGET "MESSAGE"   (commits all local changes and pushes the source; obtain permission first)
shapi git continue TARGET          (only after confirmation for a clean source)
shapi git confirm TARGET MERGE_SHA (publishes the reviewed merge; requires separate approval)
shapi git cancel TARGET MERGE_SHA  (only after cancellation approval)`

export const gitCommand: CommandDefinition = {
    name: 'git', requiresRuntimeAssets: false,
    async run({ commandArgs }) {
        if (commandArgs[0] === '--hapi-help-json') return printHapiCliCapabilities('git')
        if (!commandArgs.length || commandArgs[0] === '--help') return console.log(help)
        const args = argsSchema.safeParse(commandArgs)
        if (!args.success) {
            process.exitCode = 2
            return console.error(help)
        }
        const status = await getManagedSkillStatus(id)
        if (status.state !== 'ready' || !independentBundle(id, status.version)) {
            process.exitCode = 1
            return console.error('Enable the verified SHAPI Git workflow (1.0.2 or later) first.')
        }
        const cwd = realpathSync(getInvokedCwd())
        const git = (...argv: string[]) => {
            const result = spawnSync('git', argv, { cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 8192 })
            if (result.status !== 0) throw Error('Cannot read Git workflow state')
            return result.stdout.trim()
        }
        if (realpathSync(git('rev-parse', '--show-toplevel')) !== cwd) throw Error('Run from the repository root')
        const dir = resolve(cwd, git('rev-parse', '--absolute-git-dir'))
        const state = join(dir, 'shapi-merge-current-to-target-state')
        const lock = state + '.lockdir'
        const [action, ...params] = args.data
        if (action === 'status') {
            const stored = lstatSync(state, { throwIfNoEntry: false })
            if (stored && (!stored.isFile() || stored.size > 4096)) throw Error('Invalid Git workflow state')
            const read = (field: string) => git('config', '--no-includes', '--file', state, '--get', 'merge.' + field)
            return console.log(JSON.stringify({
                busy: !!lstatSync(lock, { throwIfNoEntry: false }),
                pending: stored ? { source: read('sourceBranch'), target: read('targetBranch'), merge: sha.parse(read('targetCommit')) } : null
            }))
        }
        try { mkdirSync(lock, { mode: 0o700 }) } catch { throw Error('Cannot lock Git workflow; check for an active merge') }
        try {
            const file = join(managedSkillsRoot(), id, 'scripts', scripts[action])
            const result = spawnSync('bash', [file, ...params], { cwd, stdio: 'inherit' })
            process.exitCode = result.status ?? 1
        } finally { rmdirSync(lock) }
    }
}
