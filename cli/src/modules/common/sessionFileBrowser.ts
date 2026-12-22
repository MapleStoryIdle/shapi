import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { inside, readSourceFile } from './sourceFile'
import { browseGitFile } from './browseGitFile'
import { searchCode } from './codeSearch'
import { readdir, realpath } from 'node:fs/promises'
import { listProtected, protectedPath, searchProtected } from '@/macHelper/client'
import { relative, resolve } from 'node:path'
import { SessionFileBrowserRequestSchema, type SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'

const execute = promisify(execFile)
/** cwd comes from the authenticated session or native transcript, never from a web request. */
export async function browseSessionFiles(cwd: string, request: unknown): Promise<SessionFileBrowserResponse> {
    const parsed = SessionFileBrowserRequestSchema.safeParse(request)
    if (!parsed.success || !cwd) return { success: false, error: 'Invalid file browser request' }
    try {
        const location = protectedPath(cwd)
        const root = location ? resolve(cwd) : await realpath(cwd)
        if (location && parsed.data.action === 'search') return { success: true, ...await searchProtected(location, parsed.data) }
        if (parsed.data.action === 'search') return await searchCode(root, parsed.data)
        const { action, path } = parsed.data
        const target = resolve(root, path || '.')
        if (!inside(root, target)) return { success: false, error: 'Path outside session directory' }
        if (action === 'read') {
            return { success: true, ...await readSourceFile(root, path) }
        }
        if (action === 'navigate') {
            const { navigateSource } = await import('./codeNavigation')
            return { success: true, navigation: await navigateSource(root, parsed.data) }
        }
        if (action === 'directory') {
            const folder = protectedPath(target)
            if (folder) {
                const rows = (await listProtected(folder)).filter(e => e.name !== '.git')
                    .sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name))
                return { success: true, entries: rows.slice(0, 1000), truncated: rows.length > 1000 }
            }
            const canonical = await realpath(target)
            if (!inside(root, canonical)) return { success: false, error: 'Path outside session directory' }
            const all = await readdir(canonical, { withFileTypes: true })
            const sorted = all.filter(entry => !entry.isSymbolicLink() && entry.name !== '.git')
                .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
            const entries = sorted.slice(0, 1000).map(entry => ({
                name: entry.name,
                type: entry.isDirectory() ? 'directory' as const : entry.isFile() ? 'file' as const : 'other' as const
            }))
            return { success: true, entries, truncated: sorted.length > 1000 }
        }
        const git = async (args: string[]) => (await execute('git', ['--literal-pathspecs', '-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', ...args], {
            cwd: root, timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
        })).stdout
        try { await git(['rev-parse', '--show-toplevel']) } catch (error) {
            if (error instanceof Error && /not a git repository/i.test(error.message)) return { success: true, isGitRepository: false }
            throw error
        }
        if (action === 'history' || action === 'revision' || action === 'blame') {
            return await browseGitFile(git, parsed.data, target)
        }
        if (action === 'diff') {
            if (!path) return { success: false, error: 'Path is required' }
            return { success: true, stdout: await git(['diff', '--relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', ...(parsed.data.staged ? ['--cached'] : []), '--', relative(root, target)]) }
        }
        const [status, unstaged, index] = await Promise.all([
            git(['status', '--porcelain=v2', '--branch', '--untracked-files=all', '--', '.']),
            git(['diff', '--relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--numstat', '--', '.']),
            git(['diff', '--relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--cached', '--numstat', '--', '.'])
        ])
        return { success: true, isGitRepository: true, status, unstaged, staged: index }
    } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'File browser unavailable' }
    }
}
