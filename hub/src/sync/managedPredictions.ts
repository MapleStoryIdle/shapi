import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { createHash } from 'node:crypto'
import { localPrediction, predictionCodexData, recentPredictionReply, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol'
import type { PredictionActivity, PredictionPrefetch, PromptPrediction, PromptPredictionInput } from '@hapi/protocol/schemas'
import { extractMessageEventType } from '../notifications/eventParsing'
import type { Store } from '../store'
import { predictPrompt } from './promptPrediction'
import type { Session, SyncEngine, SyncEvent } from './syncEngine'

type Engine = Pick<SyncEngine, 'getSessionByNamespace' | 'getMachineByNamespace' | 'generateText' | 'subscribe' | 'projectMemoryContext'>
type Entry = {
    namespace: string
    workspaceId: string
    userId: number
    machineId: string
    sessionId?: string
    learningProject?: string
    useMemories?: boolean
    valid: () => boolean
    mode: PromptPredictionInput['mode']
    style: PromptPredictionInput['style']
    projects: boolean
    controller: AbortController
    result: Promise<PromptPrediction | null>
    prefetched: boolean
    settled: boolean
    expires: number
}

function turnKey(namespace: string, machineId: string, input: PromptPredictionInput) {
    const target = input.managed
    if (!target && !input.opaqueTurn) return
    return JSON.stringify([
        namespace, input.workspaceId, input.userId, machineId,
        target ? ['managed', target.sessionId, target.replyId] : ['on-demand', input.opaqueTurn],
        input.mode, input.style, input.rememberProject, input.learningProject, !!input.useMemories, input.memoryPath
    ])
}

function managedMachine(session?: Session) {
    const meta = session?.metadata
    if (!meta?.machineId || meta.monitorSession || meta.controlOwner === 'external'
        || meta.lifecycleState === 'imported' || meta.lifecycleState === 'archived'
        || session?.agentState?.controlledByUser === true
        || (meta.startedBy === 'terminal' && meta.controlOwner !== 'shapi' && session?.agentState?.controlledByUser !== false)) return
    return meta.machineId
}

export class ManagedPredictions {
    private readonly probes = new Map<string, ReturnType<Engine['projectMemoryContext']>>()

    // One bounded Runner lookup per active path; never queue more work for a stale turn.
    private async memories(namespace: string, machineId: string, input: PromptPredictionInput, signal: AbortSignal) {
        const sid = input.managed?.sessionId
        const pathOf = () => {
            if (!sid) return input.memoryPath
            const session = this.engine.getSessionByNamespace(sid, namespace)
            return managedMachine(session) === machineId ? session?.metadata?.path : undefined
        }
        const path = pathOf()
        const query = input.context.filter(row => row.role === 'user').at(-1)?.text.trim().slice(0, 200)
        const owner = { namespace, workspaceId: input.workspaceId, userId: input.userId }
        if (!path || !query || signal.aborted || !this.store.growth.canSearch(owner, true)) return
        const key = JSON.stringify([namespace, machineId, path])
        let probe = this.probes.get(key)
        if (!probe) {
            if (this.probes.size >= AGENT_REQUEST_LIMIT) return
            probe = this.engine.projectMemoryContext(namespace, machineId, path).finally(() => this.probes.delete(key))
            this.probes.set(key, probe)
        }
        const context = await probe
        if (!context || signal.aborted || path !== pathOf()) return
        const match = this.store.growth.draftMemories(owner, { machineId, path }, { ...context, sessionId: sid }, query)
        return match && { references: match.references, current: () => path === pathOf() && match.current() }
    }
    // A persisted opt-in is not evidence that the operator is still present.
    private readonly activity = new Map<string, number>()
    private readonly entries = new Map<string, Entry>()
    private readonly stopped = new Map<string, string>()
    private readonly scheduled = new Map<string, ReturnType<typeof setTimeout>>()
    private readonly unsubscribe: () => void

    constructor(private readonly store: Store, private readonly engine: Engine) {
        this.unsubscribe = engine.subscribe(event => this.onEvent(event))
    }

    get usage() {
        return this.store.predictionUsage
    }

    get learning() {
        return this.store.predictionLearning
    }

    forget(namespace: string, viewer: { workspaceId: string; userId: number }, project?: string) {
        for (const [key, entry] of this.entries) {
            if (entry.namespace === namespace && entry.workspaceId === viewer.workspaceId
                && entry.userId === viewer.userId && (!project || entry.learningProject === project)) this.remove(key)
        }
        return this.learning.feedback(namespace, viewer, { action: 'forget', project })
    }

    private activityKey(ns: string, viewer: Pick<PredictionActivity, 'workspaceId' | 'userId'>, sessionId: string) {
        return JSON.stringify([ns, viewer.workspaceId, viewer.userId, sessionId])
    }

    touch(ns: string, signal: PredictionActivity, now = Date.now()) {
        const key = this.activityKey(ns, signal, signal.sessionId)
        if (signal.state === 'typing') this.activity.delete(key)
        else if (signal.state === 'active') {
            this.activity.delete(key)
            this.activity.set(key, now + 300_000)
            if (this.activity.size > 2048) this.activity.delete(this.activity.keys().next().value!)
        } else if (this.activity.has(key)) {
            // Leaving the chat never renews the lease. Allow a short tab switch.
            this.activity.set(key, Math.min(this.activity.get(key)!, now + 30_000))
        }
    }

    configure(namespace: string, options: PredictionPrefetch) {
        this.store.predictionPreferences.set(namespace, options)
        if (options.nightly !== undefined) this.learning.configure(namespace, options, options.nightly)
        for (const [key, entry] of this.entries) {
            if (entry.namespace !== namespace || entry.workspaceId !== options.workspaceId
                || entry.userId !== options.userId) continue
            if ((options.nightly === false && entry.learningProject) || !!entry.useMemories !== !!options.useMemories) {
                this.remove(key)
                continue
            }
            if (!entry.sessionId) continue
            if (!options.enabled || options.mode !== entry.mode || options.style !== entry.style
                || options.projects !== entry.projects
                || options.muted.includes(JSON.stringify(['managed', entry.machineId, entry.sessionId]))) this.remove(key)
        }
    }

    private cachedEntry(namespace: string, machineId: string, input: PromptPredictionInput) {
        const key = turnKey(namespace, machineId, input)
        if (!key) return
        const entry = this.entries.get(key)
        if (!entry || (entry.sessionId && this.stopped.get(entry.sessionId) === namespace)) return
        if (entry.expires <= Date.now() || !entry.valid() || (entry.sessionId &&
            managedMachine(this.engine.getSessionByNamespace(entry.sessionId, namespace)) !== machineId)) {
            this.remove(key)
            return
        }
        // Two simultaneous retries still represent one generation.
        if (input.refresh && entry.settled) return
        return entry
    }

    lookup(namespace: string, machineId: string, input: PromptPredictionInput) {
        return this.cachedEntry(namespace, machineId, input)?.result
    }

    // Distinguish joining an in-flight generation from reading a ready cache
    // entry. Derive attribution here, never from model-generated JSON.
    async foreground(namespace: string, machineId: string, input: PromptPredictionInput, signal: AbortSignal, active: boolean) {
        const entry = this.cachedEntry(namespace, machineId, input)
        if (!entry) return this.request(namespace, machineId, input, signal, active)
        const cached = entry.settled
        const result = await entry.result
        if (!result) return null
        return { ...result, cached: cached || undefined, prefetched: entry.prefetched || undefined }
    }

    // Both completion events and page requests claim the same turn before any
    // await. A reader leaving a page must not cancel another reader's work.
    request(namespace: string, machineId: string, input: PromptPredictionInput,
        origin: AbortSignal | 'prefetch', active = true): Promise<PromptPrediction | null> {
        const sessionId = input.managed?.sessionId
        if (sessionId && this.stopped.get(sessionId) === namespace) return Promise.resolve(null)
        const existing = this.lookup(namespace, machineId, input)
        if (existing) return existing
        if (localPrediction(input.context)) return Promise.resolve({ suggestions: [] })
        if (origin !== 'prefetch' && origin.aborted) return Promise.resolve(null)
        let current = () => true
        const generate = async (signal: AbortSignal) => {
            if (!active) {
                this.usage.record(namespace, input, false, 'offline')
                return Promise.resolve(null)
            }
            const memory = input.useMemories ? await this.memories(namespace, machineId, input, signal).catch(() => undefined) : undefined
            if (signal.aborted) return null
            if (memory) current = memory.current
            const learned = input.learningProject
                ? this.learning.profile(namespace, input, machineId, input.learningProject) : undefined
            // Replace one existing intent hint. Never append history to the prompt.
            const options = learned?.habit ? { ...input, habit: learned.habit } : input
            const result = await predictPrompt(this.engine, machineId, namespace, options, signal, this.usage, origin === 'prefetch', memory?.references)
            if (signal.aborted || !current()) return null
            return result && learned ? { ...result, learned } : result
        }
        const key = turnKey(namespace, machineId, input)
        if (!key || (sessionId && managedMachine(this.engine.getSessionByNamespace(sessionId, namespace)) !== machineId)) {
            return origin === 'prefetch' ? Promise.resolve(null) : generate(origin)
        }
        for (const [oldKey, item] of this.entries) if (item.expires <= Date.now()) this.remove(oldKey)
        if (this.entries.size >= 128 && !this.entries.has(key)) {
            const oldest = [...this.entries].find(([, item]) => item.settled)
            if (!oldest) return Promise.resolve(null)
            this.remove(oldest[0])
        }
        const controller = new AbortController()
        const result = generate(controller.signal)
        const entry: Entry = {
            useMemories: input.useMemories, valid: () => current(),
            namespace, machineId, sessionId, learningProject: input.learningProject, workspaceId: input.workspaceId, userId: input.userId,
            mode: input.mode, style: input.style, projects: input.rememberProject, controller, result,
            prefetched: origin === 'prefetch', settled: false, expires: Infinity
        }
        this.entries.set(key, entry)
        void result.then(value => {
            entry.settled = true
            // Keep a short negative cache so repeated ready events, retries on
            // focus and dashboards cannot turn a provider outage into a loop.
            entry.expires = Date.now() + (value && !entry.useMemories ? 60 * 60_000 : 60_000)
        })
        return result
    }

    private remove(key: string) {
        this.entries.get(key)?.controller.abort()
        this.entries.delete(key)
    }

    private cancelSession(namespace: string, sessionId: string) {
        clearTimeout(this.scheduled.get(sessionId))
        this.scheduled.delete(sessionId)
        for (const [key, entry] of this.entries) {
            if (entry.sessionId === sessionId && entry.namespace === namespace) this.remove(key)
        }
    }

    stopTurn(namespace: string, sessionId: string) {
        this.stopped.set(sessionId, namespace)
        this.cancelSession(namespace, sessionId)
    }

    private onEvent(event: SyncEvent) {
        if (!event.namespace || !('sessionId' in event) || !event.sessionId) return
        const { namespace, sessionId } = event
        const message = event.type === 'message-received' ? unwrapRoleWrappedRecordEnvelope(event.message.content) : null
        const data = predictionCodexData(message?.content)
        const outcome = data?.type === 'turn-outcome' ? data.outcome : null
        if (outcome === 'aborted') {
            this.stopTurn(namespace, sessionId)
            return
        }
        // Queuing a follow-up is not a new turn until the Runner consumes it.
        if (event.type === 'session-removed' || (event.type === 'messages-consumed' && event.source === 'runner')
            || (event.type === 'message-received' && message?.role === 'user'
                && (!event.message.localId || event.message.invokedAt !== null))) {
            if (this.stopped.get(sessionId) === namespace) this.stopped.delete(sessionId)
        }
        if (event.type === 'session-removed' || message?.role === 'user' || (outcome && outcome !== 'completed')) {
            this.cancelSession(namespace, sessionId)
            return
        }
        if (this.stopped.get(sessionId) === namespace) return
        if (outcome !== 'completed' && extractMessageEventType(event) !== 'ready'
            && !(event.type === 'session-ended' && event.reason === 'completed')) return
        this.schedule(namespace, sessionId, 0)
    }

    private schedule(namespace: string, sessionId: string, attempt: number) {
        clearTimeout(this.scheduled.get(sessionId))
        const timer = setTimeout(() => {
            this.scheduled.delete(sessionId)
            try {
                const session = this.engine.getSessionByNamespace(sessionId, namespace)
                const machineId = managedMachine(session)
                if (!session || !machineId || !this.engine.getMachineByNamespace(machineId, namespace)?.active
                    || Object.keys(session.agentState?.requests ?? {}).length || session.backgroundTaskCount) return
                const options = this.store.predictionPreferences.list(namespace)
                    .filter(option => !option.muted.includes(JSON.stringify(['managed', machineId, sessionId]))
                        && (this.activity.get(this.activityKey(namespace, option, sessionId)) ?? 0) > Date.now())
                if (!options.length) return
                // The final message can arrive before the idle heartbeat.
                if (session.thinking) {
                    if (attempt < 10) this.schedule(namespace, sessionId, attempt + 1)
                    return
                }
                if (this.store.messages.getUninvokedLocalMessages(sessionId).length) return
                const latest = recentPredictionReply(this.store.messages.getMessages(sessionId, 48))
                if (!latest) return
                for (const option of options) {
                    void this.request(namespace, machineId, {
                        ...option, context: latest.context, rememberProject: option.projects,
                        learningProject: option.nightly && session.metadata?.path
                            ? createHash('sha256').update(JSON.stringify([machineId, session.metadata.path])).digest('hex')
                            : undefined,
                        managed: { sessionId, replyId: latest.replyId }
                    }, 'prefetch')
                }
            } catch {
                console.warn('[Smart drafts] Could not prepare managed reply')
            }
        }, attempt ? 800 : 250)
        timer.unref()
        this.scheduled.set(sessionId, timer)
    }

    stop() {
        this.unsubscribe()
        for (const timer of this.scheduled.values()) clearTimeout(timer)
        this.scheduled.clear()
        this.activity.clear()
        this.stopped.clear()
        for (const key of this.entries.keys()) this.remove(key)
    }
}
