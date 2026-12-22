import type { AgentTextBlock, ChatBlock, ToolCallBlock } from '@/chat/types'
import { countVerifiedLines, type ChangeLines } from '@/components/ToolCard/completedToolSummary'
import { collectTurnFileChanges, isAgentTool, type SessionFileChange, type TurnTool } from './sessionFileEvents'

export type TurnFile = {
    path: string
    changes: SessionFileChange[]
    lines: ChangeLines | null
}

export type TurnChanges = {
    files: TurnFile[]
    lines: ChangeLines | null
}

const counts = new WeakMap<SessionFileChange, ChangeLines | null>()

function changeLines(change: SessionFileChange, native: boolean): ChangeLines | null {
    if (counts.has(change)) return counts.get(change) ?? null
    let lines = countVerifiedLines(change)
    // Successful native apply_patch reports use bare @@ markers, not unified
    // hunk ranges. Only count the patch body parsed by getNativePatchChanges.
    const diff = change.diffs[0]
    if (!lines && native && diff && diff.length <= 100_000 && !/^@@ -\d+/m.test(diff)) {
        const additions = diff.match(/^\+/gm)?.length ?? 0
        const deletions = diff.match(/^-/gm)?.length ?? 0
        if (additions || deletions) lines = { additions, deletions }
    }
    counts.set(change, lines)
    return lines
}

function summarize(edits: ReturnType<typeof collectTurnFileChanges>): TurnChanges {
    const files = new Map<string, TurnFile>()
    for (const { tool, change, net } of edits) {
        const file = files.get(change.path)
        // Successive edits can overlap. Only a snapshot recorded after the
        // last edit can give us a verified total in that case.
        const lines = file ? null : changeLines(change, tool.tool.name === 'apply_patch')
        const netLines = !lines && net ? changeLines(net, false) : null
        if (net && netLines) {
            files.set(change.path, { path: change.path, changes: [net], lines: netLines })
        } else if (!file) {
            files.set(change.path, { path: change.path, changes: [change], lines })
        } else {
            file.changes.push(change)
            file.lines = null
        }
    }
    const rows = [...files.values()]
    const lines = { additions: 0, deletions: 0 }
    for (const file of rows) {
        if (!file.lines) return { files: rows, lines: null }
        lines.additions += file.lines.additions
        lines.deletions += file.lines.deletions
    }
    return { files: rows, lines }
}

function collectTools(block: ChatBlock, stream: string, tools: TurnTool[], seen: Set<string>) {
    if (block.kind !== 'tool-call' || seen.has(block.id)) return
    seen.add(block.id)
    tools.push({ tool: block, stream })
    const childStream = isAgentTool(block) ? block.id : stream
    for (const child of block.children) collectTools(child, childStream, tools, seen)
}

/** A live subagent has its own trace. Never attribute the parent workspace diff to it. */
export function buildSubagentChanges(agent: ToolCallBlock, root?: string): TurnChanges {
    const tools: TurnTool[] = []
    const seen = new Set<string>()
    for (const child of agent.children) collectTools(child, agent.id, tools, seen)
    return summarize(collectTurnFileChanges(tools, new Map(), root))
}

/** Work on the original timeline, before tool cards hide redundant snapshots
 * and assistant-ui joins replies. Only a bounded, finished turn gets a footer. */
export function buildTurnChanges(blocks: readonly ChatBlock[], options: {
    root?: string
    runActive: boolean
    hasOlder: boolean
    hasNewer: boolean
}): Map<string, TurnChanges> {
    const result = new Map<string, TurnChanges>()
    const seenDiffs = new Map<string, SessionFileChange>()
    const seenTools = new Set<string>()
    let started = !options.hasOlder
    let response: AgentTextBlock | undefined
    let tools: TurnTool[] = []
    function finish() {
        if (tools.length) {
            const edits = collectTurnFileChanges(tools, seenDiffs, options.root)
            if (started && response && edits.length) {
                result.set(response.sourceMessage?.id ?? response.id, summarize(edits))
            }
        }
        tools = []
        response = undefined
    }
    for (const block of blocks) {
        if (block.kind === 'user-text' || (block.kind === 'cli-output' && block.source === 'user')) {
            finish()
            started = block.kind === 'user-text' && block.status !== 'failed'
        } else if (block.kind === 'agent-text') {
            if (block.final !== false && block.text.trim()) response = block
        } else if (block.kind === 'tool-call') {
            // Text before a tool is a progress update, not the final answer.
            if (block.tool.name !== 'CodexDiff') response = undefined
            collectTools(block, '', tools, seenTools)
        }
    }
    if (!options.runActive && !options.hasNewer) finish()
    return result
}
