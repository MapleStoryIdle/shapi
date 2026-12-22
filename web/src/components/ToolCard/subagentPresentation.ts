import { extractCodexFailureMessage } from '@hapi/protocol'
import type { AgentTextBlock, ToolCallBlock } from '@/chat/types'
import type { I18nContextValue } from '@/lib/i18n-context'
import { basename } from '@/utils/path'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { getCodexAgentActivity, getCodexAgentSummary, parseCodexSpawnAgentResult, parseMaybeJsonObject } from './codexAgents'
import { describeExecutionStep, formatExecutionLine, getRunningExecutionLabel } from './executionSummary'

const CODEX_SUBAGENT_FRIENDLY_NAMES = [
    'Atlas',
    'Nova',
    'Orbit',
    'Sage',
    'Scout',
    'Beacon',
    'Harbor',
    'Piper'
] as const

export const CODEX_SUBAGENT_CARD_COLORS = [
    '#4E7CF5',
    '#7367E8',
    '#9862C7',
    '#C35E92',
    '#337FA8',
    '#258C91',
    '#647AA3',
    '#8A6F9E'
] as const

function getStablePaletteIndex(value: string, paletteLength: number): number {
    let hash = 2_166_136_261
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index)
        hash = Math.imul(hash, 16_777_619)
    }
    return (hash >>> 0) % paletteLength
}

function getTrimmedInputString(input: unknown, keys: string[]): string | null {
    return getInputStringAny(input, keys)?.trim() || null
}

function getCodexSubagentInternalIds(tool: ToolCallBlock): ReadonlySet<string> {
    const ids = new Set<string>()
    const inputId = getTrimmedInputString(tool.tool.input, ['agentId', 'agent_id'])
    if (inputId) ids.add(inputId.toLowerCase())

    const spawnResult = parseCodexSpawnAgentResult(tool.tool.result)
    if (spawnResult?.agentId) ids.add(spawnResult.agentId.trim().toLowerCase())
    return ids
}

function getSafeCodexSubagentIdentityCandidate(value: string | null, internalIds: ReadonlySet<string>): string | null {
    const candidate = value?.trim() || null
    if (!candidate || redactSubagentIds(candidate, internalIds) !== candidate) return null
    return candidate
}

export function getCodexSubagentCardIdentity(tool: ToolCallBlock): string {
    const input = tool.tool.input
    const internalIds = getCodexSubagentInternalIds(tool)
    const agentPath = getTrimmedInputString(input, ['agent_path', 'agentPath'])
    const pathName = getSafeCodexSubagentIdentityCandidate(
        agentPath?.replace(/^\/root\//, '') ?? null,
        internalIds
    )
    if (pathName) return pathName

    const displayName = getSafeCodexSubagentIdentityCandidate(getTrimmedInputString(input, [
        'displayName',
        'display_name',
        'name',
        'nickname',
        'agentName',
        'agent_name'
    ]), internalIds)
    if (displayName) return displayName

    const spawnNickname = getSafeCodexSubagentIdentityCandidate(
        parseCodexSpawnAgentResult(tool.tool.result)?.nickname ?? null,
        internalIds
    )
    if (spawnNickname) return spawnNickname

    const role = getSafeCodexSubagentIdentityCandidate(getTrimmedInputString(input, [
        'agent_type',
        'subagent_type',
        'specialization',
        'specialty',
        'role',
        'type'
    ]), internalIds)
    if (role) return role

    return CODEX_SUBAGENT_FRIENDLY_NAMES[
        getStablePaletteIndex(getSubagentKey(tool) || 'codex-agent', CODEX_SUBAGENT_FRIENDLY_NAMES.length)
    ]
}

export function getCodexSubagentCardColor(toolId: string): string {
    return CODEX_SUBAGENT_CARD_COLORS[
        getStablePaletteIndex(toolId || 'codex-agent', CODEX_SUBAGENT_CARD_COLORS.length)
    ]
}

/**
 * Keep cards distinct when their stable palette hashes collide. Sorting ids
 * makes the collision resolution independent of the source array order.
 */
export function assignCodexSubagentCardColors(toolIds: readonly string[]): ReadonlyMap<string, string> {
    const uniqueToolIds = [...new Set(toolIds)].sort()
    const assignments = new Map<string, string>()
    const usedColors = new Set<string>()

    for (const toolId of uniqueToolIds) {
        const preferredIndex = getStablePaletteIndex(toolId || 'codex-agent', CODEX_SUBAGENT_CARD_COLORS.length)
        let color = CODEX_SUBAGENT_CARD_COLORS[preferredIndex]
        if (usedColors.size < CODEX_SUBAGENT_CARD_COLORS.length) {
            for (let offset = 0; offset < CODEX_SUBAGENT_CARD_COLORS.length; offset += 1) {
                const candidate = CODEX_SUBAGENT_CARD_COLORS[
                    (preferredIndex + offset) % CODEX_SUBAGENT_CARD_COLORS.length
                ]
                if (!usedColors.has(candidate)) {
                    color = candidate
                    break
                }
            }
        }
        assignments.set(toolId, color)
        usedColors.add(color)
    }

    return assignments
}

export function getCodexSubagentCardState(state: unknown): ToolCallBlock['tool']['state'] {
    const normalized = typeof state === 'string' ? state.trim().toLowerCase() : ''
    if (normalized === 'completed') return 'completed'
    if (
        normalized === 'error'
        || normalized === 'failed'
        || normalized === 'cancelled'
        || normalized === 'canceled'
        || normalized === 'not-found'
        || normalized === 'not_found'
        || normalized === 'not found'
    ) {
        return 'error'
    }
    if (normalized === 'pending') return 'pending'
    return 'running'
}

export function getSubagentKey(block: ToolCallBlock): string {
    return getCodexSubagentInternalIds(block).values().next().value ?? block.id
}

export function getDedupedSubagents(tools: readonly ToolCallBlock[]): ToolCallBlock[] {
    const map = new Map<string, ToolCallBlock>()
    const updatedAt = (tool: ToolCallBlock) => Math.max(
        tool.tool.completedAt ?? 0,
        tool.tool.startedAt ?? 0,
        tool.createdAt,
        ...tool.children.map((child) => child.createdAt)
    )
    for (const tool of tools) {
        const key = getSubagentKey(tool)
        const prior = map.get(key)
        if (!prior || updatedAt(tool) >= updatedAt(prior)) map.set(key, tool)
    }
    return [...map.values()]
}

function redactSubagentIds(text: string, ids: ReadonlySet<string>): string {
    let result = text.replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '')
    for (const id of ids) {
        result = result.replace(new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '')
    }
    return result
}

export function getSubagentTaskName(block: ToolCallBlock): string | null {
    const summary = getInputStringAny(block.tool.input, ['task_name', 'taskName']) ?? getCodexAgentSummary(block.tool.input)
    return summary ? formatExecutionLine(redactSubagentIds(summary, getCodexSubagentInternalIds(block))) || null : null
}

export function getSubagentOutcome(block: ToolCallBlock): string | null {
    const ids = getCodexSubagentInternalIds(block)
    const state = getCodexSubagentCardState(block.tool.state)
    const { result, input } = block.tool
    if (state !== 'completed' && state !== 'error') return null
    const structured = parseMaybeJsonObject(result)
    const content = structured?.content
    const contentText = Array.isArray(content)
        ? content.map((item: unknown) => getInputStringAny(item, ['text'])).filter(Boolean).join('\n\n')
        : typeof content === 'string' ? content : null
    const candidates = state === 'error'
        ? [extractCodexFailureMessage(result), getInputStringAny(input, ['error', 'statusText'])]
        : [
            getInputStringAny(structured, ['message', 'text', 'summary', 'result', 'output']),
            contentText,
            typeof result === 'string' && !structured && !parseCodexSpawnAgentResult(result) ? result : null,
            block.children.findLast((child): child is AgentTextBlock => child.kind === 'agent-text' && child.final === true)?.text,
            getCodexAgentActivity(input)
        ]
    for (const value of candidates) {
        if (!value || /^(?:running|completed|done|ready|failed|error|pending)$/i.test(value.trim())) continue
        const text = redactSubagentIds(value, ids).trim()
        if (text) return text
    }
    return null
}

export function getSubagentActivity(block: ToolCallBlock, t: I18nContextValue['t']): string | null {
    if (block.tool.state !== 'running' && block.tool.state !== 'pending') return null
    const steps = block.children
        .filter((child): child is ToolCallBlock => child.kind === 'tool-call'
            && (child.tool.state === 'running' || child.tool.permission?.status === 'pending'))
        .map((child) => describeExecutionStep(child, t))
    const approval = steps.findLast((step) => step.stage === 'approval')
    if (approval) return t('execution.approval')
    const running = getRunningExecutionLabel(steps, t)
    if (running) return running
    if (block.tool.state === 'pending') return null
    const activity = getCodexAgentActivity(block.tool.input)
    const kind = getInputStringAny(block.tool.input, ['activityKind', 'activity_kind'])
    // Show the action, never a reasoning preview or raw shell invocation.
    if (kind === 'thinking' || /^Thinking(?:$|:)/i.test(activity ?? '')) return t('execution.subagents.thinking')
    if (kind === 'writing' || /^Writing(?:$|:)/i.test(activity ?? '')) return t('execution.subagents.writing')
    if (kind === 'starting' || activity === 'Started') return t('execution.subagents.starting')
    if (kind === 'running-command' || /^Running command:/i.test(activity ?? '')) return t('execution.subagents.command')
    if (kind === 'tool') return t('execution.subagents.tool')
    const edit = activity?.match(/^(Editing files|Files edited):\s*(.+)/i)
    if (edit) {
        const file = basename(redactSubagentIds(edit[2], getCodexSubagentInternalIds(block)))
        return t(edit[1].toLowerCase() === 'editing files' ? 'execution.subagents.editing' : 'execution.subagents.edited', { file })
    }
    if (!activity || /(?:^|\b)(?:failed|error|running|completed|done|pending|not found|执行失败|运行中|已完成)\b/i.test(activity)) return null
    // Lines originating from shell/tool events are shown on demand in the history.
    if (kind && /(?:command|tool|exec|failed|result)/i.test(kind)) return null
    return formatExecutionLine(redactSubagentIds(activity, getCodexSubagentInternalIds(block))) || null
}
