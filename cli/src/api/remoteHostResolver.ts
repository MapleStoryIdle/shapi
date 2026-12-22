import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { lookup } from 'node:dns/promises'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { RemoteHostSchema, RemoteHostsRequestSchema, type RemoteHostAddress } from '@hapi/protocol/schemas'

const configLimit = 256 * 1024

async function readConfig() {
    const file = await open(join(homedir(), '.ssh', 'config'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
        const stat = await file.stat()
        if (!stat.isFile() || stat.size > configLimit) return ''
        const buffer = Buffer.alloc(stat.size)
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        return buffer.toString('utf8', 0, bytesRead)
    } finally { await file.close() }
}

// Static Host/HostName only. Never run ssh -G, Match exec, ProxyCommand,
// Include, or open any paths supplied by a message or by IdentityFile.
function aliases(source: string) {
    const table = new Map<string, string>()
    let names: string[] = []
    for (const line of source.split(/\r?\n/)) {
        const match = line.split('#', 1)[0]?.trim().match(/^(HostName|Host|Match)(?:\s*=\s*|\s+)(.+)$/i)
        if (!match) continue
        const directive = match[1]!.toLowerCase()
        const value = match[2]!.trim().replace(/^"(.*)"$/, '$1')
        if (directive === 'match') names = []
        if (directive === 'host') {
            const patterns = new Set(value.toLowerCase().split(/\s+/))
            names = Array.from(patterns).filter(name => /^[a-z0-9_.-]{1,253}$/.test(name) && !patterns.has('!' + name))
        }
        if (directive !== 'hostname' || value.length > 253) continue
        for (const name of names) {
            if (table.has(name)) continue
            const address = value.replaceAll('%h', name)
            if (RemoteHostSchema.safeParse(address).success) table.set(name, address)
        }
        names = []
    }
    return table
}

export function createRemoteHostResolver(options: {
    read?: () => Promise<string>
    resolve?: (name: string) => Promise<string>
    now?: () => number
} = {}) {
    const now = options.now ?? Date.now
    const resolve = options.resolve ?? (async name => (await lookup(name)).address)
    let config: { until: number; data: Promise<Map<string, string>> } | undefined
    const cache = new Map<string, { until: number; ip: string | null }>()
    const pending = new Map<string, Promise<string | null>>()
    const queue: Array<() => void> = []
    let active = 0

    function address(name: string, deadline: number): Promise<string | null> {
        if (isIP(name)) return Promise.resolve(name)
        const key = name.toLowerCase()
        const cached = cache.get(key)
        if (cached && cached.until > now()) return Promise.resolve(cached.ip)
        const request = pending.get(key)
        if (request) return request
        if (pending.size >= 32) return Promise.resolve(null)

        const task = new Promise<string | null>(done => {
            const run = async () => {
                active++
                try {
                    if (now() >= deadline) return done(null)
                    const result = await resolve(key).catch(() => null)
                    const ip = result && isIP(result) ? result : null
                    if (cache.size >= 256) cache.delete(cache.keys().next().value!)
                    cache.set(key, { ip, until: now() + (ip ? 120_000 : 15_000) })
                    done(ip)
                } finally {
                    active--
                    queue.shift()?.()
                }
            }
            if (active < AGENT_REQUEST_LIMIT) void run()
            else queue.push(run)
        }).finally(() => pending.delete(key))
        pending.set(key, task)
        return task
    }

    return async (input: unknown): Promise<RemoteHostAddress[]> => {
        const hosts = [...new Set(RemoteHostsRequestSchema.parse(input).hosts)]
        const deadline = now() + 1800
        const results: RemoteHostAddress[] = []
        const work = async () => {
            const needConfig = hosts.some(host => !isIP(host))
            if (needConfig && (!config || config.until <= now())) {
                config = { until: now() + 60_000, data: (options.read ?? readConfig)().then(aliases).catch(() => new Map()) }
            }
            const entries = needConfig ? await config?.data : undefined
            await Promise.all(hosts.map(async host => {
                const ip = await address(isIP(host) ? host : entries?.get(host.toLowerCase()) ?? host, deadline)
                if (ip) results.push({ host, ip })
            }))
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
            await Promise.race([work(), new Promise<void>(done => { timer = setTimeout(done, 1800) })])
            return results.slice()
        } finally { clearTimeout(timer) }
    }
}
