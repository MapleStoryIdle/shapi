import { parsePatch } from 'diff/lib/patch/parse.js'
import type { ToolCallBlock } from '@/chat/types'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { getNativeReadTarget } from './fileAccess'
import { hasFailedToolResult, hasSuccessfulResult } from './toolResultStatus'
import { getTerminalExecutionToolState, isTerminalExecutionTool } from './terminalExecution'
import { getToolFileChanges, getTurnDiffChanges, resolveSessionFilePath, type SessionFileChange } from '../session-details/sessionFileEvents'

export type ChangeLines = { additions: number; deletions: number }

export function countVerifiedLines(change: SessionFileChange): ChangeLines | null {
    if (change.diffs.length !== 1) return null
    const [diff] = change.diffs
    // Do not interpret shell text, binary data or partial edits as a diff.
    if (diff.length > 100_000 || !/^@@ -\d+/m.test(diff)) return null
    try {
        const hunks = parsePatch(diff.replaceAll('\r\n', '\n')).flatMap(patch => patch.hunks)
        if (!hunks.length) return null
        const lines = { additions: 0, deletions: 0 }
        for (const hunk of hunks) {
            for (const line of hunk.lines) {
                if (line.startsWith('+')) lines.additions++
                if (line.startsWith('-')) lines.deletions++
            }
        }
        return lines
    } catch {
        return null
    }
}

export function isBlockedTool(tool: ToolCallBlock): boolean {
    const status = tool.tool.permission?.status
    return status === 'denied' || status === 'canceled'
}

export function isFailedTool(tool: ToolCallBlock): boolean {
    return hasFailedToolResult(tool)
        || (isTerminalExecutionTool(tool.tool.name) && getTerminalExecutionToolState(tool) === 'error')
}

export function summarizeCompletedToolFiles(tools: readonly ToolCallBlock[], root?: string) {
    const read = new Set<string>()
    const direct = new Map<string, SessionFileChange[]>()
    const snapshots = new Map<string, SessionFileChange[]>()
    for (const tool of tools) {
        if (!hasSuccessfulResult(tool) || isFailedTool(tool)) continue
        const { name, input } = tool.tool
        // A successful native file reader has a concrete path. Shell
        // arguments and search roots are requests, not a record of reads.
        if (['read', 'readfile', 'read_file', 'notebookread'].includes(name.toLowerCase())) {
            const target = getNativeReadTarget(input)
            if (target) {
                const cwd = getInputStringAny(input, ['cwd', 'workdir', 'working_directory']) ?? undefined
                const path = resolveSessionFilePath(target.path, root, cwd)
                if (path && path !== '.' && path !== '/dev/null') read.add(path)
            }
            continue
        }
        if (name === 'CodexDiff') {
            for (const change of getTurnDiffChanges(tool, root)) snapshots.set(change.path, [change])
            continue
        }
        for (const change of getToolFileChanges(tool, root)) {
            const edits = direct.get(change.path) ?? []
            edits.push(change)
            direct.set(change.path, edits)
        }
    }

    // Direct file changes take precedence over the cumulative snapshot;
    // counting both would show the same lines twice.
    const changed = new Map([...snapshots, ...direct])
    const lineCounts: ChangeLines = { additions: 0, deletions: 0 }
    for (const changes of changed.values()) {
        const lines = changes.length === 1 ? countVerifiedLines(changes[0]) : null
        // Incomplete evidence is not a zero-line patch. Omit aggregate +/-.
        if (!lines) return { read: read.size, changed: changed.size, lines: null }
        lineCounts.additions += lines.additions
        lineCounts.deletions += lines.deletions
    }
    return {
        read: read.size,
        changed: changed.size,
        lines: lineCounts.additions || lineCounts.deletions ? lineCounts : null
    }
}

export function getCompletedFileRow(tool: ToolCallBlock, root?: string) {
    if (!hasSuccessfulResult(tool) || isFailedTool(tool)) return null
    const changes = tool.tool.name === 'CodexDiff' ? getTurnDiffChanges(tool, root) : getToolFileChanges(tool, root)
    if (changes.length !== 1) return null
    return { path: changes[0].path, lines: countVerifiedLines(changes[0]) }
}
