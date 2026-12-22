import { isObject } from '@hapi/protocol'
import { buildConversationOutline, truncateOutlineLabel } from '@/chat/outline'
import { buildSessionDetailTimeline } from '@/chat/sessionDetailTimeline'
import { isToolGroupBlock, type VisibleChatBlock } from '@/chat/toolGroups'
import type { ChatBlock, ToolCallBlock } from '@/chat/types'
import { getResponseGroupScrollAnchors } from '@/lib/assistant-runtime'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { getCodexAgentEffectiveConfiguration, getCodexAgentPrompt, getCodexAgentType, parseCodexSpawnAgentResult } from '@/components/ToolCard/codexAgents'
import { getTerminalCommand } from '@/components/ToolCard/fileAccess'
import { isTerminalExecutionTool } from '@/components/ToolCard/terminalExecution'
import type { CodexSubagentState, DecryptedMessage } from '@/types/api'
import { collectTurnFileChanges, hasSuccessfulResult, isAgentTool, type SessionFileChange, type TurnTool } from './sessionFileEvents'
import type { JumpTarget } from './types'

export type SessionEventKind = 'request' | 'response' | 'files' | 'testPassed' | 'testFailed' | 'error' | 'agentStarted' | 'agentFinished'
export type SessionTimelineEvent = {
    id: string
    kind: SessionEventKind
    at: number
    text?: string
    count?: number
    jump?: JumpTarget
}
export type SessionFileEvent = SessionFileChange & {
    id: string
    at: number
    jump?: JumpTarget
}
export type SessionChangedFile = {
    path: string
    changes: SessionFileEvent[]
}
export type SessionAgent = {
    id: string
    title?: string | null
    prompt?: string | null
    model?: string | null
    reasoning?: string | null
    status: string
    startedAt: number
    completedAt?: number | null
    block?: ToolCallBlock
    state?: CodexSubagentState
    jump?: JumpTarget
}

function mapJumpTargets(blocks: readonly ChatBlock[], messages: readonly DecryptedMessage[], visible: readonly VisibleChatBlock[]) {
    const raw = new Map(messages.map(message => [message.id, message]))
    const groupAnchors = getResponseGroupScrollAnchors(visible)
    const targets = new Map<string, JumpTarget>()
    const inputById = new Map(blocks.map(block => [block.id, block]))
    let lastUser: JumpTarget | undefined
    let group: JumpTarget | undefined
    for (const block of visible) {
        const role = block.kind === 'user-text' ? 'user' : block.kind === 'agent-text' ? 'assistant' : undefined
        const text = block.kind === 'user-text' || block.kind === 'agent-text' ? block.text : undefined
        const anchor = groupAnchors.get(block.id)
        const id = anchor?.slice(anchor.indexOf(':') + 1)
        const sourceBlock = id ? inputById.get(id) : undefined
        const rawId = sourceBlock?.kind === 'agent-text' ? sourceBlock.sourceMessage?.id ?? sourceBlock.id : id ?? block.id
        const rawMessage = raw.get(rawId) ?? raw.get(rawId.replace(/:\d+$/, ''))
        const createsAnchor = !!anchor
            && (block.kind !== 'agent-event' || ['error', 'task-status', 'api-error', 'limit-reached'].includes(block.event.type))
        if (createsAnchor) {
            const textSource = sourceBlock?.kind === 'agent-text' ? sourceBlock : block.kind === 'agent-text' ? block : undefined
            group = {
                id: rawMessage?.id ?? id ?? block.id,
                createdAt: rawMessage?.createdAt ?? sourceBlock?.createdAt ?? block.createdAt,
                anchor,
                role: textSource ? 'assistant' : role,
                text: textSource?.text ?? text,
                streamId: textSource?.streamId,
                historyPosition: rawMessage?.seq == null ? undefined : { seq: rawMessage.seq, at: rawMessage.invokedAt ?? rawMessage.createdAt }
            }
            if (block.kind === 'user-text') lastUser = group
        }

        const target = createsAnchor ? group : block.kind === 'agent-event' ? lastUser : group ?? lastUser
        const visit = (child: VisibleChatBlock) => {
            if (target) targets.set(child.id, target)
            if (isToolGroupBlock(child)) (child.detailBlocks ?? child.tools).forEach(visit)
            else if (child.kind === 'tool-call') child.children.forEach(visit)
        }
        visit(block)
        if (block.kind === 'agent-event' || block.kind === 'user-text') group = undefined
    }
    return targets
}

// Do not read a test result out of assistant prose, compound shell code, or an
// orchestration wrapper: a successful outer process doesn't verify a test.
function readTestBlock(block: ToolCallBlock) {
    const { name, input, result, state } = block.tool
    if ((!isTerminalExecutionTool(name) && name !== 'exec_command') || (state !== 'completed' && state !== 'error')) return null
    const command = getTerminalCommand(input)?.trim()
    if (!command || /[\n\r;&|<>\x60$()]/.test(command)) return null
    if (!/^(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test(?:\s|$)|(?:bunx|npx|pnpm\s+exec|yarn\s+exec)\s+(?:vitest\s+run|jest|pytest)(?:\s|$)|(?:vitest\s+run|jest|pytest|go\s+test|cargo\s+test|python3?\s+-m\s+pytest)(?:\s|$))/i.test(command)) return null
    if (/(?:^|\s)(?:--help|-h|--version|--watch(?:All)?|--listTests|--collect-only|--passWithNoTests|--pass-with-no-tests)(?:\s|=|$)/.test(command)) return null
    const metadata = isObject(result) && isObject(result.metadata) ? result.metadata : null
    const recordedCode = isObject(result)
        ? result.exit_code ?? result.exitCode ?? result.exitcode ?? metadata?.exit_code ?? metadata?.exitCode
        : typeof result === 'string'
            ? /^(?:Chunk ID:[^\n]*\n)?(?:Wall time:[^\n]*\n)?(?:Process exited with code |Exit code: )(-?\d+)(?:\r?\n|$)/.exec(result)?.[1]
            : null
    const exitCode = typeof recordedCode === 'number' ? recordedCode
        : typeof recordedCode === 'string' && /^-?\d+$/.test(recordedCode) ? Number(recordedCode) : null
    if (exitCode === null || !Number.isInteger(exitCode)) return null
    if (exitCode === 0 && !hasSuccessfulResult(block)) return null
    return { command, passed: exitCode === 0 }
}

function collectAgents(
    tools: Array<ToolCallBlock>,
    states: readonly CodexSubagentState[],
    targets: ReadonlyMap<string, JumpTarget>
): SessionAgent[] {
    const rows = new Map<string, SessionAgent>(states.map(state => [state.id, {
        id: state.id,
        title: state.title ?? state.summary ?? state.type,
        prompt: state.summary,
        model: state.model,
        reasoning: state.modelReasoningEffort,
        status: state.status,
        startedAt: state.startedAt,
        completedAt: state.completedAt,
        state
    }]))
    const byCard = new Map(states.flatMap(state => state.cardId ? [[state.cardId, state] as const] : []))
    for (const tool of tools) {
        if (!isAgentTool(tool)) continue
        const { name, input, result } = tool.tool
        const spawn = name === 'spawn_agent' ? parseCodexSpawnAgentResult(result) : null
        const agentId = byCard.get(tool.id)?.id ?? getInputStringAny(input, ['agentId', 'agent_id']) ?? spawn?.agentId ?? tool.id
        const previous = rows.get(agentId)
        if (name === 'spawn_agent' && !spawn?.agentId && !previous) continue
        if (previous?.block?.tool.name === 'CodexAgent' && name !== 'CodexAgent') continue
        const config = getCodexAgentEffectiveConfiguration(input)
        const explicitStatus = getInputStringAny(input, ['agentStatus', 'status'])
        rows.set(agentId, {
            id: agentId,
            title: previous?.title ?? spawn?.nickname ?? getInputStringAny(input, ['title', 'summary', 'description']) ?? getCodexAgentType(input),
            prompt: getCodexAgentPrompt(input) ?? previous?.prompt,
            model: previous?.model ?? config.model,
            reasoning: previous?.reasoning ?? config.reasoningEffort,
            status: (name === 'CodexAgent' ? explicitStatus : null) ?? previous?.state?.status
                ?? (name === 'spawn_agent' && tool.tool.state === 'completed' ? 'spawned' : tool.tool.state),
            startedAt: previous?.startedAt ?? tool.tool.startedAt ?? tool.createdAt,
            completedAt: (name === 'spawn_agent' ? null : tool.tool.completedAt) ?? previous?.completedAt,
            block: tool,
            state: previous?.state,
            jump: targets.get(tool.id)
        })
    }
    return [...rows.values()].sort((a, b) => b.startedAt - a.startedAt)
}

export function deriveSessionEvents(
    blocks: readonly ChatBlock[],
    messages: readonly DecryptedMessage[],
    states: readonly CodexSubagentState[],
    hasOlder: boolean,
    root?: string,
    visibleBlocks?: readonly VisibleChatBlock[]
) {
    const targets = mapJumpTargets(blocks, messages, visibleBlocks ?? buildSessionDetailTimeline(blocks, {
        hasMoreMessages: hasOlder
    }).visible)
    const timeline: SessionTimelineEvent[] = []
    const files = new Map<string, SessionChangedFile>()
    const tools: ToolCallBlock[] = []
    const seenTools = new Set<string>()
    const seenDiffs = new Map<string, SessionFileChange>()
    const requests = new Map(buildConversationOutline(blocks).map(item => [item.targetMessageId, item]))
    let turn: TurnTool[] = []
    let response: Extract<ChatBlock, { kind: 'agent-text' }> | undefined
    const flush = () => {
        const changed = new Set<string>()
        let lastEdit: SessionFileEvent | undefined

        for (const { tool, change } of collectTurnFileChanges(turn, seenDiffs, root)) {
            const at = tool.tool.completedAt ?? tool.createdAt
            const event = { ...change, id: tool.id, at, jump: targets.get(tool.id) }
            const previous = files.get(change.path) ?? { path: change.path, changes: [] }
            previous.changes.push(event)
            files.set(change.path, previous)
            changed.add(change.path)
            if (!lastEdit || lastEdit.at <= at) lastEdit = event
        }

        if (lastEdit) timeline.push({ id: `files:${lastEdit.id}`, kind: 'files', at: lastEdit.at, count: changed.size, jump: lastEdit.jump })
        if (response && response.text.trim()) {
            timeline.push({
                id: `response:${response.id}`, kind: 'response', at: response.createdAt,
                text: truncateOutlineLabel(response.text, 130), jump: targets.get(response.id)
            })
        }
        turn = []
        response = undefined
    }

    const visit = (block: ChatBlock, stream: string) => {
        if (block.kind !== 'tool-call' || seenTools.has(block.id)) return
        seenTools.add(block.id)
        turn.push({ tool: block, stream })
        tools.push(block)
        const test = readTestBlock(block)
        if (test) timeline.push({
            id: `test:${block.id}`, kind: test.passed ? 'testPassed' : 'testFailed',
            at: block.tool.completedAt ?? block.createdAt, text: test.command, jump: targets.get(block.id)
        })
        block.children.forEach(child => visit(child, isAgentTool(block) ? block.id : stream))
    }

    for (const block of blocks) {
        if (block.kind === 'user-text') {
            const request = requests.get(`user-text:${block.id}`)
            if (request) {
                flush()
                timeline.push({ id: request.id, kind: 'request', at: block.createdAt, text: block.text.trim() ? request.label : undefined, jump: targets.get(block.id) })
            }
        } else if (block.kind === 'agent-text' && block.final !== false && block.text.trim()) {
            response = block
        } else if (block.kind === 'agent-event') {
            if (block.event.type === 'error' || block.event.type === 'task-status' && block.event.status === 'failed') {
                timeline.push({
                    id: `error:${block.id}`, kind: 'error', at: block.createdAt,
                    text: typeof block.event.message === 'string' ? truncateOutlineLabel(block.event.message, 130) : undefined,
                    jump: targets.get(block.id)
                })
            }
        } else {
            visit(block, '')
        }
    }
    flush()

    const agents = collectAgents(tools, states, targets)
    for (const agent of agents) {
        const text = agent.title ?? (agent.prompt ? truncateOutlineLabel(agent.prompt, 95) : undefined)
        timeline.push({ id: `agent-start:${agent.id}`, kind: 'agentStarted', at: agent.startedAt, text, jump: agent.jump })
        if (agent.completedAt != null) timeline.push({
            id: `agent-finish:${agent.id}`, kind: 'agentFinished', at: agent.completedAt, text, jump: agent.jump
        })
    }
    return {
        hasOlder,
        files: [...files.values()].sort((a, b) => b.changes.at(-1)!.at - a.changes.at(-1)!.at || a.path.localeCompare(b.path)),
        timeline: timeline.sort((a, b) => b.at - a.at),
        agents
    }
}
