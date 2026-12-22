import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path'
import {
    CredentialActionSchema, isProductionCredential, registrationContext, type ApiRegistration, mailContext, type MailRegistration,
    type DatabaseProject, type CredentialAction, type CredentialEntry, type CredentialErrorCode, type CredentialInput, type CredentialResponse
} from '@hapi/protocol/schemas'
import { credentialStorage, type VaultState } from './storage'

// Bind the IMAP endpoint to encrypted vault metadata too. A registry edit
// must never redirect a valid password to a different TLS server.
export function mailCredentialEnv(a: MailRegistration) {
    return 'imap-' + createHash('sha256').update(mailContext(a, 0)).digest('hex')
}

type Selector = { machine?: boolean; alias?: string; env?: string; allowProduction?: boolean; entryId?: string; mcp?: boolean; linkedOnly?: boolean }
type Target = { alias: string; env: string }
type Connection = Pick<Extract<CredentialInput, { kind: 'database' }>,
    'driver' | 'host' | 'port' | 'database' | 'username' | 'password' | 'tls'> & { mysqlPin?: string }
type OtherCredential = { kind: 'token'; token: string } | { kind: 'login'; username: string; password: string }

export class CredentialError extends Error {
    constructor(readonly code: CredentialErrorCode) {
        super(code)
    }
}

function safe(error: unknown) {
    return error instanceof CredentialError ? error : new CredentialError('credential_unavailable')
}

async function directory(path: string) {
    if (isAbsolute(path)) {
        const value = await realpath(path).catch(() => null)
        if (value && value !== parse(value).root && (await stat(value)).isDirectory()) return value
    }
    throw new CredentialError('credential_invalid')
}

type DatabaseEntry = Extract<CredentialEntry, { kind: 'database' }>
type Binding = DatabaseProject & Pick<CredentialEntry, 'id' | 'env' | 'plugin' | 'production'>

function links(entry: CredentialEntry): Binding[] {
    if (entry.kind !== 'database') return entry.scope === 'machine' ? [] : [entry]
    const { id, env, plugin, production } = entry
    return entry.projects.map(project => ({ id, env, plugin, production, ...project }))
}

function fence(state: VaultState, { root, plugin }: Binding) {
    if (!state.fences.some(e => e.plugin === plugin && e.root === root)) state.fences.push({ root, plugin })
}

async function validateLinks(state: VaultState, entry: CredentialEntry, old?: DatabaseEntry, mcpRoot?: string) {
    if (entry.kind !== 'database' && entry.scope === 'machine') {
        if (entry.production || mcpRoot !== undefined) throw new CredentialError('credential_denied')
        if (expired(entry)) throw new CredentialError('credential_expired')
        if (state.view.entries.some(e => e.kind !== 'database' && e.scope === 'machine' && e.plugin === entry.plugin
            && e.env === entry.env && e.alias === entry.alias)) throw new CredentialError('credential_conflict')
        return
    }
    const others = state.view.entries.filter(e => e.plugin === entry.plugin && e.id !== entry.id).flatMap(links)
    const roots = new Set<string>()
    const defaults = new Set<string>()
    const next = links(entry)
    if (others.length + next.length > 400) throw new CredentialError('credential_conflict')
    for (const link of next) {
        const previous = old?.projects.find(p => p.root === link.root)
        // Unlink remains possible even when another folder was deleted or expired.
        const unchanged = previous && link.alias === previous.alias && link.isDefault === previous.isDefault
            && link.expiresAt === previous.expiresAt
        if (!unchanged) {
            if (link.expiresAt !== null && link.expiresAt <= Date.now()) throw new CredentialError('credential_expired')
            const canonical = await directory(link.root)
            if (mcpRoot !== undefined && canonical !== mcpRoot) throw new CredentialError('credential_denied')
            if (previous && canonical !== previous.root) throw new CredentialError('credential_invalid')
            link.root = canonical
        }
        if ((entry.production && link.isDefault) || (!entry.production && isProductionCredential(entry.env, link.alias))) {
            throw new CredentialError('credential_production')
        }
        const group = others.filter(e => e.root === link.root)
        if (roots.has(link.root) || group.some(e => (e.env === entry.env && e.alias === link.alias)
            || (link.isDefault && e.isDefault))) throw new CredentialError('credential_conflict')
        roots.add(link.root)
        if (link.isDefault || (!previous && !group.length)) defaults.add(link.root)
    }
    if (entry.kind === 'database') {
        entry.projects = next.map(({ root, alias, isDefault, expiresAt }) => ({ root, alias, isDefault, expiresAt }))
    }
    if (old) {
        for (const prior of links(old)) {
            if (!roots.has(prior.root) || (prior.isDefault && !defaults.has(prior.root))) fence(state, prior)
        }
    }
    state.fences = state.fences.filter(e => e.plugin !== entry.plugin || !defaults.has(e.root))
}

async function project(state: VaultState, cwd: string, plugin: string) {
    // Find the boundary BEFORE filtering aliases, expiry or env: a revoked or
    // empty nested project must never fall back to a parent project.
    let root = ''
    const bindings = state.view.entries.filter(e => e.plugin === plugin).flatMap(links)
    for (const item of [...bindings, ...state.fences]) {
        if (item.plugin !== plugin || item.root.length <= root.length) continue
        const part = relative(item.root, cwd)
        if (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)) root = item.root
    }
    // A separate repository or worktree under an authorized directory is
    // not the same project. Both .git directories and .git files are boundaries.
    if (root) {
        for (let dir = cwd; relative(root, dir) !== ''; dir = dirname(dir)) {
            try {
                await lstat(join(dir, '.git'))
                root = ''
                break
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CredentialError('credential_denied')
            }
        }
    }
    return {
        entries: bindings.filter(e => e.root === root),
        fenced: state.fences.some(e => e.plugin === plugin && e.root === root)
    }
}

function expired(entry: Binding) {
    return entry.expiresAt !== null && entry.expiresAt <= Date.now()
}

// One row per connection, never one per project. A local alias/default wins
// for display; other connections require explicit selection, never fallback.
function mcpConnections(state: VaultState, group: Awaited<ReturnType<typeof project>>) {
    const local = new Map(group.entries.map(item => [item.id, item]))
    const entries: Binding[] = []
    const now = Date.now()
    for (const entry of state.view.entries) {
        if (entry.kind !== 'database' || entry.production) continue
        const linked = local.get(entry.id)
        if (linked) {
            entries.push(linked)
            continue
        }
        if (entry.projects.length && entry.projects.every(p => p.expiresAt !== null && p.expiresAt <= now)) continue
        entries.push({ id: entry.id, plugin: entry.plugin, alias: entry.alias, env: entry.env,
            root: '', isDefault: false, expiresAt: null, production: false })
    }
    return entries
}

function select(group: Awaited<ReturnType<typeof project>>, selector: Selector) {
    const candidates = group.entries.filter(item =>
        (selector.env === undefined || item.env === selector.env) &&
        (selector.alias === undefined || item.alias === selector.alias))
    const implicit = selector.env === undefined && selector.alias === undefined
    if (!candidates.length) throw new CredentialError('credential_denied')
    const exact = !!selector.env && !!selector.alias
    const safeTargets = exact ? candidates : candidates.filter(e => !e.production)
    if (!safeTargets.length) throw new CredentialError('credential_production')
    // Never discard expired entries before choosing: a revoked or expired
    // default must not silently redirect an otherwise ambiguous request.
    const preferred = implicit ? safeTargets.find(e => e.isDefault) : undefined
    if (!preferred && (safeTargets.length !== 1 || (group.fenced && !exact))) {
        throw new CredentialError('credential_ambiguous')
    }
    const chosen = preferred ?? safeTargets[0]
    if (selector.entryId !== undefined && selector.entryId !== chosen.id) throw new CredentialError('credential_denied')
    if (expired(chosen)) throw new CredentialError('credential_expired')
    if (chosen.production && selector.allowProduction === false) throw new CredentialError('credential_production')
    return chosen
}

export function createCredentialVault(home: string, scope: string) {
    const storage = credentialStorage(home, scope)

    async function manage(request: CredentialAction, mcpRoot?: string, registration?: ApiRegistration | MailRegistration): Promise<CredentialResponse> {
        const parsed = CredentialActionSchema.safeParse(request)
        if (!parsed.success) return { ok: false, error: 'credential_invalid' }
        const action = parsed.data
        if ((mcpRoot !== undefined || registration) && action.action !== 'save') return { ok: false, error: 'credential_denied' }
        try {
            return await storage.serialized(async () => {
                const vault = await storage.load(action.action === 'status' || action.action === 'list')
                if (!vault) throw new CredentialError('credential_denied')
                const { state } = vault
                const { view } = state
                if (action.action !== 'save' && action.action !== 'revoke') return view
                let ref: string | undefined
                let event: 'save' | 'projects' | 'rotate' | 'revoke' = action.action
                try {
                    if (view.revision !== action.revision) throw new CredentialError('credential_conflict')
                    if (action.action === 'revoke') {
                        const entry = view.entries.find(e => e.id === action.id)
                        if (!entry) throw new CredentialError('credential_denied')
                        ref = entry.id
                        view.entries = view.entries.filter(e => e.id !== ref)
                        delete state.secrets[ref]
                        for (const binding of links(entry)) fence(state, binding)
                    } else {
                        let input: CredentialInput
                        try {
                            input = vault.open(action, registration && ('provider' in registration
                                ? mailContext(registration, action.revision) : registrationContext(registration, action.revision)))
                        } catch {
                            throw new CredentialError('credential_invalid')
                        }
                        if (registration && 'provider' in registration) {
                            if (input.kind !== 'login' || input.scope !== 'machine' || input.plugin !== 'mail' || input.env !== 'imap'
                                || input.username !== registration.address || input.alias !== registration.alias || input.expiresAt !== null) {
                                throw new CredentialError('credential_denied')
                            }
                            input.env = mailCredentialEnv(registration)
                        } else if (registration && (input.kind !== 'token' || input.scope !== 'machine'
                            || input.plugin !== 'api' || input.env !== 'api' || !/^[!-~]+$/.test(input.token)
                            || [input.alias, ...Object.values(registration)].some(v => v?.includes(input.token)))) {
                            throw new CredentialError('credential_denied')
                        }
                        if (mcpRoot !== undefined) {
                            if (input.kind !== 'database' || input.projects.length !== 1 || input.projects[0]?.isDefault
                                || input.alias !== input.projects[0]?.alias) throw new CredentialError('credential_denied')
                            if (input.production || isProductionCredential(input.env, input.alias)
                                || isProductionCredential(input.host, input.database)) throw new CredentialError('credential_production')
                        }
                        if (input.kind === 'rotate') {
                            event = 'rotate'
                            const entry = view.entries.find(e => e.id === input.id)
                            if (!entry) throw new CredentialError('credential_denied')
                            ref = entry.id
                            const old = vault.reveal(entry)
                            vault.store(entry, old.kind === 'token' ? { ...old, token: input.secret } : { ...old, password: input.secret })
                        } else if (input.kind === 'projects') {
                            event = 'projects'
                            const entry = view.entries.find(e => e.id === input.id)
                            if (entry?.kind !== 'database') throw new CredentialError('credential_denied')
                            ref = entry.id
                            const next = { ...entry, projects: input.projects }
                            await validateLinks(state, next, entry)
                            entry.projects = next.projects
                        } else {
                            if (view.entries.length >= 100) throw new CredentialError('credential_conflict')
                            const { plugin, alias, env, kind } = input
                            const production = input.production || isProductionCredential(env, alias)
                                || (kind === 'database' && isProductionCredential(input.host, input.database))
                            if (production && kind === 'database' && !input.tls) throw new CredentialError('credential_production')
                            ref = randomUUID()
                            const base = { id: ref, alias, env, production }
                            const entry: CredentialEntry = kind === 'database'
                                ? { ...base, plugin: 'database', kind, driver: input.driver, projects: input.projects }
                                : { ...base, kind, plugin, scope: input.scope, root: input.root, expiresAt: input.expiresAt, isDefault: input.isDefault }
                            await validateLinks(state, entry, undefined, mcpRoot)
                            vault.store(entry, kind === 'database' ? { ...input, production, projects: [] } : { ...input, production })
                            view.entries.push(entry)
                        }
                    }
                } catch (error) {
                    await vault.audit(event, false, ref)
                    throw error
                }
                view.revision++
                await vault.audit(event, true, ref)
                return view
            })
        } catch (error) {
            return { ok: false, error: safe(error).code }
        }
    }

    async function list(cwd: string, mcp = false) {
        try {
            return await storage.serialized(async () => {
                const vault = await storage.load(false)
                if (!vault) return []
                const group = await project(vault.state, await directory(cwd), 'database')
                // Resolve before hiding expired entries. A revoked/expired default
                // must not turn the last remaining connection into a new default.
                let preferred: string | undefined
                try {
                    preferred = select(group, { allowProduction: false }).id
                } catch (error) {
                    if (!(error instanceof CredentialError)) throw error
                }
                const allowed = (mcp ? mcpConnections(vault.state, group) : group.entries).filter(e => !expired(e))
                await vault.audit('list', allowed.length > 0)
                return allowed.map(({ alias, env, isDefault, production, root, id, expiresAt }) => ({
                    alias, env, isDefault, production, root, binding: { id, expiresAt, preferred: id === preferred }
                }))
            })
        } catch (error) {
            throw safe(error)
        }
    }

    async function authorize(cwd: string, plugin: string, selector: Selector) {
        try {
            return await storage.serialized(async () => {
                const vault = await storage.load(false)
                if (!vault) throw new CredentialError('credential_denied')
                try {
                    if (selector.machine) {
                        const entry = vault.state.view.entries.find(e => e.id === selector.entryId)
                        if (!entry || entry.kind === 'database' || entry.scope !== 'machine' || entry.production
                            || entry.plugin !== plugin || entry.alias !== selector.alias || entry.env !== selector.env
                            || expired(entry)) throw new CredentialError('credential_denied')
                        return { entry, grant: vault.reveal(entry) }
                    }
                    const group = await project(vault.state, await directory(cwd), plugin)
                    if (plugin === 'database' && selector.linkedOnly && selector.entryId) {
                        group.entries = group.entries.filter(e => e.id === selector.entryId)
                    }
                    const explicit = plugin === 'database' && selector.mcp && (selector.alias || selector.entryId)
                    const entry = explicit ? select({
                        entries: mcpConnections(vault.state, group).filter(e => !selector.entryId || e.id === selector.entryId),
                        fenced: false
                    }, selector) : select(group, selector)
                    return { entry, grant: vault.reveal(entry) }
                } catch (error) {
                    await vault.audit('use', false)
                    throw error
                }
            })
        } catch (error) {
            throw safe(error)
        }
    }

    async function use<T>(cwd: string, plugin: string, selector: Selector,
        run: (grant: Awaited<ReturnType<typeof authorize>>['grant'], target: Target, ref: string, expires: number | null) => Promise<T>) {
        const { entry, grant } = await authorize(cwd, plugin, selector)
        let ok = false
        try {
            const result = await run(grant, { alias: entry.alias, env: entry.env }, entry.id, entry.expiresAt)
            ok = true
            return result
        } finally {
            // Re-read so a concurrent revocation is never undone by a slow request.
            await storage.serialized(async () => {
                const vault = await storage.load(false)
                if (!vault) throw new CredentialError('credential_unavailable')
                await vault.audit('use', ok, entry.id)
            }).catch(() => { throw new CredentialError('credential_unavailable') })
        }
    }

    // Runner-local owner API. The caller receives only the public entry; the
    // token is encrypted by the same vault as browser-sealed credentials and
    // is never returned or written to an audit record.
    async function saveToken(input: { scope?: 'project' | 'machine'; root: string; plugin: string; alias: string; env: string; token: string }) {
        if (input.plugin !== 'logs' || isProductionCredential(input.env, input.alias)) throw new CredentialError('credential_production')
        const scope = input.scope ?? 'project'
        if (scope === 'machine' && input.root !== '') throw new CredentialError('credential_invalid')
        const root = scope === 'machine' ? '' : await directory(input.root)
        return storage.serialized(async () => {
            const vault = await storage.load(true)
            if (!vault) throw new CredentialError('credential_unavailable')
            const duplicate = vault.state.view.entries.some(entry => entry.kind !== 'database'
                && entry.plugin === input.plugin && entry.scope === scope && entry.root === root
                && entry.alias === input.alias && entry.env === input.env)
            if (duplicate || vault.state.view.entries.length >= 100) throw new CredentialError('credential_conflict')
            const entry: CredentialEntry = {
                id: randomUUID(), kind: 'token', plugin: 'logs', scope, root,
                alias: input.alias, env: input.env, isDefault: false, production: false, expiresAt: null
            }
            await validateLinks(vault.state, entry)
            vault.store(entry, { kind: 'token', plugin: input.plugin, scope, root,
                alias: input.alias, env: input.env, isDefault: false, production: false, expiresAt: null, token: input.token })
            vault.state.view.entries.push(entry)
            vault.state.view.revision++
            await vault.audit('save', true, entry.id)
            return entry
        })
    }

    return {
        list, manage, saveToken,
        inventory: () => storage.serialized(async () => (await storage.load(false))?.state.view.entries ?? []),
        databaseHealth: (cwd: string) => storage.serialized(async () => {
            const vault = await storage.load(false)
            if (!vault) return 'BINDING_REQUIRED'
            const group = await project(vault.state, await directory(cwd), 'database')
            if (!group.entries.length) return 'BINDING_REQUIRED'
            try { select(group, { allowProduction: false }); return 'READY' }
            catch (error) { return safe(error).code.toUpperCase() }
        }),
        useDatabase<T>(cwd: string, selector: Selector, run: (connection: Connection, target: Target, id: string, expires: number | null) => Promise<T>) {
            return use(cwd, 'database', selector, async (grant, target, ref, expires) => {
                if (grant.kind !== 'database') throw new CredentialError('credential_denied')
                const { driver, host, port, database, username, password, tls } = grant
                const mysqlPin = driver === 'mysql' && tls ? await storage.mysqlPin(ref, grant.production) : undefined
                return run({ driver, host, port, database, username, password, tls, ...(mysqlPin && { mysqlPin }) }, target, ref, expires)
            })
        },
        useCredential<T>(cwd: string, plugin: string, selector: Selector, run: (credential: OtherCredential, target: Target) => Promise<T>) {
            return use(cwd, plugin, selector, (grant, target) => {
                if (grant.kind === 'database') throw new CredentialError('credential_denied')
                return run(grant.kind === 'token' ? { kind: 'token', token: grant.token }
                    : { kind: 'login', username: grant.username, password: grant.password }, target)
            })
        }
    }
}
