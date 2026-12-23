import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Database } from 'bun:sqlite'
import {
    GitPushReceiptSchema, PipelineGithubAccountSchema, PipelinePushSchema,
    type GithubRunLink, type GitPushReceipt, type InheritedApi, type PipelineCardProvider, type PipelineConnection, type PipelineProvider, type PipelinePush
} from '@hapi/protocol/schemas'
import { MonitorTokenCipher } from './monitorTokenCipher'
import { matchConnections } from '../pipelines/routing'
import { PipelineDiscovery, type PendingPush } from '../pipelines/discovery'

const CONNECTIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS pipeline_connections (
    namespace TEXT NOT NULL,
    provider TEXT NOT NULL,
    id TEXT NOT NULL,
    base_url TEXT NOT NULL,
    organization_id TEXT,
    runner_id TEXT,
    encrypted_token TEXT NOT NULL,
    slot TEXT NOT NULL DEFAULT '',
    name TEXT,
    git_host TEXT,
    scope TEXT,
    card_enabled INTEGER NOT NULL DEFAULT 1,
    github_account TEXT,
    PRIMARY KEY (namespace, provider, slot)
);`
export const PIPELINES_SCHEMA = CONNECTIONS_SCHEMA + `
CREATE TABLE IF NOT EXISTS pipeline_pushes (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    pushed_at INTEGER NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pipeline_trigger_tokens (
    namespace TEXT NOT NULL,
    provider TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    encrypted_token TEXT NOT NULL,
    PRIMARY KEY (namespace, provider)
);
CREATE INDEX IF NOT EXISTS idx_pipeline_pushes_session
    ON pipeline_pushes (namespace, session_id, pushed_at DESC);
`

type ConnectionRow = {
    id: string
    provider: PipelineCardProvider
    slot: string
    name: string | null
    git_host: string | null
    scope: string | null
    card_enabled: number
    github_account: string | null
    base_url: string
    organization_id: string | null
    runner_id: string | null
    encrypted_token: string
}
export type PipelineCredentials = PipelineConnection & { id: string; token: string; namespace?: string }

function publicConnection(row: ConnectionRow): PipelineConnection {
    return {
        provider: row.provider,
        ...(row.slot && { slot: row.slot }),
        ...(row.github_account && { githubAccount: PipelineGithubAccountSchema.parse(JSON.parse(row.github_account)) }),
        ...(row.name && { name: row.name }),
        ...(row.git_host && { gitHost: row.git_host }),
        ...(row.scope && { scope: row.scope }),
        ...(!row.card_enabled && { cardEnabled: false }),
        baseUrl: row.base_url,
        ...(row.organization_id ? { organizationId: row.organization_id } : {}),
        ...(row.runner_id ? { runnerId: row.runner_id } : {})
    }
}

const PENDING_TTL_MS = 5 * 60_000
const MAX_PENDING = 512
const MAX_PENDING_PER_SESSION = 20

export function receiptKey(git: GitPushReceipt): string {
    return JSON.stringify([git.host, git.project, git.branch, git.sha])
}

export class PipelineStore {
    private readonly hasLegacyGrants: boolean
    private readonly cipher: MonitorTokenCipher
    // Refreshes normally need only one database read. Recheck a snapshot
    // only when a lookup actually wrote a card during the network request.
    private lookupRevision = 0
    get queryRevision(): number { return this.lookupRevision }
    private readonly pending = new Map<string, PendingPush>()
    private discovery?: PipelineDiscovery
    onConfirmed?: (namespace: string, sessionId: string, push: PipelinePush) => void
    attachGithubRun?: (namespace: string, sessionId: string, link: GithubRunLink,
        dispatch?: { startedAt: number; valid: () => boolean }) => Promise<boolean>
    refreshWatched?: (namespace: string, sessionId: string, id: string, rotation: number) => Promise<PipelinePush | null>

    recentConfirmed(since: number) {
        return this.db.query<{ namespace: string; sessionId: string; id: string }, [number]>(`
            SELECT namespace, session_id AS sessionId, id FROM (
                SELECT id, namespace, session_id, pushed_at FROM pipeline_pushes ORDER BY rowid DESC LIMIT 64
            ) WHERE pushed_at>=?`).all(since)
    }

    enableDiscovery(probe: (namespace: string, sessionId: string, id: string) => Promise<PipelinePush | null>) {
        this.discovery?.stop()
        this.discovery = new PipelineDiscovery(this.pending, probe)
        for (const entry of this.pending.values()) this.discovery.staged(entry)
    }

    close() {
        this.discovery?.stop()
        this.pending.clear()
        this.onConfirmed = undefined
        this.refreshWatched = undefined
        this.attachGithubRun = undefined
    }

    constructor(private readonly db: Database, path: string) {
        this.hasLegacyGrants = !!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gitlab_mr_grants'").get()
        this.cipher = new MonitorTokenCipher(path, 'pipeline-key')
        // Preserve endpoint IDs, ciphertext AAD and grants in the original primary slot.
        if (!db.query("SELECT 1 FROM pragma_table_info('pipeline_connections') WHERE name='slot'").get()) {
            db.transaction(() => {
                db.exec('ALTER TABLE pipeline_connections RENAME TO pipeline_connections_single')
                db.exec(CONNECTIONS_SCHEMA)
                db.exec(`INSERT INTO pipeline_connections(namespace,provider,id,base_url,organization_id,runner_id,encrypted_token)
                    SELECT namespace,provider,id,base_url,organization_id,runner_id,encrypted_token FROM pipeline_connections_single;
                    DROP TABLE pipeline_connections_single`)
            }).immediate()
        }
        if (!db.query("SELECT 1 FROM pragma_table_info('pipeline_connections') WHERE name='github_account'").get()) {
            db.exec('ALTER TABLE pipeline_connections ADD COLUMN github_account TEXT')
        }
        db.exec("CREATE INDEX IF NOT EXISTS idx_pipeline_has_token ON pipeline_connections(namespace) WHERE encrypted_token <> ''")
    }

    private connection(namespace: string, provider: PipelineCardProvider, slot = ''): ConnectionRow | null {
        return this.db.query<ConnectionRow, [string, string, string]>(
            'SELECT * FROM pipeline_connections WHERE namespace=? AND provider=? AND slot=?'
        ).get(namespace, provider, slot)
    }

    listConnections(namespace: string): PipelineConnection[] {
        return this.db.query<ConnectionRow & { canWrite: number }, [string]>(
            `SELECT c.*, t.connection_id IS NOT NULL AS canWrite FROM pipeline_connections c
             LEFT JOIN pipeline_trigger_tokens t ON c.namespace=t.namespace AND c.provider=t.provider AND c.id=t.connection_id
             WHERE c.namespace=? ORDER BY c.provider,c.slot`
        ).all(namespace).map(row => ({
            ...publicConnection(row),
            ...(row.canWrite && { writeTokenConfigured: true })
        }))
    }

    // Read through the live connection. No exported secrets, new grant or duplicate vault entry.
    private legacyGrant(namespace: string, id: string) {
        if (!this.hasLegacyGrants) return null
        return this.db.query<{ allow_read: number; write_source: string; encrypted_token: string | null }, [string, string]>(
            'SELECT allow_read, write_source, encrypted_token FROM gitlab_mr_grants WHERE namespace=? AND connection_id=?'
        ).get(namespace, id)
    }

    inheritedApis(namespace: string): InheritedApi[] {
        const services: InheritedApi[] = []
        for (const provider of ['gitlab', 'yunxiao'] as const) {
            const row = this.connection(namespace, provider)
            if (!row) continue
            const gitlab = provider === 'gitlab'
            const grant = gitlab ? this.legacyGrant(namespace, row.id) : null
            if (grant && (!grant.allow_read || grant.write_source === 'off')) continue
            services.push({
                name: provider, baseUrl: row.base_url + (gitlab ? '/api/v4' : ''),
                permission: 'write',
                description: gitlab ? 'GitLab MR' : 'Yunxiao OpenAPI · token permissions' + (row.organization_id ? ' · organizationId=' + row.organization_id : '')
            })
        }
        return services
    }

    inheritedToken(namespace: string, connection: PipelineCredentials, write: boolean): string | null {
        const { provider, id } = connection
        if (connection.slot || (provider !== 'gitlab' && provider !== 'yunxiao')) return null
        if (connection.namespace !== namespace || this.connection(namespace, provider)?.id !== id) return null
        const grant = provider === 'gitlab' ? this.legacyGrant(namespace, id) : null
        if (grant && (!grant.allow_read || grant.write_source === 'off')) return null
        if (!write) return connection.token
        if (grant?.encrypted_token) return this.cipher.decrypt(grant.encrypted_token, JSON.stringify([namespace, id, 'gitlab-mr']))
        return this.writeToken(connection)
    }

    private clearLegacyOverride(namespace: string, provider: PipelineProvider) {
        if (this.hasLegacyGrants && provider === 'gitlab') {
            this.db.query('UPDATE gitlab_mr_grants SET encrypted_token=NULL WHERE namespace=?').run(namespace)
        }
    }

    credentials<P extends PipelineCardProvider>(namespace: string, provider: P, slot = ''): (PipelineCredentials & { provider: P }) | null {
        const row = this.connection(namespace, provider, slot)
        return row ? {
            ...publicConnection(row), provider,
            id: row.id,
            namespace,
            token: row.github_account ? '' : this.cipher.decrypt(row.encrypted_token, JSON.stringify([namespace, provider, row.id]))
        } : null
    }

    cardConnections(namespace: string, target: Pick<GitPushReceipt, 'host' | 'project'>, onError?: () => void) {
        const selected = matchConnections(this.listConnections(namespace), target)
        const result = new Map<PipelineCardProvider, PipelineCredentials>()
        for (const [provider, connection] of selected) {
            try {
                const credentials = this.credentials(namespace, provider, connection.slot)
                if (credentials) result.set(provider, credentials)
            } catch {
                // A broken grant cannot suppress another provider or select a fallback.
                if (!onError) throw new Error('Pipeline credentials unavailable')
                onError()
            }
        }
        return result
    }

    saveConnection(namespace: string, conn: PipelineConnection, token: string): PipelineConnection {
        if (conn.githubAccount ? (conn.provider !== 'github' || !conn.runnerId || token || conn.baseUrl !== 'https://api.github.com') : !token) {
            throw new Error('Invalid pipeline credential')
        }
        const account = conn.githubAccount ? JSON.stringify(PipelineGithubAccountSchema.parse(conn.githubAccount)) : null
        const prior = this.connection(namespace, conn.provider, conn.slot)
        const sameEndpoint = prior && prior.base_url === conn.baseUrl && prior.organization_id === (conn.organizationId ?? null)
            && prior.runner_id === (conn.runnerId ?? null) && prior.github_account === account
        const id = sameEndpoint ? prior.id : randomUUID()
        // A reference-only workspace has no pipeline key until its first actual token.
        const encrypted = account ? '' : this.cipher.encrypt(token, JSON.stringify([namespace, conn.provider, id]),
            !this.db.query("SELECT 1 FROM pipeline_connections WHERE encrypted_token <> '' LIMIT 1").get())
        this.db.query(`
            INSERT INTO pipeline_connections (namespace, provider, id, base_url, organization_id, runner_id, encrypted_token,
                slot, name, git_host, scope, card_enabled, github_account)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (namespace, provider, slot) DO UPDATE SET id=excluded.id, base_url=excluded.base_url,
                organization_id=excluded.organization_id, runner_id=excluded.runner_id, encrypted_token=excluded.encrypted_token,
                name=excluded.name, git_host=excluded.git_host, scope=excluded.scope, card_enabled=excluded.card_enabled,
                github_account=excluded.github_account
        `).run(namespace, conn.provider, id, conn.baseUrl, conn.organizationId ?? null, conn.runnerId ?? null, encrypted,
            conn.slot ?? '', conn.name ?? null, conn.gitHost ?? null, conn.scope ?? null, conn.cardEnabled === false ? 0 : 1, account)
        if (!conn.slot && prior && !sameEndpoint && (conn.provider === 'gitlab' || conn.provider === 'yunxiao')) {
            this.deleteTriggerToken(namespace, conn.provider)
            if (this.hasLegacyGrants && conn.provider === 'gitlab') {
                this.db.query('UPDATE gitlab_mr_grants SET connection_id=? WHERE namespace=?').run(id, namespace)
            }
        }
        if (sameEndpoint) {
            // A corrected token can recover a previously paused run on its next visible refresh.
            this.db.query(`
                UPDATE pipeline_pushes SET data=json_set(data, '$.blockedProviders',
                    json((SELECT json_group_array(value) FROM json_each(data, '$.blockedProviders') WHERE value <> ?)))
                WHERE namespace=? AND EXISTS (SELECT 1 FROM json_each(data,'$.runs') WHERE json_extract(value,'$.connectionId')=?)
                    AND EXISTS (SELECT 1 FROM json_each(data,'$.blockedProviders') WHERE value=?)
            `).run(conn.provider, namespace, id, conn.provider)
        }
        return conn
    }

    deleteConnection(namespace: string, provider: PipelineCardProvider, slot = ''): void {
        this.db.query('DELETE FROM pipeline_connections WHERE namespace=? AND provider=? AND slot=?').run(namespace, provider, slot)
        if (slot || (provider !== 'gitlab' && provider !== 'yunxiao')) return
        this.deleteTriggerToken(namespace, provider)
        if (this.hasLegacyGrants && provider === 'gitlab') {
            this.db.query('DELETE FROM gitlab_mr_grants WHERE namespace=?').run(namespace)
        }
    }

    private triggerRow(namespace: string, provider: PipelineCardProvider, id: string) {
        return this.db.query<{ encrypted_token: string }, [string, string, string]>(
            'SELECT encrypted_token FROM pipeline_trigger_tokens WHERE namespace=? AND provider=? AND connection_id=?'
        ).get(namespace, provider, id)
    }

    triggerEnabled(connection: PipelineCredentials): boolean {
        return !connection.slot && (connection.provider === 'gitlab' || connection.provider === 'yunxiao')
            && !!connection.namespace && this.connection(connection.namespace, connection.provider)?.id === connection.id
    }

    triggerToken(connection: PipelineCredentials): string | null {
        const { namespace, provider, id } = connection
        if (!namespace || !this.triggerEnabled(connection)) return null
        const current = this.credentials(namespace, provider)
        return current?.id === id ? this.writeToken(current) : null
    }

    private writeToken({ namespace, provider, id, token }: PipelineCredentials): string | null {
        if (!namespace) return null
        const row = this.triggerRow(namespace, provider, id)
        return row ? this.cipher.decrypt(row.encrypted_token, JSON.stringify([namespace, provider, id, 'trigger'])) : token
    }

    saveTriggerToken(namespace: string, provider: PipelineProvider, token: string): boolean {
        const connection = this.connection(namespace, provider)
        if (!connection) return false
        const encrypted = this.cipher.encrypt(token, JSON.stringify([namespace, provider, connection.id, 'trigger']), false)
        this.clearLegacyOverride(namespace, provider)
        this.db.query(`INSERT INTO pipeline_trigger_tokens VALUES (?, ?, ?, ?)
            ON CONFLICT (namespace, provider) DO UPDATE SET connection_id=excluded.connection_id, encrypted_token=excluded.encrypted_token`)
            .run(namespace, provider, connection.id, encrypted)
        return true
    }

    deleteTriggerToken(namespace: string, provider: PipelineProvider): void {
        this.clearLegacyOverride(namespace, provider)
        this.db.query('DELETE FROM pipeline_trigger_tokens WHERE namespace=? AND provider=?').run(namespace, provider)
    }

    recordTriggeredRun(namespace: string, sessionId: string, git: GitPushReceipt, run: PipelinePush['runs'][number]): void {
        const now = Date.now()
        const push: PipelinePush = {
            id: randomUUID(), git, pushedAt: now, pushStartedAt: now, checkedAt: now,
            discovering: false, blockedProviders: [], runs: [run], origin: 'manual'
        }
        this.insertConfirmed(namespace, sessionId, push)
    }

    recordDisplayedRun(namespace: string, sessionId: string, git: GitPushReceipt, run: PipelinePush['runs'][number]): void {
        const now = Date.now()
        const previous = this.listConfirmedPushes(namespace, sessionId).find(push =>
            push.git.host === git.host && push.git.project === git.project && push.git.branch === git.branch &&
            push.runs.some(item => item.connectionId === run.connectionId && item.pipelineId === run.pipelineId && item.id === run.id))
        if (previous) {
            this.lookupRevision++
            // Move the existing card back into view without duplicating the run or dropping sibling runs.
            const next = { ...previous, queryStartedAt: undefined, pushedAt: now, checkedAt: now, runs: previous.runs.map(item =>
                item.connectionId === run.connectionId && item.pipelineId === run.pipelineId && item.id === run.id ? run : item) }
            this.db.query('UPDATE pipeline_pushes SET pushed_at=?, data=? WHERE namespace=? AND session_id=? AND id=?')
                .run(now, JSON.stringify(next), namespace, sessionId, previous.id)
            return
        }
        this.insertConfirmed(namespace, sessionId, {
            id: randomUUID(), git, pushedAt: now, pushStartedAt: now, checkedAt: now,
            discovering: false, blockedProviders: [], runs: [run], origin: 'display'
        })
    }

    /** Keep one replaceable lookup per GitLab branch in the current turn.
     * Explicit displays and real pushes keep their timestamps and sibling runs. */
    recordQueriedRun(namespace: string, sessionId: string, git: GitPushReceipt, run: PipelinePush['runs'][number],
        requestedAt: number, now = Date.now()): 'changed' | 'present' | 'skipped' {
        if (run.provider !== 'gitlab' || !GitPushReceiptSchema.safeParse(git).success ||
            this.connection(namespace, 'gitlab')?.id !== run.connectionId) return 'skipped'
        // Hub-dispatched turns have a local id. Use the invocation index, not
        // the latest message (which could be a queued prompt or a tool result).
        const session = this.db.query<{ start: number | null }, [string, string]>(`
            SELECT (SELECT invoked_at FROM messages WHERE session_id = s.id
                AND invoked_at IS NOT NULL AND local_id IS NOT NULL
                AND json_extract(content, '$.role') = 'user'
                ORDER BY invoked_at DESC, seq DESC LIMIT 1) AS start
            FROM sessions s WHERE s.namespace = ? AND s.id = ?
        `).get(namespace, sessionId)
        if (!session || (session.start !== null && session.start > requestedAt)) return 'skipped'
        const start = session.start ?? requestedAt - 90_000
        const branch = this.listConfirmedPushes(namespace, sessionId, start).filter(push =>
            push.git.host === git.host && push.git.project === git.project &&
            push.git.branch === git.branch && push.runs.some(item => item.connectionId === run.connectionId))
        const same = (item: PipelinePush['runs'][number]) => item.connectionId === run.connectionId && item.id === run.id
        const exact = branch.find(push => push.runs.some(same))
        const slot = branch.find(push => push.origin === 'display' && push.queryStartedAt !== undefined)
        const previous = exact ?? slot
        if (previous && (previous.queryStartedAt ?? previous.pushedAt) > requestedAt) return 'skipped'
        if (!exact && branch.some(push => push.runs.some(item =>
            item.connectionId === run.connectionId && BigInt(item.id) > BigInt(run.id)))) return 'skipped'
        if (exact) {
            if (exact.git.sha !== git.sha) return 'skipped'
            const current = exact.runs.find(same)!
            if ((exact.checkedAt ?? 0) > requestedAt) return 'present'
            // A lookup can fill an older summary even if the status did not change.
            // A failed jobs read, on the other hand, must not erase a known graph.
            const merged = { ...run, url: run.url ?? current.url, startedAt: run.startedAt ?? current.startedAt }
            if (run.name === 'GitLab #' + run.id) merged.name = current.name
            if (current.status === run.status) {
                if (!run.stages.length) merged.stages = current.stages
                merged.finishedAt ??= current.finishedAt
                merged.durationMs ??= current.durationMs
                if (merged.url === current.url && merged.startedAt === current.startedAt && merged.finishedAt === current.finishedAt &&
                    merged.durationMs === current.durationMs && merged.name === current.name &&
                    isDeepStrictEqual(merged.stages, current.stages) && !exact.blockedProviders.includes(run.provider)) return 'present'
            }
            const runs = exact.runs.map(item => same(item) ? merged : item)
            this.updatePush(namespace, sessionId, { ...exact, runs, checkedAt: now, blockedProviders: exact.blockedProviders.filter(p => p !== run.provider),
                queryStartedAt: exact.queryStartedAt === undefined ? undefined : requestedAt })
        } else {
            const push: PipelinePush = {
                id: slot?.id ?? randomUUID(), git, pushedAt: slot?.pushedAt ?? now, pushStartedAt: now,
                checkedAt: now, queryStartedAt: requestedAt, discovering: false, blockedProviders: [], runs: [run], origin: 'display'
            }
            if (slot) this.updatePush(namespace, sessionId, push)
            else this.insertConfirmed(namespace, sessionId, push)
        }
        this.lookupRevision++
        return 'changed'
    }

    recordScannedPush(namespace: string, sessionId: string, push: PipelinePush): boolean {
        if (!push.runs.length) return false
        // Recheck after the network calls: normal discovery may have won the race.
        const key = receiptKey(push.git)
        const existing = this.listPushes(namespace, sessionId).filter(item => receiptKey(item.git) === key)
        if (existing.some(item => item.runs.length)) return false
        const pending = existing[0]
        if (pending) {
            this.updatePush(namespace, sessionId, { ...pending, checkedAt: push.checkedAt, runs: push.runs,
                blockedProviders: push.blockedProviders, discovering: push.discovering })
        } else {
            this.insertConfirmed(namespace, sessionId, { ...push, discovering: false })
        }
        return true
    }

    private expirePending(now = Date.now()): void {
        for (const [id, entry] of this.pending) {
            if (entry.expiresAt <= now) this.pending.delete(id)
        }
    }

    stagePushes(namespace: string, sessionId: string, refs: GitPushReceipt[], pushedAt: number, pushStartedAt = pushedAt): string[] {
        const now = Date.now()
        this.expirePending(now)
        if (pushedAt < now - PENDING_TTL_MS || pushedAt > now + 5_000) return []
        const sameSession = (entry: PendingPush) => entry.namespace === namespace && entry.sessionId === sessionId
        const existing = Array.from(this.pending.values()).filter(sameSession)
        const confirmed = this.listConfirmedPushes(namespace, sessionId)
        const created: string[] = []
        for (const git of refs) {
            const sameReceipt = (push: PipelinePush) => push.git.host === git.host && push.git.project === git.project &&
                push.git.branch === git.branch && push.git.sha === git.sha && Math.abs(push.pushedAt - pushedAt) < 1000
            if (existing.some(entry => sameReceipt(entry.push)) || confirmed.some(sameReceipt)) continue
            if (existing.length >= MAX_PENDING_PER_SESSION) {
                this.pending.delete(existing.shift()!.push.id)
            }
            while (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value!)
            const push: PipelinePush = {
                id: randomUUID(), git, pushedAt, pushStartedAt, checkedAt: null, discovering: true, blockedProviders: [], runs: []
            }
            const entry = { namespace, sessionId, push, expiresAt: pushedAt + PENDING_TTL_MS, nextProbeAt: Infinity }
            this.pending.set(push.id, entry)
            this.discovery?.staged(entry)
            existing.push(entry)
            created.push(push.id)
        }
        return created
    }

    private listConfirmedPushes(namespace: string, sessionId: string, since = 0): PipelinePush[] {
        return this.db.query<{ data: string }, [string, string, number]>(
            'SELECT data FROM pipeline_pushes WHERE namespace=? AND session_id=? AND pushed_at>=? ORDER BY pushed_at ASC, rowid ASC'
        ).all(namespace, sessionId, since).map(row => PipelinePushSchema.parse(JSON.parse(row.data)))
    }

    listPushes(namespace: string, sessionId: string): PipelinePush[] {
        this.expirePending()
        const staged = Array.from(this.pending.values())
            .filter(entry => !entry.push.runs.length && entry.namespace === namespace && entry.sessionId === sessionId)
            .map(entry => entry.push)
        return [...this.listConfirmedPushes(namespace, sessionId), ...staged].sort((a, b) => a.pushedAt - b.pushedAt)
    }

    getPush(namespace: string, sessionId: string, id: string): PipelinePush | null {
        this.expirePending()
        const staged = this.pending.get(id)
        if (staged?.namespace === namespace && staged.sessionId === sessionId && !staged.push.runs.length) return staged.push
        const row = this.db.query<{ data: string }, [string, string, string]>(
            'SELECT data FROM pipeline_pushes WHERE namespace=? AND session_id=? AND id=?'
        ).get(namespace, sessionId, id)
        return row ? PipelinePushSchema.parse(JSON.parse(row.data)) : null
    }

    updatePush(namespace: string, sessionId: string, push: PipelinePush): void {
        const staged = this.pending.get(push.id)
        if (staged && (staged.namespace !== namespace || staged.sessionId !== sessionId)) return
        if (!staged || staged.push.runs.length) {
            if (!push.runs.length) return
            const updated = this.db.query('UPDATE pipeline_pushes SET data=? WHERE namespace=? AND session_id=? AND id=?')
                .run(JSON.stringify(push), namespace, sessionId, push.id)
            if (staged) {
                if (push.discovering && updated.changes) staged.push = push
                else this.pending.delete(push.id)
            }
            if (updated.changes) this.onConfirmed?.(namespace, sessionId, push)
            return
        }
        if (!push.runs.length) {
            if (push.discovering) staged.push = push
            else this.pending.delete(push.id)
            return
        }
        // A failed insert leaves the in-memory candidate intact for retry.
        this.insertConfirmed(namespace, sessionId, push)
        if (push.discovering) staged.push = push
        else this.pending.delete(push.id)
    }

    private insertConfirmed(namespace: string, sessionId: string, push: PipelinePush): void {
        this.db.transaction(() => {
            this.db.query('INSERT INTO pipeline_pushes VALUES (?, ?, ?, ?, ?)')
                .run(push.id, namespace, sessionId, push.pushedAt, JSON.stringify(push))
            this.db.query(`
                DELETE FROM pipeline_pushes WHERE namespace=? AND session_id=? AND id NOT IN (
                    SELECT id FROM pipeline_pushes WHERE namespace=? AND session_id=? ORDER BY pushed_at DESC, rowid DESC LIMIT 40
                )
            `).run(namespace, sessionId, namespace, sessionId)
        })()
        this.onConfirmed?.(namespace, sessionId, push)
    }
}
