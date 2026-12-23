import { AGENT_REQUEST_LIMIT, DiscoveryHintsSchema, type CapabilityHit } from '@hapi/protocol/schemas'
import { keywords, type SearchCard } from '../cliPlugins/capabilityIndex'
import { integrationSkill } from '@hapi/protocol'
import { nameChanges, observation, publicName, indexStatus, tryIndex, type Observation } from '../cliPlugins/observed'
import type { InheritedClient } from './inheritedApi'
import { apiGuide, apiIntent, sessionCi } from './apiGuides'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    apiProvider, cnbPreset, shadowsApi, ApiRegistrySchema, ApiServiceSchema, type ApiCliRequest, type ApiAdmin, type ApiPanel, type ApiRequest, type ApiService
} from '@hapi/protocol/schemas'
import { redactCliData } from '@hapi/protocol/cliRedaction'
import type { createCredentialVault } from '../credentials'
import { digest, writePrivate } from './grants'
import { describeApi, sendApi, serviceUrl } from './apiHttp'

type Pending = ApiPanel['pending'][number] & { hash: string; approved: boolean; alive: () => boolean }
type Vault = ReturnType<typeof createCredentialVault>
type Result = { ok: boolean; error?: string; [key: string]: unknown }
const deny = (error: string) => ({ ok: false, error })

export function createApiServices(home: string, scope: string, vault: Vault, online: () => boolean) {
    const dir = join(home, 'project-mcp', scope)
    const file = join(dir, 'apis.json')
    let loaded: Promise<Pick<ApiPanel, 'revision' | 'services'>> | undefined
    const registry = () => loaded ??= readFile(file, 'utf8').then(s => ApiRegistrySchema.parse(JSON.parse(s))).catch(error => {
        if (error?.code === 'ENOENT') return { revision: 0, services: [] }
        throw error
    })
    const pending = new Map<string, Pending>()
    const active = new Set<AbortController>()
    // Remember only the working path, not a copy of every service's schema.
    const documentPaths = new Map<string, string>()
    const indexes = new Map<string, { terms: Set<string>; status: Observation; count: number }>()
    const requests = new Map<string, number>()
    const catalogCards = new WeakMap<ApiService, { version: number; observed?: Set<string>; card?: SearchCard<CapabilityHit> }>()
    let catalogVersion = 0
    const nextCheck = new Map<string, number>()
    let indexing = false
    let registering = false
    let saving = false
    let epoch = 0
    function invalidate(id?: string) {
        epoch++
        pending.clear()
        if (id) {
            documentPaths.delete(id)
            indexes.delete(id)
            nextCheck.delete(id)
        } else {
            documentPaths.clear()
            indexes.clear()
            nextCheck.clear()
        }
        requests.clear()
        for (const control of active) control.abort()
    }
    function expire() {
        for (const [id, item] of pending) if (item.expires <= Date.now() || !item.alive()) pending.delete(id)
    }
    async function credential(auth: ApiService['auth']) {
        if (auth.type === 'none') return
        const entry = (await vault.inventory()).find(e => e.id === auth.credentialId)
        if (entry && entry.kind !== 'database' && entry.scope === 'machine' && entry.plugin === 'api'
            && !entry.production && (!entry.expiresAt || entry.expiresAt > Date.now())
            && entry.kind === (auth.type === 'basic' ? 'login' : 'token')) return entry
        return undefined
    }
    async function manage(input: ApiAdmin): Promise<ApiPanel> {
        const state = await registry()
        expire()
        const panel = (error?: ApiPanel['error']): ApiPanel => ({ ...state, error,
            indexes: Object.fromEntries([...indexes].map(([id, row]) => [id, { ...indexStatus(row.status)!, count: row.count }])),
            pending: [...pending.values()].filter(p => !p.approved).map(({ hash, approved, alive, ...item }) => item) })
        if (!online() || saving || registering) return panel('stale')
        if (input.op === 'list') return panel()
        if (input.op === 'decide') {
            const item = pending.get(input.ticket)
            if (!item || item.approved) return panel('expired')
            if (input.allow) item.approved = true
            else pending.delete(input.ticket)
            return panel()
        }
        if (input.revision !== state.revision) return panel('stale')
        if (input.op === 'index') {
            const svc = state.services.find(s => s.id === input.id && s.enabled)
            if (!svc || indexing) return panel('stale')
            indexing = true
            try {
                const result = await invoke({ op: 'api', action: 'info', args: { service: svc.name, search: '' } },
                    home, 'index', () => state.revision === input.revision, undefined, 'index')
                return panel(result.ok && indexes.has(svc.id) ? undefined : 'document')
            } finally { indexing = false }
        }
        saving = true
        try {
            const id = input.op === 'remove' ? input.id : input.service.id
            const services = state.services.filter(s => s.id !== id)
            if (input.op === 'save') {
                const svc = input.service
                if (services.some(s => s.name.toLowerCase() === svc.name.toLowerCase())) return panel('duplicate')
                if (svc.enabled && svc.auth.type !== 'none' && !await credential(svc.auth)) return panel('credential')
                serviceUrl(svc.baseUrl, svc.docs ?? '/')
                services.push(svc)
            }
            const next = ApiRegistrySchema.parse({ services, revision: state.revision + 1 })
            await mkdir(dir, { recursive: true, mode: 0o700 })
            await writePrivate(file, JSON.stringify(next))
            invalidate(id)
            Object.assign(state, next)
            return panel()
        } catch { return panel('invalid') } finally { saving = false }
    }
    async function register({ registration, envelope }: Extract<ApiCliRequest, { action: 'register' }>['args'],
        state: Awaited<ReturnType<typeof registry>>, valid: () => boolean) {
        if (registering || !valid()) return deny('api_busy')
        const { service: name, ...fields } = registration
        const { services } = state
        if (services.length >= 100) return deny('api_registry_full')
        // CNB issues separate repository-scoped tokens at the same API origin.
        // Keep each name immutable and never route around a disabled service.
        if (services.some(s => s.name.toLowerCase() === name.toLowerCase()
            || (!s.enabled && s.baseUrl.replace(/\/$/, '') === fields.baseUrl.replace(/\/$/, '')))) return deny('api_duplicate')
        registering = true
        try {
            serviceUrl(fields.baseUrl, fields.docs ?? '/')
            // The vault accepts only a new, destination-bound API token. Never
            // resolve an existing alias or expose the inventory to the caller.
            const saved = await vault.manage(envelope, undefined, registration)
            if (!saved.ok) return deny(saved.error)
            const id = saved.audit[0]?.id
            if (!id || saved.audit[0].action !== 'save') return deny('api_outcome_unknown')
            try {
                const service = ApiServiceSchema.parse({ ...fields, id: randomUUID(), name,
                    enabled: true, permission: 'read', auth: { type: 'bearer', credentialId: id } })
                const next = ApiRegistrySchema.parse({ services: [...services, service], revision: state.revision + 1 })
                await mkdir(dir, { recursive: true, mode: 0o700 })
                if (!valid()) throw Error('Revoked')
                await writePrivate(file, JSON.stringify(next))
                Object.assign(state, next)
                return { ok: true, name, permission: 'read', authentication: 'bearer' }
            } catch {
                // Only compensate our own insertion, never a subsequent owner's edit.
                const undone = await vault.manage({ action: 'revoke', revision: saved.revision, id })
                return deny(undone.ok ? 'api_registration_failed' : 'api_credential_saved_unbound')
            }
        } catch { return deny('api_invalid_request') } finally { registering = false }
    }
    async function discover(text: string, remote?: InheritedClient, repository?: string) {
        const { services } = await registry()
        const term = text.trim().toLowerCase()
        const intent = apiIntent(term)
        const ci = !intent && sessionCi(term)
        const matchesHost = (baseUrl: string) => !repository || intent !== 'gitlab'
            || new URL(baseUrl).hostname === repository.split('/')[0].split(':')[0]
        const query = [...keywords(text)]
        const local = services.filter(s => {
            if (!term || term === s.name.toLowerCase()) return true
            if (intent) {
                const provider = apiProvider(s)
                return !!provider && (intent === 'both' || provider === intent) && matchesHost(s.baseUrl)
            }
            if (ci && apiProvider(s)) return false
            const name = s.name.toLowerCase()
            const hostLabels = name.split('.').slice(0, -1)
                .filter(label => label.length >= 3 && !/^(api|www|dev|test|prod|com|net|org|\d+)$/.test(label))
            return [name, ...hostLabels, ...s.description.toLowerCase().split(/[ ,，、]+/)]
                .some(t => t && (term.includes(t) || t.includes(term)))
                || (indexes.has(s.id) && query.some(t => indexes.get(s.id)!.terms.has(t)))
        })
            .map(s => ({ name: s.name, description: s.description, permission: s.permission, provider: apiProvider(s),
                ...(!s.enabled && { enabled: false as const }) }))
        if (!remote || term && !intent) return local
        const wanted = (name: string) => (!intent || intent === 'both' || intent === name) && !shadowsApi(services, name)
        if (!wanted('gitlab') && !wanted('yunxiao')) return local
        const inherited = await remote.list()
        return [...local, ...inherited.filter(s => wanted(s.name) && matchesHost(s.baseUrl)).map(s => ({
            name: s.name, description: s.description, permission: s.permission, provider: s.name, inherited: true,
            ...(s.enabled === false ? { enabled: false as const } : { baseUrl: s.baseUrl })
        }))]
    }

    type CatalogEntry = Pick<ApiService, 'name' | 'description' | 'permission'> & {
        key: string; provider: ReturnType<typeof apiProvider>; enabled: boolean; inherited?: true; observed?: Set<string>
    }
    function catalogCard(entry: CatalogEntry): SearchCard<CapabilityHit> | undefined {
        const safe = DiscoveryHintsSchema.shape.summary
        const name = safe.safeParse(entry.name).data
        if (!name) return
        const summary = safe.safeParse(entry.description).data ?? name
        const key = 'api:' + entry.key
        return { kind: 'api', key, name, title: summary, topics: [summary], actions: [],
            policy: entry.provider ? { names: [entry.provider] } : undefined,
            discovered: entry.observed ? Array.from(entry.observed).slice(0, 96) : undefined,
            available: entry.enabled,
            value: { kind: 'api', name, summary, permission: entry.permission, provider: entry.provider,
                inherited: entry.inherited, ...(!entry.enabled && { availability: 'disabled' as const }),
                reference: { id: key, source: 'api', scope: entry.inherited ? 'session' : 'runner', via: 'shapi-api',
                    state: entry.enabled ? 'available' : 'disabled' } }
        }
    }

    async function catalog(text: string, remote?: InheritedClient, repository?: string, nativeCi = false) {
        const { services } = await registry()
        const start = epoch
        const intent = apiIntent(text)
        const gitHost = repository && repository.split('/')[0].split(':')[0]
        const matchesHost = (baseUrl: string) => !gitHost || new URL(baseUrl).hostname === gitHost
        const accepts = (provider: ReturnType<typeof apiProvider>, baseUrl: string) => !provider
            || (intent ? (intent === 'both' || intent === provider) && (provider !== 'gitlab' || matchesHost(baseUrl)) : !nativeCi)
        const versions: number[] = []
        const items = services.flatMap(service => {
            const provider = apiProvider(service)
            if (!accepts(provider, service.baseUrl)) return []
            const observed = indexes.get(service.id)?.terms
            let entry = catalogCards.get(service)
            if (!entry || entry.observed !== observed) {
                entry = { version: ++catalogVersion, observed, card: catalogCard({ key: service.id, name: service.name, description: service.description,
                    permission: service.permission, enabled: service.enabled, provider, observed }) }
                catalogCards.set(service, entry)
            }
            if (!entry.card) return []
            versions.push(entry.version)
            return [entry.card]
        })
        const wanted = (name: 'gitlab' | 'yunxiao') => !!intent && (intent === 'both' || intent === name)
            && !shadowsApi(services, name)
        const localKey = versions.join(',')
        if (!remote || !wanted('gitlab') && !wanted('yunxiao')) return { items, key: localKey, partial: false }
        try {
            const rows = await remote.list()
            if (start !== epoch || !online()) return { items: [], key: '', partial: true }
            const remoteKey: (string | boolean | undefined)[][] = []
            for (const row of rows) {
                if (!wanted(row.name) || !accepts(row.name, row.baseUrl)) continue
                const card = catalogCard({ key: 'inherited:' + row.name, name: row.name, provider: row.name,
                    description: row.description, permission: row.permission, enabled: row.enabled !== false, inherited: true })
                if (card) {
                    items.push(card)
                    remoteKey.push([row.name, card.title, row.permission, row.enabled])
                }
            }
            return { items, key: localKey + ':' + JSON.stringify(remoteKey), partial: false }
        } catch {
            return start === epoch ? { items, key: localKey, partial: true } : { items: [], key: '', partial: true }
        }
    }
    async function invoke(command: ApiCliRequest, cwd: string, session: string, alive: () => boolean, remote?: InheritedClient,
        discovery: 'auto' | 'index' | 'off' = 'auto'): Promise<Result> {
        const forceDocs = discovery === 'index'
        const state = await registry()
        const version = epoch
        const valid = () => online() && alive() && version === epoch && !saving
        if (!valid()) return deny('api_unavailable')
        if (command.action === 'registrationKey') {
            const view = await vault.manage({ action: 'status' })
            return view.ok && valid() ? { ok: true, publicKey: view.publicKey, revision: view.revision } : deny('api_unavailable')
        }
        if (command.action === 'register') return register(command.args, state, valid)
        if (command.action === 'list') {
            try {
                const services = await discover(command.args.search ?? '', remote)
                return valid() ? { ok: true, services } : deny('api_unavailable')
            } catch {
                return { ok: true, services: await discover(command.args.search ?? ''), inheritanceError: 'api_unavailable' }
            }
        }
        const info = command.action === 'info' ? command.args : undefined
        const svc = state.services.find(s => s.name === command.args.service)
        if (svc && !svc.enabled) {
            if (info) return { ok: true, name: svc.name, description: svc.description, provider: apiProvider(svc),
                permission: svc.permission, enabled: false }
            return deny('api_service_unavailable')
        }
        if (!svc) {
            const provider = command.args.service
            if (!remote || (provider !== 'gitlab' && provider !== 'yunxiao') || shadowsApi(state.services, provider)) {
                return deny('api_service_unavailable')
            }
            if (active.size >= AGENT_REQUEST_LIMIT) return deny('api_busy')
            const controller = new AbortController()
            active.add(controller)
            try {
                if (command.action === 'info') {
                    const found = (await remote.list()).find(s => s.name === provider)
                    if (valid() && found?.enabled === false) {
                        return { ok: true, name: found.name, description: found.description, provider,
                            permission: found.permission, inherited: true, enabled: false }
                    }
                    return valid() && found ? { ok: true, ...found, inherited: true, provider, guide: apiGuide(provider),
                        scope: provider === 'gitlab' ? 'Existing GitLab MR and CI access only.'
                            : 'Yunxiao OpenAPI (/oapi/): configured connection and organization; '
                                + (found.permission === 'write' ? 'all operations authorized by the existing token.' : 'read only.') }
                        : deny('api_service_unavailable')
                }
                const result = await remote.request(command.args, AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]))
                if (valid()) return result
            } catch { /* A timed-out write must not be retried. */ }
            finally { active.delete(controller) }
            return deny(command.action === 'request' && (command.args.method ?? 'GET') !== 'GET' ? 'api_outcome_unknown' : 'api_unavailable')
        }
        const cnb = apiProvider(svc) === 'cnb'
        const meta = { name: svc.name, baseUrl: svc.baseUrl, description: svc.description,
            docs: svc.docs ?? (cnb ? cnbPreset.docs : documentPaths.get(svc.id)),
            permission: svc.permission, authentication: svc.auth.type, provider: apiProvider(svc), guide: apiGuide(svc) }
        if (info && !forceDocs && (info.metadata || meta.guide && (!meta.docs || cnb && !info.search && !info.operation))) return { ok: true, ...meta }
        const input: ApiRequest = command.action === 'request' ? command.args : { service: svc.name, path: meta.docs ?? '/openapi.json' }
        const method = input.method ?? 'GET'
        const write = method !== 'GET' && method !== 'HEAD'
        if (!write && input.body !== undefined) return deny('api_invalid_request')
        if (write && svc.permission === 'read') return deny('api_read_only')
        try { serviceUrl(svc.baseUrl, input.path, input.query) } catch { return deny('api_invalid_path') }
        if (active.size >= AGENT_REQUEST_LIMIT) return deny('api_busy')
        if (write && svc.permission === 'confirm') {
            expire()
            const { ticket, ...payload } = input
            const hash = digest(JSON.stringify([svc.id, session, payload]))
            if (!ticket) {
                const previous = [...pending.values()].find(item => item.hash === hash)
                if (previous) return { ...deny('api_confirmation_required'), ticket: previous.ticket, approved: previous.approved }
                const preview = JSON.stringify(redactCliData({ baseUrl: svc.baseUrl, ...payload }).data, null, 2)
                if (preview.length > 12000) return deny('api_preview_too_large')
                if (pending.size >= 16) return deny('api_busy')
                const id = randomUUID()
                pending.set(id, { ticket: id, hash, approved: false, alive, service: svc.name, session, preview, expires: Date.now() + 600_000 })
                return { ...deny('api_confirmation_required'), ticket: id, review: '/plugins/api',
                    instruction: 'Ask the owner to review. After approval retry once with identical arguments plus ticket.' }
            }
            const item = pending.get(ticket)
            if (!item || item.hash !== hash || !item.approved) return deny('api_not_approved')
            pending.delete(ticket)
        } else if (input.ticket) return deny('api_not_approved')
        const ticket = (requests.get(svc.id) ?? 0) + 1
        if (info) {
            requests.set(svc.id, ticket)
            nextCheck.set(svc.id, Date.now() + 30 * 60_000)
        }
        const control = new AbortController()
        active.add(control)
        const signal = AbortSignal.any([control.signal, AbortSignal.timeout(forceDocs ? 4000 : 12000)])
        let dispatched = false
        try {
            const publicDocs = info && cnb && input.path === cnbPreset.docs
            const run = async (secret?: Parameters<typeof sendApi>[3]): Promise<Result> => {
                if (!valid()) throw Error('Revoked')
                dispatched = true
                if (!info) return sendApi(svc, input, signal, secret)
                // Only probe standard specification URLs, never business endpoints.
                // A configured path is authoritative. Stop on denial, redirect or outage.
                const forgetDocument = () => {
                    if (valid() && requests.get(svc.id) === ticket) {
                        documentPaths.delete(svc.id)
                        indexes.delete(svc.id)
                    }
                }
                const paths = svc.docs || cnb ? [input.path] : new Set([input.path, '/openapi.json', '/swagger.json', '/v3/api-docs'])
                for (const path of paths) {
                    if (!valid() || signal.aborted) throw Error('Revoked')
                    const result = await sendApi(publicDocs ? { ...svc, auth: { type: 'none' } } : svc,
                        { service: svc.name, path }, signal, secret)
                    if (result.status === 404 && !svc.docs) continue
                    if (result.status === 401 || result.status === 403 || result.status === 404 || result.status === 410) forgetDocument()
                    if (!result.ok || !('data' in result)) return { ...meta, ok: false, status: result.status,
                        error: 'error' in result ? result.error : 'api_document_unavailable' }
                    try {
                        // Observe the bounded parsed document, not just the requested
                        // result page. Never store paths, descriptions or examples.
                        const terms = new Set<string>()
                        const names: string[] = []
                        let count = 0
                        // Keep the stricter documentation/index scrub separate from direct business results.
                        const document = await describeApi(redactCliData(result.data).data, info.search, info.operation, info.page, discovery === 'off' ? undefined : (route, id, title) => {
                            if (count >= 1024) return
                            count++
                            if (names.length < 96 && publicName(id)) names.push(id)
                            if (terms.size >= 512) return
                            const labels = route.split('/', 16).filter(publicName)
                            for (const t of keywords([publicName(id) ? id : '', ...labels, title].join(' '))) {
                                if (publicName(t) || /^[\p{Script=Han}]{2}$/u.test(t)) terms.add(t)
                                if (terms.size >= 512) break
                            }
                        })
                        if (!valid()) return deny('api_unavailable')
                        let review
                        if (requests.get(svc.id) === ticket) {
                            if (discovery !== 'off') {
                                const prior = indexes.get(svc.id)
                                const status = observation(names, prior?.status)
                                if (prior && (prior.status !== status || prior.count !== count)) {
                                    review = { skill: integrationSkill, ...nameChanges(prior.status.names, status.names),
                                        previousCount: prior.count, count }
                                }
                                indexes.set(svc.id, { count, terms, status })
                            }
                            documentPaths.set(svc.id, path)
                        }
                        return { ok: true, ...meta, docs: path, document, ...(review && { discoveryReview: review }) }
                    } catch {
                        if (svc.docs) {
                            forgetDocument()
                            return { ...meta, ...deny('api_invalid_document') }
                        }
                    }
                }
                forgetDocument()
                return { ...meta, ...deny('api_document_not_found'),
                    hint: 'Check official docs or an existing project client. Never probe business endpoints to guess a write.' }
            }
            // CNB publishes its schema; never send a bearer credential to read it.
            if (publicDocs) return await run()
            const ref = await credential(svc.auth)
            if (!ref && svc.auth.type !== 'none') return deny('api_credential_unavailable')
            const result = ref ? await vault.useCredential(cwd, 'api', {
                machine: true, entryId: ref.id, alias: ref.alias, env: ref.env
            }, run) : await run()
            if (!valid() || (ref?.expiresAt && ref.expiresAt <= Date.now())) throw Error('Revoked')
            // Only after a successful read of this service, never on fuzzy search.
            // Refresh the configured or previously verified spec, not business paths.
            if (discovery === 'auto' && result.ok && !info && !write && !indexing && (svc.docs || documentPaths.has(svc.id))
                && (nextCheck.get(svc.id) ?? 0) <= Date.now()) {
                void tryIndex(async () => {
                    if (!valid()) return
                    indexing = true
                    try {
                        await invoke({ op: 'api', action: 'info', args: { service: svc.name } },
                            cwd, session, valid, undefined, 'index')
                    } finally { indexing = false }
                })
            }
            return result
        } catch {
            return deny(write && dispatched ? 'api_outcome_unknown' : signal.aborted ? 'api_timeout' : 'api_unavailable')
        } finally { active.delete(control) }
    }
    return { manage, invoke, invalidate, discover, catalog }
}
