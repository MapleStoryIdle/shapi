import { useQuery } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { LocalServiceSource } from '@hapi/protocol/localServices'
import type { SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { buildGitStatusFiles, parseStatusSummaryV2 } from '@/lib/gitParsers'

async function readChanges(api: ApiClient, source: LocalServiceSource): Promise<SessionFileBrowserResponse> {
    if (source.type === 'native-codex') {
        const result = await api.browseCodexSessionFiles(source.sessionId, source.machineId, { action: 'changes', path: '' })
        if (!result.success) throw new Error(result.error)
        return result
    }
    const status = await api.getGitStatus(source.sessionId)
    if (!status.success) {
        if (/not a git repository/i.test(status.error ?? status.stderr ?? '')) return { success: true, isGitRepository: false }
        throw new Error(status.error ?? status.stderr)
    }
    // Untracked files have no numstat. Avoid two extra Runner calls for a clean or untracked-only tree.
    if (!/^(1|2|u) /m.test(status.stdout ?? '')) {
        return { success: true, isGitRepository: true, status: status.stdout }
    }
    const [unstaged, staged] = await Promise.all([api.getGitDiffNumstat(source.sessionId, false), api.getGitDiffNumstat(source.sessionId, true)])
    if (!unstaged.success || !staged.success) throw new Error(unstaged.error ?? staged.error ?? 'Git status unavailable')
    return { success: true, isGitRepository: true, status: status.stdout, unstaged: unstaged.stdout, staged: staged.stdout }
}

export function useProjectChanges(api: ApiClient, source: LocalServiceSource | null, cwd: string, enabled: boolean, live = false) {
    return useQuery({
        queryKey: ['session-files-browser', source, cwd, 'changes'],
        enabled: Boolean(enabled && source && cwd),
        staleTime: live ? 0 : 30_000,
        refetchOnWindowFocus: live,
        refetchInterval: live ? 20_000 : false,
        retry: live ? false : 1,
        queryFn: async () => {
            if (!source) throw new Error('Missing project source')
            const result = await readChanges(api, source)
            if (!result.isGitRepository) return null
            const status = parseStatusSummaryV2(result.status ?? '')
            const files = buildGitStatusFiles(status, result.unstaged ?? '', result.staged ?? '')
            // A path can appear in both diffs. Count paths once, but keep both patches for the file viewer.
            const changed = [...files.stagedFiles, ...files.unstagedFiles]
            return {
                files, changed, tracking: status.branch,
                count: new Set(changed.map(file => file.fullPath)).size,
                added: changed.reduce((sum, file) => sum + file.linesAdded, 0),
                removed: changed.reduce((sum, file) => sum + file.linesRemoved, 0)
            }
        }
    })
}
