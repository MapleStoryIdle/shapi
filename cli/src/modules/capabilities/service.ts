import { ToolLearningClient, learningClient, type SceneSearch } from './toolLearning'
import { memoryContext } from '../projectMemory/context'
import { inheritedApi, type InheritedClient } from './inheritedApi'
import type { HubAuth } from '@/authV2/runnerAuth'
import { isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { disabledMcpTools, toolPolicy } from './settings'
import { temporaryDatabases } from './temporaryDatabase'
import { databaseBinding, discoveryBinding, digest, managedMemory, projectDirectory, projectGrant, verifyGrant, type Grant } from './grants'
import { createPlugins } from '../cliPlugins'
import { createApiServices } from './apiServices'
import {
    AGENT_REQUEST_LIMIT, CapabilityRequestSchema, DatabaseCallSchema, DatabaseReplySchema,
    type ApiCliRequest, type DatabaseWriteDecision, type CapabilityReply, type DatabaseReply, type DatabaseRequest, type MemoryRequest, type CredentialAction
} from '@hapi/protocol/schemas'
import { createCredentialVault, CredentialError } from '../credentials'
import { createCliPluginAdapter, createMcpToolAdapter, createRunnerManifestDispatcher } from './manifestAdapters'
import { PlatformCapabilityManifests, type McpCapabilityInput } from '@hapi/protocol'
import type { CapabilityHit } from '@hapi/protocol/schemas'
import type { SearchCard } from '../cliPlugins/capabilityIndex'

// These wrappers already appear as individual CLI/MCP candidates. Index only
// the independent workspace services here; discovery never dispatches them.
const platformCards: SearchCard<CapabilityHit>[] = PlatformCapabilityManifests.flatMap(manifest => {
    if (manifest.id === 'cli.plugin' || manifest.id === 'mcp.tool') return []
    const key = 'platform:' + manifest.id
    return [{ kind: 'platform', key, group: manifest.id.split('.')[0], name: manifest.id,
        title: manifest.description, topics: [], actions: [],
        value: { kind: 'platform', capabilityId: manifest.id, version: manifest.version, summary: manifest.description,
            reference: { id: key, source: 'platform', scope: manifest.scopes[0], via: 'workspace-ui', state: 'owner-only' } }
    }]
})

export function createCapabilities(home: string, scope: string, connected: () => boolean, auth?: HubAuth, machineId?: string) {
    const vault = createCredentialVault(home, scope)
    let accepting = true
    const online = () => accepting && connected()
    const apis = createApiServices(home, digest(scope), vault, online)
    const learning = auth ? new ToolLearningClient(learningClient(auth), memoryContext) : undefined
    const temporary = temporaryDatabases(online)
    const plugins = createPlugins(home, digest(scope), vault, online, (cwd, input, signal) => database(cwd, input, 'mcp', signal), auth, machineId,
        async (text, forge, nativeCi, session) => {
            const result = await apis.catalog(text, session && inherited(session.sessionId), forge?.repository, nativeCi).catch(() => undefined)
            const apiCoverage = !result ? 'unavailable' : result.partial ? 'partial' : 'complete'
            return { apiCoverage, key: result?.key ?? '', items: [...platformCards, ...result?.items ?? []] }
        })
    type Session = { cwd: string; flavor?: string; alive: () => boolean; verifyIdentity?: () => boolean }
        & ({ handle: string } | { handleHash: string } | { discoveryOnly: true })
    let lookup: (id: string) => Session | undefined = () => undefined
    const activeCatalog = new Map<string, { session: Session; value: ReturnType<InheritedClient['list']> }>()
    function inherited(id: string): InheritedClient | undefined {
        const session = lookup(id)
        if (!auth || !session) return
        const alive = () => online() && session === lookup(id) && session.alive()
        const client = inheritedApi(auth, { sessionId: id, directory: session.cwd, alive })
        return {
            async list() {
                if (!alive()) return []
                const current = activeCatalog.get(id)
                if (current && current.session !== session) throw Error('Session changed')
                let pending = current?.value
                if (!pending) {
                    if (activeCatalog.size >= AGENT_REQUEST_LIMIT) throw Error('Catalog busy')
                    const task = client.list().finally(() => {
                        if (activeCatalog.get(id)?.value === task) activeCatalog.delete(id)
                    })
                    activeCatalog.set(id, { session, value: task })
                    pending = task
                }
                const rows = await pending
                const blocked = await plugins.blockedInheritance()
                return alive() ? rows.map(row => blocked.includes(row.name) ? { ...row, enabled: false as const } : row) : []
            },
            async request(input, signal) {
                const allowed = async () => !(await plugins.blockedInheritance()).some(name => name === input.service)
                if (!await allowed() || !alive()) return { ok: false, error: 'api_service_unavailable' }
                const result = await client.request(input, signal)
                if (!await allowed()) throw Error('Revoked')
                return result
            }
        }
    }
    async function withSession<T>(cwd: string, sessionId: string, handle: string | undefined,
        call: (root: string, alive: () => boolean, session: Session) => Promise<T>, discovery = false) {
        const session = lookup(sessionId)
        const denied = (message = 'No matching active Runner session. Use the original managed session.') =>
            ({ ok: false as const, code: 'NOT_AVAILABLE', ...(handle !== undefined && { message }) })
        if (!online()) return denied('Runner is offline. Check its Hub connection.')
        if (!session || !session.alive() || !isAbsolute(cwd)) return denied()
        // A terminal webhook never issues a CLI/API execution handle. Only the
        // session-bound MCP bridge can request the search/usage operation.
        if ('discoveryOnly' in session) {
            if (!discovery || handle !== undefined) return denied()
        } else if (handle !== undefined && ('handleHash' in session
            ? digest(handle) !== session.handleHash : handle !== session.handle)) return denied()
        // A re-adopted process has no ChildProcess exit event. Recheck its birth
        // identity once per invocation, not on each internal liveness callback.
        if (session.verifyIdentity && !session.verifyIdentity()) return denied()
        const alive = () => lookup(sessionId) === session && session.alive()
        try {
            const root = await projectDirectory(cwd)
            if (root !== await projectDirectory(session.cwd)) {
                if (handle === undefined) return denied()
                return { ...denied('No command ran. Use the original session project as workdir, not a subdirectory or a different checkout. Verify the intended target first.'),
                    reason: 'PROJECT_MISMATCH', executed: false }
            }
            const result = await call(root, alive, session)
            return alive() && online() ? result : denied('Session disconnected during the call. Check the outcome before retrying.')
        } catch { return denied('Runner could not resolve the project or complete the request. Do not retry writes.') }
    }
    const pending = new Set<Promise<unknown>>()
    // Owner-sealed requests only. No timers, disk queue or plaintext draft.
    type Envelope = Extract<CredentialAction, { action: 'save' }>
    const staged = new Map<string, { key: string; expires: number; envelope: Envelope }>()
    let capabilityService: Capabilities | undefined
    function track<T>(task: Promise<T>) {
        pending.add(task)
        return task.finally(() => pending.delete(task))
    }

    async function database(cwd: string, value: unknown, source: 'cli' | 'web' | 'mcp', signal?: AbortSignal): Promise<DatabaseReply> {
        if (!online()) return { ok: false, error: 'db_unavailable' }
        const parsed = DatabaseCallSchema.safeParse(value)
        if (!parsed.success || !isAbsolute(cwd)) return { ok: false, error: 'db_invalid_request' }
        const { selector, request } = parsed.data
        const definition = request.action === 'schema' && request.detail === 'ddl'
        // Web keeps its pinned action. Agent and local DDL never inherit the
        // general CLI's production access, even with both selectors supplied.
        const allowProduction = source !== 'mcp' && !definition
        if (definition && (source === 'web' || source === 'cli' && (await disabledMcpTools(home, digest(scope))).has('db_schema'))) {
            return { ok: false, error: 'credential_denied' }
        }
        if ((request.action === 'browse' || request.action === 'ddl')
            && (source !== 'web' || !parsed.data.entryId || !selector.alias || !selector.env)) {
            return { ok: false, error: 'db_invalid_request' }
        }
        try {
            if (request.action === 'list') {
                const allowed = await vault.list(cwd, source === 'mcp')
                const targets = allowed.filter(t => (allowProduction || !t.production) && (!selector.alias || t.alias === selector.alias)
                    && (!selector.env || t.env === selector.env))
                    .map(({ alias, env, isDefault, production, binding, root }) => ({
                        alias, env, isDefault, production, ...(source === 'web' && { binding }),
                        ...(source === 'mcp' && { connectionId: binding.id, currentProject: !!root })
                    }))
                return { ok: true, targets }
            }
            const { runDatabase, DatabaseError } = await import('../database')
            try {
                return await vault.useDatabase(cwd, { ...selector, allowProduction, entryId: parsed.data.entryId, mcp: source === 'mcp' }, async (connection, target) => {
                    if (!online()) throw new CredentialError('credential_denied')
                    const result = await runDatabase(connection, request, signal)
                    return DatabaseReplySchema.parse({ ok: true, target, result })
                })
            } catch (error) {
                if (error instanceof DatabaseError) return DatabaseReplySchema.parse({ ok: false, error: error.code })
                throw error
            }
        } catch (error) {
            return { ok: false, error: error instanceof CredentialError ? error.code : 'db_unavailable' }
        }
    }

    async function temporaryRead(grant: Grant, id: string, request: DatabaseRequest): Promise<DatabaseReply> {
        const denied = { ok: false, error: 'credential_denied' } as const
        const item = temporary.touch(grant, id)
        if (!item) return denied
        const { runDatabase, DatabaseError } = await import('../database')
        if (!temporary.lookup(grant, id)) return denied
        try {
            const result = await runDatabase(item.connection, request)
            if (!temporary.lookup(grant, id)) return denied
            return DatabaseReplySchema.parse({ ok: true, target: item.target, result })
        } catch (error) {
            return { ok: false, error: error instanceof DatabaseError ? error.code : 'db_unavailable' }
        }
    }

    const executePlugin = (cwd: string, sessionId: string, input: unknown, handle?: string,
        discoveryPolicy?: Awaited<ReturnType<typeof toolPolicy>>) =>
        track(withSession(cwd, sessionId, handle, (root, alive, session) => {
            // Metadata writes belong to the bound local CLI, not a manifest
            // invocation or a handle-less discovery request.
            if (!handle && input && typeof input === 'object' && 'op' in input
                && (input.op === 'review' || input.op === 'update' || input.op === 'routing')) {
                return Promise.resolve({ ok: false as const, code: 'NOT_AVAILABLE' })
            }
            const run = (scene?: SceneSearch) => plugins.invoke(root, input, alive, { sessionId, directory: session.cwd }, session.flavor, false,
                { binding: session, policy: discoveryPolicy, ...('discoveryOnly' in session ? { discoveryOnly: true as const } : { scene }) })
            return learning ? learning.invoke({ sessionId, path: session.cwd }, input, run, alive, session) : run()
        }, !!input && typeof input === 'object' && 'op' in input && input.op === 'search'))

    const manifestDispatcher = createRunnerManifestDispatcher([
        createCliPluginAdapter((input) => input.request.op === 'api'
            ? Promise.resolve({ ok: false, code: 'NOT_AVAILABLE' })
            : executePlugin(input.cwd, input.sessionId, input.request)),
        createMcpToolAdapter(async (input: McpCapabilityInput) => {
            if (!['shapi', 'hapi'].includes(input.server.toLowerCase())) return { isError: true }
            const root = await projectDirectory(input.cwd).catch(() => null)
            if (!root) return { isError: true }
            const { callProjectTool, usesDatabaseChannel, usesDiscoveryChannel } = await import('./tools')
            let grant: Grant | null = null
            if (usesDiscoveryChannel(input.tool, input.arguments) && input.sessionId) {
                const binding = await discoveryBinding(home, root, digest(scope), input.sessionId).catch(() => null)
                grant = binding ? await verifyGrant(home, digest(scope), 'Bearer ' + binding.token) : null
            } else if (usesDatabaseChannel(input.tool) && input.sessionId) {
                const binding = await databaseBinding(home, root, digest(scope), input.sessionId).catch(() => null)
                grant = binding ? await verifyGrant(home, digest(scope), 'Bearer ' + binding.token) : null
            } else if (input.sessionId) {
                const binding = await managedMemory(home, root, digest(scope), input.sessionId).catch(() => null)
                const token = binding ? await binding().then(value => value.token).catch(() => null) : null
                grant = token ? await verifyGrant(home, digest(scope), 'Bearer ' + token) : null
            } else if (!input.sessionId) {
                grant = (await projectGrant(home, root).catch(() => null))?.grant ?? null
            }
            if (!grant || grant.cwd !== root || grant.local || !capabilityService) return { isError: true }
            return callProjectTool(capabilityService, grant, input.tool, input.arguments)
        })
    ])

    async function rpc(input: unknown): Promise<CapabilityReply> {
        const decoded = CapabilityRequestSchema.safeParse(input)
        if (!decoded.success || !online()) return { ok: false, error: 'credential_denied' }
        const request = decoded.data
        if (request.kind === 'credentials') {
            const result = await vault.manage(request.action)
            if (result.ok && ['save', 'revoke'].includes(request.action.action)) {
                plugins.invalidate(true)
                apis.invalidate()
            }
            return result
        }
        if (request.kind === 'manifest') return manifestDispatcher.dispatch(request.invocation)
        return database(request.cwd, request.call, 'web')
    }
    const capabilities = {
        bindPluginSessions(resolve: typeof lookup) { lookup = resolve },
        manageMail: (request: Parameters<typeof plugins.manageMail>[0]) => track(plugins.manageMail(request)),
        manageApi: (request: Parameters<typeof apis.manage>[0]) => track((async () => {
            const blockedInheritance = await plugins.blockedInheritance()
            return { ...await apis.manage(request), blockedInheritance }
        })()),
        async discoverCapability(cwd: string, sessionId: string, input: { op: 'search'; [field: string]: unknown }) {
            const policy = await toolPolicy(home, digest(scope))
            if (policy.blocked.has('memory_search')) {
                return { ok: false as const, code: 'NOT_AVAILABLE' }
            }
            return executePlugin(cwd, sessionId, input, undefined, policy)
        },
        api: (cwd: string, sessionId: string, request: ApiCliRequest, handle: string) =>
            track(withSession(cwd, sessionId, handle, async (root, alive, session) => {
                const policy = handle && await toolPolicy(home, digest(scope))
                if (!policy || !policy.enabled) {
                    return { ok: false, code: 'NOT_AVAILABLE' }
                }
                const run = () => apis.invoke(request, root, sessionId, alive, inherited(sessionId),
                    policy.blocked.has('memory_search') ? 'off' : 'auto')
                return learning && request.action === 'request'
                    ? learning.api({ sessionId, path: session.cwd }, request.args, run, alive, session) : run()
            })),
        decideWrite: (request: DatabaseWriteDecision) => track(plugins.decideWrite(request)),
        managePlugins: (input: unknown) => track(plugins.manage(input)),
        githubActions: (input: unknown) => track(plugins.githubActions(input)),
        plugin: executePlugin,
        executeManifest: (input: unknown) => track(manifestDispatcher.dispatch(input)),
        invalidatePlugins() { plugins.invalidate(); apis.invalidate() },
        resetSkillIndex: plugins.resetSkills,
        prepareTemporaryDatabase: (key: string) => track(temporary.prepare(key)),
        stageTemporaryDatabase: temporary.stage,
        clearTemporaryDatabases: temporary.clear,
        connectTemporary: (grant: Grant, ticket: string) => track(temporary.connect(grant, ticket)),
        disconnectTemporary: temporary.disconnect,
        readTemporary: (grant: Grant, id: string, request: DatabaseRequest) => track(temporaryRead(grant, id, request)),
        stageDatabase(key: string, envelope: Envelope) {
            const now = Date.now()
            for (const [id, item] of staged) if (item.expires <= now) staged.delete(id)
            if (!online() || staged.size >= 32) return
            const ticket = randomUUID()
            staged.set(ticket, { key, expires: now + 600_000, envelope })
            return ticket
        },
        async addDatabase(grant: Grant, ticket: string) {
            const item = staged.get(ticket)
            if (!online() || !item || item.key !== grant.key || item.expires <= Date.now()
                || grant.local || !grant.database || grant.production) return { error: 'db_request_unavailable' }
            staged.delete(ticket)
            const result = await track(vault.manage(item.envelope, grant.cwd))
            if (!result.ok) return { error: result.error }
            const entry = result.entries.at(-1)
            if (entry?.kind !== 'database') return { error: 'db_request_unavailable' }
            return { saved: true, alias: entry.alias, env: entry.env }
        },
        database: (cwd: string, value: unknown, allowProduction = true) =>
            track(database(cwd, value, allowProduction ? 'cli' : 'mcp')),
        rpc: (input: unknown) => track(rpc(input)),
        async embed(input: unknown) {
            if (!online()) return null
            const { embedMemory } = await import('../projectMemory/embed')
            return online() ? track(embedMemory(input, vault)) : null
        },
        online,
        async memory(input: MemoryRequest) {
            if (!online() || !auth) return { error: 'memory_pairing_required' }
            const { projectMemory } = await import('../projectMemory')
            return projectMemory(input, auth)
        },
        invalidateLearning() { learning?.invalidate() },
        async pause() {
            accepting = false
            learning?.invalidate()
            apis.invalidate()
            plugins.stop()
            staged.clear()
            temporary.clear()
            await Promise.allSettled([...pending])
            if (process.env.SHAPI_MEMORY_LOCAL_GGUF) {
                const { closeLocalEmbedding } = await import('../projectMemory/localEmbedding')
                closeLocalEmbedding()
            }
        },
        resume() { accepting = true; plugins.resume() }
    }
    capabilityService = capabilities
    return capabilities
}

export type Capabilities = ReturnType<typeof createCapabilities>
