import { randomUUID } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import {
    PipelinePushSchema,
    type GitPushReceipt, type PipelineConnection, type PipelineProvider, type PipelinePush
} from '@hapi/protocol/schemas'
import { MonitorTokenCipher } from './monitorTokenCipher'

export const PIPELINES_SCHEMA = `
CREATE TABLE IF NOT EXISTS pipeline_connections (
    namespace TEXT NOT NULL,
    provider TEXT NOT NULL,
    id TEXT NOT NULL,
    base_url TEXT NOT NULL,
    organization_id TEXT,
    runner_id TEXT,
    encrypted_token TEXT NOT NULL,
    PRIMARY KEY (namespace, provider)
);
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
    provider: PipelineProvider
    base_url: string
    organization_id: string | null
    runner_id: string | null
    encrypted_token: string
}
export type PipelineCredentials = PipelineConnection & { id: string; token: string; namespace?: string }

function publicConnection(row: ConnectionRow): PipelineConnection {
    return {
        provider: row.provider,
        baseUrl: row.base_url,
        ...(row.organization_id ? { organizationId: row.organization_id } : {}),
        ...(row.runner_id ? { runnerId: row.runner_id } : {})
    }
}

const PENDING_TTL_MS = 5 * 60_000
const MAX_PENDING = 512
const MAX_PENDING_PER_SESSION = 20
type PendingPush = { namespace: string; sessionId: string; push: PipelinePush; expiresAt: number }

export function receiptKey(git: GitPushReceipt): string {
    return JSON.stringify([git.host, git.project, git.branch, git.sha])
}

export class PipelineStore {
    private readonly cipher: MonitorTokenCipher
    private readonly pending = new Map<string, PendingPush>()

    constructor(private readonly db: Database, path: string) {
        this.cipher = new MonitorTokenCipher(path, 'pipeline-key')
    }

    private connection(namespace: string, provider: PipelineProvider): ConnectionRow | null {
        return this.db.query<ConnectionRow, [string, string]>(
            'SELECT * FROM pipeline_connections WHERE namespace=? AND provider=?'
        ).get(namespace, provider)
    }

    listConnections(namespace: string): PipelineConnection[] {
        return this.db.query<ConnectionRow, [string]>(
            'SELECT * FROM pipeline_connections WHERE namespace=? ORDER BY provider'
        ).all(namespace).map(row => ({ ...publicConnection(row), ...(this.triggerRow(namespace, row.provider, row.id) ? { triggerEnabled: true } : {}) }))
    }

    credentials(namespace: string, provider: PipelineProvider): PipelineCredentials | null {
        const row = this.connection(namespace, provider)
        return row ? {
            ...publicConnection(row),
            id: row.id,
            namespace,
            token: this.cipher.decrypt(row.encrypted_token, JSON.stringify([namespace, provider, row.id]))
        } : null
    }

    saveConnection(namespace: string, conn: PipelineConnection, token: string): PipelineConnection {
        const prior = this.connection(namespace, conn.provider)
        const sameEndpoint = prior && prior.base_url === conn.baseUrl && prior.organization_id === (conn.organizationId ?? null) && prior.runner_id === (conn.runnerId ?? null)
        const id = sameEndpoint ? prior.id : randomUUID()
        const mayCreateKey = !this.db.query('SELECT 1 FROM pipeline_connections LIMIT 1').get()
        const encrypted = this.cipher.encrypt(token, JSON.stringify([namespace, conn.provider, id]), mayCreateKey)
        this.db.query(`
            INSERT INTO pipeline_connections (namespace, provider, id, base_url, organization_id, runner_id, encrypted_token)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (namespace, provider) DO UPDATE SET id=excluded.id, base_url=excluded.base_url,
                organization_id=excluded.organization_id, runner_id=excluded.runner_id, encrypted_token=excluded.encrypted_token
        `).run(namespace, conn.provider, id, conn.baseUrl, conn.organizationId ?? null, conn.runnerId ?? null, encrypted)
        if (prior && !sameEndpoint) this.deleteTriggerToken(namespace, conn.provider)
        if (sameEndpoint) {
            // A corrected token can recover a previously paused run on its next visible refresh.
            this.db.query(`
                UPDATE pipeline_pushes SET data=json_set(data, '$.blockedProviders',
                    json((SELECT json_group_array(value) FROM json_each(data, '$.blockedProviders') WHERE value <> ?)))
                WHERE namespace=?
            `).run(conn.provider, namespace)
        }
        return conn
    }

    deleteConnection(namespace: string, provider: PipelineProvider): void {
        this.db.query('DELETE FROM pipeline_connections WHERE namespace=? AND provider=?').run(namespace, provider)
        this.deleteTriggerToken(namespace, provider)
    }

    private triggerRow(namespace: string, provider: PipelineProvider, id: string) {
        return this.db.query<{ encrypted_token: string }, [string, string, string]>(
            'SELECT encrypted_token FROM pipeline_trigger_tokens WHERE namespace=? AND provider=? AND connection_id=?'
        ).get(namespace, provider, id)
    }

    triggerEnabled(connection: PipelineCredentials): boolean {
        return Boolean(connection.namespace && this.triggerRow(connection.namespace, connection.provider, connection.id))
    }

    triggerToken(connection: PipelineCredentials): string | null {
        const { namespace, provider, id } = connection
        if (!namespace) return null
        const row = this.triggerRow(namespace, provider, id)
        return row ? this.cipher.decrypt(row.encrypted_token, JSON.stringify([namespace, provider, id, 'trigger'])) : null
    }

    saveTriggerToken(namespace: string, provider: PipelineProvider, token: string): boolean {
        const connection = this.connection(namespace, provider)
        if (!connection) return false
        const encrypted = this.cipher.encrypt(token, JSON.stringify([namespace, provider, connection.id, 'trigger']), false)
        this.db.query(`INSERT INTO pipeline_trigger_tokens VALUES (?, ?, ?, ?)
            ON CONFLICT (namespace, provider) DO UPDATE SET connection_id=excluded.connection_id, encrypted_token=excluded.encrypted_token`)
            .run(namespace, provider, connection.id, encrypted)
        return true
    }

    deleteTriggerToken(namespace: string, provider: PipelineProvider): void {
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
            // Move the existing card back into view without duplicating the run or dropping sibling runs.
            const next = { ...previous, pushedAt: now, checkedAt: now, runs: previous.runs.map(item =>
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
            const entry = { namespace, sessionId, push, expiresAt: pushedAt + PENDING_TTL_MS }
            this.pending.set(push.id, entry)
            existing.push(entry)
            created.push(push.id)
        }
        return created
    }

    private listConfirmedPushes(namespace: string, sessionId: string): PipelinePush[] {
        return this.db.query<{ data: string }, [string, string]>(
            'SELECT data FROM pipeline_pushes WHERE namespace=? AND session_id=? ORDER BY pushed_at ASC, rowid ASC'
        ).all(namespace, sessionId).map(row => PipelinePushSchema.parse(JSON.parse(row.data)))
    }

    listPushes(namespace: string, sessionId: string): PipelinePush[] {
        this.expirePending()
        const staged = Array.from(this.pending.values())
            .filter(entry => entry.namespace === namespace && entry.sessionId === sessionId)
            .map(entry => entry.push)
        return [...this.listConfirmedPushes(namespace, sessionId), ...staged].sort((a, b) => a.pushedAt - b.pushedAt)
    }

    getPush(namespace: string, sessionId: string, id: string): PipelinePush | null {
        this.expirePending()
        const staged = this.pending.get(id)
        if (staged?.namespace === namespace && staged.sessionId === sessionId) return staged.push
        const row = this.db.query<{ data: string }, [string, string, string]>(
            'SELECT data FROM pipeline_pushes WHERE namespace=? AND session_id=? AND id=?'
        ).get(namespace, sessionId, id)
        return row ? PipelinePushSchema.parse(JSON.parse(row.data)) : null
    }

    updatePush(namespace: string, sessionId: string, push: PipelinePush): void {
        const staged = this.pending.get(push.id)
        if (!staged || staged.namespace !== namespace || staged.sessionId !== sessionId) {
            if (!push.runs.length) return
            this.db.query('UPDATE pipeline_pushes SET data=? WHERE namespace=? AND session_id=? AND id=?')
                .run(JSON.stringify(push), namespace, sessionId, push.id)
            return
        }
        if (!push.runs.length) {
            if (push.discovering) staged.push = push
            else this.pending.delete(push.id)
            return
        }
        // A failed insert leaves the in-memory candidate intact for retry.
        this.insertConfirmed(namespace, sessionId, push)
        this.pending.delete(push.id)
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
    }
}
