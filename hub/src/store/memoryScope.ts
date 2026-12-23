import { isProjectOrigin, type GrowthItem, type GrowthProject, type MemoryContext, type MemoryScope } from '@hapi/protocol/schemas'

type Binding = Pick<GrowthItem, 'scope' | 'binding'>

export function projectIdentity(context: MemoryContext) {
    return context.repository ?? context.commonRoot ?? context.root ?? context.path
}

export function sharedProject(item: Binding) {
    return item.scope === 'repository' || (item.scope === 'project' && isProjectOrigin(item.binding))
}

export function memoryContextOf(item: GrowthItem): MemoryContext {
    const path = item.project.path
    if (sharedProject(item)) return { path, root: path, repository: item.binding }
    if (item.scope === 'project') return { path, root: item.binding }
    if (item.scope === 'session') return { path, sessionId: item.binding }
    return { path }
}

export function bindScope(scope: MemoryScope, context?: MemoryContext): Binding | undefined {
    if (scope === 'global') return { scope, binding: undefined }
    if (!context || context.uncertain) return
    const binding = scope === 'session' ? context.sessionId
        : scope === 'repository' ? context.repository
        : scope === 'project' ? projectIdentity(context) : context.path
    return binding ? { scope, binding } : undefined
}

function inside(path: string, base: string) {
    const slash = /^[A-Za-z]:\\/.test(base) ? '\\' : '/'
    return path === base || path.startsWith(base.endsWith(slash) ? base : base + slash)
}

export function matchesScope(item: Pick<GrowthItem, 'scope' | 'binding' | 'project' | 'sessionId'>, project: GrowthProject, context?: MemoryContext) {
    if (item.scope === 'global') return true
    if (sharedProject(item)) return !!context?.root && !context.uncertain && !!item.binding && item.binding === context.repository
    if (item.project.machineId !== project.machineId) return false
    if (item.scope === 'session') return !!context?.sessionId && !context.uncertain &&
        item.binding === context.sessionId && item.sessionId === context.sessionId
    if (!item.scope) return item.project.path === project.path
    if (!item.binding || !context) return false
    if (item.scope === 'project') return !context.uncertain && item.binding === projectIdentity(context)
    if (context.uncertain) return item.binding === context.path
    // A nested repository is not part of the enclosing directory's project.
    return inside(context.path, item.binding) && (!context.root || inside(item.binding, context.root))
}

function specificity(item: GrowthItem) {
    switch (item.scope) {
        case 'session': return 2000
        case 'directory': return 1000 + (item.binding?.length ?? 0)
        case 'repository': return 2
        case 'global': return 1
        default: return 3
    }
}

export function scopedItems<T extends GrowthItem>(items: T[], project: GrowthProject, context?: MemoryContext) {
    return items.filter(item => item.state === 'active' && matchesScope(item, project, context))
        .sort((a, b) => specificity(b) - specificity(a) || b.seen - a.seen || b.lastSeen - a.lastSeen)
}

