import { pipelineIsFinal, type PipelinePush, type PipelineRun } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'

export function pipelineTurnStarts(blocks: readonly ChatBlock[]) {
    return blocks.flatMap(block => block.kind === 'user-text' && (!block.status || block.status === 'sent')
        && block.invokedAt !== null && (block.attachments?.length || block.text.trim())
        ? [block.invokedAt ?? block.createdAt] : []).sort((a, b) => a - b)
}

// Receipts don't carry a turn ID. Use the triggering message's invocation time;
// without that history, bound the whole batch rather than chaining adjacent pushes.
const FALLBACK_WINDOW = 90_000

export type PipelineEvent = { id: string; pushedAt: number; pushIds: string[] }

export function pipelineGroups(pushes: PipelinePush[], turns: number[]) {
    const groups: PipelinePush[][] = []
    let turn = -1
    let previousTurn = -1
    // Simultaneous pushes can finish discovery in a different order on the Hub.
    const confirmed = pushes.filter(item => item.runs.length)
    confirmed.sort((a, b) => a.pushedAt - b.pushedAt || a.id.localeCompare(b.id))
    for (const push of confirmed) {
        while (turn + 1 < turns.length && turns[turn + 1] <= push.pushedAt) turn++
        const last = groups.at(-1)
        if (!last || turn !== previousTurn || (turn < 0 && push.pushedAt - last[0].pushedAt > FALLBACK_WINDOW)) {
            groups.push([push])
        } else {
            last.push(push)
        }
        previousTurn = turn
    }
    return groups
}

export function pipelineRows(pushes: PipelinePush[]) {
    const rows = new Map<string, { key: string; push: PipelinePush; run: PipelineRun }>()
    for (const push of pushes) {
        const { host, project, branch } = push.git
        for (const run of push.runs) {
            const key = JSON.stringify([host, project, branch, run.connectionId, run.provider, run.pipelineId, run.id])
            const prior = rows.get(key)
            if (!prior || (push.checkedAt ?? push.pushedAt) >= (prior.push.checkedAt ?? prior.push.pushedAt)) {
                rows.set(key, { key, push, run })
            }
        }
    }
    return [...rows.values()]
}

export function selectPipelineEvents(pushes: PipelinePush[], from = -Infinity, through = Infinity,
    elapsedSendAt = -Infinity, turns: number[] = []): PipelineEvent[] {
    // Honor paging bounds before grouping, and retire the entire result together.
    const page = pushes.filter(push => push.pushedAt >= from && push.pushedAt <= through)
    return pipelineGroups(page, turns).filter(group => pipelineRows(group).some(({ push, run }) => {
        if (!pipelineIsFinal(run.status)) return true
        const finishedAt = run.finishedAt ?? (run.startedAt !== null && run.durationMs !== null
            ? run.startedAt + run.durationMs : push.checkedAt ?? push.pushedAt)
        return elapsedSendAt <= Math.max(push.pushedAt, finishedAt)
    })).map(group => ({ id: group[0].id, pushedAt: group[0].pushedAt, pushIds: group.map(push => push.id) }))
}
