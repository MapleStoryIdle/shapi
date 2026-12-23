import { constants, lstatSync, realpathSync } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { parse as yaml } from 'yaml'
import { z } from 'zod'
import { SkillSourceSchema, type CapabilityHit, type SkillSource } from '@hapi/protocol/schemas'
import { digest } from '../capabilities/grants'
import { independentBundle, managedMinimum } from '../../managedRoutes'
import { getAgentConfigDir, getUserSkillsRoots, listPluginCacheSkillsRoots, listProjectSkillsRoots } from '../common/skills'
import { manifestSchema } from './adapters'
import type { Candidate } from './discovery'

type Root = Omit<SkillSource, 'name'> & { directory: string }
const header = z.object({
    name: SkillSourceSchema.shape.name.optional(),
    description: z.string().max(4096).optional(),
    keywords: z.array(z.string().max(80)).max(12).optional()
})
const prefix = 'skill-ref-'
export const isSkillId = (id: string) => /^skill-ref-[a-f0-9]{32}$/.test(id)

async function roots(project: string, client?: string): Promise<Root[]> {
    const flavor = client === 'codex' || client === 'claude' ? client : 'shared'
    const result: Root[] = []
    const type = (path: string) => basename(dirname(path)) === '.agents' ? 'shared' : flavor
    if (project) for (const directory of await listProjectSkillsRoots(project, flavor)) {
        result.push({ directory, flavor: type(directory), source: 'project', root: project })
    }
    for (const directory of getUserSkillsRoots(flavor)) {
        result.push({ directory, flavor: type(directory), source: 'user' })
    }
    if (flavor !== 'shared') {
        const config = getAgentConfigDir(flavor)
        for (const directory of (await listPluginCacheSkillsRoots(flavor)).slice(0, 32)) {
            if (directory.startsWith(join(config, 'plugins', 'cache') + sep)) {
                result.push({ directory, flavor, source: 'plugin' })
            }
        }
    }
    return result
}

async function readHeader(path: string, managed = false) {
    if (!isAbsolute(path) || await realpath(path) !== path) throw Error('Unsafe skill path')
    const info = await lstat(path)
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) throw Error('Invalid skill')
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
        const current = await file.stat()
        if (current.ino !== info.ino || current.dev !== info.dev || !current.isFile()) throw Error('Changed skill')
        const bytes = Buffer.alloc(Math.min(8192, info.size))
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(bytes.toString('utf8', 0, bytesRead))
        if (!front && !managed) throw Error('Missing skill header')
        const data = header.parse(front ? yaml(front[1], { maxAliasCount: 0 }) : {})
        const description = data.description?.replace(/\s+/g, ' ').trim()
        if (description && /(?:https?:\/\/|bearer\s|password\s*[:=]|api[_-]?key\s*[:=]|sk-[\w-]{16,})/i.test(description)) {
            throw Error('Non-public skill metadata')
        }
        return { name: data.name ?? basename(dirname(path)), description, keywords: data.keywords,
            stamp: [info.dev, info.ino, info.ctimeMs, info.size].join(':') }
    } finally { await file.close() }
}

export function referenceId(path: string, project = '') {
    return prefix + digest(JSON.stringify([path, project])).slice(0, 32)
}

// A watch event may arrive late or be lost. Recheck metadata for the few
// returned external references only, never walk roots or reread their body.
export function unchangedSkill(path: string, manifest: Candidate['manifest'], contract: string) {
    try {
        const info = lstatSync(path)
        if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path) return false
        const stamp = [info.dev, info.ino, info.ctimeMs, info.size].join(':')
        return digest(JSON.stringify([manifest, path, stamp])) === contract
    } catch { return false }
}

async function candidate(path: string, { directory: _, ...source }: Root): Promise<Candidate> {
    const h = await readHeader(path)
    const pluginId = referenceId(path, source.root)
    const manifest = manifestSchema.parse({
        schemaVersion: 1, pluginId, adapter: 'skill-reference-v1', versionArgv: [], actions: [],
        skill: { ...source, name: h.name }, description: h.description?.slice(0, 160) || h.name,
        topics: h.keywords?.filter(t => /^[\p{L}\p{N} ._-]+$/u.test(t))
    })
    return { pluginId, configPath: path, path, manifest, contract: digest(JSON.stringify([manifest, path, h.stamp])) }
}

// Only explicit discovery walks known roots. Never accept a path from a tool call.
export async function skillCandidates(project: string, client?: string, target?: string) {
    const result = new Map<string, Candidate>()
    let budget = 512
    for (const root of await roots(project, client)) {
        if (!isAbsolute(root.directory) || await realpath(root.directory).catch(() => '') !== root.directory) continue
        const dir = await opendir(root.directory).catch(() => undefined)
        if (!dir) continue
        for await (const entry of dir) {
            if (--budget < 0) return result
            if (!entry.isDirectory() || entry.name.startsWith('.')) continue
            const path = join(root.directory, entry.name, 'SKILL.md')
            const id = referenceId(path, root.root)
            if (target && target !== id) continue
            const c = await candidate(path, root).catch(() => undefined)
            if (c) result.set(id, c)
            if (target && c) return result
        }
    }
    return result
}

export async function inspectSkill(path: string, skill: SkillSource) {
    const source = (await roots(skill.root ?? '', skill.flavor)).find(r =>
        r.directory === dirname(dirname(path)) && r.source === skill.source && r.flavor === skill.flavor)
    if (!source || basename(path) !== 'SKILL.md') throw Error('Skill no longer installed')
    return candidate(path, source)
}

export type SkillHit = Extract<CapabilityHit, { kind: 'skill' }>
export type ManagedHit = SkillHit & { keywords?: string[] }
export async function managedReferences(home: string): Promise<ManagedHit[]> {
    const base = await realpath(home).catch(() => null)
    if (!base) return []
    const dir = join(base, 'managed-skills')
    if (await realpath(dir).catch(() => '') !== dir) return []
    const { managedSkillsRoot, getManagedSkillStatus } = await import('../../managedSkills')
    if (await realpath(managedSkillsRoot()).catch(() => '') !== dir) return []
    const entries = await opendir(dir).catch(() => undefined)
    const result: ManagedHit[] = []
    let budget = 128
    if (entries) for await (const entry of entries) {
        if (--budget < 0) break
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        if (result.length >= 64) break
        const path = join(dir, entry.name, 'SKILL.md')
        const h = await readHeader(path, true).catch(() => undefined)
        if (!h) continue
        const status = await getManagedSkillStatus(entry.name).catch(() => null)
        if (status?.state !== 'ready' || managedMinimum(entry.name) && !independentBundle(entry.name, status.version)) continue
        result.push({ kind: 'skill', name: entry.name, path, source: 'managed', keywords: h.keywords, summary: h.description?.slice(0, 160) || entry.name })
    }
    return result
}
