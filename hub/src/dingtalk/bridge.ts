import { isObject } from '@hapi/protocol'
import {
    DingTalkGroupIdSchema, DingTalkStaffIdSchema, type AttachmentMetadata
} from '@hapi/protocol/schemas'
import { z } from 'zod'
import type { DingTalkBindingStore } from '../store/dingTalkBindings'
import type { Session, SyncEngine } from '../sync/syncEngine'
import { dingTalkContentSchema, readDingTalkInput, type DingTalkAttachmentRef } from './messageContent'
import type { DingTalkPairings } from './pairings'
import { formatDingTalkProgress, type DingTalkCardTarget, type DingTalkReplyCard } from './card'
import type { DingTalkTurnOutput } from './turnOutput'
import { runExternalCodexTurn, type ExternalTurnResult as TurnResult } from '../sync/externalCodexTurn'

const MAX_AGE = 5 * 60_000
const MAX_QUEUE_PER_CHAT = 5
const MAX_QUEUE_TOTAL = 32
const MAX_REPLY_CHARS = 2000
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

type Engine = Pick<SyncEngine, 'getSessionByNamespace' | 'sendMessage' | 'subscribe'> & Partial<Pick<SyncEngine, 'waitForCodexAdoption'>>
type Bindings = Pick<DingTalkBindingStore, 'forTarget'>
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

export function canUseDingTalkSession(session: Session | undefined): boolean {
    return session?.active === true
        && session.metadata?.flavor === 'codex'
        && session.metadata.controlOwner !== 'external'
        && session.agentState?.controlledByUser === false
}

function senderAddress(nick: string | undefined): string {
    const name = nick?.replace(/[\p{Cc}\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/gu, '').trim() ?? ''
    return Array.from(nameSegments.segment(name), part => part.segment).slice(-2).join('').trim()
}

function validReplyUrl(input: string): boolean {
    const url = new URL(input)
    return url.origin === 'https://oapi.dingtalk.com'
        && !url.username && !url.password && !url.hash
        && url.pathname === '/robot/sendBySession'
        && Boolean(url.searchParams.get('session'))
}

export async function sendDingTalkText(url: string, content: string): Promise<void> {
    if (!validReplyUrl(url)) throw new Error('Invalid DingTalk reply URL')
    const result = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msgtype: 'text', text: { content } })
    })
    const body: unknown = await result.json()
    if (!result.ok || !isObject(body) || body.errcode !== 0) {
        throw new Error('DingTalk rejected the reply')
    }
}

export class DingTalkBridge {
    private readonly queues = new Map<string, { tail: Promise<void>; length: number }>()
    private readonly seen = new Map<string, number>()
    private readonly shutdown = new AbortController()
    private count = 0

    constructor(
        readonly namespace: string,
        private readonly botId: string,
        private readonly bindings: Bindings,
        private readonly engine: Engine,
        private readonly reply: (url: string, text: string) => Promise<void> = sendDingTalkText,
        private readonly prepareAttachments?: PrepareAttachments,
        private readonly pairings?: Pick<DingTalkPairings, 'claim'>,
        private readonly openCard?: OpenCard
    ) {}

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

        const stillBound = () => {
            const current = this.bindings.forTarget(this.namespace, this.botId, mode, targetId)
            return current?.bindingId === binding.bindingId && current.sessionId === binding.sessionId
        }
        const canPublish = () => !this.shutdown.signal.aborted && stillBound()
            && canUseDingTalkSession(this.engine.getSessionByNamespace(binding.sessionId, this.namespace))
        const reply = async (text: string, allowed = stillBound): Promise<boolean> => {
            const chars = Array.from(text)
            for (let offset = 0; offset < chars.length; offset += MAX_REPLY_CHARS) {
                if (this.shutdown.signal.aborted || !allowed() || message.sessionWebhookExpiredTime <= Date.now()) return false
                await this.reply(message.sessionWebhook, chars.slice(offset, offset + MAX_REPLY_CHARS).join(''))
            }
            return true
        }

        const queue = this.queues.get(chatKey) ?? { tail: Promise.resolve(), length: 0 }
        if (queue.length >= MAX_QUEUE_PER_CHAT || this.count >= MAX_QUEUE_TOTAL) return Promise.resolve()
        queue.length++
        this.count++
        this.queues.set(chatKey, queue)
        queue.tail = queue.tail.then(async () => {
            if (this.shutdown.signal.aborted || !stillBound() || message.sessionWebhookExpiredTime <= Date.now()) return
            if (input.ping) {
                await reply(mode === 'group' ? '钉钉已连通，此群已绑定 SHAPI 会话。' : '钉钉单聊已连通，已绑定 SHAPI 会话。')
                return
            }

            const adoption = this.engine.waitForCodexAdoption?.(binding.sessionId)
            if (adoption) {
                const ready = await adoption
                if (!stillBound() || this.shutdown.signal.aborted) return
                if (!ready) {
                    await reply('Codex 切换未确认，请检查会话后重新发送。')
                    return
                }
            }
            const session = this.engine.getSessionByNamespace(binding.sessionId, this.namespace)
            if (!canUseDingTalkSession(session)) {
                await reply('会话未就绪。请在 SHAPI 打开绑定的远程 Codex 会话。')
                return
            }
            if (session?.thinking) {
                await reply('SHAPI 正在处理上一条消息，请稍后再试。')
                return
            }

            const processingNotice = reply('处理中…', canPublish).catch(() => false)
            const live: { card?: DingTalkReplyCard; steps?: DingTalkTurnOutput['progress']['steps'] } = {}
            try {
                const attachments = input.attachments.length && this.prepareAttachments
                    ? await this.prepareAttachments(binding.sessionId, input.attachments, message.robotCode,
                        AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(90_000)]))
                    : []
                if (this.shutdown.signal.aborted || !stillBound() || message.sessionWebhookExpiredTime <= Date.now()) return
                if (!canUseDingTalkSession(this.engine.getSessionByNamespace(binding.sessionId, this.namespace))) return

                const missingMedia = input.missingMedia || attachments.length < input.attachments.length
                if (input.attachmentOnly && !attachments.length) {
                    await processingNotice
                    await reply('没有取到可读取的图片或文件，请重新发送原附件。')
                    return
                }
                const prompt = missingMedia ? input.prompt + '\n\n提示：本轮部分附件无法读取，不要猜测内容。' : input.prompt
                const origin = mode === 'group' ? '钉钉群消息 · 回复将发回群内' : '钉钉单聊消息 · 回复只发回当前单聊'
                const salutation = address ? `称呼我为 ${address}\n` : ''
                const result = await this.runTurn(
                    binding.sessionId, `[${origin}，请勿透露私人或敏感信息]\n${salutation}\n${prompt}`, attachments,
                    message.sessionWebhookExpiredTime - Date.now() - REPLY_RESERVE_MS,
                    ({ text, steps }) => {
                        if (!this.openCard || !canPublish()) return
                        live.steps = steps
                        const content = formatDingTalkProgress(text, steps)
                        if (!content) return
                        if (live.card) live.card.update(content)
                        else live.card = this.openCard({ mode, targetId, robotCode: message.robotCode ?? this.botId }, content, canPublish)
                    }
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
                    if (!shown && canPublish()) await reply(text, canPublish)
                }
            } finally {
                void live.card?.finish('处理已结束。').catch(() => undefined)
            }
        }).catch(() => {
            console.warn('[DingTalk] Could not deliver the reply')
        }).finally(() => {
            queue.length--
            this.count--
            if (!queue.length) this.queues.delete(chatKey)
        })
        return queue.tail
    }

    stop(): void {
        this.shutdown.abort()
    }

    private runTurn(
        sessionId: string, prompt: string, attachments: AttachmentMetadata[], timeoutMs: number,
        onProgress: (progress: DingTalkTurnOutput['progress']) => void
    ): Promise<TurnResult> {
        return runExternalCodexTurn(this.engine, this.namespace, sessionId, prompt, timeoutMs, this.shutdown.signal, attachments, onProgress)
    }
}
