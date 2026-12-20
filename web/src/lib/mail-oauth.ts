import { z } from 'zod'
import { mailCallback, MailProviderSchema, type MailProvider, type MailRequest, type MailResult } from '@hapi/protocol/schemas'

const storageKey = 'shapi.mail.pending'
const pending = z.object({
    provider: MailProviderSchema, state: z.string().length(43), identity: z.string(), machine: z.string(), expires: z.number()
})
type Return = { machine: string; identity: string; request?: Extract<MailRequest, { op: 'oauthFinish' }> }
let incoming: Return | undefined

export function beginMailOAuth(provider: MailProvider, result: Extract<MailResult, { kind: 'authorize' }>, identity: string, machine: string) {
    const url = new URL(result.url)
    const expected = provider === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth'
        : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
    if (url.origin + url.pathname !== expected || url.searchParams.get('state') !== result.state
        || url.searchParams.get('redirect_uri') !== location.origin + mailCallback(provider)) throw Error('Invalid mail redirect')
    sessionStorage.setItem(storageKey, JSON.stringify({ provider, state: result.state, machine, identity, expires: Date.now() + 600000 }))
    location.assign(url.href)
}

// Strip the code before the SPA router, telemetry or query caches see it.
// Only a nonce and the original local selection survive the login redirect.
export function captureMailOAuth() {
    if (!MailProviderSchema.options.some(p => location.pathname === mailCallback(p))) return
    const path = location.pathname
    const params = new URLSearchParams(location.search)
    history.replaceState(null, '', '/plugins/mail')
    try {
        const data = pending.parse(JSON.parse(sessionStorage.getItem(storageKey) ?? 'null'))
        const { machine, identity, state, provider } = data
        if (path !== mailCallback(provider) || data.expires <= Date.now() || params.get('state') !== state) return
        sessionStorage.removeItem(storageKey)
        const code = params.get('code')
        incoming = { machine, identity, request: code && !params.has('error') ? { op: 'oauthFinish', code, state, provider } : undefined }
    } catch { /* No matching sign-in in this tab. */ }
}

export function pendingMailOAuth() { return incoming }
export function claimMailOAuth(identity: string) {
    if (incoming?.identity !== identity) return
    const event = incoming
    incoming = undefined
    return event
}
