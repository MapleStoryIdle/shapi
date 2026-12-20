import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { getCodexHomePath } from '../codexHome'
import { managedSkillsRoot } from '@/managedSkills'

// Detached paths disappear from skills/list. Remember only disabled paths, never
// config contents. An invalid or unreadable policy must not silently enable a skill.
const policy = z.object({
    skills: z.object({ config: z.array(z.object({
        path: z.string().optional(), enabled: z.boolean().optional()
    })).optional() }).optional()
})
const cache = new Map<string, { stamp: string; paths: Set<string> }>()

function disabledPaths(file: string) {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Cannot verify Codex skill policy')
    const stamp = [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(':')
    const previous = cache.get(file)
    if (previous?.stamp === stamp) return previous.paths
    const config = policy.parse(Bun.TOML.parse(readFileSync(file, 'utf8')))
    const paths = new Set<string>()
    for (const item of config.skills?.config ?? []) {
        if (item.enabled !== false || !item.path) continue
        paths.add(resolve(dirname(file), item.path.replace(/^~\//, homedir() + '/')))
    }
    if (cache.size >= 16) cache.delete(cache.keys().next().value!)
    cache.set(file, { stamp, paths })
    return paths
}

export function allowedSkill(name: string, cwd: string): boolean {
    const home = getCodexHomePath()
    const entries = [join(home, 'skills', name), join(home, 'skills', 'hapi-managed-' + name), join(managedSkillsRoot(), name)]
    try {
        for (const file of [join(home, 'config.toml'), join(cwd, '.codex', 'config.toml')]) {
            const disabled = disabledPaths(file)
            if (disabled && entries.some(entry => disabled.has(entry) || disabled.has(join(entry, 'SKILL.md')))) return false
        }
        return true
    } catch { return false }
}
