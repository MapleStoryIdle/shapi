import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { SystemVpnRequestSchema, SystemVpnResultSchema, type SystemVpnResult } from '@hapi/protocol/schemas'

// Only inspect SystemUIServer's VPN menu. A write takes an exact, previously
// observed action title as argv, never script source or a menu position.
const script = `
on run argv
    set targetTitle to item 1 of argv
    tell application "System Events" to tell process "SystemUIServer"
        set vpnItem to first menu bar item of menu bar 1 whose description is "VPN"
        if exists menu 1 of vpnItem then
            if (item 1 of (get size of menu 1 of vpnItem)) > 0 then return "busy"
        end if
        click vpnItem
        try
            delay 0.2
            set vpnMenu to menu 1 of vpnItem
            if (item 1 of (get size of vpnMenu)) = 0 then error "VPN menu unavailable"
            set labels to name of menu items of vpnMenu
            set flags to enabled of menu items of vpnMenu
            set output to ""
            set matched to 0
            repeat with i from 1 to count of labels
                set labelText to item i of labels
                if labelText is not missing value and labelText does not contain "tailscale" then
                    if labelText does not contain linefeed and labelText does not contain return and labelText does not contain tab then
                        set output to output & (item i of flags as text) & tab & labelText & linefeed
                        considering case and diacriticals
                            if targetTitle is not "" and labelText is targetTitle and item i of flags then
                                if matched is not 0 then error "Ambiguous VPN"
                                set matched to i
                            end if
                        end considering
                    end if
                end if
            end repeat
            if matched is not 0 then
                set btn to menu item matched of vpnMenu
                considering case and diacriticals
                    if name of btn is not targetTitle or not enabled of btn then error "VPN menu changed"
                end considering
                perform action "AXPress" of btn
                return "pressed"
            end if
            perform action "AXCancel" of vpnMenu
            return output
        on error
            try
                perform action "AXCancel" of menu 1 of vpnItem
            end try
            error "VPN menu unavailable"
        end try
    end tell
end run`

const run = promisify(execFile)
async function vpnMenu(title: string): Promise<string> {
    const { stdout } = await run('/usr/bin/osascript', ['-e', script, title], { timeout: 3_500, maxBuffer: 64 * 1024 })
    return stdout.trimEnd()
}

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
