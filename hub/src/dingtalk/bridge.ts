import { createHash, randomUUID } from 'node:crypto'
import { deliverText, sendDingTalkText, validReplyUrl, type Report } from './delivery'
import {
    DingTalkGroupIdSchema, DingTalkStaffIdSchema, type AttachmentMetadata, type DingTalkDelivery,
    type DingTalkBindingMode, type DingTalkFailure
} from '@hapi/protocol/schemas'
import { z } from 'zod'
import type { DingTalkBindingStore } from '../store/dingTalkBindings'
import { botDeliveryTarget, isActiveBotSession as canUseDingTalkSession, withBotSession, type BotEngine as Engine } from '../sync/botSession'
import { dingTalkContentSchema, readDingTalkInput, type DingTalkAttachmentRef } from './messageContent'
import type { DingTalkPairings } from './pairings'
import { formatDingTalkProgress, type DingTalkCardTarget, type DingTalkReplyCard } from './card'
import type { DingTalkTurnOutput } from './turnOutput'
import { runExternalCodexTurn } from '../sync/externalCodexTurn'

const MAX_AGE = 5 * 60_000
const MAX_QUEUE_PER_CHAT = 5
const MAX_QUEUE_TOTAL = 32
const MAX_FAILURES = 32
const RETRY_TTL = 15 * 60_000
const REPLY_RESERVE_MS = 10_000
const nameSegments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const inboundSchema = dingTalkContentSchema.extend({
    conversationType: z.enum(['1', '2']),
    isInAtList: z.boolean().optional(),
    senderStaffId: DingTalkStaffIdSchema.optional().catch(undefined),
    conversationId: DingTalkGroupIdSchema,
    conversationTitle: z.string().max(1000).optional().catch(undefined),
    senderNick: z.string().max(1000).optional().catch(undefined),
    msgId: z.string().min(1).max(256),
    createAt: z.number(),
    chatbotCorpId: z.string().min(1),
    senderCorpId: z.string().min(1),
    sessionWebhook: z.string().max(4096).url(),
    sessionWebhookExpiredTime: z.number()
})

type Destination = {
    sessionId: string; bindingId: string; localId: string
    mode: DingTalkBindingMode; targetId: string; targetName: string
    webhook: string; deadline: number
}
type PendingReply = {
    view: DingTalkFailure
    destination: Destination
    remaining: string
    machine?: string
    thread?: string
    archivedAt?: number
}
type Bindings = Pick<DingTalkBindingStore, 'forTarget' | 'hasSubmitted'>
type PrepareAttachments = (sessionId: string, refs: DingTalkAttachmentRef[], robotCode: string | undefined, signal: AbortSignal) => Promise<AttachmentMetadata[]>
type OpenCard = (target: DingTalkCardTarget, content: string, canPublish: () => boolean) => DingTalkReplyCard
const ATTACHMENT_NOTICE = '（部分图片或文件无法读取，请重新发送原附件。）'
const TURN_NOTICES = {
    completed: '这轮已结束，但没有生成可回传的助手正文。请在 SHAPI 查看会话。',
    'timed-out': '钉钉回复链接即将过期，本次停止等待。请在 SHAPI 查看会话，任务可能仍在运行。',
    aborted: '这轮已中止，没有生成完整答复。请在 SHAPI 查看会话。',
    failed: '这轮执行失败。请在 SHAPI 查看会话。',
    cancelled: '这轮转发已取消。请在 SHAPI 查看会话。'
}

export { canUseDingTalkSession }

function senderAddress(nick: string | undefined): string {
    const name = nick?.replace(/[\p{Cc}\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu, '').trim() ?? ''
    return Array.from(nameSegments.segment(name), part => part.segment).slice(-2).join('').trim()
}

export { sendDingTalkText } from './delivery'

export class DingTalkBridge {
    private readonly queues = new Map<string, { tail: Promise<void>; length: number }>()
    private readonly seen = new Map<string, number>()
    private readonly recent = new Map<string, { sessionId: string; delivery: DingTalkDelivery }>()
    private readonly pending = new Map<string, PendingReply>()
    private readonly shutdown = new AbortController()
    private count = 0
    private lastWarning = 0

    constructor(
        readonly namespace: string,
        private readonly botId: string,
        private readonly bindings: Bindings,
        private readonly engine: Engine,
        private readonly reply: typeof sendDingTalkText = sendDingTalkText,
        private readonly prepareAttachments?: PrepareAttachments,
        private readonly pairings?: Pick<DingTalkPairings, 'claim'>,
        private readonly openCard?: OpenCard,
        private readonly changed?: (sessionId: string) => void,
        private readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>
    ) {}

    lastDelivery(sessionId: string, bindingId: string): DingTalkDelivery | undefined {
        const entry = this.recent.get(bindingId)
        return entry?.sessionId === sessionId ? entry.delivery : undefined
    }

    private stillBound(target: Destination): boolean {
        const current = this.bindings.forTarget(this.namespace, this.botId, target.mode, target.targetId)
        return current?.bindingId === target.bindingId && current.sessionId === target.sessionId
    }

    pruneFailures(now = Date.now()): void {
        for (const [id, job] of this.pending) {
            if (job.view.expiresAt <= now) this.pending.delete(id)
        }
    }

    failuresFor(sessionId: string, bindingId: string): DingTalkFailure[] {
        this.pruneFailures()
        return Array.from(this.pending.values())
            .filter(job => job.destination.sessionId === sessionId && job.destination.bindingId === bindingId)
            .map(job => job.view)
    }

    private record(binding: Destination, kind: DingTalkDelivery['kind'], channel: DingTalkDelivery['channel'],
        status: Report, unsent?: { destination: Destination; text: string; retryAfterMs: number }, manual = false): void {
        if (this.shutdown.signal.aborted) return
        const delivery = { ...status, channel, kind, at: Date.now() }
        this.recent.delete(binding.bindingId)
        if (this.recent.size >= 128) this.recent.delete(this.recent.keys().next().value!)
        this.recent.set(binding.bindingId, { sessionId: binding.sessionId, delivery })
        if (kind === 'answer' && status.state === 'accepted') {
            this.engine.recordBotDelivery(this.namespace, binding.sessionId, binding.localId, {
                channel: 'dingtalk', mode: binding.mode, target: binding.targetName, at: delivery.at
            })
        }
        const failed = status.state === 'failed' || status.state === 'unknown'
        if (failed && delivery.at - this.lastWarning >= 10_000) {
            this.lastWarning = delivery.at
            console.warn('[DingTalk] Reply not confirmed', { kind, ...status })
        }
        if (unsent) {
            const expiresAt = Math.min(unsent.destination.deadline, delivery.at + RETRY_TTL)
            const retryAt = unsent.retryAfterMs ? delivery.at + unsent.retryAfterMs : 0
            if (retryAt < expiresAt) {
                const session = this.engine.getSessionByNamespace(binding.sessionId, this.namespace)
                const ticket = randomUUID()
                this.pruneFailures(delivery.at)
                if (this.pending.size >= MAX_FAILURES) this.pending.delete(this.pending.keys().next().value!)
                // Only the public view can leave the Hub; never retain the incoming event or a turn closure.
                this.pending.set(ticket, {
                    view: { ticket, delivery, expiresAt, retryAt },
                    destination: { ...unsent.destination, deadline: expiresAt }, remaining: unsent.text,
                    machine: session?.metadata?.machineId, thread: session?.metadata?.codexSessionId,
                    archivedAt: session?.metadata?.lastArchivedCodexThread?.archivedAt
                })
            }
        }
        if (failed || manual) this.changed?.(binding.sessionId)
    }

    private deliver(target: Destination, text: string, allowed: () => boolean, kind: DingTalkDelivery['kind'], manual = false) {
        return deliverText(text, {
            allowed, deadline: target.deadline, shutdown: this.shutdown.signal, manual, wait: this.wait,
            send: (chunk, signal) => this.reply(target.webhook, chunk, signal),
            report: (status, remaining, retryAfterMs = 0) => this.record(target, kind, 'text', status,
                remaining && allowed() ? { destination: target, text: remaining, retryAfterMs } : undefined, manual)
        })
    }

    async retryDelivery(sessionId: string, bindingId: string, ticket: string): Promise<boolean> {
        this.pruneFailures()
        const job = this.pending.get(ticket)
        if (!job || job.destination.sessionId !== sessionId || job.destination.bindingId !== bindingId
            || Date.now() < job.view.retryAt || this.count >= MAX_QUEUE_TOTAL) return false
        const { destination } = job
        const chatKey = `${destination.mode}:${destination.targetId}`
        if (this.queues.has(chatKey)) return false
        const allowed = () => {
            const session = this.engine.getSessionByNamespace(sessionId, this.namespace)
            return canUseDingTalkSession(session) && session.metadata?.machineId === job.machine
                && session.metadata?.codexSessionId === job.thread
                && session.metadata?.lastArchivedCodexThread?.archivedAt === job.archivedAt && this.stillBound(destination)
        }
        if (!allowed()) return false
        // Consume before awaiting; concurrent clicks cannot replay this ticket.
        this.pending.delete(ticket)
        await this.enqueue(chatKey, async () => {
            await this.deliver(destination, job.remaining, allowed, job.view.delivery.kind, true)
        })
        return true
    }

    private enqueue(chatKey: string, run: () => Promise<void>): Promise<void> {
        const queue = this.queues.get(chatKey) ?? { tail: Promise.resolve(), length: 0 }
        queue.length++
        this.count++
        this.queues.set(chatKey, queue)
        queue.tail = queue.tail.then(run).catch(() => {
            console.warn('[DingTalk] Could not deliver the reply')
        }).finally(() => {
            queue.length--
            this.count--
            if (!queue.length) this.queues.delete(chatKey)
        })
        return queue.tail
    }

    receive(raw: unknown): Promise<void> {
        const parsed = inboundSchema.safeParse(raw)
        if (!parsed.success || this.shutdown.signal.aborted) return Promise.resolve()
        const message = parsed.data
        const now = Date.now()
        if (message.chatbotCorpId !== message.senderCorpId
            || message.createAt < now - MAX_AGE || message.createAt > now + 60_000
            || message.sessionWebhookExpiredTime <= now || !validReplyUrl(message.sessionWebhook)) return Promise.resolve()

        const mode = message.conversationType === '2' ? 'group' : 'direct'
        const targetId = mode === 'group'
            ? (message.isInAtList === true ? message.conversationId : undefined)
            : (message.isInAtList !== true ? message.senderStaffId : undefined)
        if (!targetId) return Promise.resolve()
        const input = readDingTalkInput(message)
        const messageText = message.msgtype === 'text' || message.msgtype === 'richText' ? input?.prompt : undefined
        const pairingCode = typeof messageText === 'string' && messageText.length <= 300
            ? /^(?:@[^\r\n]+?\s+)?(?:绑定|\/shapi-bind)\s+([0-9a-f]{12})$/i.exec(messageText.trim())?.[1]?.toUpperCase()
            : undefined
        if (pairingCode) {
            const name = (mode === 'group' ? message.conversationTitle : message.senderNick) ?? ''
            if (this.pairings?.claim(this.namespace, this.botId, mode, pairingCode, { targetId, name })) {
                return this.reply(message.sessionWebhook, '已收到绑定码，请回 SHAPI 核对并确认。').catch(() => undefined)
            }
            // Never pass a binding code to the agent, whether valid or not.
            return Promise.resolve()
        }
        const chatKey = `${mode}:${targetId}`
        const binding = this.bindings.forTarget(this.namespace, this.botId, mode, targetId)
        if (!binding) return Promise.resolve()
        const key = `${chatKey}:${message.msgId}`
        for (const [id, at] of this.seen) {
            if (at > now - MAX_AGE) break
            this.seen.delete(id)
        }
        if (this.seen.has(key) || this.seen.size >= 4096) return Promise.resolve()
        this.seen.set(key, now)
        if (!input) return Promise.resolve()
        const address = senderAddress(message.senderNick)

        const localId = 'dingtalk-' + createHash('sha256')
            .update(JSON.stringify([this.botId, mode, targetId, message.msgId])).digest('hex')
        const name = mode === 'group' ? message.conversationTitle : message.senderNick
        const destination: Destination = {
            sessionId: binding.sessionId, bindingId: binding.bindingId, localId, mode, targetId,
            targetName: botDeliveryTarget(targetId, name?.trim() || binding.name),
            webhook: message.sessionWebhook, deadline: message.sessionWebhookExpiredTime
        }
        const stillBound = () => this.stillBound(destination)
        const report = (kind: DingTalkDelivery['kind'], channel: DingTalkDelivery['channel'], status: Report) =>
            this.record(destination, kind, channel, status)
        const reply = (text: string, allowed = stillBound, kind: DingTalkDelivery['kind'] = 'notice') =>
            this.deliver(destination, text, allowed, kind)

        if ((this.queues.get(chatKey)?.length ?? 0) >= MAX_QUEUE_PER_CHAT || this.count >= MAX_QUEUE_TOTAL) {
            report('notice', 'text', { state: 'failed', retries: 0, reason: 'queueFull' })
            return Promise.resolve()
        }
        return this.enqueue(chatKey, async () => {
            const valid = () => !this.shutdown.signal.aborted && message.sessionWebhookExpiredTime > Date.now()
                && message.createAt >= Date.now() - MAX_AGE && stillBound()
            if (!valid()) {
                report('notice', 'text', { state: 'failed', retries: 0, reason: 'expired' })
                return
            }
            if (input.ping) {
                await reply(mode === 'group' ? '钉钉已连通，此群已绑定 SHAPI 会话。' : '钉钉单聊已连通，已绑定 SHAPI 会话。', stillBound, 'test')
                return
            }

            if (this.bindings.hasSubmitted(this.namespace, binding.sessionId, localId)) return
            return withBotSession(this.engine, this.namespace, binding.sessionId, valid, reply, async stillReady => {
                const canPublish = () => !this.shutdown.signal.aborted && stillBound() && stillReady()
                // This is only an acknowledgement. Never let its retries delay or overwrite the answer.
                const processingNotice = canPublish() && message.sessionWebhookExpiredTime > Date.now()
                    ? this.reply(message.sessionWebhook, '处理中…',
                        AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(2000)])).catch(() => undefined)
                    : undefined
                const live: { card?: DingTalkReplyCard; steps?: DingTalkTurnOutput['progress']['steps'] } = {}
                try {
                    const attachments = input.attachments.length && this.prepareAttachments
                        ? await this.prepareAttachments(binding.sessionId, input.attachments, message.robotCode,
                            AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(90_000)]))
                        : []
                    if (!valid() || !stillReady()) {
                        report('notice', 'text', { state: 'failed', retries: 0,
                            reason: Date.now() >= message.sessionWebhookExpiredTime ? 'expired' : 'cancelled' })
                        return
                    }

                    const missingMedia = input.missingMedia || attachments.length < input.attachments.length
                    if (input.attachmentOnly && !attachments.length) {
                        await processingNotice
                        await reply('没有取到可读取的图片或文件，请重新发送原附件。')
                        return
                    }
                    const prompt = missingMedia ? input.prompt + '\n\n提示：本轮部分附件无法读取，不要猜测内容。' : input.prompt
                    const origin = mode === 'group' ? '钉钉群消息 · 回复将发回群内' : '钉钉单聊消息 · 回复只发回当前单聊'
                    const salutation = address ? `称呼我为 ${address}\n` : ''
                    const result = await runExternalCodexTurn(
                        this.engine, this.namespace, binding.sessionId, `[${origin}，请勿透露私人或敏感信息]\n${salutation}\n${prompt}`,
                        message.sessionWebhookExpiredTime - Date.now() - REPLY_RESERVE_MS, this.shutdown.signal, attachments,
                        ({ text, steps }) => {
                            if (!this.openCard || !canPublish()) return
                            live.steps = steps
                            const content = formatDingTalkProgress(text, steps)
                            if (!content) return
                            if (live.card) live.card.update(content)
                            else live.card = this.openCard({ mode, targetId, robotCode: message.robotCode ?? this.botId }, content, canPublish)
                        }, localId
                    )
                    // Send the acknowledgement first, but do not delay asking Codex.
                    await processingNotice
                    if (canPublish()) {
                        const answer = result.kind === 'completed' ? result.answer : null
                        const notices = [
                            input.partial ? '（部分聊天内容未提供或已截断。）' : '',
                            missingMedia ? ATTACHMENT_NOTICE : ''
                        ].filter(Boolean)
                        const notice = notices.length ? notices.join('\n') + '\n\n' : ''
                        const text = answer ? notice + answer : TURN_NOTICES[result.kind]
                        const card = live.card
                        live.card = undefined
                        const shown = await card?.finish(formatDingTalkProgress(text, live.steps)).catch(() => false)
                        const kind = answer ? 'answer' : 'notice'
                        if (shown) report(kind, 'card', { state: 'accepted', retries: 0 })
                        else await reply(text, canPublish, kind)
                    } else {
                        report('notice', 'text', { state: 'failed', retries: 0, reason: 'cancelled' })
                    }
                } finally {
                    void live.card?.finish('处理已结束。').catch(() => undefined)
                }
            }, { recoverDisconnected: mode === 'direct' })
        })
    }

    stop(): void {
        this.shutdown.abort()
        this.recent.clear()
        this.pending.clear()
    }
}
