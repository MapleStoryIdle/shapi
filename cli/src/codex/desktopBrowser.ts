import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'

// Local only. Never put an endpoint, executor id or proof of identity on the
// Hub, and never discover an endpoint by enumerating processes or /tmp.
const RouteSchema = z.object({
    machineId: z.string().min(1),
    socket: z.string(),
    inode: z.number().int(),
    created: z.number().finite(),
    request: z.string().uuid()
}).strict()
export type DesktopBrowserRoute = z.infer<typeof RouteSchema>
type Scope = { home: string; machineId: string }
const routeFile = (scope: Scope) => join(scope.home, 'desktop-browser.json')

function knownAddress(path: string, uid: number, legacy: boolean): boolean {
    const directory = dirname(path)
    if (directory !== '/tmp/codex-app-tools-' + uid && !(legacy && directory === '/tmp/codex-app-tools')) return false
    return path === join(directory, basename(path)) && path.endsWith('.sock')
        && z.string().uuid().safeParse(basename(path, '.sock')).success
}

function inheritedSocket(): string | null {
    if (process.platform !== 'darwin' || !process.getuid) return null
    const env = process.env
    // A delegated-token launch has an isolated home, not a local desktop grant.
    if (env.CODEX_HOME && basename(env.CODEX_HOME).startsWith('hapi-codex-')) return null
    const path = env.BROWSER_USE_ACCESS_PIPE_PATH
    if (!path || !env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY || !env.BROWSER_USE_ACCESS_EXECUTOR_ID
        || env.CODEX_APP_TOOLS_PIPE_PATH !== path || !knownAddress(path, process.getuid(), true)) return null
    return path
}

function privateSocket(path: string) {
    const uid = process.getuid?.()
    if (uid === undefined || !knownAddress(path, uid, false)) return null
    try {
        const dir = lstatSync(dirname(path))
        if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077) !== 0) return null
        const stat = lstatSync(path)
        if (!stat.isSocket() || stat.uid !== uid || (stat.mode & 0o077) !== 0) return null
        return { inode: stat.ino, created: stat.birthtimeMs }
    } catch {
        return null
    }
}

function missing(path: string): boolean {
    try {
        lstatSync(path)
        return false
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
}

// Run explicitly in a working ChatGPT desktop terminal. No argv-supplied
// paths, no forwarding the desktop session's credentials to another session.
export function registerDesktopBrowser(scope: Scope): boolean {
    const socket = inheritedSocket()
    const stat = socket && privateSocket(socket)
    if (!socket || !stat) return false
    const route = RouteSchema.parse({ machineId: scope.machineId, socket, ...stat, request: randomUUID() })
    const file = routeFile(scope)
    const temp = file + '.' + route.request
    try {
        writeFileSync(temp, JSON.stringify(route), { mode: 0o600, flag: 'wx' })
        renameSync(temp, file)
    } finally {
        rmSync(temp, { force: true })
    }
    return true
}

export function hasDesktopBrowserSocket(): boolean {
    const socket = inheritedSocket()
    return !!socket && !!privateSocket(socket)
}

export function validBrowserRoute(route: DesktopBrowserRoute): boolean {
    const stat = privateSocket(route.socket)
    return stat !== null && stat.inode === route.inode && stat.created === route.created
}

export function replacementBrowserRoute(scope: Scope, current?: DesktopBrowserRoute): DesktopBrowserRoute | undefined {
    const inherited = inheritedSocket()
    if (!inherited || !missing(inherited) || (current && !missing(current.socket))) return
    try {
        const file = routeFile(scope)
        const stat = lstatSync(file)
        if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > 4096) return
        const route = RouteSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
        if (route.machineId === scope.machineId && validBrowserRoute(route)) return route
    } catch {
        // A missing/invalid local registration must not interrupt ordinary chat.
    }
    return undefined
}
