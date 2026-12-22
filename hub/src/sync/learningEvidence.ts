import { createHash } from 'node:crypto'
import { isObject, predictionCodexData, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol'
import { executionReceipt, requestIntent, type FailureType, type TaskOutcome, type ToolLearning } from '@hapi/protocol/schemas'
import type { SyncEvent } from '@hapi/protocol/types'
import type { ScopedViewer } from '../store/viewerKey'
import type { Store } from '../store'
import type { SyncEngine } from './syncEngine'

type Offer = NonNullable<ToolLearning['offer']>
type Check = { choice: TaskOutcome['choice']; digest: string }
type Result = { positive: boolean; failure?: FailureType }
type Call = Check | { ticket: string; choice: string }
type Turn = {
    owner: ScopedViewer; at: number; project: string; id?: string; slot: TaskOutcome['slot']
    calls: Map<string, Call>; checks: Map<string, Check & Result>; offer?: Offer
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const ttl = 600_000

function commandCheck(raw: unknown): Check | undefined {
    const value = Array.isArray(raw) && raw.length <= 32 && raw.every(part => typeof part === 'string' && part.length < 1024)
        ? raw.length === 3 && /^-l?c$/.test(raw[1]) && /(^|\/)(ba|z)?sh$/.test(raw[0]) ? raw[2] : raw.join(' ') : raw
    if (typeof value !== 'string' || value.length > 1024) return
    const cmd = value.trim().replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/, '$2')
    if (/[;&|\n<>$`]/.test(cmd) || /(?:^|\s)(?:--help|-h|--version|--dry-run|--listTests)(?:\s|$)/.test(cmd)) return
    const task = /^(?:(?:bun|pnpm|npm|yarn|npx|go|cargo)\s+(?:run\s+)?(test|vitest|jest|build|typecheck|tsc)|pytest|vitest)(?=\s|$)/.exec(cmd)
    if (!task) return
    const choice = task[1] === 'build' ? 'build' : task[1] === 'tsc' || task[1] === 'typecheck' ? 'typecheck' : 'test'
    return { choice, digest: hash(cmd) }
}

function receipt(data: Record<string, unknown>, terminal: boolean): Result | undefined {
    if (data.is_error === true) return { positive: false, failure: 'runtime' }
    return executionReceipt(data.output, terminal ? 'terminal' : 'tool')
}

function target(name: string, input: unknown) {
    const mcp = /^mcp__([A-Za-z0-9_.-]{1,44})__[A-Za-z0-9_.-]+$/.exec(name)
    if (mcp && mcp[1] !== 'hapi') return hash('mcp:' + mcp[1])
    if (name === 'Skill' && isObject(input) && typeof input.skill === 'string' && input.skill.length <= 128) {
        return hash('skill:' + input.skill)
    }
    return undefined
}

function structuredEvents(content: unknown): Record<string, unknown>[] {
    const data = predictionCodexData(content)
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

    private begin(sessionId: string, owner: ScopedViewer, at: number, slot: Turn['slot'], id?: string) {
        const session = this.engine.getSessionByNamespace(sessionId, owner.namespace)
        const meta = session?.metadata
        if (!meta?.machineId || !meta.path || meta.controlOwner === 'external' || meta.monitorSession ||
            meta.lifecycleState === 'archived' || meta.lifecycleState === 'imported' || !this.store.growth.learningEnabled(owner)) return
        const turn: Turn = { at, owner, slot, id, calls: new Map(), checks: new Map(),
            project: hash(JSON.stringify([meta.machineId, meta.path])) }
        if (this.turns.size >= 128) this.turns.delete(this.turns.keys().next().value!)
        this.turns.set(sessionId, turn)
        return turn
    }

    offer(owner: ScopedViewer, sessionId: string, offer: Offer, now = Date.now()) {
        if (offer.at > now + 30_000 || offer.at < now - ttl) return false
        const turn = this.turns.get(sessionId) ?? this.begin(sessionId, owner, now, 'general')
        if (!turn || turn.owner.workspaceId !== owner.workspaceId || turn.owner.namespace !== owner.namespace ||
            !this.store.growth.learningEnabled(owner)) return false
        turn.offer = offer
        return true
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
        if (!turn || turn.owner.namespace !== namespace || message?.role !== 'agent' ||
            !isObject(message.meta) || message.meta.sentFrom !== 'cli') return
        if (now - turn.at > 2 * 3600_000) { this.turns.delete(sessionId); return }
        const events = structuredEvents(message.content)
        if (!events.length) return
        const meta = this.engine.getSessionByNamespace(sessionId, namespace)?.metadata
        if (!meta || meta.controlOwner === 'external' || meta.lifecycleState === 'archived' ||
            meta.lifecycleState === 'imported' || turn.project !== hash(JSON.stringify([meta.machineId, meta.path]))) {
            this.turns.delete(sessionId)
            return
        }
        for (const data of events) {
            if (this.turns.get(sessionId) !== turn) break
            this.accept(turn, sessionId, data, now)
        }
    }

    private accept(turn: Turn, sessionId: string, data: Record<string, unknown>, now: number) {
        if (data.type === 'turn-outcome') {
            this.turns.delete(sessionId)
            if (data.outcome !== 'completed' || !turn.id || turn.calls.size) return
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
        if (typeof id !== 'string' || id.length > 256) return
        if (data.type === 'tool-call' && typeof data.name === 'string') {
            if (turn.calls.size >= 32 || turn.checks.size >= 32) { this.turns.delete(sessionId); return }
            if ((data.name === 'CodexBash' || data.name === 'Bash') && isObject(data.input)) {
                const check = commandCheck(data.input.command)
                if (check) turn.calls.set(id, check)
            } else if (turn.offer && now - turn.offer.at < ttl) {
                const tag = target(data.name, data.input)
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
