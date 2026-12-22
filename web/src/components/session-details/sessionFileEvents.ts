import { isObject } from '@hapi/protocol'
import { createTwoFilesPatch, formatPatch } from 'diff/lib/patch/create.js'
import { parsePatch } from 'diff/lib/patch/parse.js'
import { getCodexPatchChanges } from '@/components/ToolCard/codexPatch'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { isSubagentToolName } from '@/chat/subagentTool'
import type { ToolCallBlock } from '@/chat/types'
import { hasSuccessfulResult } from '@/components/ToolCard/toolResultStatus'

export { hasSuccessfulResult } from '@/components/ToolCard/toolResultStatus'

type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed'
export type SessionFileChange = {
    path: string
    from?: string
    kind?: ChangeKind
    diffs: string[]
}

const absolute = (path: string) => /^(?:\/|[a-z]:\/)/i.test(path)

function cleanPath(path: string): string {
    const normalized = path.replaceAll('\\', '/')
    const prefix = normalized.startsWith('/') ? '/' : ''
    const parts: string[] = []
    for (const part of normalized.split('/')) {
        if (!part || part === '.') continue
        if (part === '..' && parts.length && parts.at(-1) !== '..' && !/^[a-z]:$/i.test(parts.at(-1)!)) parts.pop()
        else parts.push(part)
    }
    return prefix + parts.join('/')
}

export function resolveSessionFilePath(path: string, root?: string, cwd?: string): string {
    const base = root ? cleanPath(root).replace(/\/$/, '') : ''
    const workingDirectory = cwd && (absolute(cwd.replaceAll('\\', '/')) ? cwd : base && base + '/' + cwd)
    const normalized = cleanPath(workingDirectory && !absolute(path.replaceAll('\\', '/')) ? `${workingDirectory}/${path}` : path)
    return base && normalized.startsWith(base + '/') ? normalized.slice(base.length + 1) : normalized
}

function patchKind(value: string | null): ChangeKind | undefined {
    switch (value?.toLowerCase()) {
        case 'add': case 'added': case 'create': return 'added'
        case 'update': case 'modify': case 'modified': return 'modified'
        case 'delete': case 'deleted': return 'deleted'
        case 'rename': return 'renamed'
        default: return undefined
    }
}


function toDiff(path: string, before: unknown, after: unknown): string[] {
    if (typeof before !== 'string' || typeof after !== 'string' || before === after) return []
    // Very large tool arguments should not require a synchronous diff on drawer open.
    if (before.length + after.length > 100_000) return []
    const patch = createTwoFilesPatch(path, path, before, after, '', '', { context: 3, timeout: 25 })
    return patch?.includes('\n@@ ') ? [patch.slice(patch.indexOf('\n@@ ') + 1).trimEnd() + '\n'] : []
}

function getApplyPatchInput(input: unknown): string | null {
    return typeof input === 'string' ? input : getInputStringAny(input, ['patch', 'input'])
}

function getNativePatchChanges(input: unknown, resolve: (path: string) => string): SessionFileChange[] {
    const raw = getApplyPatchInput(input)?.replaceAll('\r\n', '\n').trimEnd()
    if (!raw?.startsWith('*** Begin Patch\n') || !raw.endsWith('\n*** End Patch')) return []
    const changes: SessionFileChange[] = []
    let current: SessionFileChange | undefined
    const lines = raw.split('\n').slice(1, -1)
    for (const line of lines) {
        const file = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
        if (file) {
            current = { path: resolve(file[2]), kind: patchKind(file[1]), diffs: [] }
            changes.push(current)
            continue
        }
        if (!current) continue
        if (line.startsWith('*** Move to: ')) {
            current.from = current.path
            current.path = resolve(line.slice(13))
            current.kind = 'renamed'
        } else if (/^[ +\-@]/.test(line)) {
            current.diffs.push(line)
        }
    }
    return changes.map(change => ({ ...change, diffs: change.diffs.length ? [change.diffs.join('\n')] : [] }))
}

function getNativePatchConfirmedPaths(result: unknown, resolve: (path: string) => string): Set<string> {
    const text = typeof result === 'string' ? result : getInputStringAny(result, ['stdout', 'output', 'text'])
    const report = text?.match(/^Success\. Updated the following files:\r?\n((?:[ADM] [^\r\n]+(?:\r?\n|$))+)/m)
    return new Set(report?.[1].split(/\r?\n/).filter(Boolean).map(line => resolve(line.slice(2))))
}

export function getToolFileChanges(block: ToolCallBlock, root?: string, successful = true): SessionFileChange[] {
    const { name, input, result } = block.tool
    if (successful && !hasSuccessfulResult(block)) return []
    const cwd = getInputStringAny(input, ['cwd', 'workdir', 'working_directory']) ?? undefined
    const resolve = (path: string) => resolveSessionFilePath(path, root, cwd)
    if (name === 'CodexPatch') {
        const raw = isObject(input) ? input.changes : null
        const entries = Array.isArray(raw)
            ? raw.map(change => [getInputStringAny(change, ['path', 'file', 'filePath', 'file_path']), change] as const)
            : isObject(raw) ? Object.entries(raw) : []
        const moves = new Map(entries.flatMap(([path, change]) => {
            if (!path || !isObject(change)) return []
            const to = getInputStringAny(change.kind, ['move_path', 'movePath'])
            return to ? [[path, to] as const] : []
        }))
        return getCodexPatchChanges(input).map(change => {
            const movePath = moves.get(change.path)
            return {
                path: resolve(movePath ?? change.path),
                from: movePath ? resolve(change.path) : undefined,
                kind: movePath ? 'renamed' : patchKind(change.kind),
                diffs: change.diff ? [change.diff] : []
            }
        })
    }
    if (name === 'apply_patch') {
        const changes = getNativePatchChanges(input, resolve)
        if (!successful || isObject(result) && (result.success === true || result.exit_code === 0 || result.exitCode === 0)) return changes
        const paths = getNativePatchConfirmedPaths(result, resolve)
        return changes.filter(change => paths.has(change.path))
    }
    if (!['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name) || !isObject(input)) return []

    const rawPath = getInputStringAny(input, ['file_path', 'path', 'file', 'filePath', 'notebook_path'])
    if (!rawPath) return []
    const path = resolve(rawPath)
    if (name === 'Write') {
        const metadata = isObject(result) ? result : null
        const created = metadata?.type === 'create'
            || typeof result === 'string' && /^File created successfully at:/m.test(result)
        const before = created ? '' : metadata?.originalFile
        const content = typeof input.content === 'string' ? input.content : input.text
        if (successful && !created && typeof before === 'string' && before === content) return []
        return [{ path, kind: created ? 'added' : undefined, diffs: toDiff(path, before, content) }]
    }
    const edits = name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : [input]
    if (successful && name !== 'NotebookEdit' && edits.length > 0 && edits.every(edit => (
        isObject(edit) && typeof edit.old_string === 'string' && edit.old_string === edit.new_string
    ))) return []
    return [{ path, kind: 'modified', diffs: edits.flatMap(edit => isObject(edit) ? toDiff(path, edit.old_string, edit.new_string) : []) }]
}

function fromDiffPath(path: string | undefined, root?: string): string | undefined {
    if (!path || path === '/dev/null') return undefined
    // Git's standard a/ and b/ prefixes belong to the diff, not the filename.
    return resolveSessionFilePath(decodeOctalPath(path).replace(/^[ab]\//, ''), root)
}

const pathDecoder = new TextDecoder()

function decodeOctalPath(path: string): string {
    return path.replace(/^"(.*)"$/, '$1').replace(/(?:\\[0-3][0-7]{2})+/g,
        escaped => pathDecoder.decode(Uint8Array.from(escaped.slice(1).split('\\'), part => parseInt(part, 8))))
}

function moveHeader(section: string, label: string, root?: string): string | undefined {
    const line = section.split('\n').find(line => line.startsWith(label))
    return line ? resolveSessionFilePath(decodeOctalPath(line.slice(label.length)), root) : undefined
}

export function getTurnDiffChanges(block: ToolCallBlock, root?: string): SessionFileChange[] {
    const diff = getInputStringAny(block.tool.input, ['unified_diff', 'diff', 'patch'])
    if (!diff || !hasSuccessfulResult(block)) return []
    // Parse each Git section independently: a binary or malformed section must
    // not hide the text changes in the rest of the snapshot.
    return diff.replaceAll('\r\n', '\n').split(/(?=^diff --git )/m).flatMap(section => {
        try {
            return parsePatch(section).flatMap(patch => {
                const from = fromDiffPath(patch.oldFileName, root) ?? moveHeader(section, 'rename from ', root)
                const to = fromDiffPath(patch.newFileName, root) ?? moveHeader(section, 'rename to ', root)
                const path = to ?? from
                if (!path) return []
                const kind: ChangeKind = !from ? 'added' : !to ? 'deleted' : from === to ? 'modified' : 'renamed'
                return [{
                    path,
                    from: from && to && from !== to ? from : undefined,
                    kind,
                    diffs: patch.hunks.length ? [formatPatch(patch)] : []
                }]
            })
        } catch {
            return []
        }
    })
}

export type TurnTool = { tool: ToolCallBlock; stream: string }
type TurnEdit = TurnTool & { position: number; change: SessionFileChange; net?: SessionFileChange }

export function isAgentTool(block: ToolCallBlock) {
    return block.tool.name === 'CodexAgent' || block.tool.name === 'spawn_agent' || isSubagentToolName(block.tool.name)
}

// The timeline reuses immutable history blocks. Don't rebuild historical patches
// or run a text diff on every token of the next response.
const confirmedFiles = new WeakMap<ToolCallBlock, { root?: string; changes: SessionFileChange[] }>()

export function readChanges(tool: ToolCallBlock, root?: string): SessionFileChange[] {
    const cached = confirmedFiles.get(tool)
    if (cached && cached.root === root) return cached.changes
    const changes = tool.tool.name === 'CodexDiff' ? getTurnDiffChanges(tool, root) : getToolFileChanges(tool, root)
    if (changes.length) confirmedFiles.set(tool, { root, changes })
    return changes
}

/** Shared by the session inspector and the reply footer. Only successful file
 * events count; a shell command or a project-wide Git diff is not evidence. */
export function collectTurnFileChanges(
    turn: readonly TurnTool[],
    seenDiffs: Map<string, SessionFileChange>,
    root?: string
) {
    const snapshots = new Map<string, { tool: ToolCallBlock; position: number }>()
    const primaryPaths = new Map<string, TurnEdit | null>()
    const edits: TurnEdit[] = []
    for (const [position, { tool, stream }] of turn.entries()) {
        if (tool.tool.name === 'CodexDiff') {
            if (hasSuccessfulResult(tool)) snapshots.set(stream, { tool, position })
            continue
        }
        if (!['CodexPatch', 'apply_patch', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(tool.tool.name)) continue
        const changes = readChanges(tool, root)
        // A missing or failed result is not repaired by a cumulative diff.
        for (const change of changes.length ? changes : getToolFileChanges(tool, root, false)) {
            const edit = { tool, stream, position, change }
            const previous = primaryPaths.get(change.path)
            // A single agent's snapshot can't represent changes by multiple agents.
            const eligible = changes.length && (previous === undefined || previous?.stream === stream)
            primaryPaths.set(change.path, eligible ? edit : null)
            if (change.from) primaryPaths.set(change.from, null)
            if (changes.length) edits.push(edit)
        }
    }
    // Codex emits successively replaced snapshots. The last one per agent
    // supplements direct edits; an unchanged replay belongs to an earlier turn.
    for (const [stream, { tool: snapshot, position }] of snapshots) {
        for (const change of readChanges(snapshot, root)) {
            const key = JSON.stringify([stream, change.path])
            const previous = seenDiffs.get(key)
            seenDiffs.set(key, change)
            if (previous && previous.kind === change.kind && previous.from === change.from
                && previous.diffs.length === change.diffs.length
                && previous.diffs.every((diff, index) => diff === change.diffs[index])) continue
            const last = primaryPaths.get(change.path)
            if (last !== undefined) {
                if (last?.stream === stream && position > last.position) last.net = change
                continue
            }
            if (change.from && primaryPaths.has(change.from)) continue
            edits.push({ tool: snapshot, stream, position, change })
        }
    }
    return edits.filter(({ change }) => change.path && change.path !== '/dev/null')
}
