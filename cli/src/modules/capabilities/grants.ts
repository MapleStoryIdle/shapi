import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { z } from 'zod'
import { memoryContext } from '../projectMemory/context'

const hex = z.string().regex(/^[0-9a-f]{64}$/)
const endpoint = z.strictObject({ pid: z.number().int().positive(), scope: hex, port: z.number().int().min(1).max(65535) })
const publishedEndpoint = endpoint.extend({ probeKey: hex })
const deadline = z.number().int().positive()
const grantSchema = z.strictObject({
    sessionId: z.string().min(1).max(512).optional(),
    cwd: z.string().min(1), memoryBinding: hex.optional(), key: hex,
    expires: deadline.nullable(), memoryExpires: deadline.optional(),
    database: z.boolean(), memory: z.boolean(), production: z.boolean(), local: z.boolean()
}).refine(g => g.expires !== null || (
    g.database && !g.local && !g.production && (!g.memory || g.memoryExpires !== undefined)
))
export type Grant = z.infer<typeof grantSchema> & { discovery?: true }
export type Endpoint = z.infer<typeof endpoint>
export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const random = () => randomBytes(32).toString('hex')
const file = (home: string) => join(home, 'project-mcp')
const group = (home: string, scope: string) => join(file(home), scope)

export async function writePrivate(path: string, data: string) {
    const tmp = path + '.' + random()
    try {
        await writeFile(tmp, data, { mode: 0o600, flag: 'wx' })
        await rename(tmp, path)
    } finally {
        await unlink(tmp).catch(() => {})
    }
}

export async function publishEndpoint(home: string, current: Endpoint, probeKey = random()) {
    const dir = group(home, current.scope)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // A new Runner invalidates all previous managed database bridge tokens.
    await writePrivate(join(dir, 'database.key'), random())
    await writePrivate(join(dir, 'memory.key'), random())
    await writePrivate(join(dir, 'discovery.key'), random())
    await writePrivate(join(dir, 'port'), String(current.port))
    await writePrivate(join(file(home), 'runner.json'), JSON.stringify({ ...current, probeKey }))
}

export async function unpublishEndpoint(home: string, scope: string) {
    const current = await loadEndpoint(home).catch(() => undefined)
    if (current?.pid === process.pid && current.scope === scope) {
        await unlink(join(file(home), 'runner.json')).catch(() => {})
    }
}

export async function previousPort(home: string, scope: string) {
    const saved = await readFile(join(group(home, scope), 'port'), 'utf8').catch(() => '')
    return endpoint.shape.port.safeParse(Number(saved)).data ?? 0
}

export function runnerProof(key: string, nonce: string) {
    return createHmac('sha256', key).update(nonce).digest('hex')
}

export async function loadEndpoint(home: string): Promise<Endpoint> {
    const { probeKey, ...current } = publishedEndpoint.parse(JSON.parse(await readFile(join(file(home), 'runner.json'), 'utf8')))
    try {
        process.kill(current.pid, 0)
    } catch (error) {
        // macOS Seatbelt can deny even signal 0. Verify this Runner before
        // sending any session handle or project data to a possibly stale port.
        if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error
        const nonce = random()
        const reply = await fetch('http://127.0.0.1:' + current.port + '/probe', {
            method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(1000),
            headers: { 'X-SHAPI-Nonce': nonce }
        }).catch(() => null)
        const proof = hex.safeParse(reply?.headers.get('X-SHAPI-Proof'))
        if (!reply?.ok || !proof.success || !timingSafeEqual(Buffer.from(proof.data), Buffer.from(runnerProof(probeKey, nonce)))) {
            throw new RunnerProbeError()
        }
    }
    return current
}

export class RunnerProbeError extends Error {}

export async function projectDirectory(cwd: string) {
    const root = await realpath(cwd)
    if (parse(root).root === root || !(await stat(root)).isDirectory()) throw Error('Invalid project')
    return root
}

// Only paired SHAPI bridges use these. Never create or overwrite a project's
// memory grant. The directory selects defaults and binds connection imports.
async function databaseToken(home: string, scope: string, encoded: string) {
    const key = hex.parse(await readFile(join(group(home, hex.parse(scope)), 'database.key'), 'utf8'))
    const mac = createHmac('sha256', key).update(encoded).digest('hex')
    return 'db.' + encoded + '.' + mac
}

const databaseIdentity = z.strictObject({ cwd: z.string().min(1), sessionId: grantSchema.shape.sessionId })

export async function databaseBinding(home: string, cwd: string, scope: string, sessionId?: string) {
    const current = await loadEndpoint(home)
    if (current.scope !== scope) return null
    const root = await projectDirectory(cwd)
    const identity = databaseIdentity.parse({ cwd: root, sessionId })
    return { current, token: await databaseToken(home, scope, Buffer.from(JSON.stringify(identity)).toString('base64url')) }
}

// The filesystem owner is the local administrator. HTTP clients cannot issue
// grants or choose their own path. Each persistent grant covers ONE real cwd.
export async function issueGrant(home: string, current: Endpoint, cwd: string,
    flags: Pick<Grant, 'memory' | 'database' | 'production'>, local = false) {
    const root = await projectDirectory(cwd)
    const id = local ? random() : digest(root)
    const token = id + '.' + random()
    const path = join(group(home, current.scope), id)
    // A combined token may outlive memory access, never the other way around.
    const memoryExpires = flags.memory ? Date.now() + 30 * 86400_000 : undefined
    const expires = local ? Date.now() + 30_000 : flags.database ? null : memoryExpires
    const memoryBinding = flags.memory ? digest(JSON.stringify(await memoryContext(root))) : undefined
    const grant = grantSchema.parse({ ...flags, local, cwd: root, key: digest(token), expires, memoryBinding, memoryExpires })
    await writePrivate(path + '.json', JSON.stringify(grant))
    if (!local) await writePrivate(path + '.token', token)
    return { token, expires: grant.expires, memoryExpires, tokenFile: path + '.token', remove: () => unlink(path + '.json').catch(() => {}) }
}

export async function revokeGrant(home: string, current: Endpoint, cwd: string) {
    const path = join(group(home, current.scope), digest(await projectDirectory(cwd)))
    await unlink(path + '.json')
    await unlink(path + '.token').catch(() => {})
}

const sessionBinding = grantSchema.shape.sessionId.unwrap()
const managedSchema = z.strictObject({
    cwd: z.string().min(1).max(4096), sessionId: sessionBinding, memoryBinding: hex, expires: deadline
})
const discoveryIdentity = z.strictObject({
    cwd: z.string().min(1).max(4096), sessionId: sessionBinding, expires: deadline
})

async function discoveryToken(home: string, scope: string, encoded: string) {
    const key = hex.parse(await readFile(join(group(home, hex.parse(scope)), 'discovery.key'), 'utf8'))
    return 'discovery.' + encoded + '.' + createHmac('sha256', key).update(encoded).digest('hex')
}

export async function discoveryBinding(home: string, cwd: string, scope: string, sessionId: string) {
    const current = await loadEndpoint(home)
    if (current.scope !== scope) return null
    const identity = discoveryIdentity.parse({ cwd: await projectDirectory(cwd), sessionId, expires: Date.now() + 30_000 })
    const token = await discoveryToken(home, scope, Buffer.from(JSON.stringify(identity)).toString('base64url'))
    return { current, token }
}

async function signMemory(home: string, scope: string, encoded: string) {
    const key = hex.parse(await readFile(join(group(home, hex.parse(scope)), 'memory.key'), 'utf8'))
    return 'mem.' + encoded + '.' + createHmac('sha256', key).update(encoded).digest('hex')
}

// Distinct from database bindings and directory grants. Never persist the bearer.
export async function managedMemory(home: string, cwd: string, scope: string, sessionId: string) {
    const root = await projectDirectory(cwd)
    const context = await memoryContext(root)
    if (context.uncertain) throw Error('Unknown project')
    const memoryBinding = digest(JSON.stringify(context))
    return async () => {
        const current = await loadEndpoint(home)
        if (current.scope !== scope) throw Error('Runner changed')
        const input = managedSchema.parse({ cwd: root, sessionId, memoryBinding, expires: Date.now() + 30_000 })
        const token = await signMemory(home, scope, Buffer.from(JSON.stringify(input)).toString('base64url'))
        return { current, token }
    }
}

export async function verifyGrant(home: string, scope: string, value: string | null): Promise<Grant | null> {
    const discovery = /^Bearer (discovery\.([a-zA-Z0-9_-]{1,8192})\.[a-f0-9]{64})$/.exec(value ?? '')
    if (discovery) {
        try {
            const token = await discoveryToken(home, scope, discovery[2])
            if (!timingSafeEqual(Buffer.from(token), Buffer.from(discovery[1]))) return null
            const grant = discoveryIdentity.parse(JSON.parse(Buffer.from(discovery[2], 'base64url').toString()))
            if (grant.expires <= Date.now() || await projectDirectory(grant.cwd) !== grant.cwd) return null
            return { ...grant, key: digest(token), discovery: true, database: false, memory: false, local: false, production: false }
        } catch { return null }
    }
    const session = /^Bearer (mem\.([a-zA-Z0-9_-]{1,12288})\.[a-f0-9]{64})$/.exec(value ?? '')
    if (session) {
        try {
            const token = await signMemory(home, scope, session[2])
            if (!timingSafeEqual(Buffer.from(token), Buffer.from(session[1]))) return null
            const grant = managedSchema.parse(JSON.parse(Buffer.from(session[2], 'base64url').toString()))
            if (grant.expires <= Date.now() || await projectDirectory(grant.cwd) !== grant.cwd) return null
            return { ...grant, key: digest(token), database: false, memory: true, local: false, production: false }
        } catch { return null }
    }
    const db = /^Bearer (db\.([a-zA-Z0-9_-]{1,8192})\.[a-f0-9]{64})$/.exec(value ?? '')
    if (db) {
        try {
            const token = await databaseToken(home, scope, db[2])
            if (!timingSafeEqual(Buffer.from(token), Buffer.from(db[1]))) return null
            const { cwd, sessionId } = databaseIdentity.parse(JSON.parse(Buffer.from(db[2], 'base64url').toString()))
            if (await projectDirectory(cwd) !== cwd) return null
            return { cwd, sessionId, key: digest(token), database: true, production: false, memory: false, local: false, expires: null }
        } catch {
            return null
        }
    }
    const match = /^Bearer (([a-f0-9]{64})\.[a-f0-9]{64})$/.exec(value ?? '')
    if (!match) return null
    try {
        const raw = await readFile(join(group(home, scope), match[2] + '.json'), 'utf8')
        const grant = grantSchema.parse(JSON.parse(raw))
        if (!timingSafeEqual(Buffer.from(digest(match[1])), Buffer.from(grant.key))) return null
        const now = Date.now()
        if (grant.expires !== null && grant.expires <= now) return null
        if (grant.memory && grant.memoryExpires !== undefined && grant.memoryExpires <= now) {
            if (!grant.database) return null
            grant.memory = false
            delete grant.memoryBinding
        }
        if (await projectDirectory(grant.cwd) !== grant.cwd) return null
        return grant
    } catch {
        return null
    }
}

export async function verifiedMemoryContext(grant: Grant) {
    if (!grant.memory || !grant.memoryBinding) return
    const context = await memoryContext(grant.cwd)
    return grant.memoryBinding === digest(JSON.stringify(context)) ? context : undefined
}

export async function projectGrant(home: string, cwd: string) {
    const current = await loadEndpoint(home)
    const root = await projectDirectory(cwd)
    const token = await readFile(join(group(home, current.scope), digest(root) + '.token'), 'utf8')
    const grant = await verifyGrant(home, current.scope, 'Bearer ' + token)
    if (!grant || grant.local || grant.cwd !== root) return null
    return { grant, current, token }
}
