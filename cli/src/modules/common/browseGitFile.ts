import { realpath, stat } from 'node:fs/promises'
import type { FileCommit, SessionFileBrowserRequest, SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'

type GitRequest = Extract<SessionFileBrowserRequest, { action: 'history' | 'revision' | 'blame' }>
type Git = (args: string[]) => Promise<string>
const noFilters = ['--no-ext-diff', '--no-textconv']
const maxBytes = 2 * 1024 * 1024

// Git runs from the session directory with literal pathspecs. Never accept
// revision expressions, repo-relative object names, or a path supplied by blame.
export async function browseGitFile(git: Git, request: GitRequest, target: string): Promise<SessionFileBrowserResponse> {
    const { path } = request
    const commit = request.action === 'history' ? undefined : request.commit
    if (commit) {
        await git(['merge-base', '--is-ancestor', commit, 'HEAD'])
        const entry = await git(['ls-tree', '-z', commit, '--', path])
        const match = /^100(?:644|755) blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(entry)
        if (!match || match[2] !== path) throw new Error('File unavailable at this commit')
        if (Number(await git(['cat-file', '-s', match[1]])) > maxBytes) throw new Error('File exceeds 2 MiB')
        if (request.action === 'revision') {
            const content = await git(['cat-file', 'blob', match[1]])
            if (content.includes('\0')) throw new Error('Binary file')
            return { success: true, content }
        }
    }
    if (request.action === 'blame') {
        if (!commit) {
            const info = await stat(target)
            if (!info.isFile() || await realpath(target) !== target || info.size > maxBytes) {
                throw new Error('Blame requires a regular file up to 2 MiB')
            }
        }
        const result = await git(['blame', '--no-textconv', '--line-porcelain', '-L', request.line + ',+1',
            ...(commit ? [commit] : []), '--', path])
        const hash = result.split(' ', 1)[0]
        if (!/^[a-f0-9]{40,64}$/.test(hash)) throw new Error('Line unavailable')
        if (/^0+$/.test(hash)) return { success: true, commits: [] }
        return { success: true, commits: [{
            hash, author: /^author (.*)$/m.exec(result)?.[1] ?? '',
            timestamp: Number(/^author-time (\d+)/m.exec(result)?.[1] ?? 0) * 1000,
            subject: /^summary (.*)$/m.exec(result)?.[1] ?? ''
        }] }
    }
    if (request.action !== 'history') throw new Error('Invalid revision')
    const output = await git(['log', ...noFilters, '--no-renames', '--no-show-signature', '--no-notes', '-41',
        '-z', '--format=%H%x00%an%x00%at%x00%s', 'HEAD', '--', path])
    const fields = output.split('\0')
    const commits: FileCommit[] = []
    for (let i = 0; i + 3 < fields.length; i += 4) {
        const [hash, author, time, subject] = fields.slice(i, i + 4)
        commits.push({ hash, author, timestamp: Number(time) * 1000, subject })
    }
    return { success: true, commits: commits.slice(0, 40), truncated: commits.length > 40 }
}
