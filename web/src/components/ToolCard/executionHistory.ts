import { isObject } from '@hapi/protocol'
import { isTerminalExecutionTool } from '@/chat/terminalTool'
import type { ChatBlock } from '@/chat/types'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { resolveSessionFilePath } from '../session-details/sessionFileEvents'
import { getCodexPatchChanges } from './codexPatch'
import type { PipelineEvidence } from './executionOutcome'
import type { ExecutionStep } from './executionSummary'
import { samePipelineCheck } from './executionSequence'
import { getNativeReadTarget, getTerminalCommand } from './fileAccess'

export type HistoryRow = {
    items: ChatBlock[]
    last?: ExecutionStep
    count: number
    file?: string
    edits?: number
    phases?: PipelineEvidence['status'][]
}

function filePath(step: ExecutionStep | undefined, root?: string) {
    if (!step || step.recovered || (step.batch !== 'read' && step.phase !== 'edit')) return
    const { name, input } = step.block.tool
    let path: string | undefined
    if (name === 'CodexPatch') {
        const changes = getCodexPatchChanges(input)
        if (changes.length === 1 && !/rename|move/i.test(changes[0]!.kind ?? '')) path = changes[0]!.path
    } else if (/^(?:read|readfile|read_file|notebookread|edit|multiedit|write|notebookedit)$/i.test(name)) {
        path = getNativeReadTarget(input)?.path
    }
    if (!path || path.length > 2048 || path === '/dev/null') return
    const cwd = getInputStringAny(input, ['cwd', 'workdir', 'working_directory']) ?? undefined
    return resolveSessionFilePath(path, root, cwd)
}

// Only one positively identified run may form a trajectory. Never infer
// stages from samples across runs, missing responses or unknown statuses.
function addPhase(row: HistoryRow, step: ExecutionStep) {
    if (!step.pipeline?.run || step.pipeline.run !== row.last?.pipeline?.run) {
        row.phases = undefined
        return
    }
    const phases = row.phases ?? [row.last.pipeline.status]
    if (phases.at(-1) !== step.pipeline.status) phases.push(step.pipeline.status)
    row.phases = phases.slice(-4)
}

// Matching labels alone are not proof of a repeated operation. Only group
// adjacent completed calls with the same literal command and working directory.
function repeatable(step: ExecutionStep) {
    return step.stage === 'completed' && !step.batch && !step.recovered && !step.retryCount && !step.attempt
        && !step.verification && !step.skill && !step.shapiAction && !step.outcome && !step.uncertain
        && !step.block.tool.permission && isTerminalExecutionTool(step.block.tool.name)
}

function sameTerminalStep(a: ExecutionStep, b: ExecutionStep) {
    if (a.action !== b.action || a.block.tool.name !== b.block.tool.name || !repeatable(a) || !repeatable(b)) return false
    const first = a.block.tool.input
    const second = b.block.tool.input
    if (!isObject(first) || !isObject(second) || first.env != null || second.env != null
        || first.environment != null || second.environment != null || first.stdin != null || second.stdin != null) return false
    const command = getTerminalCommand(first)
    const dirs = ['cwd', 'workdir', 'workingDirectory', 'working_directory']
    return !!command && command.length <= 2048 && command === getTerminalCommand(second)
        && getInputStringAny(first, dirs) === getInputStringAny(second, dirs)
}

// Preserve order and boundaries. Fold adjacent reads together, but if a
// file is then edited, move just its trailing reads into that file's row.
export function executionHistory(blocks: readonly ChatBlock[], completed: ReadonlyMap<string, ExecutionStep>, root?: string) {
    const rows: HistoryRow[] = []
    const seen = new Set<string>()
    let previous: HistoryRow | undefined
    let delay: ChatBlock | undefined
    let trailingReads = 0
    for (const block of blocks) {
        const key = block.kind + ':' + block.id
        if (seen.has(key)) continue
        seen.add(key)
        const step = block.kind === 'tool-call' ? completed.get(block.id) : undefined
        if (previous?.last?.batch === 'poll' && step?.wait && !delay) {
            delay = block
            continue
        }
        const path = filePath(step, root)
        const edit = step?.phase === 'edit'
        const sameFile = path && previous?.file === path
        if (previous && sameFile && (edit || previous.edits)) {
            if (edit && !previous.edits && trailingReads < previous.count) {
                const items = previous.items.splice(-trailingReads)
                previous.count -= trailingReads
                previous.last = completed.get(previous.items.at(-1)!.id)
                previous = { items, count: trailingReads, file: path }
                rows.push(previous)
            }
            previous.items.push(block)
            previous.count++
            previous.last = step
            if (edit) previous.edits = (previous.edits ?? 0) + 1
            continue
        }
        if (previous?.last && !delay && step && sameTerminalStep(previous.last, step)) {
            previous.items.push(block)
            previous.count++
            previous.last = step
            continue
        }
        if (previous?.last && !previous.edits && step?.batch && step.batch === previous.last.batch
            && (step.batch !== 'poll' || samePipelineCheck(previous.last, step))) {
            if (delay) previous.items.push(delay)
            if (step.batch === 'poll') addPhase(previous, step)
            trailingReads = sameFile ? trailingReads + 1 : 1
            previous.file = path
            previous.items.push(block)
            previous.count++
            previous.last = step
            delay = undefined
            continue
        }
        if (delay) rows.push({ items: [delay], count: 1 })
        delay = undefined
        previous = undefined
        if ((block.kind === 'tool-call' && !step) || block.kind === 'generated-image' || block.kind === 'codex-review') continue
        const row = { items: [block], last: step, count: 1, file: path, edits: edit ? 1 : 0 }
        rows.push(row)
        trailingReads = 1
        if (step && !step.recovered && (step.batch || path || repeatable(step))) previous = row
    }
    if (delay) rows.push({ items: [delay], count: 1 })
    return rows
}
