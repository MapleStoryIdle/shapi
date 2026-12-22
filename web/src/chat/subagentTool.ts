import type { ToolCallBlock } from '@/chat/types'

/**
 * Returns true when the tool name identifies a subagent invocation.
 *
 * The Claude Code SDK has used two names for the same concept:
 *   - 'Task'  — earlier SDK releases
 *   - 'Agent' — later SDK releases (OPUS 4.7+ environment)
 *
 * Both share the same input shape: { prompt: string, subagent_type: string }.
 * The tracer, reducer, and UI surfaces must treat them identically.
 * Keeping both ensures sessions recorded under either name continue to work.
 */
export function isSubagentToolName(name: string): boolean {
    return name === 'Task' || name === 'Agent' || name.startsWith('Agent:') || name.startsWith('Task:')
}

/** Approval controls should not be buried inside a subagent's collapsed activity. */
export function getPendingChildTools(block: ToolCallBlock): ToolCallBlock[] {
    const pending: ToolCallBlock[] = []
    const visit = (tool: ToolCallBlock) => {
        for (const child of tool.children) {
            if (child.kind !== 'tool-call') continue
            if (child.tool.permission?.status === 'pending') pending.push(child)
            else visit(child)
        }
    }
    visit(block)
    return pending
}
