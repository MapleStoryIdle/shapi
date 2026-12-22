import { request, type IncomingMessage, type RequestOptions } from 'node:http'
import { z } from 'zod'
import type { MihomoSelection, MihomoStatus, MihomoTraffic } from '@hapi/protocol/schemas'

const POLL_INTERVAL_MS = 1_000
const SAMPLE_TTL_MS = 3_500
const TRAFFIC_MAX_LINE_LENGTH = 4_096
const trafficFrameSchema = z.object({ up: z.number().int().nonnegative(), down: z.number().int().nonnegative() })
export const MAX_DELAY_AGE_MS = 10 * 60_000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const PRIMARY_GROUP_NAMES = new Set(['proxy', '代理', '代理选择', '节点选择', 'selectproxy', 'proxyselect'])
export const unsupportedProxy = /^(direct|reject|reject-?drop|pass|compatible)$/i

const modeSchema = z.object({ mode: z.enum(['rule', 'global', 'direct']) })
const groupsSchema = z.object({
    proxies: z.array(z.object({
        name: z.string().min(1).max(200),
        type: z.string(),
        now: z.string().max(200).nullish(),
        hidden: z.boolean().optional()
    }))
})
const proxySchema = z.object({
    type: z.string(),
    alive: z.boolean().optional(),
    history: z.array(z.object({
        time: z.string(),
        delay: z.number().int().min(0).max(65_535)
    }))
})

export function getMihomoGroup(config: unknown, available: z.infer<typeof groupsSchema>['proxies'], preferredGroup?: string): string | null {
    const mode = modeSchema.safeParse(config).data?.mode
    if (!mode || mode === 'direct') return null
    let current = available.find(group => group.name === (preferredGroup || 'GLOBAL'))
    if (!preferredGroup && mode === 'rule') {
        const selectors = available.filter(group => group.name !== 'GLOBAL' && group.type === 'Selector' && !group.hidden)
        const primary = selectors.filter(group => PRIMARY_GROUP_NAMES.has(group.name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')))
        current = (primary.length === 1 ? primary[0] : selectors.length === 1 ? selectors[0] : undefined)
    }
    return current?.name ?? null
}

export function getMihomoSelectedNode(config: unknown, groups: unknown, preferredGroup?: string): string | null {
    const available = groupsSchema.safeParse(groups).data?.proxies
    if (!available) return null
    const name = getMihomoGroup(config, available, preferredGroup)
    if (!name) return null
    const byName = new Map(available.map(group => [group.name, group]))
    let current = byName.get(name)
    const visited = new Set<string>()
    while (current && !visited.has(current.name)) {
        visited.add(current.name)
        const selected = current.now
        if (!selected || unsupportedProxy.test(selected)) return null
        current = byName.get(selected)
        if (!current) return selected
    }
    return null
}

export function getRecentMihomoDelay(response: unknown, now = Date.now()): number | undefined {
    const parsed = proxySchema.safeParse(response)
    if (!parsed.success || parsed.data.alive === false || unsupportedProxy.test(parsed.data.type)) return
    const latest = parsed.data.history.at(-1)
    if (!latest || latest.delay < 1) return
    const age = now - Date.parse(latest.time)
    return age >= 0 && age <= MAX_DELAY_AGE_MS ? latest.delay : undefined
}

function controllerOptions(raw: string): RequestOptions | undefined {
    if (raw.startsWith('/')) return { socketPath: raw }
    try {
        const url = new URL(raw)
        if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/'
            || url.search || url.hash || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) return
        return { hostname: url.hostname === '[::1]' ? '::1' : '127.0.0.1', port: url.port || 80 }
    } catch {
        return undefined
    }
}

function requestController(options: RequestOptions, path: string, secret: string | undefined, timeout = 1_200, selection?: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const req = request({
            ...options, path, agent: false, signal: AbortSignal.timeout(timeout),
            method: selection ? 'PUT' : 'GET',
            headers: {
                ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
                ...(selection ? { 'Content-Type': 'application/json' } : {})
            }
        }, (response) => {
            if (selection) {
                response.destroy()
                resolve(response.statusCode === 204 || response.statusCode === 200)
                return
            }
            if (response.statusCode !== 200) {
                response.destroy()
                resolve(undefined)
                return
            }
            const chunks: Buffer[] = []
            let size = 0
            response.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > MAX_RESPONSE_BYTES) {
                    response.destroy()
                    resolve(undefined)
                } else {
                    chunks.push(chunk)
                }
            })
            response.on('end', () => {
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
                } catch {
                    resolve(undefined)
                }
            })
            response.on('error', reject)
            response.on('close', () => resolve(undefined))
        })
        req.on('error', reject)
        req.end(selection ? JSON.stringify({ name: selection }) : undefined)
    })
}

function watchControllerTraffic(options: RequestOptions, receive: (traffic: MihomoTraffic) => void): () => void {
    let stopped = false
    let disconnect: (() => void) | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    const connect = () => {
        if (stopped) return
        const abort = new AbortController()
        let stream: IncomingMessage | undefined
        const close = () => {
            if (disconnect !== close) return
            disconnect = undefined
            // Bun does not always cancel a streaming HTTP response through
            // ClientRequest.destroy() alone after response headers arrive.
            abort.abort()
            stream?.destroy()
            req.destroy()
            if (stopped) return
            retry = setTimeout(connect, POLL_INTERVAL_MS)
            retry.unref?.()
        }
        const req = request({ ...options, path: '/traffic', agent: false, signal: abort.signal }, (response) => {
            stream = response
            response.on('error', close)
            response.once('end', close)
            response.once('close', close)
            if (response.statusCode !== 200) {
                close()
                return
            }
            let pending = ''
            response.setEncoding('utf8')
            response.on('data', (chunk: string) => {
                if (stopped) return
                pending += chunk
                let newline = pending.indexOf('\n')
                while (newline !== -1) {
                    if (newline > TRAFFIC_MAX_LINE_LENGTH) { close(); return }
                    try {
                        const frame = trafficFrameSchema.safeParse(JSON.parse(pending.slice(0, newline)))
                        if (frame.success) receive({ uploadBps: frame.data.up, downloadBps: frame.data.down })
                    } catch {
                        // Ignore malformed frames rather than showing fabricated rates.
                    }
                    pending = pending.slice(newline + 1)
                    newline = pending.indexOf('\n')
                }
                if (pending.length > TRAFFIC_MAX_LINE_LENGTH) close()
            })
        })
        disconnect = close
        req.setTimeout(SAMPLE_TTL_MS, close)
        req.on('error', close)
        req.once('close', close)
        req.end()
    }
    connect()
    return () => {
        stopped = true
        clearTimeout(retry)
        disconnect?.()
    }
}

type MihomoSource = {
    readSelection: () => Promise<MihomoSelection | null>
    watchTraffic: (receive: (traffic: MihomoTraffic) => void) => () => void
}

/** Read-only local controller: never switch a group or trigger a speed test. */
function configuredController() {
    return controllerOptions(process.env.SHAPI_MIHOMO_CONTROLLER?.trim() ?? '')
}

export function hasMihomoController(): boolean {
    return !!configuredController()
}

export function createMihomoController() {
    const options = configuredController()
    if (!options) return
    const secret = process.env.SHAPI_MIHOMO_SECRET
    return {
        options, secret, preferredGroup: process.env.SHAPI_MIHOMO_GROUP?.trim(),
        read: (path: string, timeout?: number) => requestController(options, path, secret, timeout),
        select: (group: string, name: string) => requestController(options, '/proxies/' + encodeURIComponent(group), secret, 1_500, name)
    }
}

export function createMihomoStatusSource(): MihomoSource | undefined {
    const controller = createMihomoController()
    if (!controller) return
    const { options, secret, preferredGroup, read } = controller
    return {
        readSelection: async () => {
            const [config, groups] = await Promise.all([read('/configs'), read('/group')])
            const node = getMihomoSelectedNode(config, groups, preferredGroup)
            if (!node) return null
            const delayMs = getRecentMihomoDelay(await read(`/proxies/${encodeURIComponent(node)}`).catch(() => undefined))
            return { node, delayMs }
        },
        watchTraffic: (receive) => watchControllerTraffic({
            ...options,
            headers: secret ? { Authorization: `Bearer ${secret}` } : undefined
        }, receive)
    }
}

export function watchMihomoStatus(
    source: MihomoSource,
    publish: (status: MihomoStatus | null) => void
): () => void {
    let stopped = false
    let inFlight = false
    let hadStatus = false
    let selection: { value: MihomoSelection; at: number } | undefined
    let traffic: { value: MihomoTraffic; at: number } | undefined
    const emit = () => {
        if (stopped) return
        const now = Date.now()
        const currentSelection = selection && now - selection.at <= SAMPLE_TTL_MS ? selection.value : undefined
        const currentTraffic = traffic && now - traffic.at <= SAMPLE_TTL_MS ? traffic.value : undefined
        const status = currentSelection || currentTraffic ? { selection: currentSelection, traffic: currentTraffic } : null
        if (status || hadStatus) publish(status)
        hadStatus = status !== null
    }
    const tick = async () => {
        if (stopped || inFlight) return
        inFlight = true
        try {
            const next = await source.readSelection()
            selection = next ? { value: next, at: Date.now() } : undefined
        } catch {
            // Expire the selection independently of valid traffic frames.
        } finally {
            inFlight = false
            emit()
        }
    }
    const stopTraffic = source.watchTraffic((sample) => {
        traffic = { value: sample, at: Date.now() }
        emit()
    })
    const timer = setInterval(() => void tick(), POLL_INTERVAL_MS)
    timer.unref?.()
    void tick()
    return () => {
        stopped = true
        clearInterval(timer)
        stopTraffic()
    }
}
