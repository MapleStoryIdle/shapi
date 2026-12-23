import type { ChatBlock, ToolCallBlock } from '@/chat/types'
import { isTerminalExecutionTool } from '@/chat/terminalTool'
import { getNativeReadTarget, getTerminalCommand } from '@/components/ToolCard/fileAccess'
import { getTerminalCommandIntent } from '@/components/ToolCard/terminalCommandIntent'
import { hasFailedToolResult } from '@/components/ToolCard/toolResultStatus'
import { getInputStringAny } from '@/lib/toolInputUtils'

const SKILL_NAME_RE = /(?:使用|用|\busing|\buse)\s*(?:skill\b|技能)\s*[:：]?\s*[$`]?([A-Za-z][\w-]{1,63})`?/i
const USE_SKILL_RE = /(?:使用|用|\busing|\buse)\s+[$`]?([A-Za-z][\w-]{1,63})`?(?=\s*[:：,，。.]|\s|$)/i
const SKILL_FILE_PATH_RE = /(?:^|[\\/])([A-Za-z][\w-]{1,63})[\\/]SKILL\.md$/i
const IGNORED_SKILL_WORDS = new Set(['skill', 'tool', 'tools', 'function', 'mode', 'builtin'])

function normalizeSkillName(value: string | null): string | null {
    const normalized = value?.trim().replace(/^[$`]+|[`]+$/g, '') ?? ''
    if (!normalized || IGNORED_SKILL_WORDS.has(normalized.toLowerCase())) return null
    return normalized
}

/**
 * Detects an agent's explicit announcement that it is using a named skill.
 * This intentionally does not treat an arbitrary mention of a SKILL.md file
 * as a skill invocation.
 */
export function detectExplicitSkillName(text: string): string | null {
    const namedSkill = normalizeSkillName(text.match(SKILL_NAME_RE)?.[1] ?? null)
    if (namedSkill) return namedSkill

    const candidate = normalizeSkillName(text.match(USE_SKILL_RE)?.[1] ?? null)
    return candidate && (candidate.includes('-') || candidate === 'imagegen' || /(?:\bskill\b|技能)/i.test(text))
        ? candidate : null
}

function getReadSkillName(block: ToolCallBlock): string | null {
    const { name, input, permission, resultUnavailableAt, result } = block.tool
    if (permission && permission.status !== 'approved' || resultUnavailableAt != null) return null
    if (/^(interrupted|unconfirmed)$/i.test(getInputStringAny(result, ['status']) ?? '')) return null
    let path: string | undefined
    if (isTerminalExecutionTool(name)) {
        if (!/SKILL\.md/i.test(getTerminalCommand(input) ?? '')) return null
        const intent = getTerminalCommandIntent(input)
        if (intent?.kind !== 'read-request' || intent.targets.length !== 1) return null
        path = intent.targets[0]?.path
    } else if (['read', 'readfile', 'read_file', 'notebookread'].includes(name.toLowerCase())) {
        path = getNativeReadTarget(input)?.path
    }
    return normalizeSkillName(path?.match(SKILL_FILE_PATH_RE)?.[1] ?? null)
}

function sameSkillName(left: string, right: string): boolean {
    return left.localeCompare(right, undefined, { sensitivity: 'accent' }) === 0
}

function createSyntheticSkillBlock(source: ToolCallBlock, skill: string, description: string): ToolCallBlock {
    const id = `skill:${source.id}`
    const toolId = `skill:${source.tool.id}`
    const failed = hasFailedToolResult(source)

    return {
        kind: 'tool-call',
        id,
        localId: source.localId,
        createdAt: source.createdAt,
        invokedAt: source.invokedAt,
        durationMs: source.durationMs,
        usage: source.usage,
        model: source.model,
        meta: source.meta,
        children: source.children,
        tool: {
            id: toolId,
            name: 'Skill',
            state: failed ? 'error' : source.tool.state,
            input: { skill },
            createdAt: source.tool.createdAt,
            startedAt: source.tool.startedAt,
            completedAt: source.tool.completedAt,
            resultUnavailableAt: source.tool.state === 'completed' && source.tool.result == null
                ? source.tool.completedAt ?? source.createdAt : undefined,
            durationMs: source.tool.durationMs,
            // Keep the agent's one-line reason visible on the card instead of
            // leaving it as a separate process message.
            description,
            // Never expose a successful SKILL.md payload in conversation history.
            result: failed ? source.tool.result : null,
            permission: undefined,
        },
    }
}

/**
 * Codex loads a skill by reading its SKILL.md. The file body is internal prompt
 * material, not conversation content, so always collapse that read into the
 * same compact Skill card used by native events. When an adjacent announcement
 * names the same skill, fold that sentence into the card as its description.
 */
export function normalizeExplicitSkillUsage(blocks: ChatBlock[]): ChatBlock[] {
    const normalized: ChatBlock[] = []

    for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index]!
        const next = blocks[index + 1]
        if (block.kind === 'agent-text' && next?.kind === 'tool-call') {
            const announcedSkill = detectExplicitSkillName(block.text)
            const readSkill = getReadSkillName(next)
            if (announcedSkill && readSkill && sameSkillName(announcedSkill, readSkill)) {
                normalized.push(createSyntheticSkillBlock(next, announcedSkill, block.text))
                index += 1
                continue
            }
        }

        if (block.kind === 'tool-call') {
            const readSkill = getReadSkillName(block)
            if (readSkill) {
                normalized.push(createSyntheticSkillBlock(
                    block,
                    readSkill,
                    block.tool.description ?? `Using ${readSkill}`
                ))
                continue
            }
        }

        normalized.push(block)
    }

    return normalized
}
