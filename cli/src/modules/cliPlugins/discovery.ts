import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import { link, lstat, mkdir, opendir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, dirname } from 'node:path'
import { digest } from '../capabilities/grants'
import { mcpSources } from './mcpSource'
import { builtins, retiredBuiltinIds, manifestSchema, type Manifest } from './adapters'

export type Candidate = {
    pluginId: string
    path?: string
    configPath?: string
    sha256?: string
    manifest?: Manifest
    contract?: string
    conflict?: boolean
    toolNames?: string[]
    onlyListed?: boolean
    blockedTools?: string[]
}

function trusted(s: Stats) {
    return (s.uid === process.getuid?.() || s.uid === 0) && !(s.mode & 0o022)
}

// Vendor CLIs (notably aliyun) can exceed 190 MiB. Hash in bounded chunks.
const maxProgramBytes = 256 * 1024 * 1024
function supported(stat: Stats) {
    return stat.isFile() && trusted(stat) && !!(stat.mode & 0o111) && stat.size <= maxProgramBytes
}

export async function hashFile(path: string) {
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(path)) {
        if ((bytes += chunk.length) > maxProgramBytes) throw Error('Plugin too large')
        hash.update(chunk)
    }
    return hash.digest('hex')
}

const suffix = '.shapi-plugin.json'
const pluginName = /^(?!skill-ref-[a-f0-9]{32}$)[a-z][a-z0-9-]{0,47}$/
const validName = (name: string) => !retiredBuiltinIds.has(name) && pluginName.test(name)

export function createDiscovery(privateDirectory: string) {
    // The default directory belongs to one pairing. Extra catalogs are opt-in
    // Runner settings, never derived from the agent's cwd, shell PATH or repo.
    const extra = (process.env.SHAPI_CLI_PLUGIN_DIRS ?? '').split(delimiter).filter(isAbsolute)
    const directories = new Set([privateDirectory, ...extra.slice(0, 15)])
    const bins = process.env.SHAPI_CLI_DISCOVERY_DIRS?.split(delimiter).filter(isAbsolute)
        ?? [join(homedir(), '.local/bin'), '/usr/local/bin', '/opt/homebrew/bin']
    const roots = new Set([...directories, ...bins.slice(0, 8)])
    const cache = new Map<string, { key: string; sha256: string }>()
    async function safe(dir: string) {
        if (await realpath(dir) !== dir || dir === '/' || dir === homedir() || dir === process.cwd()) return false
        const info = await lstat(dir)
        return info.isDirectory() && trusted(info) && !await lstat(join(dir, '.git')).catch(() => null)
    }
    const mcp = mcpSources(privateDirectory)
    async function inspect(pluginId: string, configPath?: string): Promise<Candidate> {
        const native = builtins.get(pluginId)
        if (native && !configPath) return { pluginId, manifest: native, contract: digest(JSON.stringify(native)) }
        if (!configPath || !validName(pluginId) || native) throw Error('Invalid source')
        if (mcp.isCatalog(configPath)) {
            const candidate = await mcp.resolve(pluginId)
            if (candidate.configPath !== configPath) throw Error('Catalog changed')
            return candidate
        }
        const root = dirname(configPath)
        if (!directories.has(root) || configPath !== join(root, pluginId + suffix) || !await safe(root)) throw Error('Invalid catalog')
        const info = await lstat(configPath)
        if (!info.isFile() || !trusted(info) || info.size > 16384) throw Error('Invalid config')
        const manifest = manifestSchema.parse(JSON.parse(await readFile(configPath, 'utf8')))
        if (manifest.mcp || manifest.skill || manifest.pluginId !== pluginId || manifest.actions.some(a => a.risk === 'owner-confirmation' || a.risk === 'write')) throw Error('Invalid actions')
        const path = manifest.executable ?? join(root, pluginId)
        if (dirname(path) !== root && !await safe(dirname(path))) throw Error('Invalid binary directory')
        const sha256 = await fingerprint(path)
        const contract = digest(JSON.stringify([manifest, configPath]))
        return { pluginId, path, configPath, manifest, contract, sha256 }
    }

    async function fingerprint(path: string) {
        const stat = await lstat(path)
        if (!supported(stat)) throw Error('Unsupported file')
        const key = [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':')
        const last = cache.get(path)
        const sha256 = last?.key === key ? last.sha256 : await hashFile(path)
        if (cache.size >= 256) cache.delete(cache.keys().next().value!)
        cache.set(path, { key, sha256 })
        return sha256
    }

    // An existing manifest may point at an old help-only adapter. Only the
    // owner can select a different executable, pinned by resolved path AND digest.
    // Never resolve from the session PATH, recurse, or choose between matches.
    async function commandSource(id: string, registered: string) {
        if (!validName(id) || builtins.has(id)) return
        // aliyun-cli is the plugin ID; the vendor binary is named aliyun.
        // Other products, especially the log tool, must match their own name.
        const name = id === 'aliyun-cli' ? 'aliyun' : id
        let found: string | undefined
        for (const dir of new Set(bins.slice(0, 8))) {
            const path = join(dir, name)
            if (path === registered) continue
            // An uninstalled package can leave a dangling link before a valid
            // installation. Ignore only missing targets, not errors or conflicts.
            let target: string
            try {
                target = await realpath(path)
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
                throw error
            }
            // Homebrew uses 0775 on bin. Only accept an indirect link into
            // its own Cellar/npm tree, never a file in the writable directory.
            const brew = dir === '/opt/homebrew/bin' || dir === '/usr/local/bin'
            const strict = await safe(dir)
            if (!strict) {
                if (!brew || await realpath(dir) !== dir || !(await lstat(path)).isSymbolicLink()) return
                const info = await lstat(dir)
                if (info.mode & 0o002 || info.uid !== 0 && info.uid !== process.getuid?.()) return
            }
            // Homebrew and Docker Desktop commonly expose a symlink. Only
            // show the canonical target for review; never execute the link.
            const prefix = dirname(dir)
            if (!strict && !target.startsWith(join(prefix, 'Cellar') + '/')
                && !target.startsWith(join(prefix, 'lib/node_modules') + '/')) return
            // These npm launchers resolve a sibling binary relative to __dirname.
            // Pin that binary, not a detached copy of the JS launcher.
            const pkg = id === 'lark-cli' ? '@larksuite/cli' : id === 'taptap-cli' ? '@taptap/cli' : undefined
            if (pkg && target.endsWith('/node_modules/' + pkg + '/scripts/run.js')) {
                const arch = process.arch === 'x64' ? 'amd64' : process.arch
                const file = id === 'lark-cli' ? id : id + '-' + process.platform + '-' + arch
                target = join(dirname(dirname(target)), 'bin', file)
                if (await realpath(target) !== target) return
            }
            if (target === registered || target === found) continue
            if (found || !await safe(dirname(target))) return
            found = target
        }
        if (!found) return
        const sha256 = await fingerprint(found)
        return { path: found, sha256, key: digest(JSON.stringify([found, sha256])) }
    }

    async function scan(removed?: ReadonlySet<string>) {
        const result = new Map<string, Candidate>()
        for (const id of builtins.keys()) result.set(id, await inspect(id))
        for (const dir of directories) {
            if (!await safe(dir).catch(() => false)) continue
            const entries = await opendir(dir).catch(() => null)
            if (!entries) continue
            let count = 0
            for await (const entry of entries) {
                if (++count > 256 || result.size >= 128 + builtins.size) break
                if (!entry.isFile() || !entry.name.endsWith(suffix)) continue
                const id = entry.name.slice(0, -suffix.length)
                if (builtins.has(id) || removed?.has(id) || !validName(id)) continue
                const configPath = join(dir, entry.name)
                const candidate = await inspect(id, configPath).catch(() => ({ pluginId: id, configPath }))
                result.set(id, result.has(id) ? { pluginId: id, conflict: true } : candidate)
            }
        }
        for (const [id, candidate] of await mcp.sources()) {
            if (result.size >= 128 + builtins.size) break
            if (removed?.has(id)) continue
            result.set(id, result.has(id) ? { pluginId: id, conflict: true } : candidate)
        }
        return result
    }
    // Explicit Agent discovery only. No hashing, opening executables or walking subdirectories.
    async function enumerate() {
        const names = new Set<string>()
        let remaining = 1024
        for (const dir of roots) {
            if (!remaining || !await safe(dir).catch(() => false)) continue
            const entries = await opendir(dir).catch(() => null)
            if (!entries) continue
            let count = 0
            for await (const entry of entries) {
                if (++count > 256 || !remaining) break
                remaining--
                if (!entry.isFile()) continue
                const config = directories.has(dir) && entry.name.endsWith(suffix)
                const id = config ? entry.name.slice(0, -suffix.length) : entry.name
                if (!validName(id) || builtins.has(id)) continue
                if (config || await lstat(join(dir, id)).then(supported, () => false)) names.add(id)
            }
        }
        for (const name of (await mcp.sources()).keys()) names.add(name)
        return [...names].sort()
    }
    let finding: Promise<string[]> | undefined
    let page: { names: string[]; expires: number } | undefined
    function discover(offset: number) {
        if (offset && page && page.expires > Date.now()) return Promise.resolve(page.names)
        return finding ??= enumerate().then(names => {
            page = { names, expires: Date.now() + 30_000 }
            return names
        }).finally(() => { finding = undefined })
    }

    // Resolve again by exact ID, independently of listing order and pagination.
    async function resolve(pluginId: string): Promise<Candidate> {
        if (builtins.has(pluginId) || !validName(pluginId)) throw Error('Invalid ID')
        const configs: string[] = []
        const files: string[] = []
        async function exists(path: string) {
            return lstat(path).then(() => true, e => {
                if (e.code === 'ENOENT') return false
                throw e
            })
        }
        for (const dir of roots) {
            if (!await safe(dir).catch(() => false)) continue
            const file = join(dir, pluginId)
            if (directories.has(dir) && await exists(file + suffix)) configs.push(file + suffix)
            if (await exists(file)) files.push(file)
        }
        if (pluginId.startsWith('mcp-')) {
            const source = (await mcp.sources()).get(pluginId)
            if (source) {
                if (configs.length || files.length) throw Error('Ambiguous')
                return source
            }
        }
        if (configs.length > 1 || files.length > 1) throw Error('Ambiguous')
        if (configs.length) {
            const candidate = await inspect(pluginId, configs[0])
            if (files.length && files[0] !== candidate.path) throw Error('Ambiguous')
            return candidate
        }
        if (!files.length) throw Error('Not found')
        return { pluginId, path: files[0], sha256: await fingerprint(files[0]) }
    }

    async function publish(manifest: Manifest) {
        await mkdir(privateDirectory, { recursive: true, mode: 0o700 })
        if (!await safe(privateDirectory)) throw Error('Unsafe directory')
        const path = join(privateDirectory, manifest.pluginId + suffix)
        const tmp = path + '.' + randomUUID()
        try {
            await writeFile(tmp, JSON.stringify(manifest), { mode: 0o600, flag: 'wx' })
            await link(tmp, path) // Never replace an owner-authored manifest.
        } finally { await unlink(tmp).catch(() => {}) }
        return path
    }
    return { mcpSources: mcp.sources, scan, inspect, discover, resolve, publish, commandSource }
}
