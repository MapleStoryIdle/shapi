import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { mailCallback, type CloudAccount, type MailProvider, type MailRequest, type CredentialInput } from '@hapi/protocol/schemas'
import { sealCredential } from '@hapi/protocol/sealCredential'
import type { createCredentialVault } from '../credentials'
import { AuthExpired, cloudInbox, gmail, graph, requestText } from './cloud'
import type { InboxRequest } from './imap'

type Vault = ReturnType<typeof createCredentialVault>
type Start = Extract<MailRequest, { op: 'oauthStart' }>
type Finish = Extract<MailRequest, { op: 'oauthFinish' }>
type Flow = Start & { verifier: string; appId: string; expires: number }
const microsoft = 'https://login.microsoftonline.com/common/oauth2/v2.0/'
const providers = {
    google: {
        authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
        scope: 'https://www.googleapis.com/auth/gmail.readonly'
    },
    microsoft: {
        authorize: microsoft + 'authorize', token: microsoft + 'token',
        scope: 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read'
    }
}
const tokens = z.object({
    access_token: z.string().min(1).max(32768), refresh_token: z.string().min(1).max(8192).optional(),
    expires_in: z.number().positive().default(3600)
})
const profile = z.object({ emailAddress: z.string().optional(), mail: z.string().nullish(), userPrincipalName: z.string().optional() })
const nonce = () => randomBytes(32).toString('base64url')

export function mailOAuth(home: string, vault: Vault, online: () => boolean) {
    const pending = new Map<string, Flow>()
    const cached = new Map<string, { token: string; expires: number }>()
    const inbox = cloudInbox()
    const apps = async () => (await vault.inventory()).filter(e => e.plugin === 'mail' && e.kind === 'login'
        && e.scope === 'machine' && e.env === 'oauth' && (e.alias === 'google' || e.alias === 'microsoft'))
    const client = <T>(provider: MailProvider, appId: string, run: (id: string, secret: string) => Promise<T>) =>
        vault.useCredential(home, 'mail', { entryId: appId, machine: true, env: 'oauth', alias: provider }, async value => {
            if (value.kind !== 'login' || !online()) throw new AuthExpired()
            return run(value.username, value.password)
        })

    async function start(q: Start) {
        const app = (await apps()).find(a => a.alias === q.provider)
        if (!app) throw new AuthExpired()
        const id = await client(q.provider, app.id, async value => value)
        const state = nonce()
        const verifier = nonce()
        if (pending.size >= AGENT_REQUEST_LIMIT) pending.delete(pending.keys().next().value!)
        pending.set(state, { ...q, verifier, appId: app.id, expires: Date.now() + 600000 })
        const spec = providers[q.provider]
        const params = new URLSearchParams({
            client_id: id, scope: spec.scope, response_type: 'code', redirect_uri: q.origin + mailCallback(q.provider),
            state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            ...(q.provider === 'google' ? { access_type: 'offline', prompt: 'select_account consent' } : { prompt: 'select_account' })
        })
        return { kind: 'authorize' as const, url: spec.authorize + '?' + params, state }
    }

    async function exchange(provider: MailProvider, appId: string, values: Record<string, string>, signal: AbortSignal) {
        return client(provider, appId, async (client_id, client_secret) => {
            const body = new URLSearchParams({ client_id, client_secret, ...values })
            const result = await requestText(providers[provider].token, { method: 'POST', signal, body }, 65536)
            return tokens.parse(JSON.parse(result.text))
        })
    }

    // Two inboxes can refresh simultaneously. Serialize the read/seal/save
    // sequence, not network traffic, so one rotation cannot stale the other.
    let writing = Promise.resolve()
    function save(input: CredentialInput) {
        const task = writing.then(() => persist(input))
        writing = task.then(() => {}, () => {})
        return task
    }
    async function persist(input: CredentialInput) {
        const status = await vault.manage({ action: 'status' })
        if (!status.ok || !online()) throw new AuthExpired()
        const result = await vault.manage(await sealCredential(status.publicKey, status.revision, input))
        if (!result.ok) throw new AuthExpired()
        return result.entries
    }
    function cache(id: string, t: z.infer<typeof tokens>) {
        cached.set(id, { token: t.access_token, expires: Date.now() + Math.min(t.expires_in - 90, 3300) * 1000 })
    }
    async function identify(provider: MailProvider, token: string, signal: AbortSignal) {
        const url = provider === 'google' ? gmail + '/profile' : graph + '?$select=mail,userPrincipalName'
        const user = profile.parse(JSON.parse((await requestText(url, {
            headers: { Authorization: 'Bearer ' + token }, signal
        }, 65536)).text))
        return z.email().max(254).toLowerCase().parse(provider === 'google' ? user.emailAddress : user.mail || user.userPrincipalName)
    }
    async function finish(q: Finish, revision: number, existing: string[]): Promise<CloudAccount> {
        const flow = pending.get(q.state)
        pending.delete(q.state)
        if (!flow || q.provider !== flow.provider || revision !== flow.revision || flow.expires <= Date.now()) throw new AuthExpired()
        const { alias, provider, appId } = flow
        const signal = AbortSignal.timeout(16000)
        const t = await exchange(provider, appId, { grant_type: 'authorization_code', code: q.code,
            redirect_uri: flow.origin + mailCallback(provider), code_verifier: flow.verifier }, signal)
        if (!t.refresh_token) throw new AuthExpired()
        const headers = { Authorization: 'Bearer ' + t.access_token }
        const address = await identify(provider, t.access_token, signal)
        if (existing.includes(address)) throw new DuplicateMail()
        // Verify actual mailbox access before committing any account credential.
        const url = provider === 'google' ? gmail + '/messages?labelIds=INBOX&maxResults=1' : graph + '/mailFolders/inbox/messages?$select=id&$top=1'
        await requestText(url, { headers, signal }, 65536)
        const entries = await save({ kind: 'token', token: t.refresh_token, plugin: 'mail', scope: 'machine', root: '', alias,
            env: provider, isDefault: false, production: false, expiresAt: null })
        const entry = entries.find(e => e.kind === 'token' && e.plugin === 'mail' && e.scope === 'machine' && e.alias === alias && e.env === provider)
        if (!entry) throw new AuthExpired()
        cache(entry.id, t)
        return { alias, address, provider, appId, id: entry.id, project: null }
    }
    async function query(a: CloudAccount, q: InboxRequest, signal: AbortSignal) {
        return vault.useCredential(home, 'mail', { machine: true, entryId: a.id, alias: a.alias, env: a.provider }, async c => {
            if (c.kind !== 'token' || !online()) throw new AuthExpired()
            let access = cached.get(a.id)
            if (!access || access.expires <= Date.now()) {
                const t = await exchange(a.provider, a.appId, { grant_type: 'refresh_token', refresh_token: c.token }, signal)
                if (await identify(a.provider, t.access_token, signal) !== a.address) throw new AuthExpired()
                if (t.refresh_token && t.refresh_token !== c.token) await save({ kind: 'rotate', id: a.id, secret: t.refresh_token })
                signal.throwIfAborted()
                cache(a.id, t)
                access = cached.get(a.id)!
            }
            try {
                return await inbox(a, access.token, q, signal)
            } catch (error) {
                if (error instanceof AuthExpired) cached.delete(a.id)
                throw error
            }
        })
    }
    return {
        start, finish, query,
        configured: async () => (await apps()).map(e => e.alias as MailProvider),
        forget: (id: string) => cached.delete(id),
        reset() { cached.clear(); pending.clear() }
    }
}
export class DuplicateMail extends Error {}
