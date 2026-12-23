import type { WorkspaceProject } from '../ChatPreviewContext'

export function historyKey({ source, workspacePath }: Omit<WorkspaceProject, 'api'>) {
    return 'shapi-search:' + JSON.stringify([source.type, source.type === 'native-codex' ? source.machineId : '', source.sessionId, workspacePath])
}

export function historyItems(key: string, kind: 'files' | 'queries'): string[] {
    try {
        const list: unknown = JSON.parse(localStorage.getItem(key + ':' + kind) ?? '[]')
        return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string' && v.length > 0
            && v.length <= (kind === 'files' ? 4096 : 160)).slice(0, 10) : []
    } catch { return [] }
}

export function saveHistory(key: string, kind: 'files' | 'queries', items: string[]) {
    const next = Array.from(new Set(items)).slice(0, 10)
    try {
        if (next.length) localStorage.setItem(key + ':' + kind, JSON.stringify(next))
        else localStorage.removeItem(key + ':' + kind)
    } catch { /* Storage is optional. */ }
    return next
}

export function rememberFile(project: WorkspaceProject, path: string) {
    if (!path || !project.workspacePath) return
    const key = historyKey(project)
    const root = project.workspacePath.replace(/[/\\]+$/, '')
    if (path.startsWith(root + '/') || path.startsWith(root + '\\')) path = path.slice(root.length + 1)
    if (!path || path.length > 4096 || /^(?:[a-z]:|[/\\])|(?:^|[/\\])\.\.(?:[/\\]|$)/i.test(path)) return
    const previous = historyItems(key, 'files')
    if (previous[0] !== path) saveHistory(key, 'files', [path, ...previous])
}
