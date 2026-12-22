import { CapabilityRequestSchema, CapabilityReplySchema, CredentialResponseSchema, DatabaseReplySchema, ManifestCapabilityReplySchema } from '@hapi/protocol/schemas'
import { AutomationCreateCapabilityInputSchema, AutomationPlanCapabilityInputSchema, CapabilityInvocationSchema, FeatureUsageCapabilityInputSchema, authorizeCapabilityOnce, createPlatformCapabilityRegistry, validateCapabilityOutput } from '@hapi/protocol'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { SyncEngine } from '../../sync/syncEngine'
import type { PipelineStore } from '../../store/pipelines'
import { featureUsageSource, usageFailureCode, type FeatureUsageStatus } from '../../store/featureUsage'
import type { FeatureUsageStore } from '../../store/featureUsage'
import { createPipelineAdapter } from '../../capabilities/pipelineAdapter'
import type { WebAppEnv } from '../middleware/auth'
import { requireMachine, requireSyncEngine } from './guards'

const registry = createPlatformCapabilityRegistry([{
    id: 'runner.capability', version: '1.0.0',
    description: 'Execute a validated capability on a paired Runner.',
    inputSchema: CapabilityRequestSchema, outputSchema: CapabilityReplySchema,
    scopes: ['workspace'], approval: 'required', riskLevel: 'medium', approvalMode: 'write_confirmation', timeoutMs: 120_000, supportsDryRun: false
}])
const seenByNamespace = new Map<string, Set<string>>()

function publicCatalog() {
    return [...registry.values()].map(manifest => ({
        id: manifest.id, version: manifest.version, description: manifest.description,
        scopes: manifest.scopes, riskLevel: manifest.riskLevel, approvalMode: manifest.approvalMode,
        approval: manifest.approval, timeoutMs: manifest.timeoutMs,
        supportsDryRun: manifest.supportsDryRun
    }))
}

function details(capabilityId: string, input: unknown) {
    if (!input || typeof input !== 'object') return {}
    const value = input as Record<string, unknown>
    const trigger = value.trigger && typeof value.trigger === 'object' ? value.trigger as Record<string, unknown> : undefined
    const provider = capabilityId === 'pipeline.run' ? trigger?.provider ?? value.provider : undefined
    return {
        ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
        ...(typeof provider === 'string' ? { provider } : {})
    }
}

function resultFailure(result: unknown): string | undefined {
    if (!result || typeof result !== 'object') return undefined
    const value = result as Record<string, unknown>
    return typeof value.error === 'string' ? value.error : undefined
}

function statusFor(failure: string | undefined): FeatureUsageStatus {
    if (!failure) return 'success'
    if (/cancel/i.test(failure)) return 'cancelled'
    if (/timeout/i.test(failure)) return 'timeout'
    return 'failed'
}

export function createCapabilityRoutes(getEngine: () => SyncEngine | null, pipelineStore?: PipelineStore, usage?: FeatureUsageStore,
    automationService?: Pick<import('../../workbench/automations').Automations, 'preview' | 'save'>) {
    const app = new Hono<WebAppEnv>()
    const pipeline = pipelineStore ? createPipelineAdapter(pipelineStore, getEngine) : null
    app.get('/catalog', c => {
        c.header('Cache-Control', 'no-store')
        return c.json({ capabilities: publicCatalog() })
    })
    app.get('/usage', c => {
        c.header('Cache-Control', 'no-store')
        if (c.get('accessKind') !== 'web' || c.get('accessKeyId') === 'telegram') {
            return c.json({ error: 'Web workspace access required' }, 403)
        }
        if (!usage) return c.json({ error: 'Feature usage unavailable' }, 503)
        const now = Date.now()
        const rawFrom = c.req.query('from')
        const rawTo = c.req.query('to')
        const from = rawFrom === undefined ? now - 30 * 86_400_000 : Number(rawFrom)
        const to = rawTo === undefined ? now : Number(rawTo)
        if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from) {
            return c.json({ error: 'Invalid usage range' }, 400)
        }
        return c.json(usage.summary(c.get('namespace'), { from, to, capabilityId: c.req.query('capabilityId') }))
    })
    app.post('/:id/invoke', bodyLimit({ maxSize: 128 * 1024 }), async c => {
        c.header('Cache-Control', 'no-store')
        if (c.get('accessKind') !== 'web' || c.get('accessKeyId') === 'telegram') {
            return c.json({ error: 'Web workspace access required' }, 403)
        }
        if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return c.json({ error: 'JSON required' }, 415)
        }
        const parsed = CapabilityInvocationSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid capability invocation' }, 400)
        const namespace = c.get('namespace')
        const startedAt = Date.now()
        const invocationDetails = details(parsed.data.capabilityId, parsed.data.input)
        const record = (status: FeatureUsageStatus, failure?: unknown, runnerId?: string) => {
            try {
                usage?.record({
                    namespace, capabilityId: parsed.data.capabilityId, source: featureUsageSource(parsed.data.capabilityId),
                    scope: parsed.data.scope, status, ...invocationDetails,
                    ...(runnerId ? { runnerId } : {}), durationMs: Date.now() - startedAt,
                    ...(failure ? { failureCode: usageFailureCode(failure) } : {}),
                    idempotencyKey: parsed.data.idempotencyKey, at: Date.now()
                })
            } catch { /* usage telemetry must never break capability execution */ }
        }
        const prior = seenByNamespace.get(namespace) ?? new Set<string>()
        const decision = authorizeCapabilityOnce(registry, parsed.data, prior)
        if (!decision.authorization.allowed) {
            record('rejected', decision.authorization.reason)
            return c.json({ error: decision.authorization.reason, audit: decision.authorization.audit }, 403)
        }
        if (decision.authorization.manifest.id === 'usage.stats') {
            if (!usage) {
                record('failed', 'feature_usage_unavailable')
                return c.json({ error: 'Feature usage unavailable', audit: decision.authorization.audit }, 503)
            }
            const input = FeatureUsageCapabilityInputSchema.parse(decision.authorization.input)
            const now = Date.now()
            const result = usage.summary(namespace, {
                from: input.from ?? now - 30 * 86_400_000,
                to: input.to ?? now,
                capabilityId: input.capabilityId
            })
            const output = validateCapabilityOutput(decision.authorization.manifest, result)
            record('success')
            return c.json({ ok: true, result: output, audit: decision.authorization.audit })
        }
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) {
            record('failed', 'runner_unavailable')
            return engine
        }
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) {
            record('failed', 'runner_unavailable')
            return machine
        }
        if (!machine.active) {
            record('failed', 'runner_offline', machine.id)
            return c.json({ error: 'Runner offline' }, 409)
        }
        // Reserve the key only after the target is known to be executable;
        // offline/unknown targets must be safely retryable with the same key.
        const next = new Set(decision.nextKeys)
        if (next.size > 10_000) next.delete(next.values().next().value as string)
        seenByNamespace.set(namespace, next)
        try {
            if (decision.authorization.manifest.id === 'automation.plan' || decision.authorization.manifest.id === 'automation.create') {
                if (!automationService) {
                    record('failed', 'automation_unavailable', machine.id)
                    return c.json({ error: 'Automation unavailable', audit: decision.authorization.audit }, 503)
                }
                const isCreate = decision.authorization.manifest.id === 'automation.create'
                const createInput = isCreate ? AutomationCreateCapabilityInputSchema.parse(decision.authorization.input) : undefined
                const planInput = !isCreate ? AutomationPlanCapabilityInputSchema.parse(decision.authorization.input) : undefined
                const input = createInput ?? planInput!
                if (input.config.sourceSessionId !== input.sessionId || input.config.path !== input.directory
                    || input.config.machineId !== machine.id) {
                    record('failed', 'automation_scope_mismatch', machine.id)
                    return c.json({ error: 'Automation scope mismatch', audit: decision.authorization.audit }, 403)
                }
                const source = engine.getSessionByNamespace(input.sessionId, namespace)
                if (!source?.active || source.metadata?.machineId !== machine.id || source.metadata.path !== input.directory) {
                    record('failed', 'automation_session_unavailable', machine.id)
                    return c.json({ error: 'Automation session unavailable', audit: decision.authorization.audit }, 409)
                }
                const plan = automationService.preview(namespace, input.config)
                if (!isCreate) {
                    record('success', undefined, machine.id)
                    return c.json({ ok: true, result: plan, audit: decision.authorization.audit })
                }
                if (createInput?.planId !== plan.planId) {
                    record('failed', 'automation_plan_mismatch', machine.id)
                    return c.json({ error: 'Automation plan mismatch', audit: decision.authorization.audit }, 409)
                }
                const saved = automationService.save(namespace, input.config)
                const result = { id: saved.id, enabled: saved.config.enabled, nextAt: saved.nextAt }
                record('success', undefined, machine.id)
                return c.json({ ok: true, result, audit: decision.authorization.audit })
            }
            if (decision.authorization.manifest.id === 'runner.capability') {
                const result = validateCapabilityOutput(decision.authorization.manifest,
                    await engine.capability(machine.id, namespace, decision.authorization.input as import('@hapi/protocol/schemas').CapabilityRequest))
                const failure = resultFailure(result)
                record(statusFor(failure), failure, machine.id)
                return c.json({ ok: true, result, audit: decision.authorization.audit })
            }
            if (decision.authorization.manifest.id === 'pipeline.run') {
                if (!pipeline) {
                    record('failed', 'pipeline_adapter_unavailable', machine.id)
                    return c.json({ error: 'Pipeline adapter unavailable', audit: decision.authorization.audit }, 502)
                }
                const result = await pipeline.execute(decision.authorization.input, {
                    namespace, machineId: machine.id, signal: c.req.raw.signal
                })
                const failure = resultFailure(result)
                record(statusFor(failure), failure, machine.id)
                return c.json({ ok: true, result, audit: decision.authorization.audit })
            }
            const reply = ManifestCapabilityReplySchema.safeParse(await engine.capability(machine.id, namespace, {
                kind: 'manifest', invocation: parsed.data
            }))
            if (!reply.success || !reply.data.ok) {
                record('failed', 'runner_capability_unavailable', machine.id)
                return c.json({ error: 'Runner capability unavailable', audit: decision.authorization.audit }, 502)
            }
            const result = validateCapabilityOutput(decision.authorization.manifest, reply.data.result)
            const failure = resultFailure(result)
            record(statusFor(failure), failure, machine.id)
            return c.json({ ok: true, result, audit: decision.authorization.audit })
        } catch {
            record('failed', 'runner_capability_unavailable', machine.id)
            return c.json({ error: 'Runner capability unavailable', audit: decision.authorization.audit }, 502)
        }
    })
    app.post('/:id', bodyLimit({ maxSize: 128 * 1024 }), async c => {
        c.header('Cache-Control', 'no-store')
        if (c.get('accessKind') !== 'web' || c.get('accessKeyId') === 'telegram') {
            return c.json({ error: 'Web workspace access required' }, 403)
        }
        if (c.req.header('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            return c.json({ error: 'JSON required' }, 415)
        }
        const engine = requireSyncEngine(c, getEngine)
        if (engine instanceof Response) return engine
        const machine = requireMachine(c, engine, c.req.param('id'))
        if (machine instanceof Response) return machine
        if (!machine.active) return c.json({ error: 'Runner offline' }, 409)
        const request = CapabilityRequestSchema.safeParse(await c.req.json<unknown>().catch(() => null))
        if (!request.success) return c.json({ error: 'Invalid request' }, 400)
        try {
            const result = await engine.capability(machine.id, c.get('namespace'), request.data)
            const schema = request.data.kind === 'credentials' ? CredentialResponseSchema : DatabaseReplySchema
            return c.json(schema.parse(result))
        } catch {
            return c.json({ error: 'Runner capability unavailable' }, 502)
        }
    })
    return app
}
