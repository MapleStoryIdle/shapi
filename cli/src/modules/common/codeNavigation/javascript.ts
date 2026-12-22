import { posix } from 'node:path'
import { z } from 'zod'
import type { Query } from './query'
import { readSourceFile } from '../sourceFile'
import { localBinding, type Unit } from './syntax'

const config = z.object({
    compilerOptions: z.object({
        baseUrl: z.string().optional(),
        paths: z.record(z.string(), z.array(z.string().max(512))).optional()
    })
})

// Only static, in-project mappings. Never execute a config or resolve node_modules.
async function bases(query: Query, from: string, spec: string) {
    if (spec.startsWith('.')) return [posix.join(posix.dirname(from), spec)]
    let dir = posix.dirname(from)
    for (let depth = 0; depth < 6; depth++) {
        for (const file of ['tsconfig.json', 'jsconfig.json']) {
            try {
                const result = await readSourceFile(query.root, posix.join(dir, file))
                const { compilerOptions: { baseUrl, paths } } = config.parse(JSON.parse(result.content))
                for (const [pattern, pathsForKey] of Object.entries(paths ?? {})) {
                    const [prefix, suffix] = pattern.split('*')
                    if (suffix === undefined ? spec !== pattern : !spec.startsWith(prefix) || !spec.endsWith(suffix)) continue
                    const match = spec.slice(prefix.length, spec.length - (suffix?.length ?? 0))
                    return pathsForKey.slice(0, 4).map(p => posix.join(dir, baseUrl ?? '.', p.replace('*', () => match)))
                }
                return baseUrl ? [posix.join(dir, baseUrl, spec)] : []
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') query.uncertain = true
            }
        }
        if (dir === '.') break
        dir = posix.dirname(dir)
    }
    return []
}

async function resolveModule(query: Query, from: string, spec: string) {
    if (spec.includes('\\') || spec.startsWith('/') || spec.includes('node_modules')) return undefined
    for (const base of await bases(query, from, spec)) {
        const stem = base.replace(/\.[cm]?jsx?$/, '')
        const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']
        const candidates = /\.[cm]?[jt]sx?$/.test(base) ? [base] : []
        for (const value of [stem, stem + '/index']) candidates.push(...extensions.map(ext => value + ext))
        for (const path of new Set(candidates)) {
            const file = await query.load(path, true)
            if (file) return file
        }
    }
    return undefined
}

const kinds = ['function', 'const', 'let', 'var', 'class', 'interface', 'type', 'enum']

export async function scriptNavigation(query: Query, origin: Unit, at: number) {
    const { name, mode } = query.request
    if (mode !== 'definition') return
    const local = localBinding(origin.tokens, at)
    if (local !== undefined && origin.tokens[at - 1]?.word !== '.') {
        query.add({ unit: origin, at: local })
        return
    }
    const namespace = origin.tokens[at - 1]?.word === '.' ? origin.tokens[at - 2]?.word : undefined
    const visited = new Set<string>()
    async function visit(unit: Unit, wanted: string, depth: number): Promise<void> {
        const key = JSON.stringify([unit.path, wanted])
        if (visited.has(key) || depth > 5 || visited.size > 12) {
            query.partial = true
            return
        }
        visited.add(key)
        const t = unit.tokens
        for (let i = 0; i < t.length; i++) {
            const { word, scope } = t[i]
            if (scope !== -1) continue
            if (word === wanted && kinds.includes(t[i - 1]?.word) && (depth || !namespace)) {
                const exported = t.slice(Math.max(0, i - 4), i).some(item => item.word === 'export')
                if (!depth || exported) query.add({ unit, at: i })
            }
            if (wanted === 'default' && word === 'export' && t[i + 1]?.word === 'default') {
                let j = i + 2
                if (t[j]?.word === 'async') j++
                if (kinds.includes(t[j]?.word)) j++
                if (t[j]) query.add({ unit, at: j }, 'default · ' + posix.basename(unit.path))
            }
            if (word !== (depth ? 'export' : 'import')) continue
            let j = i + 1
            if (t[j]?.word === 'type') j++
            if (depth && !['{', '*'].includes(t[j]?.word)) continue
            let end = j
            while (end < t.length && end - j < 256 && !['from', ';', 'import', 'export'].includes(t[end].word)) end++
            if (t[end]?.word !== 'from' || !/^['"]/.test(t[end + 1]?.word ?? '')) continue
            const spec = t[end + 1].word.slice(1, -1)
            let original: string | undefined
            if (depth && t[j].word === '*' && t[j + 1]?.word === 'from' && wanted !== 'default') original = wanted
            if (!depth && namespace && t[j].word === '*' && t[j + 2]?.word === namespace) original = wanted
            if (depth || !namespace) {
                for (let k = j; k < end; k++) {
                    if (t[k].word !== wanted || t[k + 1]?.word === 'as') continue
                    original = t[k - 1].word === 'as' ? t[k - 2].word : k === j && !depth ? 'default' : wanted
                }
            }
            if (!original) continue
            const file = await resolveModule(query, unit.path, spec)
            if (file) await visit(file, original, depth + 1)
            else query.uncertain = true
        }
    }
    await visit(origin, name, 0)
}
