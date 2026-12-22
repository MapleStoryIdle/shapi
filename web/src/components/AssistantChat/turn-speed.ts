import { isObject } from '@hapi/protocol'
import {
    isAutomationHeartbeatMessageContent,
    isMalformedAutomationHeartbeatMessageContent,
    unwrapRoleWrappedRecordEnvelope
} from '@hapi/protocol/messages'
import type { WorkDay } from '@hapi/protocol/schemas'
import type { DecryptedMessage } from '@/types/api'

export type SpeedSample = WorkDay['samples'][number]
type Outcome = NonNullable<SpeedSample['outcome']>
type MeasuredTurn = { userId: string; sample: SpeedSample }
export type TurnSpeed = MeasuredTurn & {
    baseline: { count: number; totalMs: number; suggestHandoff: boolean } | null
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function getOutcome(value: unknown): Outcome | null {
    return value === 'completed' || value === 'failed' || value === 'aborted' ? value : null
}

export function getTurnSpeeds(
    sessionId: string,
    messages: readonly DecryptedMessage[],
    startedLocally = false
): TurnSpeed[] {
    const batchCounts = new Map<number, number>()
    const rows = messages.flatMap((message) => {
        const record = unwrapRoleWrappedRecordEnvelope(message.content)
        if (!record || message.seq === null) return []
        const meta = isObject(record.meta) ? record.meta : null
        const hubUser = record.role === 'user' && !!message.localId
            && (meta?.sentFrom === 'webapp' || meta?.sentFrom === 'telegram-bot')
        if (hubUser && message.invokedAt != null) {
            batchCounts.set(message.invokedAt, (batchCounts.get(message.invokedAt) ?? 0) + 1)
        }
        return [{ message, record, hubUser, meta, at: message.invokedAt ?? message.createdAt }]
    })
    const measured: MeasuredTurn[] = []
    let local = startedLocally
    let running = false
    let blocked = false
    let active: (MeasuredTurn & { turnId: string | null }) | null = null
    const seenTerminals = new Set<string>()
    for (const { message, record, hubUser, meta, at } of rows) {
        const envelope = isObject(record.content) ? record.content : null
        if (record.role === 'user') {
            if (local || (hubUser && message.invokedAt == null)) continue
            if (running) blocked = true
            running = true
            const request = text(envelope?.text)
            if (blocked || !hubUser || message.scheduledAt != null || batchCounts.get(at) !== 1
                || at < message.createdAt || !request || request.startsWith('/')
                || isAutomationHeartbeatMessageContent(request) || isMalformedAutomationHeartbeatMessageContent(request)) {
                active = null
                continue
            }
            const config = isObject(meta?.codexTurnConfig) ? meta.codexTurnConfig : null
            const model = text(config?.model)
            active = {
                userId: message.id,
                turnId: null,
                sample: {
                    sessionId,
                    at,
                    queueMs: at - message.createdAt,
                    firstReplyMs: null,
                    totalMs: null,
                    ...(model ? { configuredModel: model, reasoningEffort: text(config?.reasoningEffort), serviceTier: text(config?.serviceTier) } : {})
                }
            }
            continue
        }
        if (record.role !== 'agent' || !isObject(envelope?.data)) continue
        const data = envelope.data
        if (envelope.type === 'event') {
            if (data.type === 'switch' && (data.mode === 'remote' || data.mode === 'local')) {
                local = data.mode === 'local'
            } else if (data.type !== 'ready') {
                continue
            }
            active = null
            running = false
            blocked = false
            continue
        }
        if (envelope.type !== 'codex') continue
        const turnId = text(data.turnId ?? data.turn_id)
        const outcome = data.type === 'turn-outcome' ? getOutcome(data.outcome) : null
        if (outcome) {
            if (turnId && seenTerminals.has(turnId)) continue
            if (turnId) seenTerminals.add(turnId)
            if (local) continue
            if (active && active.turnId && turnId && active.turnId !== turnId) {
                blocked = true
                active = null
                continue
            }
            if (active && at >= active.sample.at) {
                measured.push({ userId: active.userId, sample: { ...active.sample, totalMs: at - active.sample.at, outcome } })
            }
            active = null
            running = false
            continue
        }
        if (!local && (data.type === 'message' || data.type === 'message-snapshot')
            && text(data.streamId ?? data.itemId) && text(data.message) && !/^Codex usage updated\b/.test(String(data.message))) {
            running = true
            if (!active || at < active.sample.at) continue
            if (active.turnId && turnId && active.turnId !== turnId) {
                blocked = true
                active = null
                continue
            }
            active.turnId ??= turnId
            active.sample.firstReplyMs ??= at - active.sample.at
        }
    }

    const history = new Map<string, number[]>()
    return measured.map((turn) => {
        const { configuredModel, reasoningEffort, serviceTier, totalMs, outcome } = turn.sample
        const key = configuredModel ? JSON.stringify([configuredModel, reasoningEffort, serviceTier]) : null
        const prior = key ? history.get(key) : undefined
        let baseline: TurnSpeed['baseline'] = null
        if (outcome === 'completed' && key && totalMs !== null) {
            if (prior && prior.length >= 3) {
                const sorted = [...prior].sort((a, b) => a - b)
                const middle = Math.floor(sorted.length / 2)
                const typical = (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2
                baseline = { count: prior.length, totalMs: typical, suggestHandoff: totalMs >= typical * 2 && totalMs - typical >= 30_000 }
            }
            history.set(key, [...(prior ?? []).slice(-9), totalMs])
        }
        return { ...turn, baseline }
    })
}
