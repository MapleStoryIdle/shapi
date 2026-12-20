import { isProjectOrigin, type GrowthItem, type GrowthProject, type MemoryLibraryCounts,
    type MemoryLibraryRequest, type MemoryLibrarySummary, type MemoryScope } from './memorySchemas'

type Note = Pick<GrowthItem, 'state' | 'source' | 'revision' | 'scope' | 'recommendedScope'
    | 'project' | 'binding' | 'text' | 'topic' | 'useful' | 'lastSeen'>

export function libraryScope(item: Pick<Note, 'state' | 'scope' | 'recommendedScope'>): MemoryScope {
    return (item.state === 'pending' && item.recommendedScope) || item.scope || 'project'
}

export function libraryVisible(item: Pick<Note, 'state' | 'source' | 'revision'>) {
    return item.state !== 'pending' || item.source === 'mcp' || item.revision > 1
}

function projectKey(item: Note) {
    return item.scope === 'repository' || (item.scope === 'project' && isProjectOrigin(item.binding))
        ? 'git:' + item.binding : JSON.stringify([item.project.machineId, item.project.path])
}

export function librarySummary(items: Iterable<Note>): MemoryLibrarySummary {
    const counts = { active: 0, pending: 0, ignored: 0 }
    const ratings = { total: 0, unhelpful: 0 }
    const projects = new Map<string, GrowthProject>()
    for (const item of items) {
        if (!libraryVisible(item)) continue
        counts[item.state]++
        if (item.project.machineId !== '-') projects.set(projectKey(item), item.project)
        if (item.state === 'active' && item.useful != null) {
            ratings.total++
            if (!item.useful) ratings.unhelpful++
        }
    }
    return { counts, projects: [...projects], ratings }
}

export function recentMemories<T extends GrowthItem>(items: T[], now: number) {
    return items.filter(item => item.state === 'active' && (!item.expiresAt || item.expiresAt > now))
        .sort((a, b) => (b.approvedAt ?? b.lastSeen) - (a.approvedAt ?? a.lastSeen)).slice(0, 3)
}

export const libraryTerm = (text: string) => text.normalize('NFKC').toLowerCase()

export function matchesLibraryTerm(item: Note, term: string) {
    return !term || [item.text, item.topic, item.binding, item.project.path].some(s => s && libraryTerm(s).includes(term))
}

// Identical semantics for a complete, local library and a paginated Hub library.
// Keep matches literal (including % and _) and never match across two fields.
export function filterLibrary<T extends Note>(items: Iterable<T>, input: Omit<MemoryLibraryRequest, 'offset'>) {
    const term = libraryTerm(input.term.trim())
    const counts: MemoryLibraryCounts = { active: 0, pending: 0, ignored: 0 }
    const matches: T[] = []
    for (const item of items) {
        if (!libraryVisible(item)) continue
        const scope = libraryScope(item)
        if (input.level && input.level !== (scope === 'repository' ? 'project' : scope)) continue
        if (input.project && projectKey(item) !== input.project) continue
        if (!matchesLibraryTerm(item, term)) continue
        counts[item.state]++
        if (item.state === input.state) matches.push(item)
    }
    return { counts, items: matches.sort((a, b) => b.lastSeen - a.lastSeen) }
}
