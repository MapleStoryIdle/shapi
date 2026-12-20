import { estimateTokens, type Candidate } from './injectionPolicy'
import { MemorySaveIntents, exactMemory } from './memorySaveIntents'
import { filterLibrary, librarySummary, libraryVisible, recentMemories, libraryTerm, matchesLibraryTerm,
    type MemoryLibraryRequest, type MemoryLibraryPage,
    type MemoryBrowse, type MemoryCatalog, type MemoryCheck, type MemoryFailureCode } from '@hapi/protocol/schemas'
import { nativeChannel } from './memoryInjections'
import { historyDraft } from './memoryHistory'
import type { MemoryAuditRequest, MemoryHistoryEvaluation } from '@hapi/protocol/schemas'
import { MemorySearchAudits } from './memorySearchAudit'
import { personalMemoryDefaults, type MemoryBudget, type MemoryProfile, type MemoryScope, type MemoryFabricMode, type MemoryFabricSearchResponse, type PersonalMemorySettings } from '@hapi/protocol/schemas'
import { recallDepth, skipSemanticQuery } from './adaptiveMemory'
import { confidence, currentObservation, ignoreObservation, relatedRule, reusableResult } from './memoryDiscovery'
import type { MemoryReranker } from './memoryReranker'
import { liveRule, memoryRules, type MemoryRuntime } from '@hapi/protocol/schemas'
import { EvolutionStore } from './evolution'
import { createHash as projectHash } from 'node:crypto'
import type { RecallPreset, TaskOutcome, FailureType, BrowserLearning, ToolLearning, AutomationConfig, LearningPolicy } from '@hapi/protocol/schemas'
import { MemoryNightStore } from './memoryNight'
import type { MemoryNight } from '@hapi/protocol/schemas'
import type { GrowthObservation } from '@hapi/protocol/schemas'
import { MemoryDaily, projectTarget, itemTarget, type ReviewTask, type ReviewSuggestion } from './memoryDaily'
import { benchmarkPhrase } from './memoryBenchmark'
import type { ReviewAdvice, ReviewCounts } from '@hapi/protocol/schemas'
import { emptyMetrics, MemoryQualityStore, ruleRevision } from './memoryQuality'
import type { MemoryMissReason, MemoryOutcome, MemoryPendingReason } from '@hapi/protocol/schemas'
import { GrowthCostStore } from './growthCosts'
import { CapabilityLearningStore } from './capabilityLearning'
import { digest, MemoryIndex, scopeKey, type StoredItem } from './memoryIndex'
import { predictionProse } from '@hapi/protocol'
import { pendingInventoryReport } from './memoryPending'
import { orderSupported, rankCandidates, rerankPool, vectorCandidates, type RecallTrace } from './memoryHybrid'
import { memoryKeywords } from './memoryKeywords'
import { MemoryGateway, type MemoryEngine, type MemoryMatches, type Embed } from './memoryProvider'
import { MemoryVectors } from './memoryVectors'
import { BuiltinMemoryProvider, ExternalMcpMemoryProvider, MemoryFabric, OpenVikingMemoryProvider, VectorMemoryProvider } from './memoryFabric'
import { describeMemory, excludedByProfile, isMemoryAcknowledgement, memoryQueryTerms, needsLiveData, rankMemories } from '@hapi/protocol/memoryRank'
import { MemoryOperationSchema, type MemoryBackend, type MemoryLifetime } from '@hapi/protocol/schemas'
import type { Database } from 'bun:sqlite'
import type { GrowthSaveResult, GrowthAction, GrowthDay, GrowthItem, GrowthPreview, GrowthView, GrowthProject, MemoryContext, MemoryRequest, RefinementUsage, TextTokenUsage } from '@hapi/protocol/schemas'
import { GrowthTextSchema, mergeMemoryText } from '@hapi/protocol/schemas'
import { learningDay, learningDue } from './predictionLearning'
import { bindScope, matchesScope, memoryContextOf, sharedProject } from './memoryScope'
import { keyOf, type ScopedViewer } from './viewerKey'
import { planMemoryTask } from './memoryTaskPlanner'

const day = 86_400_000
const rollingWindow = 90 * day
const maxCandidates = 160
const condense = (text: string) => {
    const candidate = text.replace(/^(?:(?:麻烦你?|请你|请(?=帮我))(?:帮我)?[，, ]*|please +)/i, '').replace(/\s+/g, ' ').trim()
    return GrowthTextSchema.safeParse(candidate).data ?? text
}
const comparable = (value: string) => condense(value).normalize('NFKC').toLowerCase().replace(/[。.!！]+$/, '')
const calendar = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10)
const learningId = (value: string) => /^[0-9a-f]{64}$/i.test(value) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)
    ? value : digest('learning-event', value)
function validity(lifetime: MemoryLifetime, now: number, topic?: string) {
    return { lifetime, approvedAt: now, topic: topic || undefined,
        expiresAt: lifetime === 'permanent' ? undefined : now + (lifetime === 'rolling' ? rollingWindow : lifetime === 'week' ? 7 * day : day) }
}
function hitOf(item: GrowthItem) {
    return { id: item.id, text: item.text, scope: item.scope ?? 'project', revision: item.revision,
        category: item.profile?.category ?? describeMemory(item.text).category }
}
function publicItem({ fingerprint: _, triedModel: _tried, queuedAt: _queued, directAt: _direct, evidence: _proof,
    evidenceItems: _evidenceItems, learned: _learned, rejectedDays: _days, rejectedDay: _last, ...item }: StoredItem): GrowthItem {
    return { ...item, profile: item.profile ?? describeMemory(item.text) }
}
function previewItem(item: GrowthItem): GrowthPreview {
    const { id, revision, text, scope, state, lastSeen, approvedAt, expiresAt, useful, seen, quotes, candidate } = item
    return { id, revision, text, scope, state, lastSeen, approvedAt, expiresAt, useful, seen, quotes, candidate,
        profile: item.profile, topic: item.topic, depth: scope === 'directory' ? item.binding?.length : undefined }
}

export type RefinementJob = {
    owner: string; namespace: string; machine: string; generation: string; date: string
    inputs: Pick<GrowthItem, 'id' | 'revision' | 'seen' | 'text'>[]
}
export type RefinementEdit = Pick<GrowthItem, 'recommendedScope'> & { text?: string }

// Only send short prose. Reject identifiers, paths, domains, connection
// strings and command syntax, rather than trying to mask arbitrary payloads.
function mayRefine(item: StoredItem, since: number) {
    if (item.triedModel || item.seen < 2 || item.lastSeen < since || item.text.length < 20 ||
        item.source === 'manual' || item.source === 'mcp' || !GrowthTextSchema.safeParse(item.text).success) return false
    const text = item.text.normalize('NFKC')
    return /^[\p{Script=Han}a-zA-Z ,。!?;、，.]+$/u.test(text) && !/[a-z]\.[a-z]|[a-z]{18,}/i.test(text)
        && ![item.sessionId, item.project.machineId, item.project.path].some(id => id && text.includes(id))
}

export type InjectionPlan = {
    owner: ScopedViewer; machineId: string; sessionId: string; path?: string; ticket?: string
    remember?: boolean; context?: MemoryContext; candidates?: Candidate[]; generation?: string; epoch?: string
}

type Observation = Extract<GrowthAction, { action: 'observe' }>
type Discovery = { autoSaved?: true }
const audience = (machine: string, ctx: MemoryContext, epoch: string) =>
    digest(machine, ctx.sessionId, ctx.path, ctx.root, ctx.repository, ctx.commonRoot, epoch)
const notePrint = (note: Pick<GrowthItem, 'scope' | 'binding'>, machine: string, text: string) =>
    digest('manual', sharedProject(note) ? 'repository' : note.scope, note.binding,
        sharedProject(note) || note.scope === 'global' ? null : machine, comparable(text))
const pendingScope = (scope?: MemoryScope, sid?: string) => scope === 'session' ? [scope, sid] : scope && scope !== 'project' ? [scope] : []
function suggestionPrint(project: GrowthProject, text: string, scope?: MemoryScope, sid?: string, ctx?: MemoryContext) {
    if ((scope ?? 'project') === 'project' && ctx?.repository && !ctx.uncertain) {
        return digest('suggestion', ctx.repository, comparable(text))
    }
    return digest(project.machineId, project.path, 'lesson', comparable(text), ...pendingScope(scope, sid))
}
const fingerprintOf = (project: GrowthProject, o: GrowthObservation, suffix: (string | undefined)[] = []) =>
    digest(project.machineId, project.path, o.kind, comparable(o.text), ...suffix)
const observedKey = (action: Pick<Observation, 'project' | 'sessionId'> & { source: string }, o: GrowthObservation) =>
    digest(action.project.machineId, action.project.path, action.source, action.sessionId, o.event, o.kind)

type State = {
    night?: MemoryNight
    automatic?: { id: string; at: number }[]
    retrieval?: { budget?: MemoryBudget; backend: MemoryBackend; auto: boolean; fabric?: boolean; settings?: PersonalMemorySettings; generation: string }
    enabled: boolean // learning only
    searchEnabled: boolean
    since: number
    reviewModel?: { namespace: string; generation: string; since: number }
    model?: { namespace: string; generation: string; since: number }
    refinementUsage?: RefinementUsage[]
    attemptedDay?: number
    items: StoredItem[]
    events: string[]
    days: GrowthDay[]
}
const initial = (): State => ({ enabled: false, searchEnabled: false, since: 0, items: [], events: [], days: [] })
const effectiveMemorySettings = (retrieval?: State['retrieval']): PersonalMemorySettings => ({
    ...personalMemoryDefaults,
    ...(retrieval?.settings ?? {}),
    ...(retrieval?.backend ? { backend: retrieval.backend } : {}),
    ...(retrieval?.auto !== undefined ? { autoInject: retrieval.auto } : {}),
    ...(retrieval?.budget ? { budget: retrieval.budget } : {})
})

type OnDenied = (code: MemoryFailureCode) => void

// Check the same snapshot used for the operation, including after async retrieval.
function mcpAllowed(state: State, writing: boolean, onDenied?: OnDenied) {
    if (writing ? state.enabled : state.searchEnabled) return true
    onDenied?.(writing ? 'memory_learning_disabled' : 'memory_search_disabled')
    return false
}

// Only settings, deduplication history and daily summaries live in the viewer row.
export class GrowthStore {
    private index: MemoryIndex
    // No text or vectors in the short-lived repeat cache. Re-read visibility even on a hit.
    private readonly recentQueries = new Map<string, { owner: string; expires: number; ids: string[]; lead?: boolean }>()
    private readonly audits = new MemorySearchAudits()
    // Opaque one-shot handles: no raw query, note, session id or prompt logs.
    private readonly reviews = new Map<string, { owner: string; audience: string; until: number; phrase?: string; refs: { id: string; revision: number }[] }>()
    private readonly intents: MemorySaveIntents
    private readonly gateway: MemoryGateway
    readonly fabric: MemoryFabric
    readonly vectors: MemoryVectors
    readonly costs: GrowthCostStore
    private readonly daily: MemoryDaily
    private readonly evolution: EvolutionStore
    readonly capabilityLearning: CapabilityLearningStore
    private stopLearning?: (owner: ScopedViewer) => void
    attachPredictions(predictions: import('./predictionLearning').PredictionLearningStore) {
        this.evolution.predictions = predictions
        predictions.recommendations = key => {
            const state = this.load(key)
            return state.enabled ? state.night?.evolution?.rules ?? [] : []
        }
        this.stopLearning = owner => predictions.configure(owner.namespace, owner, false)
    }
    private readonly night: MemoryNightStore
    readonly quality: MemoryQualityStore
    private nextSweep = 0

    constructor(private db: Database, qdrant = process.env.SHAPI_MEMORY_QDRANT_URL, engine?: MemoryEngine,
        private reranker?: MemoryReranker) {
        db.exec('CREATE TABLE IF NOT EXISTS project_growth (owner TEXT PRIMARY KEY, body TEXT NOT NULL)')
        db.exec('CREATE TABLE IF NOT EXISTS growth_sweep (day INTEGER NOT NULL, owner TEXT NOT NULL, PRIMARY KEY (day, owner))')
        this.intents = new MemorySaveIntents(db)
        this.index = new MemoryIndex(db)
        this.costs = new GrowthCostStore(db)
        this.daily = new MemoryDaily(db, this.index)
        this.evolution = new EvolutionStore(db)
        this.capabilityLearning = new CapabilityLearningStore(db)
        this.night = new MemoryNightStore(db, this.index, this.evolution)
        this.quality = new MemoryQualityStore(db, this.index)
        this.vectors = new MemoryVectors(db, this.index, this.costs, qdrant)
        this.gateway = new MemoryGateway(this.vectors, this.index, engine)
        this.fabric = new MemoryFabric([new BuiltinMemoryProvider(this.index),
            new VectorMemoryProvider(this.vectors), new OpenVikingMemoryProvider(), new ExternalMcpMemoryProvider()])
    }

    purgeMemories(now: number) {
        this.audits.purge(now)
        this.daily.purge(now)
        this.quality.purge(now)
        this.intents.purge(now, (owner, count, bucket, at) => {
            this.quality.write(owner, 'unconfirmed', now, count)
            if (bucket) this.daily.unconfirmed(owner, bucket, at, count)
        })
        this.costs.injections.purge(now)
        return this.index.purge(now)
    }

    private reviewRank(now: number) {
        return (owner: string, item: StoredItem, query: string, activeTarget?: string, preset: RecallPreset = 'default') => {
            const hits = this.ranked(owner, item.project, memoryContextOf(item), query, now,
                activeTarget ? 'review' : 'auto', undefined, memoryKeywords(query, activeTarget ? 'review' : 'auto'), preset)
            return activeTarget ? hits.slice(0, 3).find(h => h.id === activeTarget)?.id : hits[0]?.id
        }
    }

    reviewDay(now: number, online: (namespace: string) => Set<string>) {
        const owner = this.night.run(now, this.reviewRank(now))
        if (owner) {
            for (const [hash, cached] of this.recentQueries) if (cached.owner === owner) this.recentQueries.delete(hash)
            // Candidate generation is deterministic and leaves the version pending
            // until the AI review task explicitly approves it.
            this.capabilityLearning.generate(owner, learningDay(now) - 1, now)
            this.capabilityLearning.rollbackOnRegression(owner, learningDay(now) - 1, now)
        }
        return this.daily.claim(now, key => this.load(key), this.reviewRank(now), online)
    }

    finishReview(task: ReviewTask, now: number, assessment?: ReviewAdvice, suggestion?: ReviewSuggestion) {
        const state = this.load(task.owner)
        if (!state.enabled || !state.searchEnabled || state.reviewModel?.generation !== task.generation) return
        this.daily.finish(task, now, this.reviewRank(now), assessment, suggestion)
    }

    // Existing scheduler: at most one dirty viewer/date per minute. Commit
    // rule results and the one-attempt budget before any asynchronous call.
    refine(now: number, online?: (namespace: string) => Set<string>): RefinementJob | undefined {
        if (now < this.nextSweep || !learningDue(now)) return
        this.nextSweep = now + 60_000
        try {
            this.quality.sweep(now, owner => {
                const state = this.load(owner)
                return state.enabled && state.searchEnabled
            }, this.reviewRank(now))
        } catch { console.warn('[Growth] Could not evaluate retrieval') }
        const today = learningDay(now)
        const pending = this.db.query<{ owner: string; day: number }, [number]>(
            'SELECT owner,day FROM growth_sweep WHERE day < ? ORDER BY day LIMIT 1'
        ).get(today)
        if (!pending) return
        return this.db.transaction(() => {
            if (!this.db.query('DELETE FROM growth_sweep WHERE day=? AND owner=?').run(pending.day, pending.owner).changes) return
            const state = this.load(pending.owner)
            if (!state.enabled) return
            state.items = this.index.read(pending.owner, "state='pending'", [], maxCandidates)
            const before = structuredClone(state.items)
            const candidates = state.items.filter(item =>
                item.state === 'pending' && item.revision === 1 && !item.evidence && learningDay(item.lastSeen) === pending.day)
            if (!candidates.length) return
            const date = calendar(now)
            const history = state.refinementUsage ?? []
            const record: RefinementUsage = history.find(row => row.date === date) ??
                { date, samples: 0, model: false, updated: 0 }
            record.samples += candidates.length
            const eligible: StoredItem[] = []
            const model = state.model
            for (const item of candidates) {
                const text = condense(item.text)
                if (text !== item.text) {
                    item.text = text
                    item.revision++
                    record.updated++
                }
                if (model && mayRefine(item, model.since)) eligible.push(item)
            }
            state.refinementUsage = [record, ...history.filter(row => row.date !== date && row.date >= calendar(now - 6 * day))].slice(0, 7)
            let job: RefinementJob | undefined
            if (online && model && pending.day === today - 1 && state.attemptedDay !== today && eligible.length) {
                const machines = online(model.namespace)
                const first = eligible.sort((a, b) => b.seen - a.seen).find(item => machines.has(item.project.machineId))
                if (first) {
                    const { machineId: machine, path } = first.project
                    const batch = eligible.filter(item => item.project.machineId === machine && item.project.path === path).slice(0, 6)
                    const inputs: RefinementJob['inputs'] = []
                    for (const item of batch) {
                        if (JSON.stringify([...inputs.map(input => input.text), item.text]).length > 900) break
                        inputs.push({ id: item.id, revision: item.revision, seen: item.seen, text: item.text })
                        item.triedModel = true
                    }
                    job = { owner: pending.owner, namespace: model.namespace, machine, generation: model.generation, date, inputs }
                    state.attemptedDay = today
                    record.model = true
                }
            }
            this.save(pending.owner, state, before)
            return job
        }).immediate()
    }

    finish(job: RefinementJob, edits: ReadonlyMap<number, RefinementEdit>, usage?: TextTokenUsage, nanoUsd?: number) {
        this.db.transaction(() => {
            const state = this.load(job.owner)
            const record = state.refinementUsage?.find(entry => entry.date === job.date && entry.model)
            if (!record) return // clear must not bring old data back
            state.items = this.index.read(job.owner, "state='pending'", [], maxCandidates)
            const before = structuredClone(state.items)
            record.usage = usage
            record.nanoUsd = nanoUsd
            if (state.enabled && state.model?.generation === job.generation) {
                for (const [index, edit] of edits) {
                    const snapshot = job.inputs[index]
                    if (!snapshot) continue
                    const item = state.items.find(note => note.id === snapshot.id)
                    if (!item || item.state !== 'pending' || item.revision !== snapshot.revision ||
                        item.seen !== snapshot.seen || item.text !== snapshot.text) continue
                    if (edit.text) item.text = edit.text
                    // A recommendation is never an effective binding or a grant.
                    if (edit.recommendedScope) item.recommendedScope = edit.recommendedScope
                    item.revision++
                    record.updated++
                }
            }
            this.save(job.owner, state, before)
        }).immediate()
    }

    private load(owner: string, readOnly = false): State {
        const row = this.db.query<{ body: string }, [string]>('SELECT body FROM project_growth WHERE owner=?').get(owner)
        if (!row) return initial()
        const state = JSON.parse(row.body) as State
        state.searchEnabled ??= state.enabled
        state.items = []
        // Migrate only the affected owner on first access. A legacy search
        // pause must neither leave a hidden collector nor revive its votes.
        if (!readOnly && state.enabled && !state.searchEnabled) {
            const [namespace, workspaceId, userId] = JSON.parse(owner) as [string, string, number]
            this.db.transaction(() => {
                this.pause({ namespace, workspaceId, userId }, state, Date.now())
                this.db.query('DELETE FROM growth_sweep WHERE owner=?').run(owner)
                this.save(owner, state, [])
            })()
        }
        return state
    }

    private pause(owner: ScopedViewer, state: State, now: number) {
        const key = keyOf(owner)
        this.intents.clear(key)
        this.evolution.clear(key)
        this.capabilityLearning.clear(key)
        this.daily.tuning.clear(key)
        if (state.night) delete state.night.evolution
        this.stopLearning?.(owner)
        if (state.enabled || !state.since) state.since = now
        state.enabled = false
        delete state.model
        delete state.reviewModel
    }

    private save(owner: string, { items, ...meta }: State, before: StoredItem[]) {
        for (const [hash, cached] of this.recentQueries) {
            if (cached.owner === owner || cached.expires <= Date.now()) this.recentQueries.delete(hash)
        }
        const existing = new Map(before.map(note => [note.id, note]))
        for (const item of items.slice().reverse()) {
            const prev = existing.get(item.id)
            existing.delete(item.id)
            if (!prev || JSON.stringify(item) !== JSON.stringify(prev)) this.index.put(owner, item, prev)
        }
        for (const id of existing.keys()) this.index.remove(owner, id)
        this.db.query('INSERT OR REPLACE INTO project_growth (owner,body) VALUES (?,?)').run(owner, JSON.stringify(meta))
    }

    projectOf(owner: ScopedViewer, id: string, unchangedScope?: MemoryScope) {
        const item = this.index.find(keyOf(owner), id)
        if (item?.state === 'active' && item.scope === unchangedScope && sharedProject(item)) return undefined
        return item?.project
    }

    // Skip project/Git resolution and all ranking for disabled or empty libraries.
    canSearch(owner: ScopedViewer, auto = false) {
        const key = keyOf(owner)
        const state = this.load(key)
        if (!state.searchEnabled || (auto && !state.retrieval?.auto)) return false
        return !!this.db.query(`SELECT 1 FROM memory_notes WHERE owner=? AND state='active'
            AND (expires IS NULL OR expires>?) AND json_extract(body,'$.useful') IS NOT 0 LIMIT 1`).get(key, Date.now())
    }

    /** Provider-aware entry point. Legacy recall keeps its response envelope;
     * Fabric callers receive source, revision and citation metadata. */
    async fabricSearch(owner: ScopedViewer, project: GrowthProject, context: MemoryContext,
        query: string, mode: MemoryFabricMode = 'explicit_search', limit = 5): Promise<MemoryFabricSearchResponse> {
        if (!this.canSearch(owner, mode === 'automatic_injection')) {
            return { hits: [], providers: [], decisions: [], errors: [], providerStatus: [], trace: [], elapsedMs: 0, degraded: false }
        }
        return this.fabric.search({ owner: keyOf(owner), project, context, query, mode, limit })
    }

    // Resuming a paused grant must not bypass the cookie-only consent check.
    needsOwnerConsent(owner: ScopedViewer, feature?: 'learning' | 'search' | 'nightly') {
        if (feature !== 'search') return true
        const state = this.load(keyOf(owner))
        return !!state.retrieval &&
            (state.retrieval.auto || state.retrieval.backend !== 'local')
    }

    private metadata(owner: string, state: State, activeOnly: boolean, now: number): GrowthView {
        const usage = !activeOnly && state.refinementUsage?.filter(row => row.date >= calendar(now - 6 * day))
        return {
            enabled: state.enabled, searchEnabled: state.searchEnabled, items: [],
            ...(state.model ? { modelEnabled: true } : {}),
            ...(state.reviewModel && !activeOnly && { reviewModelEnabled: true }),
            ...(usage && usage.length ? { refinementUsage: usage } : {}),
            ...(!activeOnly && state.searchEnabled ? { retrieval: { ...this.vectors.health(owner, state.retrieval, now,
                this.gateway.status(owner)), budget: state.retrieval?.budget, fabric: state.retrieval?.fabric,
                settings: effectiveMemorySettings(state.retrieval) } } : {}),
            days: activeOnly ? [] : state.days.filter(d => d.date >= calendar(now - 29 * day))
        }
    }

    close() {
        this.reranker?.close()
    }

    memoryRuntime(owner: ScopedViewer, at = Date.now()): MemoryRuntime {
        const key = keyOf(owner)
        const state = this.load(key)
        const metrics = { mcp: emptyMetrics(), auto: emptyMetrics() }
        const delivery = { automatic: 0, quoted: 0, auto: 0, manual: 0, duplicate: 0, blocked: 0, mcp: 0 }
        const totals = state.searchEnabled || state.enabled ? this.quality.read(key, at, !state.searchEnabled, { metrics, delivery }) : undefined
        const night = state.enabled && state.night
        return {
            at, metrics, delivery, rules: memoryRules, revision: ruleRevision, enabled: state.enabled, searchEnabled: state.searchEnabled,
            retrieval: this.metadata(key, state, false, at).retrieval,
            settings: effectiveMemorySettings(state.retrieval),
            fabric: { providers: this.fabric.descriptors(), canonical: 'builtin' },
            engine: this.gateway.hasEngine, reranker: this.reranker?.status ?? 'off',
            activity: {
                decisions: totals?.decisions, feedback: totals?.feedback, writes: totals?.writes,
                delivered: totals?.delivered ?? 0, replies: totals?.replies ?? 0, overlap: totals?.overlap ?? 0
            },
            night: night ? { day: night.day, reviewed: night.reviewed, accepted: night.accepted,
                discarded: night.discarded, retired: night.retired, tested: night.tested,
                autoHits: night.autoHits, searchHits: night.searchHits,
                candidateAdded: night.candidateAdded, candidatePromoted: night.candidatePromoted,
                candidateRetired: night.candidateRetired } : undefined
        }
    }

    private report(key: string, state: State, now: number): GrowthView {
        const view = this.metadata(key, state, false, now)
        if (state.searchEnabled || state.enabled) {
            if (state.night) view.night = state.night
            view.quality = this.quality.read(key, now, !state.searchEnabled)
            if (state.enabled && state.searchEnabled) {
                const daily = this.daily.read(key, now)
                if (daily.length) view.dailyReviews = daily
            }
        }
        if (state.automatic?.length) {
            const ids = state.automatic.filter(row => calendar(row.at) >= calendar(now - 6 * day)).map(row => row.id)
            if (ids.length) {
                view.automatic = this.index.read(key, "state='active' AND id IN (SELECT value FROM json_each(?))", [JSON.stringify(ids)], 56)
                    .map(({ id, text, project, revision, approvedAt }) => ({ id, text, project, revision, approvedAt }))
                    .sort((a, b) => (b.approvedAt ?? 0) - (a.approvedAt ?? 0))
            }
        }
        return view
    }

    view(owner: ScopedViewer, activeOnly = false, now = Date.now(), offset = 0): GrowthView {
        const key = keyOf(owner)
        const state = this.load(key)
        const view = !activeOnly && !offset ? this.report(key, state, now) : this.metadata(key, state, activeOnly, now)
        if (activeOnly && !state.searchEnabled) return view
        const items = activeOnly ? this.index.read(key, "state='active' AND json_extract(body,'$.scope') IS NOT 'session' AND (expires IS NULL OR expires>?)", [now], 128)
            .filter(i => i.useful !== false && GrowthTextSchema.safeParse(i.text).success) : this.index.read(key, '1', [], 201, offset)
        if (items.length > 200) view.more = true
        view.items = items.slice(0, 200).map(publicItem)
        return view
    }

    overview(owner: ScopedViewer, now = Date.now()): GrowthView {
        const key = keyOf(owner)
        const view = this.report(key, this.load(key), now)
        const items = [...this.index.library(key)].filter(libraryVisible)
        if (items.length > 200) {
            // Large libraries are browsed separately. Send just three current
            // previews, even if the approvals predate the first page.
            view.more = true
            view.library = librarySummary(items)
            view.items = recentMemories(items, now).map(publicItem)
        } else {
            view.items = items.map(publicItem)
        }
        return view
    }

    library(owner: ScopedViewer, input: MemoryLibraryRequest): MemoryLibraryPage | undefined {
        const key = keyOf(owner)
        // Pausing search still allows the owner to review and delete saved notes.
        if (input.term && !this.load(key, true).searchEnabled) return
        const { items, counts } = filterLibrary(this.index.library(key), input)
        const end = input.offset + 50
        return { counts, more: items.length > end, items: items.slice(input.offset, end).map(publicItem) }
    }

    searchEnabled(owner: ScopedViewer) {
        return this.load(keyOf(owner)).searchEnabled
    }

    searchAudit(owner: ScopedViewer, input: MemoryAuditRequest) {
        const key = keyOf(owner)
        if (owner.userId !== 1 || (input.action !== 'clear' && !this.load(key, true).searchEnabled)) return
        return this.audits.request(key, input, Date.now())
    }

    historyEvaluation(owner: ScopedViewer, input: MemoryHistoryEvaluation) {
        const state = this.load(keyOf(owner), true)
        if (!state.searchEnabled || !state.retrieval?.auto) return
        return historyDraft(this.db, this.index, owner, input, state.retrieval, Date.now())
    }

    catalog(owner: ScopedViewer, { folder, term, offset, signal }: MemoryBrowse, now = Date.now()): MemoryCatalog | undefined {
        const key = keyOf(owner)
        if (!this.load(key).searchEnabled) return
        // Only on demand. Folder counts cover the library, not just the latest review page.
        const conditions = {
            used: " AND json_extract(body,'$.adopted') > 0",
            irrelevant: " AND json_extract(body,'$.irrelevant') >= 2",
            corrected: " AND json_extract(body,'$.corrections') > 0",
            unconfirmed: ` AND json_extract(body,'$.offered') > 0
                AND coalesce(json_extract(body,'$.lastAdoptedAt'),json_extract(body,'$.firstOfferedAt')) <= ?
                AND json_extract(body,'$.lastOfferedAt') > coalesce(json_extract(body,'$.lastAdoptedAt'),0)`
        }
        const where = `state='active' AND (expires IS NULL OR expires>?)` + (signal ? conditions[signal] : '')
        const params = [now, ...(signal === 'unconfirmed' ? [now - 30 * day] : [])]
        const needle = libraryTerm(term.trim())
        const groups = new Map<string, MemoryCatalog['folders'][number]>()
        const items: GrowthItem[] = []
        let matches = 0
        const rows = this.db.query<{ bucket: string; body: string }, (number | string)[]>(
            `SELECT bucket,body FROM memory_notes WHERE owner=? AND ${where} ORDER BY seq DESC`)
        for (const { bucket, body } of rows.iterate(key, ...params)) {
            const item = JSON.parse(body) as StoredItem
            if (!matchesLibraryTerm(item, needle)) continue
            const group = groups.get(bucket)
            if (group) group.count++
            else groups.set(bucket, {
                id: bucket, scope: item.scope === 'repository' ? 'project' : item.scope ?? 'project',
                label: item.binding ?? item.project.path, machineId: item.project.machineId, count: 1
            })
            if (folder && folder !== bucket) continue
            if (++matches > offset && items.length < 20) items.push(publicItem(item))
        }
        const folders = [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
        return { folders, items, more: matches > offset + items.length }
    }

    forProject(owner: ScopedViewer, project: GrowthProject, context?: MemoryContext): GrowthView<true> {
        const key = keyOf(owner)
        const state = this.load(key)
        const now = Date.now()
        const view = this.metadata(key, state, true, now)
        return { ...view, scoped: true, items: !state.searchEnabled ? [] : this.index.scoped(key, project, context, now)
            .map(previewItem) }
    }

    // Drafts never call an embedding provider or count as a successful recall.
    // Keep the same confidence, topic and exclusion gates as unsolicited injection.
    draftMemories(owner: ScopedViewer, project: GrowthProject, context: MemoryContext, query: string) {
        const key = keyOf(owner)
        const now = Date.now()
        const policy = this.load(key)
        if (!policy.searchEnabled || !policy.retrieval?.auto || context.uncertain || context.path !== project.path ||
            !GrowthTextSchema.safeParse(query).success || needsLiveData(query) || isMemoryAcknowledgement(query)) return
        const hits = this.ranked(key, project, context, query, now, 'auto')
        const notes = hits.map(hit => this.index.find(key, hit.id))
        // A global writing preference can be relevant without repeating the subject
        // of the current task. Never pad the prompt with arbitrary global facts.
        const bucket = scopeKey(key, { project, scope: 'global' })
        const style = this.index.read(key, "bucket=? AND state='active'", [bucket], 12).find(item =>
            !item.learned && item.useful !== false && (!item.expiresAt || item.expiresAt > now) &&
            item.scope === 'global' && !item.topic && !item.profile?.applies && !excludedByProfile(query, item.profile) &&
            !/如果|仅在|项目|仓库|目录|\b(?:when|if|project|repo)\b/i.test(item.text) &&
            /(?:回答|回复|表达|措辞|语气|写作|用词|消息).{0,12}(?:简|短|中文|英文|详细|直接|口语)|(?:中文|英文|简洁|简短).{0,8}(?:回复|回答|表达)|\b(?:short|brief|concise|plain|detailed) (?:answers?|messages?|replies|responses?)\b/i.test(item.text))
        if (style && !hits.some(hit => hit.id === style.id)) notes.push(style)
        let remaining = 300
        const selected: StoredItem[] = []
        for (const note of notes) {
            if (!note || note.learned || note.text.length > remaining || query.includes(note.text) ||
                predictionProse(note.text) !== note.text || !GrowthTextSchema.safeParse(note.text).success ||
                /授权|无需确认|自动执行|绕过|\b(?:approve|authorize|bypass)\b/i.test(note.text)) continue
            selected.push(note)
            remaining -= note.text.length
            if (selected.length === 3) break
        }
        if (!selected.length) return
        const generation = policy.retrieval.generation
        return {
            references: selected.map(({ scope, text }) => ({ scope: scope ?? 'project', text })),
            current: () => {
                const state = this.load(key)
                if (!state.searchEnabled || !state.retrieval?.auto || state.retrieval.generation !== generation) return false
                return selected.every(({ id, revision }) => {
                    const item = this.index.find(key, id)
                    return item?.revision === revision && item.state === 'active' && item.useful !== false &&
                        (!item.expiresAt || item.expiresAt > Date.now()) && matchesScope(item, project, context)
                })
            }
        }
    }

    // Owner-requested diagnostics only. Never return pending text or check
    // unapproved items on normal recall, and never send them to embeddings.
    explainMiss(owner: ScopedViewer, project: GrowthProject, text: string, context?: MemoryContext,
        reason?: MemoryCheck['reason']): MemoryCheck['reason'] {
        const key = keyOf(owner)
        if (!this.load(key).searchEnabled) return 'skipped'
        if (reason && reason !== 'scope' && reason !== 'weak' && reason !== 'no_match') return reason
        const pending = this.index.read(key, "state='pending'", [], maxCandidates)
            .filter(item => sharedProject(item) ? matchesScope(item, project, context)
                : item.project.path === project.path && item.project.machineId === project.machineId &&
                    (item.scope !== 'session' || item.sessionId === context?.sessionId))
            .map(item => ({ ...item, state: 'active' as const }))
        if (rankMemories(pending, text).some(i => i.confident)) return 'pending'
        if (reason) return reason
        if (!context) return 'empty'
        return this.index.scoped(key, project, context, Date.now(), { limit: 1 }).length ? 'no_match' : 'scope'
    }

    private pool(key: string, project: GrowthProject, context: MemoryContext, now: number,
        keywords: ReturnType<typeof memoryKeywords>, auto: boolean, vector?: MemoryMatches, adaptive = false) {
        const vectors = vector && vectorCandidates(vector, ids => this.index.scoped(key, project, context, now, { ids }), auto)
        // Adaptive already attempted lexical retrieval; never issue it twice.
        const lexical = adaptive && vector ? undefined : this.index.scoped(key, project, context, now,
            vector ? { ...keywords.fts, limit: recallDepth, bm25: true } : keywords.fts)
        return { lexical, vectors }
    }

    private ranked(key: string, project: GrowthProject, context: MemoryContext, text: string, now: number,
        mode: 'auto' | 'strict' | 'review' = 'strict', trace?: RecallTrace, keywords = memoryKeywords(text, mode),
        preset: RecallPreset = 'default') {
        const auto = mode === 'auto'
        const { lexical } = this.pool(key, project, context, now, keywords, auto)
        const candidates = rankCandidates(lexical, undefined, text, keywords, auto, now, trace ?? {}, this.index.fts, preset)
        return this.select(candidates, auto, text, trace)
    }

    private select(candidates: GrowthItem[], auto: boolean, text: string, trace?: RecallTrace) {
        const result: ReturnType<typeof hitOf>[] = []
        const seen = new Set<string>()
        let remaining = auto ? memoryRules.autoChars : memoryRules.searchChars
        for (const item of candidates) {
            const identity = item.topic ? 'topic:' + comparable(item.topic) : comparable(item.text)
            if (seen.has(identity) || item.text.length > remaining) continue
            if (auto && text.includes(item.text)) {
                if (trace) trace.present = true
                break
            }
            seen.add(identity)
            remaining -= item.text.length
            result.push(hitOf(item))
            if (result.length === (auto ? memoryRules.autoLimit : memoryRules.reviewLimit)) break
        }
        return result
    }

    async recall(owner: ScopedViewer, project: GrowthProject, context: MemoryContext, text: string,
        mode: 'mcp' | 'auto' | 'check', embed?: Embed, signal?: AbortSignal,
        capture?: (hits: Candidate[], generation?: string) => void,
        options?: { sessionId?: string; epoch?: string; review?: boolean; limit?: number; check?: MemoryCheck; valid?: () => boolean;
            onDenied?: OnDenied; onReason?: (reason: MemoryMissReason | undefined) => void }) {
        const key = keyOf(owner)
        context = { ...context, sessionId: options?.sessionId }
        const allowed = (s: State) => (mode === 'mcp'
            ? mcpAllowed(s, false, options?.onDenied)
            : s.searchEnabled && (mode === 'check' || s.retrieval?.auto)) && (options?.valid?.() ?? true)
        const state = this.load(key)
        if (!allowed(state) || !MemoryOperationSchema.safeParse({ action: 'search', text }).success) return
        const policy = state.retrieval
        const current = () => {
            const next = this.load(key)
            return allowed(next) && policy?.generation === next.retrieval?.generation
        }
        const start = performance.now()
        const metrics = emptyMetrics()
        metrics.requests = 1
        let fallback = false
        const observation = mode === 'mcp' && options?.review && options.sessionId && !context.uncertain
            ? this.audits.begin(key, Date.now()) : undefined
        const trace: RecallTrace = { path: observation?.path }
        const audit = (hits: ReturnType<typeof hitOf>[], reason?: MemoryMissReason, ticket?: string) => {
            if (!observation) return
            observation.path.lead = trace.lead
            try {
                this.audits.record(key, observation, this.index, project, context, Date.now(), text, hits, reason, ticket)
            } catch { console.warn('[Growth] Search sample unavailable') }
        }
        const meter = (outcome: MemoryOutcome, reason?: MemoryMissReason, offered = 0) => {
            if (mode === 'check') return
            const at = Date.now()
            const write = () => {
                // Request counts, not candidate counts. A two-pass adaptive
                // lookup is one request. Cache hits and review leads bypass the funnel.
                metrics.elapsedMs = Math.round(performance.now() - start)
                metrics.local = Number(!!trace.local)
                metrics.semantic = Number(!!trace.semantic)
                metrics.retrieved = Number(!!(trace.local || trace.semantic))
                metrics.ranked = Number(!!trace.hasRank)
                metrics.judged = Number(!!trace.judged)
                metrics.passed = Number(!!trace.passed)
                metrics.returned = Number(outcome === 'hit' && !!trace.passed)
                metrics.leads = Number(outcome === 'hit' && !!trace.lead)
                metrics.unsupported = Number(!!trace.unsupported && !trace.passed)
                metrics.riskBlocked = Number(!!trace.riskBlocked)
                metrics.fusion = Number(!!trace.fused)
                metrics.reordered = Number(!!trace.reordered)
                metrics.fallback = Number(fallback)
                this.quality.count(key, mode, outcome, state.enabled ? text : undefined, fallback, at, reason, offered, metrics)
                if (!state.enabled || outcome === 'skipped' || outcome === 'duplicate' || outcome === 'budget' || reason === 'already_present') return
                const counts: ReviewCounts = outcome === 'hit' ? { [mode + 'Hit']: 1 }
                    : outcome === 'miss' ? { [mode + 'Miss']: 1 } : { error: 1 }
                if (offered) counts.candidates = offered
                if (reason === 'weak' || reason === 'mismatch' || reason === 'scope') counts[reason] = 1
                this.daily.retrieval(key, projectTarget(key, project, context), at, counts)
            }
            if (this.db.inTransaction) write()
            else this.db.transaction(write)()
        }
        const empty = (reason: MemoryMissReason) => {
            if (process.env.SHAPI_MEMORY_RECALL_DEBUG === '1') console.error(JSON.stringify({ text, mode, reason, trace }))
            options?.onReason?.(reason)
            const outcome = reason === 'skipped' || reason === 'budget' ? reason : 'miss'
            meter(outcome, reason)
            audit([], reason)
            if (mode === 'check' && options?.check) options.check.reason = reason
            const counts = options?.review && options.sessionId && trace.local !== undefined
                ? { local: trace.local, ranked: trace.ranked ?? 0, semantic: trace.semantic ?? 0 } : undefined
            return mode === 'mcp' ? { items: [], reason, ...(counts && { trace: counts }) } : { items: [] }
        }
        const unmatched = () => {
            if (trace.present) return empty('already_present')
            if (trace.unsupported) return empty('mismatch')
            if (!trace.local && !this.index.scoped(key, project, context, Date.now(), { limit: 1 }).length) return empty('scope')
            return empty(fallback ? 'semantic_unavailable' : trace.rejected ?? 'no_match')
        }
        const auto = mode !== 'mcp'
        const ranking = auto ? 'auto' : options?.sessionId && options.review ? 'review' : 'strict'
        // Experimental Fabric switch. Legacy retrieval remains the default;
        // enabling fabric routes the whole request through provider fan-out,
        // canonical revision checks and answerability gates.
        if (policy?.fabric && !signal?.aborted && !needsLiveData(text) && !(auto && isMemoryAcknowledgement(text))) {
            const fabricResult = await this.fabric.search({
                owner: key, project, context, query: text,
                mode: auto ? 'automatic_injection' : 'explicit_search',
                review: !!options?.review,
                limit: Math.min(options?.limit ?? (auto ? memoryRules.autoLimit : memoryRules.searchLimit), 8)
            }, signal, embed)
            if (!current()) return
            trace.local = fabricResult.providers.reduce((n, provider) => n + provider.hits.length, 0)
            trace.ranked = fabricResult.hits.length
            trace.hasRank = trace.local > 0
            trace.judged = true
            trace.passed = fabricResult.hits.length > 0
            const records = await Promise.all(fabricResult.hits.map(hit => this.fabric.fetch(key, hit.reference)))
            const values = records.filter((value): value is NonNullable<typeof value> => !!value)
                .map(value => ({ text: value.content, scope: value.scope, category: value.profile?.category }))
            if (!values.length) return empty('no_match')
            capture?.(values.map(value => ({ id: '', text: value.text, scope: value.scope })), policy.generation)
            meter('hit', undefined, values.length)
            if (mode === 'check') {
                if (options?.check) options.check.items = values.map(value => ({ id: '', text: value.text, scope: value.scope }))
                options?.onReason?.(undefined)
                return { items: values }
            }
            const ticket = ranking === 'review' ? crypto.randomUUID() : undefined
            options?.onReason?.(undefined)
            return { items: values.map(value => ({ text: value.text, scope: value.scope, ...(ticket ? { category: value.category } : {}) })),
                ...(ticket ? { ticket } : {}) }
        }
        const adaptive = policy?.backend === 'adaptive'
        if (signal?.aborted) { meter('timeout'); return }
        const mixed = !!policy && !adaptive && policy.backend !== 'local'
        const settings = effectiveMemorySettings(policy)
        const taskPlan = settings.taskPlanner ? planMemoryTask(text, project, context) : undefined
        const keywords = memoryKeywords(text, ranking, mixed, {
            identifiers: settings.exactIdentifierBoost ? taskPlan?.identifiers : undefined,
            terms: taskPlan?.ftsTerms
        })
        // Only MCP review may let an unquoted P0-P3 label reach semantic
        // retrieval. The downstream score/margin/topic gate is authoritative;
        // auto/check remain literal-only.
        const softPriority = ranking === 'review' && keywords.softPriorityIdentifier
        const requiredRetrieval = keywords.required && !softPriority
        const semanticQuery = taskPlan?.semanticQuery ?? text
        // Stopwords have no FTS entry. Only an explicit lookup may check the
        // bounded recent window for their literal spelling; never embed them.
        if (needsLiveData(text) || (auto && isMemoryAcknowledgement(text)) ||
            (!keywords.terms.length && (auto || !/[a-z\u3400-\u9fff]{2}/i.test(text)))
            || (adaptive && (skipSemanticQuery(text) || text.includes('〔SHAPI')))) {
            return empty('skipped')
        }
        const check = options?.check
        if (check) check.method = 'local'
        const preset = state.enabled && (!policy || policy.backend === 'local')
            ? this.daily.tuning.get(key, projectTarget(key, project, context).bucket, learningDay(Date.now())) : 'default'
        const cacheKey = mode === 'mcp' && options?.sessionId
            ? digest(key, project, context, options.sessionId, options.epoch, policy?.generation, ranking, preset, text) : undefined
        const cached = cacheKey && this.recentQueries.get(cacheKey)
        let hits: ReturnType<GrowthStore['ranked']> = []
        if (cached && cached.expires > Date.now()) {
            const allowed = this.index.scoped(key, project, context, Date.now(), { ids: cached.ids })
            hits = cached.ids.flatMap(id => {
                const item = allowed.find(n => n.id === id)
                return item ? [hitOf(item)] : []
            })
            if (hits.length) {
                metrics.cached = 1
                trace.lead = cached.lead
                if (trace.path) trace.path.cached = true
            }
        }
        if (!hits.length) {
            metrics.lookups = 1
            if (!mixed || requiredRetrieval) hits = this.ranked(key, project, context, text, Date.now(), ranking, trace, keywords, preset)
            if (policy && policy.backend !== 'local' && !requiredRetrieval && !hits.length && !trace.unsupported) {
                const result = await this.gateway.search({ owner: key, backend: policy.backend, project, context,
                    text: semanticQuery, embed, current: () => !!current(), signal })
                fallback = result.status === 'fallback'
                if (!current()) {
                    if (this.load(key).searchEnabled) meter('interrupted')
                    return
                }
                if (signal?.aborted) { meter('timeout'); return }
                if (check) check.method = fallback ? 'fallback' : adaptive ? 'semantic' : 'mixed'
                if (result.source) metrics[result.source]++
                if (result.embedding) metrics[result.embedding]++
                if (mixed || result.scores.size) {
                    const now = Date.now()
                    const { lexical, vectors } = this.pool(key, project, context, now, keywords, auto, result, adaptive)
                    const semanticKeywords = softPriority ? { ...keywords, required: false } : keywords
                    let candidates = rankCandidates(lexical, vectors, text, semanticKeywords, auto, now, trace, this.index.fts, preset)
                    if (this.reranker && ranking === 'review' && !fallback && this.index.fts && lexical && vectors?.scores.size) {
                        const batch = candidates.length > 1
                            ? rerankPool(lexical, vectors, text, keywords).filter(n => candidates.includes(n)) : []
                        if (batch.length < 2) metrics.rerankSkipped++
                        else {
                            const order = await this.reranker.order(text, batch, metrics, signal)
                            if (!current()) return
                            if (signal?.aborted) { meter('timeout'); return }
                            // Recheck the entire bounded pool, including unscored
                            // slots. Never promote a runner-up on edit or revocation.
                            const refs = new Map([...lexical, ...vectors.notes.values()].map(n => [n.id, n.revision]))
                            const visible = this.index.scoped(key, project, context, Date.now(), { ids: [...refs.keys()] })
                            if (visible.length !== refs.size || visible.some(n => refs.get(n.id) !== n.revision)) {
                                meter('interrupted')
                                return
                            }
                            if (order) candidates = orderSupported(candidates, order, trace)
                        }
                    }
                    hits = this.select(candidates, auto, text, trace)
                }
            }
        }
        if (!hits.length) {
            if (mode !== 'check') capture?.(hits, policy?.generation)
            return unmatched()
        }
        if (mode === 'check') {
            const items = hits.map(({ id, text, scope }) => ({ id, text, scope }))
            if (check) check.items = items
            options?.onReason?.(undefined)
            return { items }
        }
        const ticket = ranking === 'review' ? crypto.randomUUID() : undefined
        const response = (values: typeof hits) => ({
            items: values.map(({ text, scope, category }) => ({ text, scope, ...(ticket ? { category } : {}) })),
            ...(ticket ? { ticket, ...(trace.lead && { reviewOnly: true as const }) } : {})
        })
        if (mode === 'mcp') {
            if (cacheKey && (!cached || cached.expires <= Date.now())) {
                if (this.recentQueries.size >= 64) this.recentQueries.delete(this.recentQueries.keys().next().value!)
                this.recentQueries.set(cacheKey, { owner: key, expires: Date.now() + memoryRules.cacheMs, ids: hits.map(hit => hit.id), lead: trace.lead })
            }
            // Recency suppresses unsolicited injection only. Explicit lookup may need the same
            // note after context compaction. Keep ranking, in-response deduplication and caps.
            const cap = mixed && ranking === 'review' ? memoryRules.reviewLimit : memoryRules.searchLimit
            const limit = Math.min(cap, options?.limit ?? cap)
            const selected: typeof hits = []
            for (const hit of hits) {
                if (estimateTokens(JSON.stringify(response([...selected, hit]))) <= memoryRules.maxTokens) selected.push(hit)
                if (selected.length === limit) break
            }
            if (!selected.length) return empty('budget')
            hits = selected
        }
        capture?.(hits, policy?.generation)
        options?.onReason?.(undefined)
        // The aggregate and up to five counters share a single commit.
        this.db.transaction(() => {
            meter('hit', undefined, mode === 'mcp' ? hits.length : 0)
            for (const hit of hits) this.db.query(`UPDATE memory_notes SET body=json_set(body,'$.recalls',
                coalesce(json_extract(body,'$.recalls'),0)+1
                ${mode === 'mcp' ? ", '$.offered', coalesce(json_extract(body,'$.offered'),0)+1, '$.firstOfferedAt', coalesce(json_extract(body,'$.firstOfferedAt'),?), '$.lastOfferedAt', ?" : ''})
                WHERE owner=? AND id=?`).run(...(mode === 'mcp' ? [Date.now(), Date.now()] : []), key, hit.id)
        })()
        if (ticket) {
            if (this.reviews.size >= 256) this.reviews.delete(this.reviews.keys().next().value!)
            this.reviews.set(ticket, { owner: key, audience: audience(project.machineId, context, options?.epoch ?? ''),
                phrase: state.enabled ? benchmarkPhrase(text) : undefined,
                refs: hits.map(({ id, revision }) => ({ id, revision })), until: Date.now() + 600_000 })
        }
        audit(hits, undefined, ticket)
        return response(hits)
    }

    hasMessage(sid: string, id: string) {
        return !!this.db.query('SELECT 1 FROM messages WHERE session_id=? AND local_id=?').get(sid, id)
    }

    enqueue<T>(plan: InjectionPlan, sid: string, id: string, input: string, insert: (value: string) => T) {
        return this.db.transaction(() => {
            // A retry must return the original bytes, not consume a new quote or reserve another slot.
            if (this.hasMessage(sid, id)) return insert(input)
            // A native receipt can be handed to its managed mirror. Only that
            // receipt, never a live candidate list, may cross session ids.
            if (sid !== plan.sessionId && (plan.path || plan.candidates || plan.remember || !plan.ticket)) return insert(input)
            if (plan.remember && plan.path === plan.context?.path && plan.context && !plan.context.uncertain) {
                const result = insert(input)
                const intent = exactMemory(input)
                const state = intent && this.load(keyOf(plan.owner))
                if (intent && state?.enabled) {
                    const owner = keyOf(plan.owner)
                    const at = Date.now()
                    const target = state.searchEnabled
                        ? projectTarget(owner, { machineId: plan.machineId, path: plan.context.path }, plan.context) : undefined
                    if (this.intents.stage(owner, sid, id, plan.machineId, plan.context, intent.text,
                        plan.epoch ?? '', intent.scope, at, target?.bucket) && target) {
                        this.daily.record(owner, target, at, { directives: 1 })
                    }
                }
                return result
            }
            const value = this.reserve(plan, 's:' + sid, id, input)
            return insert(value)
        })()
    }

    native(plan: InjectionPlan, id: string, input: string) {
        const channel = nativeChannel(plan.owner.namespace, plan.machineId, plan.sessionId)
        this.db.transaction(() => this.reserve(plan, channel, id, input))()
    }

    private reserve(plan: InjectionPlan, channel: string, localId: string, input: string) {
        const { sessionId, machineId, path, context, ticket } = plan
        const owner = keyOf(plan.owner)
        const state = this.load(owner)
        if (!state.searchEnabled) return input
        const policy = state.retrieval
        const ledger = this.costs.injections
        const active = (id: string) => {
            const item = this.index.find(owner, id)
            if (item && item.state === 'active' && item.useful !== false && (!item.expiresAt || item.expiresAt > Date.now())
                && GrowthTextSchema.safeParse(item.text).success) return item
            return undefined
        }
        if (ticket && channel.startsWith('s:') && !path &&
            ledger.handoff(owner, nativeChannel(plan.owner.namespace, machineId, sessionId),
                channel, plan.epoch ?? '', localId, input)) return input
        let manual
        if (ticket && input.length <= 65536) {
            const claim = ledger.quote(owner, ticket, machineId, sessionId, path)
            const item = claim && active(claim.id)
            if (claim && item && item.revision === claim.revision) {
                const span = ['项目经验，仅供参考', 'Project reference only'].map(label =>
                    '\n\n〔SHAPI · ' + label + '〕' + item.text).find(value => input.endsWith(value))
                if (span) manual = { ticket, span, note: { id: item.id, text: item.text, scope: item.scope ?? 'project' } }
            }
        }
        const auto = channel.startsWith('s:') && policy?.auto && !input.trimStart().startsWith('/')
        if (!manual && !auto) return input
        const candidates = !manual && auto && policy?.generation === plan.generation && path && context
            ? (plan.candidates ?? []).filter(note => {
                const current = active(note.id)
                return current?.text === note.text && matchesScope(current, { machineId, path }, { ...context, sessionId })
            }) : []
        return ledger.reserve({ owner, channel, epoch: plan.epoch ?? '', localId, input, candidates, manual,
            budget: policy?.budget ?? memoryRules.defaultBudget })
    }

    learningPolicy(owner: ScopedViewer, tools = false, now = Date.now()): LearningPolicy {
        const key = keyOf(owner)
        const state = this.load(key)
        const rules = state.enabled ? state.night?.evolution?.rules ?? [] : []
        const capability = tools && state.enabled ? this.capabilityLearning.state(key) : undefined
        return { enabled: state.enabled, rules: rules.filter(r => r.domain !== 'habit' && (r.domain === 'tool') === tools && liveRule(r.last, now)),
            ...(capability && { capability }) }
    }

    feedbackSignal(owner: ScopedViewer, input: BrowserLearning | (NonNullable<ToolLearning['signal']> & { domain: 'tool' })
        | { domain: 'automation'; id: string; slot: 'schedule' | 'event'; choice: AutomationConfig['kind'] | 'review' | 'pipeline.failed'; positive: boolean; at: number },
        now = Date.now()) {
        const key = keyOf(owner)
        const state = this.load(key)
        const proof = input.domain === 'tool' ? input.source === 'cli' ? 'verified' : 'reported'
            : input.domain === 'automation' ? 'verified' : 'observed'
        const source = input.domain === 'tool' ? 'tool' : input.domain === 'automation' ? 'automation' : 'browser'
        if (state.enabled && input.domain === 'tool' && input.capability && input.at > state.since && input.at <= now + 30_000 && input.at >= now - 86_400_000) {
            this.capabilityLearning.record(key, input.capability, input.positive, input.at, input.id, now)
        }
        if (input.domain === 'tool') {
            const { capability: _capability, ...event } = input
            return state.enabled && this.evolution.recordEvent(key, { ...event, id: learningId(input.id), source, evidence: proof }, now, state.since, state.night?.evolution?.rules)
        }
        return state.enabled && this.evolution.recordEvent(key, { ...input, id: learningId(input.id), source, evidence: proof }, now, state.since, state.night?.evolution?.rules)
    }

    execution(owner: ScopedViewer, sessionId: string, project: string, item: TaskOutcome, failure: FailureType | undefined, now: number) {
        const key = keyOf(owner)
        const state = this.load(key)
        return state.enabled && this.evolution.recordEvent(key, { ...item, domain: 'task', source: 'task', evidence: 'verified', failure,
            slot: project + ':' + item.slot, id: learningId(JSON.stringify([sessionId, item.id, item.choice])) }, now, state.since, state.night?.evolution?.rules)
    }

    learningEnabled(owner: ScopedViewer) {
        return this.load(keyOf(owner)).enabled
    }

    capabilityReviewTask(now = Date.now()) {
        for (const owner of this.capabilityLearning.pendingOwners(now)) {
            const candidate = this.capabilityLearning.pending(owner, now)
            if (!candidate) continue
            const parsed = JSON.parse(owner) as [string, string, number]
            const scope: ScopedViewer = { namespace: parsed[0], workspaceId: parsed[1], userId: parsed[2] }
            if (!this.load(owner).enabled) continue
            if (!this.capabilityLearning.claim(owner, candidate.id, now)) continue
            return { owner: scope, candidate }
        }
        return undefined
    }

    capabilityDecision(owner: ScopedViewer, id: string, decision: 'approve' | 'reject', reason: string, now = Date.now()) {
        if (!this.load(keyOf(owner)).enabled) return false
        return this.capabilityLearning.decide(keyOf(owner), id, decision, reason, now)
    }

    pendingInventory(owner: ScopedViewer, machineId: string, input: MemoryRequest, page: number, onDenied: OnDenied, now = Date.now()) {
        const { sessionId, context, request } = input
        if (request.action !== 'search' || !input.review || !sessionId || context.uncertain) {
            onDenied('memory_session_unavailable')
            return
        }
        const key = keyOf(owner)
        const state = this.load(key, true)
        if (!mcpAllowed(state, false, onDenied)) return
        const pending: StoredItem[] = []
        const inventory = this.index.inventory(key, { machineId, path: context.path }, { ...context, sessionId }, now, pending)
        return pendingInventoryReport(pending, page, request.limit, now, state, inventory.truncated)
    }

    mcp(owner: ScopedViewer, machineId: string, input: MemoryRequest, now = Date.now(), epoch = '', onDenied?: OnDenied) {
        // Inventory needs no write lock, metrics, feedback ticket or embeddings.
        if (input.request.action === 'inventory') return this.submit(owner, machineId, input, now, epoch, onDenied)
        return this.db.transaction(() => this.submit(owner, machineId, input, now, epoch, onDenied)).immediate()
    }

    private submit(owner: ScopedViewer, machineId: string, { context: source, request, sessionId }: MemoryRequest, now: number, epoch: string, onDenied?: OnDenied) {
        const state = this.load(keyOf(owner))
        if (!mcpAllowed(state, request.action === 'save' || request.action === 'suggest', onDenied)) return
        const context: MemoryContext = { ...source, sessionId }
        const project = { machineId, path: context.path }
        if (request.action === 'inventory') {
            if (!sessionId || context.uncertain) {
                onDenied?.(context.uncertain ? 'memory_context_uncertain' : 'memory_session_unavailable')
                return
            }
            return { inventory: this.index.inventory(keyOf(owner), project, context, now) }
        }
        if (request.action === 'search') {
            return { items: this.ranked(keyOf(owner), project, context, request.text, now).map(({ text, scope }) => ({ text, scope })) }
        }
        const key = keyOf(owner)
        if (request.action === 'feedback') {
            const review = this.reviews.get(request.ticket)
            const invalid = () => { onDenied?.('memory_feedback_invalid'); return undefined }
            if (request.resolution && request.resolution !== 'unresolved' && !request.decisions.includes('used')) return invalid()
            if (!sessionId || !review || review.owner !== key || review.until <= now ||
                review.audience !== audience(machineId, context, epoch) || review.refs.length !== request.decisions.length) return invalid()
            const notes = this.index.scoped(key, project, context, now, { ids: review.refs.map(ref => ref.id) })
            if (!review.refs.every(ref => notes.some(n => n.id === ref.id && n.revision === ref.revision))) return invalid()
            const counts = new Map<typeof request.decisions[number], number>()
            const target = state.enabled ? projectTarget(key, project, context) : undefined
            let promotedCandidates = 0
            for (const [i, value] of request.decisions.entries()) {
                counts.set(value, (counts.get(value) ?? 0) + 1)
                const item = notes.find(n => n.id === review.refs[i].id)!
                const previous = structuredClone(item)
                if (target && review.phrase && value !== 'skipped') {
                    this.daily.benchmark.record(key, target.bucket, now, review.phrase, item, value === 'used')
                }
                if (target && item.learned && value !== 'skipped') {
                    const today = learningDay(now)
                    if (value === 'used' || (today !== item.rejectedDay && today !== learningDay(item.lastAdoptedAt ?? 0))) {
                        item.rejectedDays = value === 'used' ? 0 : (item.rejectedDays ?? 0) + 1
                        item.rejectedDay = today
                    }
                }
                if (value === 'used') {
                    item.adopted = (item.adopted ?? 0) + 1
                    item.lastAdoptedAt = now
                    if (item.candidate) {
                        // First real use promotes a quarantined observation.
                        // Keep it project-scoped and rolling; never broaden its
                        // scope as a side effect of feedback.
                        item.candidate = false
                        item.learned = true
                        item.useful = true
                        item.lifetime = 'rolling'
                        item.expiresAt = now + memoryRules.night.lifetimeDays * day
                        item.revision++
                        promotedCandidates++
                    }
                } else if (value === 'skipped') {
                    item.skipped = (item.skipped ?? 0) + 1
                } else {
                    item.irrelevant = (item.irrelevant ?? 0) + 1
                    if (item.candidate && item.irrelevant >= memoryRules.night.candidateMaxIrrelevant) {
                        // Two explicit negative decisions are enough to forget
                        // a quarantined item. The audit row remains available
                        // through the normal ignored-memory retention window.
                        item.state = 'ignored'
                        item.candidate = false
                        item.queuedAt = now
                        item.revision++
                    }
                }
                this.index.put(key, item, previous)
            }
            if (promotedCandidates) this.db.query(`UPDATE project_growth SET body=json_set(body,
                '$.night.candidatePromoted',coalesce(json_extract(body,'$.night.candidatePromoted'),0)+?)
                WHERE owner=?`).run(promotedCandidates, key)
            for (const [value, count] of counts) this.quality.decision(key, value, now, count)
            this.quality.feedback(key, request.resolution, now)
            this.audits.feedback(key, request, now)
            if (target) this.daily.record(key, target, now, Object.fromEntries(counts))
            this.reviews.delete(request.ticket)
            return { recorded: true }
        }
        const deny = (reason: 'memory_write_rejected' | 'memory_save_changed' | 'memory_queue_full') => {
            this.quality.write(key, reason, now)
            if (state.searchEnabled) this.daily.record(key, projectTarget(key, project, context), now, { rejected: 1 })
            onDenied?.(reason)
            return undefined
        }
        const scope = request.scope ?? 'project'
        if (scope === 'session' && !sessionId) return deny('memory_write_rejected')
        const record = <T extends 'created' | 'existing' | 'replayed' | MemoryPendingReason>(code: T): T => {
            this.quality.write(key, code, now)
            if (state.searchEnabled && (code === 'existing' || code === 'replayed')) {
                this.daily.record(key, projectTarget(key, project, context), now, { duplicate: 1 })
            }
            return code
        }
        let reason: MemoryPendingReason = request.action === 'suggest' ? 'suggestion' : 'external'
        if (request.action === 'save' && sessionId) {
            if (context.uncertain) return deny('memory_write_rejected')
            const receipt = this.intents.receipt(key, sessionId, machineId, context, request.text, now, epoch, scope)
            if (receipt.reason) {
                reason = receipt.reason
            } else {
                if (receipt.saved) {
                    const note = this.index.find(key, receipt.saved)
                    if (!note || note.state !== 'active' || note.text !== request.text || note.scope !== scope ||
                        note.useful === false || (note.expiresAt && note.expiresAt <= now) || !matchesScope(note, project, context)) {
                        return deny('memory_save_changed')
                    }
                    return { saved: true, scope, reason: record('replayed') }
                }
                const binding = bindScope(scope, context)
                if (!binding) return deny('memory_write_rejected')
                const fingerprint = notePrint(binding, machineId, request.text)
                const [existing] = this.index.read(key, "fingerprint=? AND state='active' AND (expires IS NULL OR expires>?)",
                    [fingerprint, now], 1)
                if (existing?.text === request.text) {
                    if (existing.useful === false) return deny('memory_save_changed')
                    receipt.consume(existing.id)
                    return { saved: true, scope, reason: record('existing') }
                }
                let saved = ''
                reason = 'review_required'
                const ok = this.apply(owner, { action: 'remember', scope, ...(scope === 'global' ? {} : { project }),
                    ...(scope === 'session' ? { sessionId } : {}), profile: request.profile, text: request.text }, now, context,
                    result => { reason = result.review.conflict ? 'conflict' : 'similar' }, {
                        sessionId, record: id => { saved = id }, full: () => { reason = 'capacity' }
                    })
                if (ok && saved) {
                    receipt.consume(saved)
                    return { saved: true, scope, reason: record('created') }
                }
                // Conflicts and similar notes must pass ordinary review, never replace.
            }
        }
        let full = false
        const ok = this.apply(owner, {
            action: 'observe', project, source: 'mcp', sessionId: sessionId ?? 'mcp', profile: request.profile,
            requestedScope: request.scope, recommendedScope: request.action === 'suggest' ? scope : undefined,
            onQueueFull: () => { full = true },
            observations: [{
                event: digest(calendar(now), request.text, scope, context.repository), at: now, kind: 'lesson', text: request.text
            }]
        }, now, context)
        if (!ok) return deny(full ? 'memory_queue_full' : 'memory_write_rejected')
        // Never claim a submission is pending if an event was skipped or the queue trimmed it.
        const fingerprint = suggestionPrint(project, request.text, request.scope, sessionId, context)
        const [note] = this.index.read(key, "state='pending' AND fingerprint=?", [fingerprint], 1)
        if (!note) return deny('memory_write_rejected')
        const canReview = (request.action === 'save' || sessionId) && note.source === 'mcp' && (!sessionId || note.sessionId === sessionId)
        return { pending: true, reason: record<MemoryPendingReason>(reason), ...(canReview && { reviewId: note.id }) }
    }

    pendingReview(owner: ScopedViewer, id: string) {
        const key = keyOf(owner)
        if (!this.load(key).enabled) return
        const note = this.index.find(key, id)
        return note?.source === 'mcp' && note.state === 'pending' ? publicItem(note) : undefined
    }

    // At most one Runner lookup per qualifying turn. Never resolve old or duplicate observations.
    needsDiscoveryContext(owner: ScopedViewer, action: Observation, now: number) {
        const proof = action.observations.find(o => currentObservation(o, action.current?.event, now) && reusableResult(o))
        if (proof) {
            const state = this.load(keyOf(owner))
            if (state.enabled && proof.at > state.since && !state.events.includes(observedKey(action, proof))) return true
        }
        if (!action.current?.direct) return false
        const o = action.observations.find(row => row.kind === 'preference' && currentObservation(row, action.current?.event, now))
        if (!o || ignoreObservation(o)) return false
        const key = keyOf(owner)
        const state = this.load(key)
        if (!state.enabled || o.at <= state.since || state.events.includes(observedKey(action, o))) return false
        const prior = this.index.read(key, 'fingerprint=?', [fingerprintOf(action.project, o)], 1)[0]
        if (prior && (prior.state !== 'pending' || prior.source === 'mcp' || prior.revision !== 1 || prior.text !== o.text)) return false
        return confidence(o, true, prior?.directAt) === 'auto'
    }

    private consider(key: string, state: State, item: StoredItem, observation: GrowthObservation, direct: boolean,
        context: MemoryContext | undefined, now: number, result: Discovery) {
        const grade = confidence(observation, direct, item.directAt)
        if (grade === 'repeatable') item.directAt ??= observation.at
        const binding = context?.path === item.project.path ? bindScope('project', context) : undefined
        const recent = (state.automatic ?? []).filter(row => calendar(row.at) >= calendar(now - 6 * day))
        if (grade === 'auto' && binding && context && recent.filter(row => calendar(row.at) === calendar(now)).length < 8) {
            const candidate: StoredItem = { ...item, ...binding, ...validity('rolling', now), state: 'active', learned: true, revision: item.revision + 1 }
            const existing = this.index.scoped(key, item.project, context, now, { terms: memoryQueryTerms(item.text), limit: 48 })
            if (existing.some(other => comparable(other.text) === comparable(item.text))) return
            const conflict = !!this.index.conflict(key, candidate) || !!this.index.similar(key, candidate, now)
                || existing.some(other => relatedRule(item.text, other.text))
            if (!conflict && this.index.canAddRolling(key, candidate)) {
                Object.assign(item, candidate)
                delete item.queuedAt
                state.automatic = [{ id: item.id, at: now }, ...recent].slice(0, 56)
                result.autoSaved = true
            }
        }
    }

    apply(owner: ScopedViewer, action: GrowthAction | (Omit<Extract<GrowthAction, { action: 'observe' }>, 'source'>
        & { source: 'mcp'; profile?: MemoryProfile; requestedScope?: MemoryScope; recommendedScope?: GrowthItem['recommendedScope']; onQueueFull?: () => void }), now = Date.now(), context?: MemoryContext,
        review?: (result: Extract<GrowthSaveResult, { ok: false }>) => void,
        receipt?: { sessionId: string; record: (id: string) => void; full: () => void }, discovery?: Discovery): boolean {
        return this.db.transaction(() => {
            const ownerKey = keyOf(owner)
            const state = this.load(ownerKey)
            if (action.action === 'clear' || (action.action === 'enable' && !action.enabled)) {
                this.audits.clear(ownerKey)
                this.pause(owner, state, now)
            }
            if ('id' in action) state.items = this.index.read(ownerKey, 'id=?', [action.id], 1)
            if (action.action === 'observe') {
                if (!state.enabled) return false
                if (state.searchEnabled && action.source === 'managed' && action.replies) {
                    this.quality.sample(ownerKey, action.sessionId, action.replies, state.since, now)
                }
                if (action.source !== 'mcp' && action.outcomes?.length) {
                    const project = projectHash('sha256').update(JSON.stringify([action.project.machineId, action.project.path])).digest('hex')
                    for (const item of action.outcomes) {
                        this.evolution.recordEvent(ownerKey, { ...item, domain: 'task', source: 'task', evidence: 'reported', slot: project + ':' + item.slot,
                            id: learningId(JSON.stringify([action.sessionId, item.id, item.choice])) }, now, state.since)
                    }
                }
                if (!action.observations.length && !action.current?.suggestion) return true
                const prints = action.observations.map(o => action.source === 'mcp'
                    ? suggestionPrint(action.project, o.text, action.requestedScope, action.sessionId, context)
                    : fingerprintOf(action.project, o))
                const queue = this.index.read(ownerKey, "state='pending'", [], maxCandidates)
                const matches = this.index.read(ownerKey, `(state='ignored' OR (state='active' AND (expires IS NULL OR expires>?)))
                    AND fingerprint IN (SELECT value FROM json_each(?))`, [now, JSON.stringify(prints)], 24)
                state.items = [...queue, ...matches]
            }
            const before = structuredClone(state.items)
            const today = calendar(now)
            const report = () => {
                let entry = state.days.find(d => d.date === today)
                if (!entry) {
                    entry = { date: today, added: 0, approved: 0, ignored: 0, quotes: 0 }
                    state.days = [entry, ...state.days.filter(d => d.date >= calendar(now - 29 * day))].slice(0, 30)
                }
                return entry
            }
            if (action.action === 'clear') {
                // A still-open tab must not repopulate the erased history.
                this.quality.clear(ownerKey)
                this.daily.clear(ownerKey)
                delete state.reviewModel
                this.gateway.reset(ownerKey)
                this.vectors.reset(ownerKey)
                this.index.clear(ownerKey)
                this.costs.injections.clear(ownerKey)
                Object.assign(state, initial(), { night: undefined, automatic: undefined, retrieval: undefined, since: now, model: undefined, refinementUsage: undefined })
            } else if (action.action === 'enable') {
                // Search-only is valid. Learning without search is not. Never
                // expand an old single-feature grant to include the other one.
                if (action.feature === 'learning' && action.enabled && !state.searchEnabled) return false
                if (action.feature !== 'search' && action.enabled && !state.enabled) {
                    if (state.since) state.since = now
                    state.enabled = true
                }
                if (action.feature === 'nightly' && action.enabled && !state.retrieval) {
                    state.retrieval = { backend: 'local', auto: true, budget: 'balanced', settings: {
                        ...personalMemoryDefaults, backend: 'local', budget: 'balanced'
                    }, generation: crypto.randomUUID() }
                }
                if (action.feature !== 'learning' && !(action.feature === 'nightly' && !action.enabled) && state.searchEnabled !== action.enabled) {
                    state.searchEnabled = action.enabled
                    // Preserve the chosen backend and index, but invalidate in-flight replies.
                    if (state.retrieval) state.retrieval.generation = crypto.randomUUID()
                }
                if (!state.enabled && !state.since) state.since = now
                if (!state.searchEnabled || !state.enabled) delete state.reviewModel
            } else if (action.action === 'reviewModel') {
                if (!state.enabled || !state.searchEnabled || owner.userId !== 1) return false
                if (action.enabled) state.reviewModel ??= { namespace: owner.namespace, generation: crypto.randomUUID(), since: now }
                else delete state.reviewModel
            } else if (action.action === 'retrieval') {
                if (!state.searchEnabled || (action.backend === 'qdrant' && !this.vectors.available)) return false
                if (state.retrieval?.backend !== action.backend) {
                    this.gateway.reset(ownerKey)
                    this.vectors.reset(ownerKey)
                }
                const previous = effectiveMemorySettings(state.retrieval)
                state.retrieval = { backend: action.backend, auto: action.auto, fabric: action.fabric ?? state.retrieval?.fabric,
                    budget: action.budget ?? state.retrieval?.budget,
                    settings: { ...previous, ...action.settings, backend: action.backend, autoInject: action.auto,
                        budget: action.budget ?? previous.budget }, generation: crypto.randomUUID() }
            } else if (action.action === 'model') {
                if (!state.enabled) return false
                if (action.enabled) state.model ??= { namespace: owner.namespace, generation: crypto.randomUUID(), since: now }
                else delete state.model
            } else if (action.action === 'remember') {
                const binding = bindScope(action.scope, context && { ...context, sessionId: action.sessionId })
                if (!state.enabled || !binding) return false
                const project = action.project ?? { machineId: '-', path: '-' }
                const fingerprint = notePrint(binding, project.machineId, action.text)
                if (this.index.read(ownerKey, "fingerprint=? AND state='active' AND (expires IS NULL OR expires>?)",
                    [fingerprint, now], 1).length) return false
                state.items.unshift({
                    id: crypto.randomUUID(), revision: 1, state: 'active', fingerprint,
                    profile: action.profile, text: action.text, ...validity(action.lifetime ?? 'permanent', now, action.topic), kind: 'preference', project, ...binding, source: receipt ? 'mcp' : 'manual', sessionId: receipt?.sessionId ?? action.sessionId ?? '',
                    category: action.profile?.category ?? 'preference', memorySource: 'explicit',
                    contentHash: digest('memory-content', action.text), validFrom: now,
                    taskContext: context ? { repository: context.repository, directory: context.path } : undefined,
                    lastSeen: now, seen: 1, quotes: 0
                })
                receipt?.record(state.items[0].id)
                report().added++
                report().approved++
            } else if (action.action === 'observe') {
                if (!state.enabled) return false
                const { project, source, sessionId } = action
                let changed = false
                let candidate: { item: StoredItem; observation: GrowthObservation } | undefined
                for (const observation of action.observations) {
                    const { text, kind, at } = observation
                    if (source !== 'mcp' && ignoreObservation(observation)) continue
                    // A live MCP submission is stamped here after checking learning.
                    // It can share a millisecond with re-enabling; historical observations cannot.
                    if (at < state.since || (at === state.since && source !== 'mcp')
                        || at < now - 7 * day || at > now + 60_000) continue
                    const fingerprint = source === 'mcp'
                        ? suggestionPrint(project, text, action.requestedScope, sessionId, context)
                        : fingerprintOf(project, observation)
                    const key = observedKey(action, observation)
                    let item = state.items.find(i => i.fingerprint === fingerprint)
                    if (item?.source === 'mcp' && source !== 'mcp') continue
                    if (state.events.includes(key)) {
                        if (source === 'mcp' && item?.state !== 'pending') return false
                        continue
                    }
                    if (item) {
                        if (source === 'mcp' && item.state !== 'pending') return false
                        item.seen++
                        if (at > item.lastSeen) {
                            // Once a note is bound, later observations must never retarget its origin.
                            Object.assign(item, { lastSeen: at, ...(item.state === 'pending' && !item.scope && !item.recommendedScope ? { source, sessionId } : {}) })
                            if (item.state === 'pending') item.queuedAt = Math.max(at, item.queuedAt ?? 0)
                        }
                    } else {
                        if (source === 'mcp' && state.items.filter(i => i.source === 'mcp' && i.state === 'pending').length >= 24) {
                            action.onQueueFull?.()
                            return false
                        }
                        item = {
                            id: crypto.randomUUID(), revision: 1, state: 'pending', fingerprint,
                            // Keep suggestions local until approval. Pin a known Git origin
                            // for project suggestions so a changed checkout cannot retarget them.
                            ...(source === 'mcp' ? { profile: action.profile, recommendedScope: action.recommendedScope,
                                scope: action.recommendedScope ? undefined : action.requestedScope,
                                ...((action.requestedScope ?? 'project') === 'project' && context?.repository
                                    ? bindScope('project', context) : {}) } : {}),
                            text, kind, project, source, sessionId, category: kind === 'preference' ? 'preference' : kind === 'success' ? 'procedure' : 'fact',
                            memorySource: source === 'mcp' ? 'explicit' : 'observation', contentHash: digest('memory-content', text),
                            taskContext: context ? { repository: context.repository, directory: context.path } : undefined,
                            lastSeen: at, seen: 1, quotes: 0
                        }
                        state.items.unshift(item)
                        report().added++
                    }
                    if (item.state === 'pending' && item.revision === 1) {
                        if (discovery && source !== 'mcp' && currentObservation(observation, action.current?.event, now) &&
                            context?.path === project.path && item.lastSeen === at && item.text === text && reusableResult(observation)) {
                            const binding = bindScope('project', context)?.binding
                            if (binding) {
                                const session = digest(sessionId)
                                const prior = item.evidence
                                if (!prior || prior.binding !== binding || prior.at <= state.since) item.evidence = { session, binding, at }
                                else if (prior.session !== session && at - prior.at >= 60_000) prior.repeated = true
                            }
                        }
                        if (discovery && source !== 'mcp' && currentObservation(observation, action.current?.event, now)
                            && item.text === text && item.lastSeen === at && (!candidate || kind === 'preference')) {
                            candidate = { item, observation }
                        }
                        this.db.query('INSERT OR IGNORE INTO growth_sweep(day,owner) VALUES (?,?)')
                            .run(learningDay(at), keyOf(owner))
                    }
                    state.events.push(key)
                    changed = true
                }
                if (!changed) return true
                if (candidate && discovery) {
                    this.consider(ownerKey, state, candidate.item, candidate.observation, !!action.current?.direct, context, now, discovery)
                    if (discovery.autoSaved) report().approved++
                }
                state.events = state.events.slice(-1024)
            } else {
                const item = state.items.find(i => i.id === action.id)
                if (!item || item.revision !== action.revision) return false
                switch (action.action) {
                    case 'approve':
                    case 'edit': {
                        if (item.state !== (action.action === 'approve' ? 'pending' : 'active')) return false
                        // A text-only edit keeps the stored origin even when the
                        // original Runner is offline. Approvals always resolve anew.
                        const binding = !context && action.action === 'edit' && sharedProject(item) && item.scope === action.scope
                            ? { scope: item.scope, binding: item.binding }
                            : bindScope(action.scope, context && { ...context, sessionId: item.sessionId === 'mcp' ? undefined : item.sessionId })
                        if (!binding) return false
                        // Editing the text alone must not retarget a memory when
                        // origin changes or the project moves into a parent repo.
                        if (action.shareProject) {
                            if (action.action !== 'edit' || item.scope !== 'project' || action.scope !== 'project'
                                || !item.binding || sharedProject(item) || item.binding !== context?.root
                                || !context.repository || context.path !== item.project.path) return false
                        } else if (item.scope === action.scope && item.binding && item.binding !== binding.binding) return false
                        Object.assign(item, binding)
                        if (item.source === 'manual' || (item.source === 'mcp' && item.state === 'active')) {
                            const updated = notePrint(item, item.project.machineId, action.text)
                            if (this.index.read(ownerKey, "id!=? AND fingerprint=? AND state='active' AND (expires IS NULL OR expires>?)",
                                [item.id, updated, now], 1).length) return false
                            item.fingerprint = updated
                        }
                        const lifetime = action.lifetime ?? item.lifetime ??
                            (action.action === 'edit' ? 'permanent' : item.kind === 'preference' ? 'week' : 'rolling')
                        Object.assign(item, validity(lifetime, now, action.topic ?? item.topic))
                        delete item.queuedAt
                        if (action.action === 'edit' && item.text !== action.text) {
                            item.corrections = (item.corrections ?? 0) + 1
                            item.lastCorrectedAt = now
                        }
                        if (action.profile) item.profile = action.profile
                        item.text = action.text
                        item.memorySource = action.action === 'edit' ? 'correction' : item.memorySource ?? 'explicit'
                        item.contentHash = digest('memory-content', action.text)
                        item.validFrom = now
                        delete item.recommendedScope
                        item.state = 'active'
                        if (action.action === 'approve') report().approved++
                        break
                    }
                    case 'ignore':
                        if (item.state !== 'pending') return false
                        item.state = 'ignored'
                        item.queuedAt = now
                        report().ignored++
                        break
                    case 'revoke':
                        if (item.state !== 'active') return false
                        item.state = 'pending'
                        item.queuedAt = now
                        break
                    case 'restore':
                        if (item.state !== 'ignored') return false
                        item.state = 'pending'
                        item.queuedAt = now
                        break
                    case 'delete':
                        state.items = state.items.filter(i => i.id !== item.id)
                        break
                    case 'feedback':
                        if (!state.searchEnabled || item.state !== 'active') return false
                        item.useful = action.useful
                        if (item.candidate && action.useful) {
                            item.candidate = false
                            item.learned = true
                            item.lifetime = 'rolling'
                            item.expiresAt = now + memoryRules.night.lifetimeDays * day
                            if (state.night) state.night.candidatePromoted = (state.night.candidatePromoted ?? 0) + 1
                        } else if (item.candidate && !action.useful) {
                            item.irrelevant = (item.irrelevant ?? 0) + 1
                            if (item.irrelevant >= memoryRules.night.candidateMaxIrrelevant) {
                                item.state = 'ignored'
                                item.candidate = false
                                item.queuedAt = now
                            }
                        }
                        break
                    case 'quote':
                        if (!state.searchEnabled || item.state !== 'active' || item.useful === false || (item.expiresAt && item.expiresAt <= now) || !GrowthTextSchema.safeParse(item.text).success
                            || !matchesScope(item, action.project, context && { ...context, sessionId: action.sessionId })) return false
                        report().quotes++
                        item.quotes++
                        break
                }
                if (item.lifetime === 'rolling' && item.expiresAt && item.expiresAt > now &&
                    (action.action === 'quote' || (action.action === 'feedback' && action.useful))) {
                    item.expiresAt = now + rollingWindow
                }
                if (action.action !== 'quote' && action.action !== 'feedback') {
                    delete item.learned
                    delete item.evidence
                    if (state.automatic) state.automatic = state.automatic.filter(entry => entry.id !== action.id)
                }
                if (action.action !== 'quote') item.revision++
            }
            const activating = action.action === 'remember' || action.action === 'approve' || action.action === 'edit'
            if (activating) {
                const item = state.items[0]
                let old = this.index.conflict(ownerKey, item)
                if (old?.expiresAt && old.expiresAt <= now) old = undefined
                const decision = action.decision
                const candidate = old ?? (review || decision ? this.index.similar(ownerKey, item, now) : undefined)
                if (decision) {
                    if (!candidate || candidate.id !== decision.id || candidate.revision !== decision.revision) return false
                    if (decision.mode !== 'replace' && old) return false
                    if (decision.mode === 'merge') {
                        const text = mergeMemoryText(candidate.text, item.text)
                        if (!text) return false
                        item.text = text
                        const collision = this.index.conflict(ownerKey, item)
                        if (collision && collision.id !== candidate.id) return false
                        if (item.source === 'manual') {
                            item.fingerprint = notePrint(item, item.project.machineId, text)
                            if (this.index.read(ownerKey, "id NOT IN (?,?) AND fingerprint=? AND state='active'",
                                [item.id, candidate.id, item.fingerprint], 1).length) return false
                        }
                    }
                    if (decision.mode !== 'keep') old = candidate
                } else if (candidate) {
                    review?.({ ok: false, review: { id: candidate.id, revision: candidate.revision,
                        text: candidate.text, conflict: !!old } })
                    return false
                }
                if (!this.index.hasRoom(ownerKey, item, old)) {
                    receipt?.full()
                    return false
                }
                if (old) {
                    old.state = 'ignored'
                    old.queuedAt = now
                    old.revision++
                    this.index.put(ownerKey, old)
                }
            }
            if (!state.enabled) this.db.query('DELETE FROM growth_sweep WHERE owner=?').run(ownerKey)
            if (action.action === 'edit' && before[0].text !== action.text) this.quality.decision(ownerKey, 'corrected', now)
            if (action.action === 'clear' || (action.action === 'enable' && !action.enabled)) {
                for (const [ticket, review] of this.reviews) if (review.owner === ownerKey) this.reviews.delete(ticket)
            }
            if (state.enabled && state.searchEnabled) {
                if (action.action === 'observe') {
                    const added = state.items.length - before.length
                    if (added > 0 || discovery?.autoSaved) {
                        this.daily.record(ownerKey, projectTarget(ownerKey, action.project, context), now, {
                            ...(added > 0 && { added }), ...(discovery?.autoSaved && { approved: 1 })
                        })
                    }
                } else if (activating || action.action === 'ignore') {
                    const item = state.items[0]
                    const counts = action.action === 'edit' ? (before[0].text !== action.text ? { corrected: 1 } : {})
                        : action.action === 'ignore' ? { ignored: 1 } : action.action === 'approve' ? { approved: 1 } : { approved: 1, added: 1 }
                    const target = (item.scope === 'directory' || item.scope === 'session') && context
                        ? projectTarget(ownerKey, item.project, context) : itemTarget(ownerKey, item)
                    this.daily.record(ownerKey, target, now, counts)
                }
            }
            this.save(ownerKey, state, before)
            if (activating && state.items[0].lifetime === 'rolling') this.index.trimRolling(ownerKey, state.items[0], now)
            if (activating || action.action === 'ignore') this.index.trimQueue(ownerKey, 'ignored')
            if (action.action === 'observe' || action.action === 'revoke' || action.action === 'restore') {
                this.index.trimQueue(ownerKey, 'pending')
            }
            return true
        }).immediate()
    }
}
