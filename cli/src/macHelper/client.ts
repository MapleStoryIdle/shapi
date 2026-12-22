import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { z } from 'zod'
import { configuration } from '@/configuration'
import type { SessionFileBrowserRequest } from '@hapi/protocol/apiTypes'

export const run = promisify(execFile)
export const helperPaths = (home: string) => {
    // Never move a previously authorized bundle, even when a new install
    // would use a more discoverable location. HOME can vary across launchers.
    const local = join(resolve(home), 'macos-helper')
    const dir = basename(resolve(home)) === '.hapi' && !existsSync(join(local, 'SHAPI Helper.app'))
        ? join(dirname(resolve(home)), 'Applications', 'SHAPI') : local
    return { dir, app: join(dir, 'SHAPI Helper.app'), ipc: join(dir, 'ipc') }
}
const folders = ['Desktop', 'Documents', 'Downloads'] as const
export function protectedLocation(path: string, home = homedir()) {
    const [first, ...rest] = relative(resolve(home), resolve(path)).split(sep)
    const folder = folders.find(name => name.toLowerCase() === first.toLowerCase())
    return folder ? { folder, path: rest.join('/') } : undefined
}
export const protectedPath = (path: string) => process.platform === 'darwin' ? protectedLocation(path) : undefined
type Location = NonNullable<ReturnType<typeof protectedLocation>>
type Search = Extract<SessionFileBrowserRequest, { action: 'search' }>
type Request = { op: 'status' | 'stop' } | { op: 'vpn'; title: string }
    | Location & Omit<Search, 'action'> & { op: 'search' }
    | Location & ({ op: 'list' | 'read' | 'mkdir' | 'stat' | 'probe' } | { op: 'write'; content: string; expectedHash?: string })
const info = z.object({ type: z.enum(['file', 'directory', 'other']), size: z.number(), modified: z.number() })
const entries = z.array(info.extend({ name: z.string().min(1).regex(/^[^/\0]+$/).refine(n => n !== '.' && n !== '..'),
    isGitRepo: z.boolean().optional() })).max(2000)
const status = z.object({ protocol: z.literal(1), pid: z.number().int().positive(), accessibility: z.boolean() })
const maxFrame = 3 * 1024 * 1024

// Only connection failures *before* sending may start the app. Never replay
// a write, click or ambiguous request after a disconnect.
function exchange(ipc: string, body: Buffer): Promise<unknown> {
    return new Promise((accept, reject) => {
        const socket = createConnection(ipc)
        let sent = false
        const chunks: Buffer[] = []
        let size = 0
        const timeout = setTimeout(() => socket.destroy(Error('Helper timeout')), 45_000)
        socket.once('connect', () => {
            sent = true
            const header = Buffer.alloc(4)
            header.writeUInt32BE(body.length)
            socket.write(Buffer.concat([header, body]))
        })
        socket.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > maxFrame + 4) socket.destroy(Error('Helper result too large'))
            else chunks.push(chunk)
        })
        socket.once('error', (err: NodeJS.ErrnoException) => {
            if (!sent && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) reject(new Offline())
            else reject(err)
        })
        socket.once('close', () => {
            clearTimeout(timeout)
            try {
                const data = Buffer.concat(chunks)
                if (size < 4 || data.readUInt32BE(0) !== size - 4) throw Error('Invalid Helper response')
                const value: unknown = JSON.parse(data.toString('utf8', 4))
                const failure = z.object({ error: z.string().max(160) }).safeParse(value)
                if (failure.success) throw Error(failure.data.error)
                accept(value)
            } catch (e) { reject(e) }
        })
    })
}
class Offline extends Error {}
let starting: Promise<unknown> | undefined
let active = 0
async function request(q: Request, launch = true, home = configuration.happyHomeDir) {
    if (process.platform !== 'darwin' || active >= 8) throw Error('Helper unavailable or busy')
    active++
    try {
        const { ipc, app, dir } = helperPaths(home)
        const meta = await lstat(dir)
        if (!meta.isDirectory() || meta.uid !== process.getuid?.() || (meta.mode & 0o077)) throw Error('Unsafe Helper directory')
        const frame = Buffer.from(JSON.stringify(q))
        if (frame.length > maxFrame) throw Error('Helper request too large')
        try { return await exchange(ipc, frame) } catch (err) {
            if (!launch || !(err instanceof Offline)) throw err
        }
        starting ??= run('/usr/bin/open', ['-gjn', app], { timeout: 5000 }).then(async () => {
            for (let n = 0; n < 40; n++) {
                await wait(100)
                if (await lstat(ipc).then(s => s.isSocket(), () => false)) break
            }
        }).finally(() => { starting = undefined })
        await starting
        for (let n = 0; n < 5; n++) {
            if (n > 0) await wait(100)
            try { return await exchange(ipc, frame) } catch (err) { if (!(err instanceof Offline)) throw err }
        }
        throw Error('SHAPI Helper did not start')
    } finally { active-- }
}
export async function stopHelper(home: string) {
    try { status.parse(await request({ op: 'stop' }, false, home)) } catch (err) {
        if (err instanceof Offline) return
        throw err
    }
    for (let n = 0; n < 40; n++) {
        try { await lstat(helperPaths(home).ipc) } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
            throw err
        }
        await wait(50)
    }
    throw Error('Helper did not stop')
}
export const helperStatus = async () => status.parse(await request({ op: 'status' }))
export async function probeDesktop() {
    await request({ op: 'probe', folder: 'Desktop', path: '' })
}
export async function vpnMenu(title: string) {
    return z.object({ menu: z.string() }).parse(await request({ op: 'vpn', title })).menu.trimEnd()
}
export const listProtected = async (p: Location) => z.object({ entries }).parse(await request({ op: 'list', ...p })).entries
export async function searchProtected(p: Location, { mode, query, word, matchCase }: Search) {
    return z.object({
        hits: z.array(z.object({ path: z.string(), line: z.number().optional(), text: z.string().optional() })).max(100),
        truncated: z.boolean()
    }).parse(await request({ op: 'search', ...p, mode, query, word, matchCase }))
}
export const statProtected = async (p: Location) => z.object({ info }).parse(await request({ op: 'stat', ...p })).info
export const mkdirProtected = async (p: Location) => { await request({ op: 'mkdir', ...p }) }
export async function readProtected(p: Location) {
    const row = z.object({ content: z.string(), info }).parse(await request({ op: 'read', ...p }))
    return { bytes: Buffer.from(row.content, 'base64'), size: row.info.size, mtimeMs: row.info.modified }
}
export async function writeProtected(p: Location, content: string, expectedHash?: string | null) {
    return z.object({ hash: z.string().length(64) }).parse(await request({ op: 'write', ...p, content, expectedHash: expectedHash ?? undefined })).hash
}
