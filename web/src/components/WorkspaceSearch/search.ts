import type { CodeSearchHit, SessionFileBrowserRequest, SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { basename } from '@/utils/path'

export type Mode = 'all' | 'file' | 'text' | 'recent'
export type SearchResults = { files: CodeSearchHit[]; groups: Map<string, CodeSearchHit[]>; truncated: boolean; failed: boolean }
type Browse = (request: SessionFileBrowserRequest, signal: AbortSignal) => Promise<SessionFileBrowserResponse>

export async function searchWorkspace(browse: Browse, mode: Exclude<Mode, 'recent'>, query: string,
    matchCase: boolean, word: boolean, signal: AbortSignal): Promise<SearchResults> {
    const result: SearchResults = { files: [], groups: new Map(), truncated: false, failed: false }
    async function run(kind: 'file' | 'text') {
        try {
            signal.throwIfAborted()
            const response = await browse({ action: 'search', mode: kind, query, matchCase, word: kind === 'text' && word }, signal)
            if (!response.success) throw new Error('Search unavailable')
            result.truncated ||= Boolean(response.truncated)
            return response.hits ?? []
        } catch {
            signal.throwIfAborted()
            result.failed = true
            return []
        }
    }
    // Serialize the two bounded ripgrep requests: one scan per active search at a time.
    const files = mode === 'text' ? [] : await run('file')
    const text = mode === 'file' ? [] : await run('text')
    const normalize = (s: string) => matchCase ? s : s.toLowerCase()
    const needle = normalize(query)
    const rank = (path: string) => {
        const name = normalize(basename(path))
        if (name === needle) return 0
        if (name.slice(0, name.lastIndexOf('.')) === needle && name.includes('.')) return 1
        return name.startsWith(needle) ? 2 : name.includes(needle) ? 3 : 4
    }
    const fileCount = Math.min(files.length, 100 - Math.min(75, text.length))
    result.files = files.sort((a, b) => rank(a.path) - rank(b.path)).slice(0, fileCount)
    for (const hit of text.slice(0, 100 - fileCount)) {
        const group = result.groups.get(hit.path)
        if (group) group.push(hit)
        else result.groups.set(hit.path, [hit])
    }
    result.truncated ||= files.length + text.length > 100
    return result
}
