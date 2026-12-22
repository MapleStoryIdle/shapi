import type { CreateWorkTasks, WorkDay } from '@hapi/protocol/schemas'
import type { SessionSummary } from '@/types/api'
import { ApiError } from '@/api/client'
import { getShareCacheNamespace } from '@/lib/shareCacheScope'
import { localDateKey } from '@/lib/shareTimeline'

export function getWorkbenchScope(baseUrl: string, token: string): string {
    return JSON.stringify([baseUrl, getShareCacheNamespace(token)])
}

export function workDayRange(day: string): { from: number; to: number } | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
    const from = new Date(`${day}T00:00:00`)
    if (!Number.isFinite(from.getTime()) || localDateKey(from) !== day) return null
    const to = new Date(from)
    to.setDate(to.getDate() + 1)
    to.setHours(0, 0, 0, 0)
    return { from: from.getTime(), to: to.getTime() }
}

export function shiftWorkDay(day: string, offset: number): string {
    const range = workDayRange(day)
    const date = range ? new Date(range.from) : new Date()
    date.setDate(date.getDate() + offset)
    return localDateKey(date)
}

export function parseDailySearch(search: Record<string, unknown>): { date?: string } {
    const date = typeof search.date === 'string' && workDayRange(search.date) ? search.date : undefined
    return { date }
}

export function parseTaskSearch(search: Record<string, unknown>): { task?: string } {
    const task = typeof search.task === 'string' && search.task.length <= 128 ? search.task : undefined
    return { task }
}

export const WORK_METRICS = [
    { key: 'queueMs', label: 'workbench.day.queue' },
    { key: 'firstReplyMs', label: 'workbench.day.first' },
    { key: 'totalMs', label: 'workbench.day.total' }
] as const

export function summarizeWorkMetric(samples: WorkDay['samples'], key: typeof WORK_METRICS[number]['key']) {
    const sorted = samples.flatMap((sample) => {
        const value = sample[key]
        return value === null ? [] : [value]
    }).sort((a, b) => a - b)
    const n = sorted.length
    return { n, p50: sorted[Math.ceil(n * 0.50) - 1] ?? null, p95: sorted[Math.ceil(n * 0.95) - 1] ?? null }
}

export type WorkNodeDraft = { id: string; key: string; sessionId: string; prompt: string; dependencies: string[] }

export function validateWorkNodes(nodes: WorkNodeDraft[], activeSessionIds: ReadonlySet<string>):
    | { nodes: CreateWorkTasks['nodes']; error?: never }
    | { nodes?: never; error: 'fields' | 'duplicates' | 'cycle' } {
    const keys = new Map(nodes.map((node) => [node.id, node.key.trim()]))
    if (nodes.length === 0 || nodes.length > 16 || nodes.some((node) =>
        !node.key.trim() || node.key.trim().length > 64 || !activeSessionIds.has(node.sessionId)
        || !node.prompt.trim() || node.prompt.trim().length > 8000
        || node.dependencies.some((id) => !keys.has(id))
    )) return { error: 'fields' }
    if (new Set(keys.values()).size !== nodes.length) return { error: 'duplicates' }

    const settled = new Set<string>()
    const byId = new Map(nodes.map((node) => [node.id, node]))
    function check(id: string, visiting: Set<string>): boolean {
        if (settled.has(id)) return true
        if (visiting.has(id)) return false
        visiting.add(id)
        if (!byId.get(id)?.dependencies.every((dependency) => check(dependency, visiting))) return false
        visiting.delete(id)
        settled.add(id)
        return true
    }
    if (!nodes.every(({ id }) => check(id, new Set()))) return { error: 'cycle' }

    return {
        nodes: nodes.map(({ key, sessionId, prompt, dependencies }) => ({
            key: key.trim(),
            sessionId,
            prompt: prompt.trim(),
            dependsOn: dependencies.map((id) => keys.get(id)!)
        }))
    }
}

export function isWorkbenchSource(
    session: { id: string; metadata: (NonNullable<SessionSummary['metadata']> & { codexSessionId?: string | null }) | null },
    imported?: Readonly<Record<string, number>>
): boolean {
    const metadata = session.metadata
    return Boolean(metadata?.flavor === 'codex'
        && metadata.machineId && metadata.path
        && metadata.controlOwner !== 'external'
        && metadata.lifecycleState !== 'imported'
        && !metadata.monitorSession
        && (!imported || metadata.controlOwner === 'shapi' || !Object.hasOwn(imported, metadata.agentSessionId ?? metadata.codexSessionId ?? session.id)))
}

export function workbenchErrorSessionId(error: unknown): string | null {
    if (!(error instanceof ApiError) || !error.body) return null
    try {
        const body: unknown = JSON.parse(error.body)
        return body && typeof body === 'object' && 'sessionId' in body && typeof body.sessionId === 'string'
            ? body.sessionId : null
    } catch {
        return null
    }
}
