import { PipelineChoiceSchema, type PipelineGitTarget } from '@hapi/protocol/schemas'
import { z } from 'zod'
import { useOptionalAppContext } from './app-context'

const limit = 40
const historySchema = z.array(PipelineChoiceSchema.extend({
    project: z.string(), session: z.string(), uses: z.number().int().positive()
})).max(limit)
type Entry = z.infer<typeof historySchema>[number]

export function usePipelineHistoryKey() {
    const app = useOptionalAppContext()
    return 'shapi.pipelines.history:' + JSON.stringify([app?.baseUrl, app?.user?.workspaceId, app?.user?.id])
}

export function pipelineProject(metadata?: { machineId?: string; path?: string } | null) {
    if (!metadata?.machineId || !metadata.path) return undefined
    return JSON.stringify([metadata.machineId, metadata.path.replace(/[\\/]+$/, '')])
}

export const repoKey = (target: PipelineGitTarget) => JSON.stringify([target.cwd, target.host, target.project, target.remote])

export function pipelineHistory(key: string): Entry[] {
    try {
        return historySchema.parse(JSON.parse(localStorage.getItem(key) ?? '[]'))
    } catch {
        return []
    }
}

// Re-read before writing so a second open tab doesn't lose the previous selection.
// Store identifiers only, never credentials, run payloads or branch contents.
export function rememberPipeline(key: string, selection: Omit<Entry, 'uses'>) {
    const entries = pipelineHistory(key)
    const previous = entries.find(item => item.project === selection.project
        && item.repo === selection.repo && item.branch === selection.branch)
    const entry = { ...selection, uses: (previous?.uses ?? 0) + 1 }
    const next = [entry, ...entries.filter(item => item !== previous)].slice(0, limit)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Storage unavailable */ }
    return next
}

// Always put the last choice first, then favor frequently used checkouts.
// Preserve discovery order for unknown entries and ties.
export function pipelineOrder(entries: Entry[], by: 'project' | 'repo') {
    const counts = new Map<string, number>()
    for (const item of entries) counts.set(item[by], (counts.get(item[by]) ?? 0) + item.uses)
    if (entries.length) counts.set(entries[0][by], Number.MAX_SAFE_INTEGER)
    return (id: string) => counts.get(id) ?? 0
}
