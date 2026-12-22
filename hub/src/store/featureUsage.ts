import { createHash, randomUUID } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import {
    FeatureUsageEventSchema,
    FeatureUsageSummarySchema,
    type FeatureUsageEvent,
    type FeatureUsageSummary,
    type FeatureUsageSource,
    type FeatureUsageStatus
} from '@hapi/protocol'

export const FEATURE_USAGE_SCHEMA = `
    CREATE TABLE IF NOT EXISTS feature_usage_events (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        capability_id TEXT NOT NULL,
        source TEXT NOT NULL,
        scope TEXT NOT NULL,
        status TEXT NOT NULL,
        failure_code TEXT,
        provider TEXT,
        workspace_id TEXT,
        user_id TEXT,
        session_id TEXT,
        runner_id TEXT,
        duration_ms INTEGER,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cost_usd REAL,
        idempotency_key_hash TEXT,
        at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feature_usage_idempotency
        ON feature_usage_events(namespace, idempotency_key_hash)
        WHERE idempotency_key_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_feature_usage_namespace_at
        ON feature_usage_events(namespace, at DESC);
    CREATE INDEX IF NOT EXISTS idx_feature_usage_capability_at
        ON feature_usage_events(namespace, capability_id, at DESC);
`

export type RecordFeatureUsageInput = Omit<FeatureUsageEvent, 'id' | 'idempotencyKeyHash' | 'source'> & {
    id?: string
    idempotencyKey?: string
    source?: FeatureUsageSource
}

export type FeatureUsageQuery = {
    from: number
    to: number
    capabilityId?: string
}

function hashKey(value: string) {
    return createHash('sha256').update(value).digest('hex')
}

function sourceOf(capabilityId: string): FeatureUsageSource {
    if (capabilityId === 'cli.plugin') return 'cli'
    if (capabilityId === 'mcp.tool') return 'mcp'
    if (capabilityId === 'pipeline.run') return 'pipeline'
    if (capabilityId === 'runner.capability') return 'runner'
    return 'other'
}

export function featureUsageSource(capabilityId: string) {
    return sourceOf(capabilityId)
}

export class FeatureUsageStore {
    constructor(private readonly db: Database) {}

    record(input: RecordFeatureUsageInput): boolean {
        const { idempotencyKey, ...payload } = input
        const parsed = FeatureUsageEventSchema.safeParse({
            ...payload,
            id: input.id ?? randomUUID(),
            source: input.source ?? sourceOf(input.capabilityId),
            ...(idempotencyKey ? { idempotencyKeyHash: hashKey(idempotencyKey) } : {})
        })
        if (!parsed.success) return false
        const event = parsed.data
        return this.db.query(`INSERT OR IGNORE INTO feature_usage_events
            (id,namespace,capability_id,source,scope,status,failure_code,provider,workspace_id,user_id,session_id,runner_id,
             duration_ms,input_tokens,output_tokens,cost_usd,idempotency_key_hash,at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            event.id, event.namespace, event.capabilityId, event.source, event.scope, event.status,
            event.failureCode ?? null, event.provider ?? null, event.workspaceId ?? null, event.userId ?? null,
            event.sessionId ?? null, event.runnerId ?? null, event.durationMs ?? null, event.inputTokens ?? null,
            event.outputTokens ?? null, event.costUsd ?? null, event.idempotencyKeyHash ?? null, event.at
        ).changes > 0
    }

    summary(namespace: string, query: FeatureUsageQuery): FeatureUsageSummary {
        const from = Math.max(0, Math.floor(query.from))
        const to = Math.max(from, Math.floor(query.to))
        const rows = this.db.query<{
            capabilityId: string; source: FeatureUsageSource; calls: number; successes: number; failures: number;
            rejected: number; duration: number | null; measured: number; inputTokens: number; outputTokens: number; costUsd: number
        }, [string, number, number, string | null, string | null]>(`SELECT capability_id AS capabilityId, source,
            COUNT(*) AS calls,
            SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS successes,
            SUM(CASE WHEN status='failed' OR status='cancelled' OR status='timeout' THEN 1 ELSE 0 END) AS failures,
            SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) AS rejected,
            SUM(CASE WHEN duration_ms IS NOT NULL THEN duration_ms ELSE 0 END) AS duration,
            SUM(CASE WHEN duration_ms IS NOT NULL THEN 1 ELSE 0 END) AS measured,
            SUM(COALESCE(input_tokens,0)) AS inputTokens,
            SUM(COALESCE(output_tokens,0)) AS outputTokens,
            SUM(COALESCE(cost_usd,0)) AS costUsd
            FROM feature_usage_events
            WHERE namespace=? AND at>=? AND at<=? AND (? IS NULL OR capability_id=?)
            GROUP BY capability_id, source ORDER BY calls DESC, capability_id`
        ).all(namespace, from, to, query.capabilityId ?? null, query.capabilityId ?? null)
        return FeatureUsageSummarySchema.parse({
            from, to, total: rows.reduce((sum, row) => sum + Number(row.calls), 0),
            byCapability: rows.map(row => ({
                capabilityId: row.capabilityId, source: row.source, calls: Number(row.calls), successes: Number(row.successes),
                failures: Number(row.failures), rejected: Number(row.rejected),
                averageDurationMs: row.measured ? Number(row.duration) / Number(row.measured) : null,
                inputTokens: Number(row.inputTokens), outputTokens: Number(row.outputTokens), costUsd: Number(row.costUsd)
            }))
        })
    }

    prune(before: number): number {
        return this.db.query('DELETE FROM feature_usage_events WHERE at<?').run(before).changes
    }
}

export function usageFailureCode(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 128)
    return normalized || undefined
}

export type { FeatureUsageStatus }
