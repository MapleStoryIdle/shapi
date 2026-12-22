import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
    DatabaseWritePreviewSchema, type DatabaseWriteDecision, type DatabaseWriteOutcome, type DatabaseWritePreview
} from '@hapi/protocol/schemas'
import { digest, projectDirectory } from '../capabilities/grants'
import type { createCredentialVault } from '../credentials'
import { checkedWrite } from '../database/write'

type Vault = ReturnType<typeof createCredentialVault>
export type SessionContext = { sessionId: string; directory: string }
type Pending = {
    preview: DatabaseWritePreview
    project: string
    fingerprint: string
    valid: () => boolean
}
const request = z.strictObject({ sql: z.string().max(8192), connectionId: z.uuid().optional() })
const status = z.strictObject({ ticket: z.uuid() })
const unavailable = { ok: false, code: 'NOT_AVAILABLE' } as const

export function createWriteRequests(vault: Vault) {
    const pending = new Map<string, Pending>()
    const receipts = new Map<string, SessionContext & { expires: number; outcome: DatabaseWriteOutcome }>()
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    // At most one timer for all pending statements, none while idle.
    function schedule() {
        clearTimeout(timer)
        if (!pending.size) return
        const next = Math.min(...[...pending.values()].map(row => row.preview.expires))
        timer = setTimeout(prune, Math.max(1, next - Date.now()))
        timer.unref?.()
    }
    function prune() {
        const previous = pending.size
        for (const [key, row] of pending) if (!row.valid() || row.preview.expires <= Date.now()) pending.delete(key)
        if (previous !== pending.size) schedule()
        for (const [key, row] of receipts) if (row.expires <= Date.now()) receipts.delete(key)
    }
    function receipt(p: DatabaseWritePreview, outcome: DatabaseWriteOutcome) {
        if (receipts.size >= 32) receipts.delete(receipts.keys().next().value!)
        receipts.set(p.ticket, { sessionId: p.sessionId, directory: p.directory, expires: Date.now() + 300_000, outcome })
        return outcome
    }
    async function stage(project: string, session: SessionContext, input: unknown, valid: () => boolean) {
        const data = request.safeParse(input)
        if (!data.success) return { ok: false, code: 'INVALID_INPUT' } as const
        let sql: string
        try { sql = checkedWrite(data.data.sql) } catch { return { ok: false, code: 'UNSUPPORTED_WRITE' } as const }
        prune()
        if (pending.size >= AGENT_REQUEST_LIMIT || [...pending.values()].some(p => p.preview.sessionId === session.sessionId)) {
            return { ok: false, code: 'WRITE_PENDING' } as const
        }
        const epoch = generation
        const row = await vault.useDatabase(project, { linkedOnly: true, allowProduction: false, entryId: data.data.connectionId },
            async (connection, target, connectionId, expires) => ({
                preview: DatabaseWritePreviewSchema.parse({
                    ...session, ...target, sql, connectionId, driver: connection.driver, database: connection.database,
                    ticket: randomUUID(), expires: Math.min(expires ?? Infinity, Date.now() + 300_000)
                }),
                fingerprint: digest(JSON.stringify([connection, target, connectionId, expires]))
            }))
        const { ticket, expires } = row.preview
        if (!valid() || epoch !== generation || expires <= Date.now()) return unavailable
        pending.set(ticket, { ...row, project, valid })
        schedule()
        return {
            ok: true, status: 'pending', ticket, expires, executed: false,
            instruction: 'Ask the owner to review this exact SQL in [CLI plugins](/plugins/cli) on this Runner. Only the owner can approve. After the decision use db status with ticket; never retry the write automatically.'
        } as const
    }
    function lookup(session: SessionContext, input: unknown) {
        prune()
        const parsed = status.safeParse(input)
        if (!parsed.success) return unavailable
        const id = parsed.data.ticket
        const item = pending.get(id)?.preview ?? receipts.get(id)
        if (!item || item.directory !== session.directory || item.sessionId !== session.sessionId) return unavailable
        return { ok: true, ...('outcome' in item ? item.outcome : { status: 'pending' }) } as const
    }
    // Accessible only from owner Web settings. Never accept SQL or a target from the decision.
    async function decide(q: DatabaseWriteDecision): Promise<DatabaseWriteOutcome> {
        prune()
        const row = pending.get(q.ticket)
        if (!row || row.preview.sessionId !== q.sessionId || row.preview.directory !== q.directory) return { status: 'unavailable' }
        pending.delete(q.ticket) // consume synchronously, before even opening the vault
        schedule()
        const p = row.preview
        if (!q.approve) return receipt(p, { status: 'rejected' })
        const epoch = generation
        const valid = () => generation === epoch && row.valid() && p.expires > Date.now()
        let dispatched = false
        try {
            if (await projectDirectory(q.directory) !== row.project || !valid()) return receipt(p, { status: 'unavailable' })
            const result = await vault.useDatabase(row.project, {
                linkedOnly: true, entryId: p.connectionId, allowProduction: false
            }, async (connection, target, id, expires) => {
                if (digest(JSON.stringify([connection, target, id, expires])) !== row.fingerprint || !valid()) {
                    throw Error('Stale target')
                }
                const { executeApprovedWrite } = await import('../database')
                if (!valid()) throw Error('Revoked')
                return executeApprovedWrite(connection, p.sql, () => (dispatched = valid()))
            })
            return receipt(p, { status: 'executed', affectedRows: result })
        } catch {
            return receipt(p, { status: dispatched ? 'unknown' : 'unavailable' })
        }
    }
    return {
        stage, lookup, decide,
        previews() { prune(); return [...pending.values()].map(p => ({ ...p.preview })) },
        clear() { clearTimeout(timer); generation++; pending.clear(); receipts.clear() }
    }
}
