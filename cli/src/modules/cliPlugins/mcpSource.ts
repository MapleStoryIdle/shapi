import { lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { digest } from '../capabilities/grants'
import { publicName } from './observed'
import { manifestSchema } from './adapters'
import type { Candidate } from './discovery'

// Only directory metadata leaves this module. No process, network, tool listing,
// launch arguments, URLs, headers or secrets. Never read a project-supplied catalog.
const object = z.record(z.string(), z.unknown())
export function mcpSources(directory: string) {
    const local = join(directory, 'mcp.json')
    const codex = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')

    async function readCatalog(path: string) {
        if (!isAbsolute(path) || await realpath(dirname(path)) !== dirname(path)) return {}
        const stat = await lstat(path)
        if (!stat.isFile() || stat.size > 1024 * 1024 || (stat.mode & 0o022)
            || (stat.uid !== process.getuid?.() && stat.uid !== 0)) return {}
        const text = await readFile(path, 'utf8')
        const root = object.parse(path === local ? JSON.parse(text) : Bun.TOML.parse(text))
        return object.parse(path === local ? root.mcpServers : root.mcp_servers)
    }

    async function sources() {
        const entries = new Map<string, Candidate>()
        const seen = new Set<string>()
        for (const configPath of [local, codex]) {
            const rows = await readCatalog(configPath).catch(() => ({}))
            for (const [serverName, raw] of Object.entries(rows).slice(0, 128)) {
                const key = serverName.toLowerCase().replace(/[_.]/g, '-')
                if (!/^[a-z0-9][a-z0-9-]{0,43}$/.test(key) || ['hapi', 'shapi'].includes(key)) continue
                const pluginId = 'mcp-' + key
                if (seen.has(pluginId)) { entries.delete(pluginId); continue }
                seen.add(pluginId)
                const parsed = object.safeParse(raw)
                if (!parsed.success) continue
                const row = parsed.data
                if (row.enabled === false || row.disabled === true) continue
                const transport = typeof row.command === 'string' && row.command ? 'stdio'
                    : typeof row.url === 'string' && row.url ? row.type === 'sse' ? 'sse' : 'http' : undefined
                if (!transport) continue
                const topics = [...new Set([key, ...key.split('-').filter(t => t.length > 1),
                    ...(z.array(z.string()).safeParse(row.topics).data ?? [])])]
                const result = manifestSchema.safeParse({
                    schemaVersion: 1, pluginId, adapter: 'mcp-reference-v1', versionArgv: [], actions: [],
                    mcp: { serverName, transport, source: configPath === local ? 'mcp.json' : 'codex' },
                    description: typeof row.description === 'string' ? row.description.trim().replace(/\s+/g, ' ').slice(0, 160) || undefined : undefined,
                    topics: topics.slice(0, 12)
                })
                if (!result.success) continue
                const manifest = result.data
                const contract = digest(JSON.stringify([configPath, manifest]))
                // Tool names are volatile hints, not part of the grant. Respect the
                // client's explicit allow/deny lists. Never inspect env or arguments.
                const excluded = Array.isArray(row.disabled_tools) ? row.disabled_tools : []
                if (excluded.length > 256) continue
                const disabled = new Set(excluded.filter((n): n is string => typeof n === 'string' && publicName(n)))
                const names = Array.isArray(row.enabled_tools) ? row.enabled_tools
                    : row.tools && typeof row.tools === 'object' ? Object.keys(row.tools) : []
                const toolNames = names.slice(0, 96).filter((n): n is string =>
                    typeof n === 'string' && publicName(n) && !disabled.has(n))
                entries.set(pluginId, { pluginId, path: configPath, configPath, contract, manifest, toolNames,
                    onlyListed: Array.isArray(row.enabled_tools), blockedTools: [...disabled] })
            }
        }
        return entries
    }

    async function resolve(pluginId: string) {
        const candidate = (await sources()).get(pluginId)
        if (!candidate) throw Error('Missing MCP')
        return candidate
    }
    return { sources, resolve, isCatalog: (path?: string) => path === local || path === codex }
}
