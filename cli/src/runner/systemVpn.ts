import { vpnMenu } from '../macHelper/client'
import { setTimeout as wait } from 'node:timers/promises'
import { SystemVpnRequestSchema, SystemVpnResultSchema, type SystemVpnResult } from '@hapi/protocol/schemas'

// macOS repeats each profile name as a disabled heading below the actions.
// Match the pair so settings like “连接时显示状态” can never become commands.
export function parseVpnMenu(output: string) {
    const labels = new Set<string>()
    const commands = new Set<string>()
    for (const line of output.split('\n')) {
        const [enabled, name] = line.split('\t')
        if (!name || /tailscale/i.test(name)) continue
        if (enabled === 'false') labels.add(name)
        if (enabled === 'true') commands.add(name)
    }
    const profiles = []
    for (const name of labels) {
        const on = [`断开与${name}的连接`, `断开与 ${name} 的连接`, `断开${name}`, `Disconnect ${name}`, `Disconnect from ${name}`]
        const off = [`连接${name}`, `连接 ${name}`, `Connect ${name}`]
        const matches = [...on, ...off].filter(title => commands.has(title))
        if (matches.length === 1) profiles.push({ name, connected: on.includes(matches[0]), title: matches[0] })
    }
    return profiles
}

export function createSystemVpn(menu = vpnMenu, delay = async (ms: number) => { await wait(ms) }) {
    let busy = false
    return async (input: unknown): Promise<SystemVpnResult> => {
        const request = SystemVpnRequestSchema.parse(input)
        if (busy) return { error: 'busy' }
        busy = true
        try {
            const snapshot = await menu('')
            if (snapshot === 'busy') return { error: 'busy' }
            let profiles = parseVpnMenu(snapshot)
            if (request.action !== 'status') {
                const target = profiles.find(p => p.name === request.name)
                if (!target) return { error: 'unconfirmed' }
                const desired = request.action === 'connect'
                if (target.connected !== desired) {
                    const result = await menu(target.title)
                    if (result === 'busy') return { error: 'busy' }
                    // Never repeat a click. Re-read even if the menu changed before pressing.
                    for (const ms of [900, 1500, 2500]) {
                        await delay(ms)
                        profiles = parseVpnMenu(await menu(''))
                        if (profiles.some(p => p.name === request.name && p.connected === desired)) break
                    }
                    if (!profiles.some(p => p.name === request.name && p.connected === desired)) return { error: 'unconfirmed' }
                }
            }
            return SystemVpnResultSchema.parse({ profiles })
        } catch {
            return { error: 'unavailable' }
        } finally {
            busy = false
        }
    }
}

export const systemVpn = createSystemVpn()
