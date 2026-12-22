import { createHash } from 'node:crypto'
import { isObject, predictionCodexData, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol'
import { CliPluginRequestSchema, discoveryKey, executionReceipt, requestIntent, type FailureType, type TaskOutcome, type ToolLearning } from '@hapi/protocol/schemas'
import type { SyncEvent } from '@hapi/protocol/types'
import { keyOf, type ScopedViewer } from '../store/viewerKey'
import type { ObservedTool } from '../store/capabilityLearning'
import type { Store } from '../store'
import type { SyncEngine } from './syncEngine'

type Offer = NonNullable<ToolLearning['offer']>
type Check = { choice: TaskOutcome['choice']; digest: string }
type Result = { positive: boolean; failure?: FailureType }
type Call = Check | { ticket: string; choice: string }
type Target = Omit<ObservedTool, 'call' | 'status'>
type Observation = {
    at: number; query: string; offer?: Offer; searchCall?: string; waiting?: boolean
    pending?: Target & { call: string }; result?: ObservedTool; ambiguous?: boolean
}
type Turn = {
    owner: ScopedViewer; at: number; project: string; id?: string; slot: TaskOutcome['slot']
    observations: Observation[]; seen: Set<string>; finished?: number; saturated?: boolean
    calls: Map<string, Call>; checks: Map<string, Check & Result>; offer?: Offer
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const ttl = 600_000
const maxObservations = 8
const lateReceiptMs = 5000

function simpleCommand(raw: unknown) {
    const value = Array.isArray(raw) && raw.length <= 32 && raw.every(part => typeof part === 'string' && part.length < 1024)
        ? raw.length === 3 && /^-l?c$/.test(raw[1]) && /(^|\/)(ba|z)?sh$/.test(raw[0]) ? raw[2] : raw.join(' ') : raw
    if (typeof value !== 'string' || value.length > 1024) return
    const cmd = value.trim().replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/, '$2')
    if (/[;&|\n<>$`]/.test(cmd) || /(?:^|\s)(?:--help|-h|--version|--dry-run|--listTests)(?:\s|$)/.test(cmd)) return
    return cmd
}

function commandCheck(raw: unknown): Check | undefined {
    const cmd = simpleCommand(raw)
    if (!cmd) return
    const task = /^(?:(?:bun|pnpm|npm|yarn|npx|go|cargo)\s+(?:run\s+)?(test|vitest|jest|build|typecheck|tsc)|pytest|vitest)(?=\s|$)/.exec(cmd)
    if (!task) return
    const choice = task[1] === 'build' ? 'build' : task[1] === 'tsc' || task[1] === 'typecheck' ? 'typecheck' : 'test'
    return { choice, digest: hash(cmd) }
}

function receipt(data: Record<string, unknown>, terminal: boolean): Result | undefined {
    if (data.is_error === true) return { positive: false, failure: 'runtime' }
    return executionReceipt(data.output, terminal ? 'terminal' : 'tool')
}

function target(name: string, input: unknown): Target | undefined {
    const mcp = /^mcp__([A-Za-z0-9_.-]{1,44}?)__([A-Za-z0-9_.-]{1,128})$/.exec(name)
    if (mcp && mcp[1] !== 'hapi' && mcp[1] !== 'shapi') {
        return { kind: 'mcp', provider: hash('mcp:' + mcp[1]), action: hash(mcp[2]) }
    }
    if (name === 'Skill' && isObject(input) && typeof input.skill === 'string' && input.skill && input.skill.length <= 128) {
        return { kind: 'skill', provider: hash('skill:' + input.skill) }
    }
    if ((name === 'CodexBash' || name === 'Bash' || name === 'exec_command') && isObject(input)) {
        const cmd = simpleCommand(input.command ?? input.cmd)
        // The app server may flatten [shell, "-lc", command] into a string.
        const executable = cmd?.replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+/, '').split(/\s+/, 1)[0].split('/').pop()
        if (!executable || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(executable)) return
        // Registered tools report their own execution. Do not double-count their transport.
        if (['hapi', 'shapi', 'sh', 'bash', 'zsh'].includes(executable)) return
        return { kind: 'cli', provider: hash('cli:' + executable) }
    }
    return undefined
}

function outcome(data: Record<string, unknown>, tool: Target): ObservedTool['status'] {
    const terminal = tool.kind === 'cli'
    const result = receipt(data, terminal)
    // A shell exit proves execution, not the success of a business operation.
    return !result ? 'unknown' : !result.positive ? 'failed' : terminal ? 'executed' : 'success'
}

function structuredEvents(content: unknown): Record<string, unknown>[] {
    const data = predictionCodexData(content)
    if (data && (data.scopeRole === 'child' || data.scope_role === 'child' || data.parent_tool_use_id)) return []
    if (data) return data.type === 'tool-call' || data.type === 'tool-call-result' || data.type === 'turn-outcome' ? [data] : []
    if (!isObject(content) || content.type !== 'output' || !isObject(content.data)) return []
    const body = content.data
    if (body.isMeta || body.isCompactSummary || body.parent_tool_use_id) return []
    if (body.type === 'result') return [{ type: 'turn-outcome',
        outcome: body.subtype === 'success' && body.is_error !== true ? 'completed' : 'aborted' }]
    if (!isObject(body.message) || !Array.isArray(body.message.content)) return []
    const events: Record<string, unknown>[] = []
    const blocks = body.message.content
    for (const block of blocks.slice(0, 32)) {
        if (!isObject(block)) continue
        if (body.type === 'assistant' && block.type === 'tool_use') {
            events.push({ type: 'tool-call', callId: block.id, name: block.name, input: block.input })
        }
        if (body.type === 'user' && block.type === 'tool_result') {
            events.push({ type: 'tool-call-result', callId: block.tool_use_id, is_error: block.is_error,
                output: blocks.length === 1 ? body.toolUseResult ?? block.content : block.content })
        }
    }
    return events
}

// Listen to existing authenticated Runner messages, not a transcript scan. No
// additional polling, background commands, or raw arguments/results in state.
export class LearningEvidence {
    private turns = new Map<string, Turn>()
    private queued = new Map<string, TaskOutcome['slot']>()
    private readonly unsubscribe: () => void
    constructor(private store: Pick<Store, 'growth' | 'workspaces'>,
        private engine: Pick<SyncEngine, 'getSessionByNamespace' | 'subscribe'>) {
        this.unsubscribe = engine.subscribe(event => this.receive(event))
    }

    stop() {
        this.unsubscribe()
        this.turns.clear()
        this.queued.clear()
    }

    private project(sessionId: string, namespace: string) {
        const meta = this.engine.getSessionByNamespace(sessionId, namespace)?.metadata
        if (!meta?.machineId || !meta.path || meta.controlOwner === 'external' || meta.monitorSession ||
            meta.lifecycleState === 'archived' || meta.lifecycleState === 'imported') return
        return hash(JSON.stringify([meta.machineId, meta.path]))
    }

    private begin(sessionId: string, owner: ScopedViewer, at: number, slot: Turn['slot'], id?: string) {
        const project = this.project(sessionId, owner.namespace)
        if (!project || !this.store.growth.learningEnabled(owner)) return
        const turn: Turn = { at, owner, slot, id, project, calls: new Map(), checks: new Map(), observations: [], seen: new Set() }
        if (this.turns.size >= 128) this.turns.delete(this.turns.keys().next().value!)
        this.turns.set(sessionId, turn)
        return turn
    }

    offer(owner: ScopedViewer, sessionId: string, offer: Offer, now = Date.now()) {
        if (offer.at > now + 30_000 || offer.at < now - ttl) return false
        const turn = this.turns.get(sessionId) ?? this.begin(sessionId, owner, now, 'general')
        const key = keyOf(owner)
        if (!turn || keyOf(turn.owner) !== key || turn.project !== this.project(sessionId, owner.namespace) ||
            !this.store.growth.learningEnabled(owner, offer.at)) return false
        if (!offer.search) {
            if (turn.finished || offer.at < (turn.offer?.at ?? 0)) return false
            turn.offer = offer
            return true
        }
        const { query, multiple } = offer.search
        if (!this.store.growth.capabilityLearning.observe(key, turn.project, offer, now)) return false
        if (!turn.id || offer.at < turn.at || (turn.finished && now - turn.finished > lateReceiptMs)) return true

        // A fast native tool can finish before HTTP delivers the search. Join
        // only to a unique observed discovery in this turn, never to the nearest tool.
        const matches = turn.observations.filter(obs => !obs.offer && obs.query === query && now - obs.at < ttl)
        if (matches.length > 1) {
            for (const obs of matches) obs.ambiguous = true
            return true
        }
        let obs = matches[0]
        if (!obs) {
            if (turn.finished || offer.at < (turn.offer?.at ?? 0)) return true
            if (turn.observations.length >= maxObservations) {
                turn.saturated = true
                turn.offer = undefined
                return true
            }
            obs = { at: offer.at, query }
            turn.observations.push(obs)
        }
        obs.offer = offer
        obs.ambiguous ||= multiple
        if (obs === turn.observations.at(-1) && !turn.finished && !turn.saturated) turn.offer = offer
        if (turn.finished) this.settle(turn, obs)
        return true
    }

    private settle(turn: Turn, obs: Observation) {
        if (obs.offer && !obs.waiting && (obs.ambiguous || obs.result)) {
            this.store.growth.capabilityLearning.associate(keyOf(turn.owner), turn.project, obs.offer,
                obs.ambiguous ? undefined : obs.result)
        }
    }

    execution(owner: ScopedViewer, sessionId: string, input: NonNullable<ToolLearning['execution']>, now = Date.now()) {
        const turn = this.turns.get(sessionId)
        if (!turn || keyOf(turn.owner) !== keyOf(owner) || turn.project !== this.project(sessionId, owner.namespace) ||
            !this.store.growth.learningEnabled(owner, turn.at)) return false
        const obs = turn.observations.at(-1)
        const call = hash(input.call)
        if (turn.saturated || !obs?.offer || obs.offer.id !== input.id || input.at < obs.offer.at || input.at > now + 30_000 ||
            (turn.finished && (now - turn.finished > lateReceiptMs || input.at > turn.finished)) ||
            now - obs.offer.at >= ttl || turn.seen.size >= 32 || turn.seen.has(call)) return false
        turn.seen.add(call)
        if (obs.pending || obs.result) obs.ambiguous = true
        const { kind, provider, action, status } = input
        obs.result = { call, kind, provider, action, status }
        if (turn.finished) this.settle(turn, obs)
        return true
    }

    private observeCall(turn: Turn, id: string, data: Record<string, unknown>, now: number) {
        if (turn.saturated) return
        const obs = turn.observations.at(-1)
        if (data.type === 'tool-call' && (data.name === 'mcp__hapi__memory_search' || data.name === 'mcp__shapi__memory_search')
            && isObject(data.input) && data.input.kind === 'capability') {
            const { kind: _, ...input } = data.input
            const q = CliPluginRequestSchema.safeParse({ ...input, op: 'search' }).data
            if (!q || q.op !== 'search' || q.detail === 'usage' || !turn.id) return
            const query = hash(discoveryKey(q))
            const started = typeof data.startedAt === 'number' ? data.startedAt : now
            const searchCall = hash(id)
            if (obs && !obs.searchCall && obs.query === query && !obs.pending && !obs.result) {
                obs.searchCall = searchCall
                obs.waiting = true
            } else {
                turn.offer = undefined
                if (obs?.waiting) obs.ambiguous = true
                if (turn.observations.length >= maxObservations) {
                    turn.saturated = true
                    return
                }
                turn.observations.push({ at: started, query, searchCall, waiting: true, ambiguous: !!obs?.waiting })
            }
            return
        }
        if (!obs || now - obs.at >= ttl) return
        if (obs.waiting) {
            if (data.type === 'tool-call-result' && obs.searchCall === hash(id)) {
                obs.waiting = false
                obs.ambiguous ||= data.is_error === true || (isObject(data.output) && data.output.isError === true)
            }
            return
        }
        if (obs.ambiguous) return
        const call = hash(id)
        if (data.type === 'tool-call' && typeof data.name === 'string') {
            const tool = target(data.name, data.input)
            if (!tool || (typeof data.startedAt === 'number' && data.startedAt < obs.at)) return
            if (obs.pending || obs.result || turn.seen.has(call) || turn.seen.size >= 32) {
                obs.ambiguous = true
                return
            }
            turn.seen.add(call)
            obs.pending = { ...tool, call }
        } else if (data.type === 'tool-call-result' && obs.pending?.call === call) {
            obs.result = { ...obs.pending, status: outcome(data, obs.pending) }
            obs.pending = undefined
        }
    }

    private receive(event: SyncEvent) {
        if (!event.namespace || !('sessionId' in event) || !event.sessionId) return
        const { sessionId, namespace } = event
        if (event.type === 'session-removed') { this.turns.delete(sessionId); return }
        if (event.type !== 'message-received' && event.type !== 'messages-consumed') return
        const message = event.type === 'message-received' ? unwrapRoleWrappedRecordEnvelope(event.message.content) : null
        const key = (id: string) => hash(JSON.stringify([namespace, sessionId, id]))
        const now = Date.now()
        if (event.type === 'messages-consumed' || message?.role === 'user') {
            if (event.type === 'messages-consumed' && event.source !== 'runner') return
            const workspaceId = this.store.workspaces?.getByDataNamespace(namespace)?.id
            if (!workspaceId) return
            const owner = { workspaceId, namespace, userId: 1 }
            let id: string | undefined
            let slot: Turn['slot'] = 'general'
            if (event.type === 'messages-consumed') {
                id = event.localIds.at(-1)
                if (!id) return
                slot = this.queued.get(key(id)) ?? 'general'
                for (const local of event.localIds.slice(-32)) this.queued.delete(key(local))
            } else {
                const body = message?.content
                if (!isObject(body) || body.type !== 'text' || typeof body.text !== 'string') return
                slot = requestIntent(body.text)
                id = event.message.localId ?? event.message.id
                if (event.message.localId && event.message.invokedAt === null) {
                    if (!this.store.growth.learningEnabled(owner)) return
                    if (this.queued.size >= 128) this.queued.delete(this.queued.keys().next().value!)
                    this.queued.set(key(id), slot)
                    return
                }
            }
            this.turns.delete(sessionId)
            this.begin(sessionId, owner, now, slot, id)
            return
        }
        const turn = this.turns.get(sessionId)
        if (!turn || turn.finished || turn.owner.namespace !== namespace || message?.role !== 'agent' ||
            !isObject(message.meta) || message.meta.sentFrom !== 'cli') return
        if (now - turn.at > 2 * 3600_000) { this.turns.delete(sessionId); return }
        const events = structuredEvents(message.content)
        if (!events.length) return
        if (turn.project !== this.project(sessionId, namespace)) {
            this.turns.delete(sessionId)
            return
        }
        for (const data of events) {
            if (turn.finished || this.turns.get(sessionId) !== turn) break
            this.accept(turn, sessionId, data, now)
        }
    }

    private accept(turn: Turn, sessionId: string, data: Record<string, unknown>, now: number) {
        if (data.type === 'turn-outcome') {
            if (data.outcome !== 'completed' || !turn.id || turn.calls.size) {
                this.turns.delete(sessionId)
                return
            }
            // Keep only this bounded turn for in-flight DPoP receipts. No
            // timer, transcript replay or accepting more tool messages.
            if (turn.observations.length && this.store.growth.learningEnabled(turn.owner, turn.at)) {
                turn.finished = now
                for (const obs of turn.observations) this.settle(turn, obs)
            } else this.turns.delete(sessionId)
            const final = new Map<Check['choice'], Result>()
            for (const result of turn.checks.values()) {
                if (!final.has(result.choice) || !result.positive) final.set(result.choice, result)
            }
            for (const [choice, result] of final) {
                this.store.growth.execution(turn.owner, sessionId, turn.project, {
                    id: turn.id, at: turn.at, slot: turn.slot, choice, positive: result.positive
                }, result.failure, now)
            }
            return
        }
        const id = data.callId
        if (typeof id !== 'string' || !id || id.length > 256) return
        this.observeCall(turn, id, data, now)
        if (data.type === 'tool-call' && typeof data.name === 'string') {
            if (turn.calls.size >= 32 || turn.checks.size >= 32) { this.turns.delete(sessionId); return }
            if ((data.name === 'CodexBash' || data.name === 'Bash') && isObject(data.input)) {
                const check = commandCheck(data.input.command)
                if (check) turn.calls.set(id, check)
            } else if (turn.offer && now - turn.offer.at < ttl) {
                const tag = target(data.name, data.input)?.provider
                const matches = turn.offer.candidates.filter(c => c.target === tag)
                if (matches.length === 1) turn.calls.set(id, { ticket: turn.offer.id, choice: matches[0].choice })
            }
        } else if (data.type === 'tool-call-result') {
            const call = turn.calls.get(id)
            turn.calls.delete(id)
            if (!call) return
            const result = receipt(data, 'digest' in call)
            if (!result) {
                // A later inconclusive retry cannot confirm an earlier pass.
                if ('digest' in call && turn.checks.get(call.digest)?.positive) turn.checks.delete(call.digest)
                return
            }
            if ('digest' in call) turn.checks.set(call.digest, { ...call, ...result })
            else if (turn.offer?.id === call.ticket && now - turn.offer.at < ttl) {
                const { id: ticket, at, slot } = turn.offer
                turn.offer = undefined
                this.store.growth.feedbackSignal(turn.owner, { domain: 'tool', id: ticket, at, slot, choice: call.choice,
                    source: 'cli', ...result }, now)
            }
        }
    }
}
