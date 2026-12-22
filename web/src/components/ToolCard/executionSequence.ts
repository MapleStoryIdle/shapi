import { isObject } from '@hapi/protocol'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { getTerminalCommand } from './fileAccess'
import { getTerminalCommandForDetail } from './terminalCommandIntent'
import { getTerminalExecutionMeta } from './terminalExecution'
import type { ExecutionStep } from './executionSummary'
import type { ShapiAction } from './shapiCommand'

const workspaces = new Map([['web', 'Web'], ['cli', 'CLI'], ['hub', 'Hub'], ['shared', 'Shared']])
const databaseSetup = new Set<ShapiAction>([
    'execution.shapi.connections', 'execution.shapi.tables', 'execution.shapi.fields',
    'execution.shapi.schema', 'execution.shapi.indexes', 'execution.shapi.ddl', 'execution.shapi.explain'
])

// Only explicit workspace names and test filenames. Never use arbitrary
// positional arguments, patterns, paths or flag values as a title.
export function verificationTarget(input: unknown, kind: ExecutionStep['verification'], separator = ', ') {
    const command = getTerminalCommandForDetail(input)
    if (!command || command.length > 1024) return
    // Recognize only complete lists of known workspace test scripts. This is
    // a display target, not evidence that every command succeeded.
    if (kind === 'test' && /[;&\n]/.test(command)) {
        const targets = new Set<string>()
        for (const part of command.trim().split(/\s*(?:&&|;|\n)\s*/)) {
            const match = /^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test:(web|hub|cli|shared)$/.exec(part)
            if (!match) return
            targets.add(workspaces.get(match[1]!)!)
        }
        return [...targets].join(separator)
    }
    if (/[;&|<>$`\\\r\n]/.test(command)) return
    const match = /^(?:(?:bun|npm|pnpm|yarn|bunx|npx)\s+(?:(?:run|exec|x)\s+)?)?(?:--cwd\s+(web|hub|cli|shared)\s+)?(test|vitest|jest|typecheck|build)(?::(web|hub|cli|shared))?(?:\s+(.*))?$/i.exec(command)
    if (!match) return
    if (kind === 'test') {
        const tail = (match[4] ?? '').replace(/^run\s+/, '')
            .replace(/^(?:--(?:run|watch|coverage|bail|maxWorkers=\d+)\s+)*/, '')
        const name = /^(?:[\w./-]+\/)?([a-zA-Z][\w.-]{0,47})\.(?:spec|test)\.[cm]?[jt]sx?(?:\s+--[\w-]+(?:=[\w.-]+)?)*$/.exec(tail)?.[1]
        if (name && !/(?:token|secret|password|credential|^ghp_|^sk-)/i.test(name)) return name
    }
    const workspace = (match[1] ?? match[3])?.toLowerCase()
    return workspace ? workspaces.get(workspace) : undefined
}

export function samePipelineCheck(a: ExecutionStep, b: ExecutionStep) {
    if (a.batch !== 'poll' || a.shapiAction !== b.shapiAction) return false
    if (a.pipeline?.run && b.pipeline?.run && a.pipeline.run !== b.pipeline.run) return false
    const first = a.block.tool.input
    const second = b.block.tool.input
    if (!isObject(first) || !isObject(second) || first.stdin !== second.stdin || first.env !== second.env
        || first.environment !== second.environment) return false
    const command = getTerminalCommand(first)
    const dirs = ['cwd', 'workdir', 'workingDirectory', 'working_directory']
    return Boolean(command && command.length <= 8192 && command === getTerminalCommand(second)
        && getInputStringAny(first, dirs) === getInputStringAny(second, dirs))
}

// Compare only direct checks within this group. The key is ephemeral; no
// command, directory or database selector is copied into labels or persisted.
function checkKey(step: ExecutionStep) {
    const { name, input, result } = step.block.tool
    if (!step.verification || !isObject(input) || input.env != null || input.environment != null) return
    const raw = input.command ?? input.cmd
    const command = Array.isArray(raw) && raw.length === 3 && raw[1] === '-lc'
        && typeof raw[0] === 'string' && /^(?:\S*\/)?(?:zsh|bash|sh)$/.test(raw[0]) ? raw[2] : raw
    if (typeof command !== 'string' || command.length > 1024 || /[;&|<>$\x60\\\r\n*?{}[\]]/.test(command)) return
    const dirs = ['cwd', 'workdir', 'workingDirectory', 'working_directory']
    const requested = getInputStringAny(input, dirs)
    const actual = getInputStringAny(result, dirs)
    if (requested && actual && requested !== actual) return
    return JSON.stringify([name, step.verification, actual ?? requested, raw])
}

function sameDatabase(setup: ExecutionStep, query: ExecutionStep) {
    if (setup.shapiAction === 'execution.shapi.connections') return true
    const a = setup.block.tool.input
    const b = query.block.tool.input
    return isObject(a) && isObject(b) && !('cmd' in a || 'command' in a || 'cmd' in b || 'command' in b)
        && ['connectionId', 'env', 'alias', 'database'].every(key => a[key] === b[key])
}

function sequential(attempts: ExecutionStep[], next: ExecutionStep) {
    return attempts.every((failure, i) => failure.endedAt != null
        && Math.max(failure.endedAt, failure.block.tool.completedAt ?? 0) <= (attempts[i + 1] ?? next).startedAt)
}

// Input is a new, ordered set of presentation steps. Never mutate chat records.
// Grouping is linear: each setup segment and each failed attempt is consumed once.
export function reconcileExecutionSteps(steps: ExecutionStep[]): ExecutionStep[] {
    const failures = new Map<string, ExecutionStep[]>()
    let setup: ExecutionStep[] = []
    for (const step of steps) {
        if (step.stage === 'completed' && step.shapiAction && databaseSetup.has(step.shapiAction)) {
            setup.push(step)
        } else if (step.shapiAction === 'execution.shapi.query') {
            for (const before of setup) {
                if (sameDatabase(before, step)) before.supporting = true
            }
            setup = []
        } else if (setup.length && !step.supporting) {
            setup = []
        }
        if (!step.verification || (failures.size === 0 && step.stage !== 'failed')) continue
        const key = checkKey(step)
        if (!key) continue
        const tool = step.block.tool
        if (step.stage === 'running' && tool.startedAt != null) {
            const attempts = failures.get(key)
            if (attempts && sequential(attempts, step)) step.attempt = attempts.length + 1
            failures.delete(key)
        } else if (tool.startedAt == null || (tool.state !== 'error' && tool.state !== 'completed')) {
            failures.delete(key)
        } else if (step.stage === 'failed') {
            const exit = getTerminalExecutionMeta(step.block).exitCode
            if (exit === null || exit === 0 || (tool.completedAt == null && tool.durationMs == null)
                || step.endedAt == null || step.endedAt < step.startedAt) {
                failures.delete(key)
                continue
            }
            const attempts = failures.get(key) ?? []
            attempts.push(step)
            failures.set(key, attempts)
        } else if (step.verified) {
            const attempts = failures.get(key)
            if (!attempts) continue
            failures.delete(key)
            // Concurrent runs are not retries, even when the command matches.
            if (!sequential(attempts, step)) continue
            for (const failure of attempts) failure.recovered = true
            step.retryCount = attempts.length
        } else {
            failures.delete(key)
        }
    }
    return steps
}
