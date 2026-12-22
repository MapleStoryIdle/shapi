import { setTimeout as sleep } from 'node:timers/promises'
import { isObject } from '@hapi/protocol'
import type { DingTalkDelivery } from '@hapi/protocol/schemas'

const MAX_REPLY_CHARS = 2000
const BACKOFF = [5_000, 15_000]
const MAX_WAIT_MS = 15_000

type Reason = NonNullable<DingTalkDelivery['reason']>
export type Report = Omit<DingTalkDelivery, 'kind' | 'channel' | 'at'>

// Never retain the response, raw exception, body or webhook URL in diagnostics.
export class DingTalkSendError extends Error {
    constructor(readonly reason: Reason, readonly code?: number, readonly retryAfterMs = 0) {
        super('DingTalk reply: ' + reason)
    }
}

export function validReplyUrl(input: string): boolean {
    const url = new URL(input)
    return url.origin === 'https://oapi.dingtalk.com'
        && !url.username && !url.password && !url.hash
        && url.pathname === '/robot/sendBySession'
        && Boolean(url.searchParams.get('session'))
}

function retryAfter(response: Response) {
    const value = response.headers.get('retry-after')
    if (!value) return 0
    if (/^\d+$/.test(value)) return Number(value) * 1000
    return Math.max(0, Date.parse(value) - Date.now()) || 0
}

export async function sendDingTalkText(url: string, content: string, signal = AbortSignal.timeout(10_000)): Promise<void> {
    if (!validReplyUrl(url)) throw new DingTalkSendError('rejected')
    let result: Response
    try {
        result = await fetch(url, {
            method: 'POST', redirect: 'error', signal,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ msgtype: 'text', text: { content } })
        })
    } catch {
        throw new DingTalkSendError(signal.aborted ? 'timeout' : 'network')
    }
    if (!result.ok) {
        await result.body?.cancel().catch(() => undefined)
        const code = result.status
        const reason = code === 429 ? 'limited' : code === 408 ? 'timeout' : code >= 500 ? 'server' : 'rejected'
        throw new DingTalkSendError(reason, code, retryAfter(result))
    }
    const body: unknown = await result.json().catch(() => null)
    if (!isObject(body) || typeof body.errcode !== 'number' || !Number.isSafeInteger(body.errcode)) {
        throw new DingTalkSendError(signal.aborted ? 'timeout' : 'invalid')
    }
    const code = body.errcode
    if (code === 0) return
    const reason = code === -1 ? 'server' : code === 88 || code === 130101 ? 'limited' : 'rejected'
    throw new DingTalkSendError(reason, code, retryAfter(result))
}

// One retry budget per reply, not per chunk. A retry never re-enters the Agent turn.
export async function deliverText(text: string, options: {
    send: (chunk: string, signal: AbortSignal) => Promise<void>
    allowed: () => boolean
    deadline: number
    shutdown: AbortSignal
    manual?: boolean
    wait?: (ms: number, signal: AbortSignal) => Promise<void>
    report: (status: Report, remaining?: string, retryAfterMs?: number) => void
}): Promise<boolean> {
    const { send, allowed, deadline, shutdown, report } = options
    let retries = 0
    let uncertain = false
    let offset = 0
    const chars = Array.from(text)
    function failed(reason: Reason, code?: number, retryAfterMs = 0) {
        report({ state: uncertain ? 'unknown' : 'failed', retries, reason, code },
            reason === 'cancelled' || reason === 'expired' ? undefined : chars.slice(offset).join(''), retryAfterMs)
        return false
    }
    for (; offset < chars.length; offset += MAX_REPLY_CHARS) {
        const part = chars.slice(offset, offset + MAX_REPLY_CHARS).join('')
        let retry = false
        for (;;) {
            if (shutdown.aborted || !allowed()) return failed('cancelled')
            const remaining = deadline - Date.now()
            if (remaining <= 0) return failed('expired')
            const signal = AbortSignal.any([shutdown, AbortSignal.timeout(Math.min(5000, Math.ceil(remaining)))])
            if (retry) retries++
            try {
                await send(part, signal)
                uncertain = false
                break
            } catch (error) {
                if (shutdown.aborted) return failed('cancelled')
                const failure = error instanceof DingTalkSendError ? error : new DingTalkSendError('invalid')
                const { reason, code } = failure
                // Lost acknowledgements are not proof that the server discarded a POST.
                uncertain ||= reason === 'network' || reason === 'timeout' || reason === 'invalid'
                const delay = Math.max(BACKOFF[retries] ?? Infinity, failure.retryAfterMs)
                if (options.manual || !['network', 'timeout', 'limited', 'server'].includes(reason) || delay > MAX_WAIT_MS
                    || Date.now() + delay + 100 >= deadline) return failed(reason, code, failure.retryAfterMs)
                report({ state: 'retrying', retries, reason, code })
                if (options.wait) await options.wait(delay, shutdown)
                else await sleep(delay, undefined, { signal: shutdown }).catch(() => undefined)
                retry = true
            }
        }
    }
    report({ state: 'accepted', retries })
    return true
}
