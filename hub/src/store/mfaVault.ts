import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { MfaEnvelopeSchema, type MfaSnapshot, type MfaWrite } from '@hapi/protocol/schemas'

export const MFA_VAULT_SCHEMA = `CREATE TABLE IF NOT EXISTS mfa_vaults (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    envelope TEXT NOT NULL,
    token_hash TEXT NOT NULL
)`

export class MfaVaultStore {
    constructor(private readonly db: Database) {}

    get(workspaceId: string, knownRevision = -1): MfaSnapshot {
        const row = this.db.query(`
            SELECT revision, CASE WHEN revision != ? THEN envelope END AS envelope
            FROM mfa_vaults WHERE workspace_id = ?
        `).get(knownRevision, workspaceId) as { revision: number; envelope: string | null } | null
        return {
            workspaceId,
            revision: row?.revision ?? 0,
            vault: row?.envelope ? MfaEnvelopeSchema.parse(JSON.parse(row.envelope)) : null
        }
    }

    // CAS and proof check are one atomic operation, including simultaneous first writes.
    put(workspaceId: string, input: MfaWrite): boolean {
        if (workspaceId !== input.workspaceId) return false
        const envelope = JSON.stringify(input.vault)
        if (input.revision === 0) {
            return this.db.query(`
                INSERT INTO mfa_vaults(workspace_id, revision, envelope, token_hash) VALUES (?, 1, ?, ?)
                ON CONFLICT(workspace_id) DO NOTHING
            `).run(workspaceId, envelope, input.nextTokenHash).changes === 1
        }
        if (!input.writeToken) return false
        const proof = createHash('sha256').update(input.writeToken).digest('hex')
        return this.db.query(`
            UPDATE mfa_vaults SET revision = revision + 1, envelope = ?, token_hash = ?
            WHERE workspace_id = ? AND revision = ? AND token_hash = ?
        `).run(envelope, input.nextTokenHash, workspaceId, input.revision, proof).changes === 1
    }
}
