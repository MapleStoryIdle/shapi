import { createHash, randomBytes, randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import type { WechatLoginState, WechatStatus } from '@hapi/protocol/schemas'
import type { Store } from '../store'
import type { Session, SyncEngine } from '../sync/syncEngine'
import { botDeliveryTarget, isActiveBotSession as isEligible, withBotSession, type BotEngine } from '../sync/botSession'
import { runExternalCodexTurn } from '../sync/externalCodexTurn'
import { readWechatMessage, WechatApi, WechatExpiredError, wechatOrigin, type WechatCredentials, type WechatMessage } from './ilink'

const TTL = 5 * 60_000
const TURN_TIMEOUT = 8 * 60_000
const LIMIT = 32
const SEEN_LIMIT = 512
const MAX_REPLY = 1500
const PREFIX = '微信私聊提问：\n'
type Engine = BotEngine & Pick<SyncEngine, 'getSessionsByNamespace'>
type Api = Pick<WechatApi, 'qr' | 'login' | 'updates' | 'reply'>
export type WechatWebOwner = { namespace: string; webSessionId: string }
type Login = { webSessionId: string; expiresAt: number; state: WechatLoginState; image: string | null; qr?: string;
    origin?: string; controller: AbortController; polling: boolean }
type Pairing = { webSessionId: string; botId: string; sessionId: string; id: string; code: string; claimed: boolean; expiresAt: number }
type Runner = { credentials: WechatCredentials; controller: AbortController; state: WechatStatus['connection'];
    seen: Set<string>; turn?: AbortController; notice?: Promise<void> }

function name(session: Session | undefined): string {
    return (session?.metadata?.name || session?.metadata?.summary?.text || session?.metadata?.path || 'Codex').slice(0, 100)
}

export class WechatManager {
    private readonly accounts = new Map<string, Runner>()
    private readonly logins = new Map<string, Login>()
    private readonly pairings = new Map<string, Pairing>()

    constructor(private readonly store: Store['wechatBots'], private readonly engine: Engine, private readonly api: Api = new WechatApi()) {}

    start(): void {
        for (const { namespace } of this.store.namespaces()) this.startAccount(namespace)
    }

    stop(): void {
        for (const login of this.logins.values()) login.controller.abort()
        for (const account of this.accounts.values()) account.controller.abort()
        this.logins.clear()
        this.accounts.clear()
        this.pairings.clear()
    }

    sessions(namespace: string): { id: string; name: string }[] {
        return this.engine.getSessionsByNamespace(namespace).filter(isEligible)
            .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100)
            .map(session => ({ id: session.id, name: name(session) }))
    }

    status(owner: WechatWebOwner): WechatStatus {
        const { namespace, webSessionId } = owner
        const account = this.store.get(namespace)
        const login = this.logins.get(namespace)
        const pairing = this.pairings.get(namespace)
        if (login && login.expiresAt <= Date.now()) {
            login.controller.abort()
            this.logins.delete(namespace)
        }
        if (pairing && pairing.expiresAt <= Date.now()) this.pairings.delete(namespace)
        return {
            connection: account ? this.accounts.get(namespace)?.state ?? 'error' : 'disconnected',
            binding: account?.sessionId ? { sessionId: account.sessionId, name: name(this.engine.getSessionByNamespace(account.sessionId, namespace)) } : null,
            login: login?.webSessionId === webSessionId ? { state: login.expiresAt <= Date.now() ? 'expired' : login.state,
                image: login.expiresAt > Date.now() ? login.image : null, expiresAt: login.expiresAt } : null,
            pairing: pairing?.webSessionId === webSessionId && pairing.expiresAt > Date.now() ? {
                id: pairing.id, code: pairing.code, claimed: pairing.claimed, expiresAt: pairing.expiresAt,
                sessionName: name(this.engine.getSessionByNamespace(pairing.sessionId, namespace))
            } : null
        }
    }

    async beginLogin(owner: WechatWebOwner): Promise<boolean> {
        const { namespace, webSessionId } = owner
        if (this.store.get(namespace)) return false
        for (const [key, login] of this.logins) {
            if (login.expiresAt <= Date.now()) { login.controller.abort(); this.logins.delete(key) }
        }
        const prior = this.logins.get(namespace)
        if (prior && ((prior.webSessionId !== webSessionId && prior.image) || prior.polling)) return false
        if (!prior && this.logins.size >= LIMIT) return false
        prior?.controller.abort()
        const login: Login = { webSessionId, state: 'waiting', expiresAt: Date.now() + TTL,
            image: null, controller: new AbortController(), polling: true }
        this.logins.set(namespace, login)
        try {
            const data = await this.api.qr(login.controller.signal)
            if (this.logins.get(namespace) !== login) return false
            login.qr = data.qrcode
            login.image = await QRCode.toDataURL(data.qrcode_img_content, { width: 240, margin: 2 })
            return true
        } catch {
            login.state = 'failed'
            return true
        } finally {
            login.polling = false
        }
    }

    async pollLogin(owner: WechatWebOwner, pin?: string): Promise<void> {
        const { namespace, webSessionId } = owner
        const login = this.logins.get(namespace)
        if (!login?.qr || login.webSessionId !== webSessionId || login.expiresAt <= Date.now() || login.polling) return
        if (login.state !== 'waiting' && login.state !== 'scanned' && (login.state !== 'pin' || !pin)) return
        login.polling = true
        try {
            const data = await this.api.login(login.qr, login.origin, login.state === 'pin' ? pin : undefined, login.controller.signal)
            if (this.logins.get(namespace) !== login || login.expiresAt <= Date.now()) return
            if (data.status === 'confirmed' && data.bot_token && data.ilink_bot_id && data.ilink_user_id) {
                const origin = data.baseurl || login.origin || 'https://ilinkai.weixin.qq.com'
                const result = this.store.connect(namespace, {
                    botId: data.ilink_bot_id, ownerId: data.ilink_user_id, token: data.bot_token, origin: wechatOrigin(origin)
                })
                if (result === 'connected') {
                    this.logins.delete(namespace)
                    this.startAccount(namespace)
                    return
                }
                login.state = result === 'conflict' ? 'already-linked' : 'failed'
            } else if (data.status === 'scaned_but_redirect' && data.redirect_host) {
                login.origin = wechatOrigin(data.redirect_host)
                login.state = 'scanned'
            } else if (data.status === 'scaned') login.state = 'scanned'
            else if (data.status.includes('need_verifycode')) login.state = 'pin'
            else if (data.status === 'verify_code_blocked' || data.status === 'expired') login.state = 'expired'
            else if (data.status === 'binded_redirect') login.state = 'already-linked'
            else if (data.status !== 'wait') login.state = 'failed'
            if (!['waiting', 'scanned', 'pin'].includes(login.state)) login.image = null
        } catch (error) {
            if (!(error instanceof Error) || (error.name !== 'TimeoutError' && error.name !== 'AbortError')) {
                login.state = 'failed'
                login.image = null
            }
        } finally {
            login.polling = false
        }
    }

    beginPairing(owner: WechatWebOwner, sessionId: string): boolean {
        const { namespace, webSessionId } = owner
        const account = this.store.get(namespace)
        const prior = this.pairings.get(namespace)
        if (!account || account.sessionId || this.accounts.get(namespace)?.state !== 'connected'
            || !isEligible(this.engine.getSessionByNamespace(sessionId, namespace))
            || (prior && prior.webSessionId !== webSessionId && prior.expiresAt > Date.now())) return false
        this.pairings.set(namespace, { webSessionId, botId: account.botId, sessionId, id: randomUUID(),
            code: randomBytes(10).toString('hex'), claimed: false, expiresAt: Date.now() + TTL })
        return true
    }

    confirm(owner: WechatWebOwner, id: string): boolean {
        const { namespace, webSessionId } = owner
        const pairing = this.pairings.get(namespace)
        if (pairing?.webSessionId !== webSessionId || pairing.id !== id || !pairing.claimed || pairing.expiresAt <= Date.now()
            || !isEligible(this.engine.getSessionByNamespace(pairing.sessionId, namespace))
            || !this.store.bind(namespace, pairing.botId, pairing.sessionId)) return false
        this.pairings.delete(namespace)
        return true
    }

    unbind(namespace: string): void {
        const existing = this.store.get(namespace)
        if (existing?.sessionId) this.store.unbind(namespace, existing.sessionId)
        this.pairings.delete(namespace)
        this.accounts.get(namespace)?.turn?.abort()
    }

    disconnect(namespace: string): void {
        this.store.disconnect(namespace)
        this.accounts.get(namespace)?.controller.abort()
        this.accounts.delete(namespace)
        this.logins.get(namespace)?.controller.abort()
        this.logins.delete(namespace)
        this.pairings.delete(namespace)
    }

    private startAccount(namespace: string): void {
        if (this.accounts.has(namespace)) return
        let credentials: ReturnType<Store['wechatBots']['credentials']>
        try { credentials = this.store.credentials(namespace) } catch {
            console.warn('[WeChat] Could not open saved credentials')
            return
        }
        if (!credentials) return
        const account: Runner = { credentials, controller: new AbortController(), state: 'connecting', seen: new Set() }
        this.accounts.set(namespace, account)
        void this.pollMessages(namespace, account, credentials.cursor).catch(() => { account.state = 'error' })
    }

    private async pollMessages(namespace: string, account: Runner, cursor: string): Promise<void> {
        const { credentials, controller } = account
        const { signal } = controller
        let delay = 1000
        while (!signal.aborted) {
            try {
                const startedAt = performance.now()
                const result = await this.api.updates(credentials, cursor, signal)
                if (signal.aborted) return
                account.state = 'connected'
                delay = 1000
                // Keep the cursor unacknowledged until the original binding is ready.
                let transferReady = true
                const before = result.msgs.length ? this.store.get(namespace) : null
                const adoption = before?.sessionId && this.engine.waitForCodexAdoption?.(before.sessionId)
                if (adoption) {
                    transferReady = await adoption
                    if (signal.aborted) return
                    const after = this.store.get(namespace)
                    if (before?.sessionId !== after?.sessionId || before?.boundAt !== after?.boundAt) {
                        // Never route an old batch to a newly paired session.
                        if (result.get_updates_buf) {
                            this.store.saveCursor(namespace, credentials.botId, result.get_updates_buf)
                            cursor = result.get_updates_buf
                        }
                        continue
                    }
                }
                // Persist the cursor before dispatch. Replaying an interrupted batch could run a command twice.
                if (result.get_updates_buf && result.get_updates_buf !== cursor) {
                    this.store.saveCursor(namespace, credentials.botId, result.get_updates_buf)
                    cursor = result.get_updates_buf
                }
                for (const value of result.msgs) {
                    const message = readWechatMessage(value, credentials)
                    if (message) this.receive(namespace, account, message, transferReady)
                }
                // Bound load even if the provider returns repeated non-empty batches immediately.
                const pause = (result.msgs.length ? 100 : 350) - (performance.now() - startedAt)
                if (pause > 0) await Bun.sleep(pause)
            } catch (error) {
                if (signal.aborted) return
                if (error instanceof WechatExpiredError) {
                    account.state = 'expired'
                    account.turn?.abort()
                    return
                }
                if (error instanceof Error && error.name === 'TimeoutError') continue
                if (account.state !== 'error') console.warn('[WeChat] Message polling failed; retrying')
                account.state = 'error'
                await Bun.sleep(delay)
                delay = Math.min(30_000, delay * 2)
            }
        }
    }

    private receive(namespace: string, account: Runner, message: WechatMessage, transferReady: boolean): void {
        const now = Date.now()
        if (message.createdAt < now - TTL || message.createdAt > now + 60_000 || account.seen.has(message.id)) return
        account.seen.add(message.id)
        if (account.seen.size > SEEN_LIMIT) {
            const oldest = account.seen.values().next().value
            if (oldest) account.seen.delete(oldest)
        }
        const { botId } = account.credentials
        const signal = account.controller.signal
        const binding = this.store.get(namespace)
        if (!binding || binding.botId !== botId || signal.aborted
            || (binding.boundAt !== null && message.createdAt < binding.boundAt)) return
        const notice = (text: string) => {
            if (account.notice) return
            account.notice = this.api.reply(account.credentials, message.contextToken, text, signal)
                .catch(() => { if (!signal.aborted) console.warn('[WeChat] Could not deliver a status reply') })
                .finally(() => { account.notice = undefined })
        }
        const pairing = this.pairings.get(namespace)
        const bind = /^\/shapi-bind(?:\s|$)/i.test(message.text)
        if (bind) {
            if (binding.sessionId) {
                notice('此私聊已绑定 SHAPI 会话。如需更换，请先在网页解除绑定。')
                return
            }
            const code = /^\/shapi-bind\s+([0-9a-f]{20})$/i.exec(message.text)?.[1]?.toLowerCase()
            if (!code || pairing?.botId !== botId || pairing.code !== code || pairing.expiresAt <= now
                || message.createdAt < pairing.expiresAt - TTL) {
                notice('绑定码无效或已过期。请在 SHAPI 重新生成绑定码，复制并发送完整指令。')
                return
            }
            pairing.claimed = true
            notice('已收到绑定码，请回 SHAPI 网页确认。')
            return
        }
        if (!binding.sessionId || binding.boundAt === null) {
            notice(pairing?.claimed && pairing.expiresAt > now
                ? '请先回 SHAPI 网页确认绑定，再重新发送消息。'
                : '微信已连接，尚未绑定会话。请在 SHAPI 的「微信机器人」中选择会话并发送绑定指令。')
            return
        }
        const { sessionId, boundAt } = binding
        if (message.text === '/shapi-test') { notice('微信已连接，此私聊已绑定 SHAPI 会话。'); return }
        const localId = `wechat-${createHash('sha256').update(JSON.stringify([botId, message.id])).digest('hex')}`
        if (this.store.hasSubmitted(namespace, sessionId, localId)) return
        if (!transferReady) { notice('Codex 切换未确认，请检查会话后重新发送。'); return }
        if (account.turn) { notice('SHAPI 正在处理上一条消息，请稍后重发。'); return }
        const turn = new AbortController()
        account.turn = turn
        const turnSignal = AbortSignal.any([signal, turn.signal])
        const bound = () => {
            if (turnSignal.aborted) return false
            const current = this.store.get(namespace)
            return current?.botId === botId && current.sessionId === sessionId && current.boundAt === boundAt
        }
        const valid = () => message.createdAt >= Date.now() - TTL && bound()
        void withBotSession(this.engine, namespace, sessionId, valid, notice, async stillReady => {
            const result = await runExternalCodexTurn(this.engine, namespace, sessionId, PREFIX + message.text, TURN_TIMEOUT,
                turnSignal, [], undefined, localId)
            const reply = result.kind === 'completed' ? result.answer || '这轮已结束，暂无文字答复。'
                : result.kind === 'timed-out' ? '本次等待超时，请在 SHAPI 查看会话。'
                : result.kind === 'cancelled' ? '' : '这轮没有完成，请在 SHAPI 查看会话。'
            const chars = Array.from(reply)
            for (let offset = 0; offset < chars.length; offset += MAX_REPLY) {
                if (!bound() || !stillReady()) return
                await this.api.reply(account.credentials, message.contextToken, chars.slice(offset, offset + MAX_REPLY).join(''), turnSignal)
            }
            if (result.kind === 'completed' && result.answer) {
                this.engine.recordBotDelivery(namespace, sessionId, localId, {
                    channel: 'wechat', mode: 'direct', target: botDeliveryTarget(account.credentials.ownerId), at: Date.now()
                })
            }
        }).catch(() => {
            if (!turnSignal.aborted) console.warn('[WeChat] Could not complete the turn or deliver its reply')
        }).finally(() => { if (account.turn === turn) account.turn = undefined })
    }
}
