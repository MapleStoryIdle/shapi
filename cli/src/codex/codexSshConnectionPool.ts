import { CODEX_SSH_IGNORE_REQUEST, CODEX_SSH_CONNECTION_LOST, CodexSshRpcError, CodexSshRequestNotSentError } from './codexSshAppServerClient'
import type { NativeCodexAppServerClient } from './nativeSessionDirectSend'
import type { TurnInterruptResponse } from './appServerTypes'
import { asyncQuestionReplyId, CodexLocalSessionActiveTurnIdSchema, NativeCodexSteerMessageIdSchema, parseCodexAsyncReply } from '@hapi/protocol/schemas'
import { z } from 'zod'

type NotificationHandler = (method: string, params: unknown) => void
type RequestHandler = (params: unknown, context?: { requestId: string | number | null }) => unknown
type Lease = {
    connected: boolean
    notification: NotificationHandler | null
    handlers: Map<string, RequestHandler>
    released: Promise<typeof CODEX_SSH_IGNORE_REQUEST>
    release: () => void
}

const ALLOWED_METHODS = new Set(['thread/loaded/list', 'thread/read', 'thread/resume', 'thread/queue/add', 'turn/interrupt', 'turn/steer', 'skills/list'])
const exactTurnSteer = z.object({
    threadId: z.string().min(1),
    expectedTurnId: CodexLocalSessionActiveTurnIdSchema,
    clientUserMessageId: z.string().min(1),
    input: z.tuple([z.object({ type: z.literal('text'), text: z.string().trim().min(1), text_elements: z.tuple([]) }).strict()])
}).strict().refine(({ clientUserMessageId, input }) => {
    const reply = parseCodexAsyncReply(input[0].text)
    return reply !== null
        ? clientUserMessageId === asyncQuestionReplyId('native-answer', reply.callId)
        : NativeCodexSteerMessageIdSchema.safeParse(clientUserMessageId).success && !input[0].text.trimStart().startsWith('/')
})

/**
 * One connection to an existing Codex daemon, shared by bounded local leases.
 * No process creation, configuration overrides or automatic RPC replay.
 * Recovery may resume the exact existing thread inside this daemon only.
 * Releasing a lease cannot answer a native question or stop a native turn.
 */
export class CodexSshConnectionPool {
    private readonly leases = new Set<Lease>()
    private transport: NativeCodexAppServerClient | null = null
    private connecting: Promise<NativeCodexAppServerClient> | null = null
    private closing: Promise<void> = Promise.resolve()
    private idleTimer: ReturnType<typeof setTimeout> | null = null
    private inFlight = 0
    private failures = 0
    private retryAt = 0
    private disposed = false
    private readonly resumedThreads = new Set<string>()

    constructor(
        private readonly createTransport: () => NativeCodexAppServerClient,
        private readonly options: { maxLeases?: number; maxRequests?: number; idleMs?: number; now?: () => number } = {}
    ) {}

    private now(): number { return (this.options.now ?? Date.now)() }

    createClient(): NativeCodexAppServerClient {
        let release!: () => void
        const released = new Promise<typeof CODEX_SSH_IGNORE_REQUEST>((resolve) => {
            release = () => resolve(CODEX_SSH_IGNORE_REQUEST)
        })
        const lease: Lease = { connected: false, notification: null, handlers: new Map(), released, release }
        let closed = false
        const connect = async (): Promise<void> => {
            if (closed || this.disposed) throw new Error('Native Codex connection lease is closed')
            if (!lease.connected) {
                if (this.leases.size >= (this.options.maxLeases ?? 16)) throw new Error('Native Codex connection limit reached; delivery will wait')
                lease.connected = true
                this.leases.add(lease)
            }
            if (this.idleTimer) clearTimeout(this.idleTimer)
            this.idleTimer = null
            await this.open()
            if (closed || this.disposed) throw new Error('Native Codex connection lease is closed')
        }
        const request: NonNullable<NativeCodexAppServerClient['request']> = async (method, params, options) => {
            if (!ALLOWED_METHODS.has(method)) throw new CodexSshRequestNotSentError(`Native isolation does not allow ${method}`)
            if (method === 'turn/steer' && !exactTurnSteer.safeParse(params).success) {
                throw new CodexSshRequestNotSentError('Native isolation only allows exact-turn steering for an explicit follow-up or async question reply')
            }
            if (method === 'thread/resume') {
                const input = params as Record<string, unknown> | null
                if (!input || typeof input.threadId !== 'string' || !input.threadId.trim()
                    || input.excludeTurns !== true
                    || Object.keys(input).some((key) => key !== 'threadId' && key !== 'excludeTurns')) {
                    throw new CodexSshRequestNotSentError('Native isolation only allows exact-thread recovery without configuration overrides')
                }
            }
            if (this.inFlight >= (this.options.maxRequests ?? 32)) throw new CodexSshRequestNotSentError('Native Codex request limit reached; delivery will wait')
            this.inFlight += 1
            try {
                try { await connect() } catch (error) {
                    throw new CodexSshRequestNotSentError(error instanceof Error ? error.message : 'Native Codex connection is unavailable')
                }
                const transport = this.transport
                if (!transport?.request) throw new Error('Native Codex connection is unavailable')
                if (method === 'thread/resume') {
                    const threadId = (params as { threadId: string }).threadId
                    if (!this.resumedThreads.has(threadId) && this.resumedThreads.size >= 12) {
                        throw new CodexSshRequestNotSentError('Native recovery subscription limit reached; delivery will wait')
                    }
                    // Reserve before awaiting: even a lost response may have
                    // subscribed this physical connection to the thread.
                    this.resumedThreads.add(threadId)
                }
                try {
                    return await transport.request(method, params, options)
                } catch (error) {
                    // A timed-out write may have been accepted. Close our
                    // connection and propagate the uncertainty; never replay.
                    if (!(error instanceof CodexSshRpcError)) this.invalidate(transport)
                    throw error
                }
            } finally {
                this.inFlight -= 1
            }
        }
        return {
            connect,
            initialize: async () => { await connect(); return {} },
            request,
            resumeThread: async () => { throw new Error('Native isolation forbids thread/resume') },
            startTurn: async () => { throw new Error('Native isolation forbids turn/start') },
            interruptTurn: async (params) => await request('turn/interrupt', params) as TurnInterruptResponse,
            setNotificationHandler: (handler) => { lease.notification = handler },
            registerRequestHandler: (method, handler) => { lease.handlers.set(method, handler) },
            disconnect: async () => {
                closed = true
                lease.connected = false
                lease.notification = null
                lease.handlers.clear()
                lease.release()
                this.leases.delete(lease)
                this.scheduleIdleClose()
            }
        }
    }

    private async open(): Promise<NativeCodexAppServerClient> {
        if (this.disposed) throw new Error('Native Codex connection pool is closed')
        if (this.connecting) return this.connecting
        if (this.transport?.isConnected && !this.transport.isConnected()) this.invalidate(this.transport)
        if (this.transport) return this.transport
        if (this.now() < this.retryAt) throw new Error('Native Codex connection is backing off; delivery will wait')
        const opening = (async () => {
            await this.closing
            if (this.disposed) throw new Error('Native Codex connection pool is closed')
            const transport = this.createTransport()
            this.transport = transport
            transport.setNotificationHandler((method, params) => {
                for (const lease of this.leases) {
                    try { lease.notification?.(method, params) } catch { /* Observer failure is local. */ }
                }
            })
            transport.registerRequestHandler?.('item/tool/requestUserInput', (params, context) => {
                for (const lease of this.leases) {
                    const handler = lease.handlers.get('item/tool/requestUserInput')
                    if (!handler) continue
                    try {
                        const result = handler(params, context)
                        if (result === CODEX_SSH_IGNORE_REQUEST) continue
                        return Promise.race([Promise.resolve(result), lease.released])
                            .then((value) => lease.connected ? value : CODEX_SSH_IGNORE_REQUEST)
                            .catch(() => CODEX_SSH_IGNORE_REQUEST)
                    } catch { /* Never reject a native approval on behalf of a broken observer. */ }
                }
                return CODEX_SSH_IGNORE_REQUEST
            })
            try {
                await transport.connect()
                if (this.disposed || this.transport !== transport) throw new Error('Native Codex connection was closed')
                await transport.initialize({
                    clientInfo: { name: 'hapi-native-observer', version: '1.0.0' },
                    capabilities: { experimentalApi: true }
                })
                if (this.disposed || this.transport !== transport) throw new Error('Native Codex connection was closed')
                this.failures = 0
                this.retryAt = 0
                return transport
            } catch (error) {
                this.invalidate(transport)
                throw error
            }
        })()
        this.connecting = opening
        try { return await opening } finally {
            if (this.connecting === opening) this.connecting = null
        }
    }

    private invalidate(transport: NativeCodexAppServerClient): void {
        if (this.transport !== transport) return
        this.transport = null
        this.resumedThreads.clear()
        this.failures += 1
        this.retryAt = this.now() + Math.min(30_000, 1_000 * 2 ** Math.min(this.failures - 1, 5))
        transport.setNotificationHandler(null)
        this.closing = transport.disconnect().catch(() => {})
        for (const lease of [...this.leases]) {
            try { lease.notification?.(CODEX_SSH_CONNECTION_LOST, null) } catch { /* Local observer only. */ }
        }
    }

    private scheduleIdleClose(): void {
        if (this.disposed || this.leases.size || this.idleTimer) return
        // Releasing the last local lease also releases resume subscriptions;
        // no thread/unsubscribe or native lifecycle operation is necessary.
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null
            if (this.leases.size) return
            const transport = this.transport
            this.transport = null
            this.resumedThreads.clear()
            if (transport) {
                transport.setNotificationHandler(null)
                this.closing = transport.disconnect().catch(() => {})
            }
        }, this.resumedThreads.size ? 0 : (this.options.idleMs ?? 10_000))
        this.idleTimer.unref?.()
    }

    dispose(): void {
        this.disposed = true
        if (this.idleTimer) clearTimeout(this.idleTimer)
        this.idleTimer = null
        for (const lease of this.leases) {
            lease.connected = false
            lease.release()
            lease.handlers.clear()
            lease.notification = null
        }
        this.leases.clear()
        this.resumedThreads.clear()
        const transport = this.transport
        this.transport = null
        if (transport) {
            transport.setNotificationHandler(null)
            this.closing = transport.disconnect().catch(() => {})
        }
    }
}
