import type { WorkHandoffLink, WorkTask } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'
import type { VisibleChatBlock } from '@/chat/toolGroups'
import type { Session, SessionSummary } from '@/types/api'
import { getResponseGroupScrollAnchors } from '@/lib/assistant-runtime'
import { getSessionDisplayTitle } from '@/lib/session-title'
import type { TurnSpeed } from '../AssistantChat/turn-speed'
import { historyEntry } from './history-search'
import type { SessionDetailSource, JumpTarget } from './types'

// This is a visible-text branch, not a native fork of the latest thread.
// Start at the selected record, never fall forward to a later reply.
export function branchExcerpt(source: Pick<SessionDetailSource, 'messages' | 'kind'>, target: JumpTarget, user: string): string | null {
    const index = source.messages.findIndex(row => row.id === target.id)
    if (index < 0 || !target.text?.trim() || !target.role) return null
    const streams = new Set(target.streamId ? [target.streamId] : [])
    const lines = [(target.role === 'user' ? user : 'AI') + ': ' + target.text.trim().slice(0, 12_000)]
    let used = lines[0].length
    for (let i = index - 1; i >= 0 && used < 15_980; i--) {
        const row = source.messages[i]
        if (row.localId?.startsWith('work-draft:') || (row.status && row.status !== 'sent')) continue
        const entry = historyEntry(row, source.kind)
        if (!entry?.text || (entry.role === 'user' && row.invokedAt === null)) continue
        if (entry.streamId) {
            if (streams.has(entry.streamId)) continue
            streams.add(entry.streamId)
        }
        const line = (entry.role === 'user' ? user : 'AI') + ': ' + entry.text.slice(0, 2600)
        if (used + line.length + 2 > 16_000) break
        lines.push(line)
        used += line.length + 2
    }
    return lines.reverse().join('\n\n')
}

export function healthOf(turns: readonly TurnSpeed[]) {
    const latest = turns.at(-1)
    const previous = turns.slice(-11, -1).filter(t => t.sample.outcome === 'completed')
        .flatMap(t => t.sample.totalMs == null ? [] : [t.sample.totalMs])
    let failed = 0
    for (let i = turns.length - 1; i >= 0 && turns[i].sample.outcome === 'failed'; i--) failed++
    return {
        failed,
        recent: latest?.sample.totalMs ?? null,
        average: previous.length ? previous.reduce((sum, value) => sum + value, 0) / previous.length : null,
        slow: latest?.baseline?.suggestHandoff === true
    }
}

export function findAnchors(target: JumpTarget, visible: readonly VisibleChatBlock[]) {
    const anchors = getResponseGroupScrollAnchors(visible)
    let group: string | undefined
    const matches = (block: ChatBlock): boolean => block.id === target.id || target.anchor === block.kind + ':' + block.id
        || (block.kind === 'agent-text' && (block.sourceMessage?.id === target.id || target.anchor === 'agent-part:' + block.id
            || (Boolean(target.streamId) && block.streamId === target.streamId)))
        || (block.kind === 'tool-call' && block.children.some(matches))
    for (const block of visible) {
        const anchor = anchors.get(block.id)
        if (anchor) group = anchor
        if (block.kind === 'question-answer') continue
        const found = block.kind === 'tool-group' ? (block.detailBlocks ?? block.tools).find(matches)
            : matches(block) ? block : undefined
        if (found) {
            return [target.anchor, found.kind === 'agent-text' ? 'agent-part:' + found.id : undefined,
                found.kind + ':' + found.id, group].filter((key): key is string => Boolean(key))
        }
    }
    return target.anchor ? [target.anchor] : []
}

type Relation = { id: string; name: string; kind: 'parent' | 'child' | 'from' | 'to' | 'worker' | 'source'; native?: boolean }
export function sessionRelations(source: SessionDetailSource, current: Session | undefined, sessions: readonly SessionSummary[],
    links: readonly WorkHandoffLink[], tasks: readonly WorkTask[]): Relation[] {
    const result = new Map<string, Relation>()
    const names = new Map(sessions.map(session => [session.id, getSessionDisplayTitle(session)]))
    function add(id: string | undefined, kind: Relation['kind'], name?: string) {
        if (!id || id === source.sessionId || result.has(id)) return
        if (!names.has(id) && !name) return
        result.set(id, { id, kind, name: name ?? names.get(id) ?? id.slice(0, 8) })
    }
    const nativeId = source.kind === 'native' ? source.sessionId : current?.metadata?.codexSessionId
    const fork = current?.metadata?.codexFork?.sourceCodexSessionId
    if (fork && source.machineId) {
        const parent = sessions.find(row => row.metadata?.machineId === source.machineId && row.metadata?.agentSessionId === fork)
        if (parent) add(parent.id, 'parent')
        else result.set('native:' + fork, { id: fork, kind: 'parent', name: fork.slice(0, 10), native: true })
    }
    add(current?.metadata?.sideSession?.parentSessionId, 'parent')
    for (const row of sessions) {
        if (source.kind === 'managed' && row.metadata?.sideSession?.parentSessionId === source.sessionId) add(row.id, 'child')
        if (nativeId && source.machineId && row.metadata?.machineId === source.machineId
            && row.metadata.codexFork?.sourceCodexSessionId === nativeId) add(row.id, 'child')
    }
    for (const link of links) {
        if (link.source === source.sessionId) add(link.destination, 'to', names.get(link.destination) ?? link.destination.slice(0, 8))
        if (link.destination === source.sessionId) add(link.source, 'from', names.get(link.source) ?? link.source.slice(0, 8))
    }
    for (const task of tasks) {
        if (task.sourceSessionId === source.sessionId && task.sessionId !== source.sessionId) add(task.sessionId, 'worker', task.key)
        else if (task.sessionId === source.sessionId) add(task.sourceSessionId, 'source')
    }
    return [...result.values()]
}
