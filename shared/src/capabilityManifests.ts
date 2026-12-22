import { z } from 'zod'
import { CliInvocationSchema } from './cliPlugins'
import { AutomationConfigSchema, AutomationPlanSchema, PipelineProviderSchema, PipelineStatusSchema, SessionPipelineQuerySchema } from './schemas'
import { FeatureUsageSummarySchema } from './featureUsage'
import { createCapabilityRegistry, type CapabilityRegistry } from './capabilityRegistry'

const sessionId = z.string().trim().min(1).max(512)
const directory = z.string().trim().min(1).max(4096).regex(/^[^\x00-\x1f]+$/)
const mcpName = z.string().trim().min(1).max(128).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/)

/** Stable contract for invoking a discovered CLI plugin. */
export const CliCapabilityInputSchema = CliInvocationSchema
export const CliCapabilityOutputSchema = z.unknown()

/** Stable contract for invoking one MCP tool through the Runner bridge. */
export const McpCapabilityInputSchema = z.strictObject({
    cwd: directory,
    sessionId: sessionId.optional(),
    server: mcpName,
    tool: mcpName,
    arguments: z.record(z.string(), z.unknown()).default({})
})
export const McpCapabilityOutputSchema = z.strictObject({
    ok: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().trim().min(1).max(2_000).optional()
}).refine(value => value.ok ? !value.error : !!value.error)
export type McpCapabilityInput = z.infer<typeof McpCapabilityInputSchema>

const pipelineTrigger = z.strictObject({
    branch: z.string().trim().min(1).max(512),
    project: z.string().trim().min(1).max(2_048).optional(),
    provider: PipelineProviderSchema.default('gitlab'),
    pipelineId: z.string().regex(/^\d{1,24}$/).optional()
}).refine(value => (value.provider === 'yunxiao') === !!value.pipelineId)

/** Stable project-scoped contract for querying or triggering a pipeline. */
export const PipelineCapabilityInputSchema = z.strictObject({
    sessionId, directory,
    provider: PipelineProviderSchema.default('gitlab'),
    connectionSlot: z.uuid().optional(),
    query: SessionPipelineQuerySchema.optional(),
    trigger: pipelineTrigger.optional()
}).refine(value => !value.query || !value.trigger, { message: 'query and trigger are mutually exclusive' })
export type PipelineCapabilityInput = z.infer<typeof PipelineCapabilityInputSchema>
const pipelineCapabilitySuccessSchema = z.strictObject({
    pluginId: z.literal('pipeline'), executed: z.literal(true),
    provider: PipelineProviderSchema, project: z.string().trim().min(1).max(2_048),
    branch: z.string().trim().min(1).max(512), sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    runId: z.string().trim().min(1).max(128), status: PipelineStatusSchema
})
export const PipelineCapabilityOutputSchema = z.union([
    pipelineCapabilitySuccessSchema,
    z.strictObject({ ok: z.literal(false), error: z.string().trim().min(1).max(160) })
])

/** Read-only usage summary exposed to agents for self-optimization. */
export const FeatureUsageCapabilityInputSchema = z.strictObject({
    from: z.number().int().nonnegative().optional(),
    to: z.number().int().nonnegative().optional(),
    capabilityId: z.string().trim().min(1).max(128).regex(/^[a-z][a-z0-9_.-]*$/).optional()
}).refine(value => value.from === undefined || value.to === undefined || value.to >= value.from, {
    message: 'usage range is reversed'
})
export const FeatureUsageCapabilityOutputSchema = FeatureUsageSummarySchema

const automationInput = z.strictObject({ sessionId, directory, config: AutomationConfigSchema })
export const AutomationPlanCapabilityInputSchema = automationInput
export const AutomationCreateCapabilityInputSchema = automationInput.extend({
    planId: z.string().regex(/^[a-f0-9]{64}$/), confirmation: z.literal('confirmed')
})
export const AutomationCreateCapabilityOutputSchema = z.strictObject({
    id: z.uuid(), enabled: z.boolean(), nextAt: z.number().int().positive().nullable()
})

export const PlatformCapabilityManifests = [
    {
        id: 'cli.plugin', version: '1.0.0', description: 'Run an approved CLI plugin action on a Runner.',
        inputSchema: CliCapabilityInputSchema, outputSchema: CliCapabilityOutputSchema,
        scopes: ['project', 'session'] as const, approval: 'required' as const, riskLevel: 'medium' as const,
        approvalMode: 'write_confirmation' as const, timeoutMs: 120_000, supportsDryRun: false
    },
    {
        id: 'mcp.tool', version: '1.0.0', description: 'Invoke a validated MCP tool through a paired Runner.',
        inputSchema: McpCapabilityInputSchema, outputSchema: McpCapabilityOutputSchema,
        scopes: ['workspace', 'project', 'session'] as const, approval: 'required' as const, riskLevel: 'medium' as const,
        approvalMode: 'write_confirmation' as const, timeoutMs: 120_000, supportsDryRun: true
    },
    {
        id: 'pipeline.run', version: '1.0.0', description: 'Query or trigger a project pipeline through its Runner.',
        inputSchema: PipelineCapabilityInputSchema, outputSchema: PipelineCapabilityOutputSchema,
        scopes: ['project', 'session'] as const, approval: 'required' as const, riskLevel: 'medium' as const,
        approvalMode: 'write_confirmation' as const, timeoutMs: 180_000, supportsDryRun: true
    },
    {
        id: 'usage.stats', version: '1.0.0', description: 'Read aggregated SHAPI capability usage for optimization.',
        inputSchema: FeatureUsageCapabilityInputSchema, outputSchema: FeatureUsageCapabilityOutputSchema,
        scopes: ['workspace'] as const, approval: 'none' as const, riskLevel: 'low' as const,
        approvalMode: 'none' as const, timeoutMs: 10_000, supportsDryRun: true
    },
    {
        id: 'automation.plan', version: '1.0.0', description: 'Preview a session automation schedule without saving it.',
        inputSchema: AutomationPlanCapabilityInputSchema, outputSchema: AutomationPlanSchema,
        scopes: ['session', 'project'] as const, approval: 'none' as const, riskLevel: 'low' as const,
        approvalMode: 'none' as const, timeoutMs: 10_000, supportsDryRun: true
    },
    {
        id: 'automation.create', version: '1.0.0', description: 'Create a reviewed session automation after an exact preview and owner confirmation.',
        inputSchema: AutomationCreateCapabilityInputSchema, outputSchema: AutomationCreateCapabilityOutputSchema,
        scopes: ['session', 'project'] as const, approval: 'required' as const, riskLevel: 'medium' as const,
        approvalMode: 'write_confirmation' as const, timeoutMs: 10_000, supportsDryRun: false
    }
] as const

export function createPlatformCapabilityRegistry(extra: readonly unknown[] = []): CapabilityRegistry {
    return createCapabilityRegistry([...PlatformCapabilityManifests, ...extra])
}
