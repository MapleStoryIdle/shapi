import { CodeNavigationSchema } from '@hapi/protocol/schemas'
import type { CodeSearchHit, SessionFileBrowserRequest, SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'

export type Browse = (query: SessionFileBrowserRequest, signal?: AbortSignal) => Promise<SessionFileBrowserResponse>
export type Location = { path: string; line?: number; column?: number; version?: string; lineEnd?: number; commit?: string; top?: number; left?: number; diff?: boolean; staged?: boolean }
export type SymbolEntry = { name: string; line: number; kind: 'C' | 'I' | 'E' | 'M' | 'F' }
export const filename = (path: string) => path.split(/[\\/]/).pop() || path
export const parents = (path: string) => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))
export const relativeFile = (path: string, cwd: string) => {
    const root = cwd.replace(/[\\/]+$/, '').replaceAll('\\', '/') + '/'
    const file = path.replaceAll('\\', '/')
    return file.startsWith(root) ? file.slice(root.length) : file.replace(/^\.\//, '')
}

function declaration(row: string, line: number): SymbolEntry | undefined {
    if (row.length > 1000 || /^\s*(?:\/\/|\/\*|\*|#|return\b|throw\b|new\b|import\b)/.test(row)) return
    const type = /\b(class|interface|enum|record|type)\s+([\w$]+)/.exec(row)
    if (type) return { name: type[2], line, kind: type[1] === 'interface' ? 'I' : type[1] === 'enum' ? 'E' : 'C' }
    const head = row.split('(')[0].trim()
    const method = /(?:^|\s)([\w$]+)(?:<[^>]+>)?$/.exec(head)
    if (row.includes('(') && method && !/[=;{}]/.test(head) && !/^(if|for|while|switch|catch|try|synchronized|super|this)$/.test(method[1])
        && (head.includes(' ') || /\)\s*(?::[^={]+)?\s*\{/.test(row))) {
        return { name: method[1], line, kind: 'M' }
    }
    const field = /\s+([\w$]+)\s*(?::\s*[^=;]+)?\s*(?:=[^=]|;|=$)/.exec(row.trim())
    if (field) return { name: field[1], line, kind: row.includes('=>') ? 'M' : 'F' }
    return undefined
}

export function outline(lines: string[]): SymbolEntry[] {
    return lines.flatMap((row, i) => declaration(row, i + 1) ?? [])
}

export type Jump = 'definition' | 'implementation' | 'references' | 'super'
export type Target = CodeSearchHit & { column?: number; version?: string }
export type Results = { hits: Target[]; truncated?: boolean; exact?: boolean; stale?: boolean }
export async function lookup(browse: Browse, path: string, lines: string[], symbols: SymbolEntry[], name: string, line: number, action: Jump): Promise<Results> {
    const search = async (query: string, mode: 'text' | 'file' = 'text') => {
        const result = await browse({ action: 'search', mode, query, matchCase: true, word: mode === 'text' })
        return { hits: result.hits ?? [], truncated: result.truncated }
    }
    if (action === 'references') return search(name)
    if (action === 'super') return { hits: [] }
    if (action === 'implementation') {
        const result = await search(name)
        const hits = result.hits.filter(hit => /\b(?:implements|extends)\b/.test(hit.text ?? ''))
        return hits.length ? { ...result, hits } : search(name + 'Impl', 'file')
    }
    const local = symbols.filter(s => s.name === name && s.line !== line)
    if (local.length) return { hits: local.map(s => ({ path, line: s.line, text: lines[s.line - 1].trim() })) }
    // Try Java imports and relative JS/TS imports before searching declaration lines.
    const imported = lines.find(row => row.startsWith('import ') && row.split(/[^\w$]/).includes(name))
    const module = imported?.match(/from\s*['"](\.[^'"]+)['"]/)?.[1]
    if (module || /^[A-Z]/.test(name)) {
        const result = await search(module ? filename(module) : name, 'file')
        const java = imported?.match(/^import\s+([\w.]+);/)?.[1]?.replaceAll('.', '/')
        const parts = path.split('/').slice(0, -1)
        for (const part of module?.split('/') ?? []) {
            if (part === '..') parts.pop()
            else if (part !== '.') parts.push(part)
        }
        const hits = result.hits.filter(hit => hit.path !== path && (module
            ? [hit.path, hit.path.replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '')].includes(parts.join('/'))
            : filename(hit.path).split('.')[0] === name))
        const exact = hits.filter(hit => java ? hit.path.endsWith(java + '.java') : parents(hit.path).at(-1) === parents(path).at(-1))
        if (hits.length) return { ...result, hits: exact.length ? exact : hits }
    }
    const result = await search(name)
    const declarations = result.hits.filter(hit => declaration(hit.text ?? '', hit.line ?? 1)?.name === name)
    const receiver = lines[line - 1]?.split('.' + name)[0]?.match(/([\w$]+)$/)?.[1]
    const preferred = declarations.filter(hit => receiver && filename(hit.path).split('.')[0].toLowerCase() === receiver.toLowerCase())
    return { ...result, hits: preferred.length ? preferred : declarations.length ? declarations : result.hits.filter(h => h.path !== path || h.line !== line) }
}

export async function resolveJump(browse: Browse, current: Location, lines: string[], symbols: SymbolEntry[],
    name: string, line: number, column: number | undefined, mode: Jump, signal: AbortSignal): Promise<Results> {
    const { path, version, commit } = current
    if (commit) {
        // Never silently jump from an old commit to the working tree.
        const local = mode === 'definition' ? symbols.filter(s => s.name === name && s.line !== line) : []
        return { hits: local.map(s => ({ path, line: s.line, text: lines[s.line - 1].trim() })) }
    }
    if (mode !== 'references' && version && column !== undefined &&
        (/\.java$/.test(path) || (mode === 'definition' && /\.[cm]?[jt]sx?$/.test(path)))) {
        const result = await browse({ action: 'navigate', mode, path, name, line, column, sourceVersion: version }, signal)
        const { targets, resolution } = CodeNavigationSchema.parse(result.navigation)
        return {
            hits: targets, exact: resolution === 'exact' && targets.length === 1,
            truncated: resolution === 'partial', stale: resolution === 'stale'
        }
    }
    // Text hits, file names and approximate outlines can only be candidates.
    return lookup(request => browse(request, signal), path, lines, symbols, name, line, mode)
}
