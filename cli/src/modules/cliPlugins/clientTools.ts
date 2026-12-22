import { z } from 'zod'
import { publicName } from './observed'

type Report = { name: string; tools: string[] }
const startup = z.object({ threadId: z.string().min(1).max(256), name: z.string().max(44), status: z.string() })
const status = z.object({ data: z.array(z.object({
    name: z.string(), tools: z.record(z.string(), z.unknown()), toolsError: z.string().nullish()
})).max(1) })
const external = (name: string) => /^[a-z0-9][a-z0-9_.-]{0,43}$/i.test(name) && !/^(?:hapi|shapi)$/i.test(name)

async function publish(servers: Report[]) {
    if (!process.env.HAPI_CLI_PLUGIN_HANDLE || !process.env.HAPI_SESSION_ID || !servers.length) return
    const { callManaged } = await import('../../commands/plugin')
    await callManaged({ op: 'mcpIndex', servers })
}

export function claudeInventory(tools: string[]) {
    const groups = new Map<string, string[]>()
    for (const tool of tools.slice(0, 1024)) {
        if (typeof tool !== 'string' || tool.length > 128) continue
        const match = /^mcp__(.+?)__(.+)$/.exec(tool)
        if (!match || !external(match[1]) || !publicName(match[2])) continue
        const group = groups.get(match[1]) ?? []
        if (group.length < 96 && (groups.has(match[1]) || groups.size < 24)) {
            group.push(match[2])
            groups.set(match[1], group)
        }
    }
    return [...groups].map(([name, tools]) => ({ name, tools }))
}

export function reportClaudeInventory(tools: string[]) {
    if (process.env.HAPI_CLI_PLUGIN_HANDLE) void publish(claudeInventory(tools)).catch(() => {})
}

// Query only named servers reported ready by this thread. No global list,
// new MCP connections, polling, resource reads or tool invocations.
export function connectedInventory(read: (thread: string, name: string) => Promise<unknown>, send = publish) {
    const pending = new Map<string, string>()
    const latest = new Map<string, { names: string; refreshAt: number }>()
    const due = new Map<string, number>()
    let running = false
    let current = ''
    async function drain() {
        if (running) return
        running = true
        try {
            while (pending.size) {
                const [name, thread] = pending.entries().next().value!
                pending.delete(name)
                due.set(name, Date.now() + 15 * 60_000)
                try {
                    const parsed = status.safeParse(await read(thread, name))
                    if (thread !== current || !due.has(name) || pending.has(name)) continue
                    const row = parsed.data?.data[0]
                    if (!row || row.name !== name || row.toolsError) continue
                    const tools = Object.keys(row.tools).map(n => n.replace(/^mcp__[^ ]+?__/, '')).filter(publicName).slice(0, 96).sort()
                    const last = latest.get(name)
                    if (last?.names === tools.join() && last.refreshAt > Date.now()) continue
                    await send([{ name, tools }])
                    if (current === thread) latest.set(name, { names: tools.join(), refreshAt: Date.now() + 10 * 60_000 })
                } catch { /* Old clients may not support scoped inventory. Never fall back to an unscoped request. */ }
            }
        } finally { running = false }
    }
    return (value: unknown, onTurn = false) => {
        if (onTurn) {
            // One already-connected, stale server at most per active turn.
            if (running || value !== current) return
            for (const [name, time] of due) {
                if (time > Date.now()) continue
                pending.set(name, current)
                return drain()
            }
            return
        }
        const event = startup.safeParse(value).data
        if (!event || !external(event.name)) return
        if (event.status !== 'ready') {
            if (event.threadId === current && due.delete(event.name)) {
                pending.delete(event.name)
                latest.delete(event.name)
                return send([{ name: event.name, tools: [] }]).catch(() => {})
            }
            return
        }
        if (current !== event.threadId) {
            pending.clear()
            latest.clear()
            due.clear()
            current = event.threadId
        }
        if (!due.has(event.name) && due.size >= 24) return
        due.set(event.name, Infinity)
        pending.set(event.name, event.threadId)
        return drain()
    }
}
