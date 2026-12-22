import { z } from 'zod'

/** Logical isolation boundaries understood by the registry. */
export const CapabilityScopeSchema = z.enum(['global', 'workspace', 'project', 'session'])
export type CapabilityScope = z.infer<typeof CapabilityScopeSchema>

export const CapabilityApprovalSchema = z.enum(['none', 'required'])
export type CapabilityApproval = z.infer<typeof CapabilityApprovalSchema>

/** Risk is intentionally orthogonal to scope: a project-scoped read can still
 * be high risk when it mutates an external system. */
export const CapabilityRiskLevelSchema = z.enum(['low', 'medium', 'high', 'critical'])
export type CapabilityRiskLevel = z.infer<typeof CapabilityRiskLevelSchema>

/** Approval UX/policy, from frictionless reads to fresh confirmation. */
export const CapabilityApprovalModeSchema = z.enum(['none', 'write_confirmation', 'explicit', 'per_invocation', 'reauth'])
export type CapabilityApprovalMode = z.infer<typeof CapabilityApprovalModeSchema>

const CapabilityIdSchema = z.string().trim().min(1).max(128).regex(/^[a-z][a-z0-9_.-]*$/)
const TimeoutSchema = z.number().int().positive().max(300_000)

/** A typed capability declaration. Schemas are kept as Zod values and are never executed here. */
const CapabilityManifestInputSchema = z.object({
    id: CapabilityIdSchema,
    version: z.string().trim().min(1).max(64),
    description: z.string().max(1_000).optional(),
    inputSchema: z.instanceof(z.ZodType),
    outputSchema: z.instanceof(z.ZodType),
    scopes: z.array(CapabilityScopeSchema).min(1).max(4),
    /** Legacy boolean-compatible flag; approvalMode is canonical and may be
     * operation-aware (for example, only writes require confirmation). */
    approval: CapabilityApprovalSchema.default('none'),
    riskLevel: CapabilityRiskLevelSchema.default('medium'),
    approvalMode: CapabilityApprovalModeSchema.optional(),
    timeoutMs: TimeoutSchema.default(30_000),
    supportsDryRun: z.boolean().default(false)
}).strict().superRefine((manifest, ctx) => {
    if (new Set(manifest.scopes).size !== manifest.scopes.length) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['scopes'], message: 'duplicate scope' })
    }
    const mode = manifest.approvalMode ?? (manifest.approval === 'required' ? 'explicit' : 'none')
    if (manifest.approval === 'required' && mode === 'none') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalMode'], message: 'approval required cannot use none' })
    }
    if (manifest.approval === 'none' && mode !== 'none') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approval'], message: 'approval mode requires approval enabled' })
    }
    if (manifest.riskLevel === 'low' && !['none', 'write_confirmation'].includes(mode)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalMode'], message: 'low risk only allows write confirmation' })
    }
    if (manifest.riskLevel === 'high' && !['per_invocation', 'reauth'].includes(mode)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalMode'], message: 'high risk needs per-invocation approval' })
    }
    if (manifest.riskLevel === 'critical' && mode !== 'reauth') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['approvalMode'], message: 'critical risk needs re-authentication' })
    }
}).transform(manifest => ({
    ...manifest,
    approvalMode: manifest.approvalMode ?? (manifest.approval === 'required' ? 'explicit' : 'none')
})).pipe(z.object({
    id: CapabilityIdSchema, version: z.string().trim().min(1).max(64), description: z.string().max(1_000).optional(),
    inputSchema: z.instanceof(z.ZodType), outputSchema: z.instanceof(z.ZodType),
    scopes: z.array(CapabilityScopeSchema).min(1).max(4), approval: CapabilityApprovalSchema,
    riskLevel: CapabilityRiskLevelSchema, approvalMode: CapabilityApprovalModeSchema,
    timeoutMs: TimeoutSchema, supportsDryRun: z.boolean()
}).strict())
export const CapabilityManifestSchema = CapabilityManifestInputSchema
export type CapabilityManifest = z.infer<typeof CapabilityManifestSchema>

export const CapabilityInvocationSchema = z.object({
    capabilityId: CapabilityIdSchema,
    input: z.unknown(),
    scope: CapabilityScopeSchema,
    approved: z.boolean().default(false),
    approvalProof: z.strictObject({ confirmationId: z.string().uuid(), confirmedAt: z.number().int().nonnegative() }).optional(),
    dryRun: z.boolean().default(false),
    timeoutMs: TimeoutSchema.optional(),
    idempotencyKey: z.string().uuid()
}).strict()
export type CapabilityInvocation = z.infer<typeof CapabilityInvocationSchema>

export const CapabilityAuditSchema = z.object({
    capabilityId: CapabilityIdSchema,
    idempotencyKey: z.string().uuid(),
    scope: CapabilityScopeSchema,
    dryRun: z.boolean(),
    decision: z.enum(['allowed', 'rejected']),
    reason: z.string().min(1),
    riskLevel: CapabilityRiskLevelSchema.optional(),
    approvalMode: CapabilityApprovalModeSchema.optional()
}).strict()
export type CapabilityAudit = z.infer<typeof CapabilityAuditSchema>

export type CapabilityRegistry = ReadonlyMap<string, CapabilityManifest>

/** Register a manifest without mutating the supplied registry. */
export function registerCapability(registry: CapabilityRegistry, manifest: unknown): CapabilityRegistry {
    const parsed = CapabilityManifestSchema.parse(manifest)
    if (registry.has(parsed.id)) throw new Error(`capability already registered: ${parsed.id}`)
    const next = new Map(registry)
    next.set(parsed.id, parsed)
    return next
}

export function createCapabilityRegistry(manifests: readonly unknown[] = []): CapabilityRegistry {
    let registry: CapabilityRegistry = new Map()
    for (const manifest of manifests) registry = registerCapability(registry, manifest)
    return registry
}

export function getCapability(registry: CapabilityRegistry, capabilityId: string): CapabilityManifest | undefined {
    return registry.get(capabilityId)
}

/** Validate input against the manifest's Zod input schema. */
export function validateCapabilityInput(manifest: CapabilityManifest, input: unknown): unknown {
    return manifest.inputSchema.parse(input)
}

/** Validate an executor result before it is exposed to a caller. */
export function validateCapabilityOutput(manifest: CapabilityManifest, output: unknown): unknown {
    return manifest.outputSchema.parse(output)
}

/** Conservative write classification for the built-in platform capabilities.
 * Unknown capability types require confirmation rather than silently becoming
 * frictionless. */
export function capabilityNeedsApproval(manifest: CapabilityManifest, input: unknown): boolean {
    if (manifest.approvalMode !== 'write_confirmation') return manifest.approvalMode !== 'none'
    if (manifest.id === 'pipeline.run') {
        return !!(input && typeof input === 'object' && (input as { trigger?: unknown }).trigger)
    }
    if (manifest.id === 'cli.plugin') {
        const request = input && typeof input === 'object' && 'request' in input ? (input as { request?: unknown }).request : undefined
        if (!request || typeof request !== 'object') return true
        const value = request as { op?: unknown; action?: unknown; args?: { method?: unknown } }
        if (value.op === 'run') return true
        if (value.op === 'api') {
            if (value.action === 'register') return true
            if (value.action === 'request') {
                const method = String(value.args?.method ?? 'GET').toUpperCase()
                return method !== 'GET' && method !== 'HEAD'
            }
            return false
        }
        // Discovery and diagnostics only inspect local plugin metadata.
        if (['search', 'list', 'discover', 'inspect', 'doctor', 'info', 'help'].includes(String(value.op))) return false
        return true
    }
    if (manifest.id === 'runner.capability') {
        if (!input || typeof input !== 'object') return true
        const value = input as { kind?: unknown; action?: unknown; call?: { request?: { action?: unknown } } }
        if (value.kind === 'credentials') return !['status', 'list'].includes(String(value.action))
        if (value.kind === 'database') return !['list', 'tables', 'schema', 'search', 'query', 'explain', 'browse', 'ddl'].includes(String(value.call?.request?.action))
    }
    if (manifest.id === 'mcp.tool') {
        const value = input && typeof input === 'object' ? input as { server?: unknown; tool?: unknown } : {}
        const server = String(value.server).toLowerCase()
        const tool = String(value.tool).toLowerCase()
        const readOnly = new Set([
            'change_title', 'display_image', 'display_data',
            'list_peers', 'inspect_peer',
            'db_list', 'db_tables', 'db_schema', 'db_search', 'db_query', 'db_explain',
            'db_connect_temp', 'db_disconnect',
            'memory_search', 'memory_suggest'
        ])
        if (['shapi', 'hapi'].includes(server) && readOnly.has(tool)) return false
    }
    // External MCP tools are not safely classifiable from their public name.
    return true
}

export type CapabilityAuthorization =
    | { allowed: true; manifest: CapabilityManifest; input: unknown; audit: CapabilityAudit }
    | { allowed: false; reason: string; audit: CapabilityAudit }

/** Pure policy check. No runner, process, network, or persistence is touched. */
export function authorizeCapability(registry: CapabilityRegistry, request: unknown): CapabilityAuthorization {
    const parsed = CapabilityInvocationSchema.safeParse(request)
    if (!parsed.success) {
        const key = typeof request === 'object' && request !== null && 'idempotencyKey' in request
            ? String((request as { idempotencyKey?: unknown }).idempotencyKey) : '00000000-0000-0000-0000-000000000000'
        const audit: CapabilityAudit = { capabilityId: 'invalid', idempotencyKey: key, scope: 'global', dryRun: false, decision: 'rejected', reason: 'invalid invocation' }
        return { allowed: false, reason: 'invalid invocation', audit }
    }
    const invocation = parsed.data
    const manifest = registry.get(invocation.capabilityId)
    const reject = (reason: string): CapabilityAuthorization => ({
        allowed: false, reason,
        audit: { capabilityId: invocation.capabilityId, idempotencyKey: invocation.idempotencyKey, scope: invocation.scope, dryRun: invocation.dryRun, decision: 'rejected', reason, riskLevel: manifest?.riskLevel, approvalMode: manifest?.approvalMode }
    })
    if (!manifest) return reject('unknown capability')
    if (!manifest.scopes.includes(invocation.scope)) return reject('scope not permitted')
    if (invocation.dryRun && !manifest.supportsDryRun) return reject('dry-run not supported')
    if (invocation.timeoutMs !== undefined && invocation.timeoutMs > manifest.timeoutMs) return reject('timeout exceeds capability limit')
    let input: unknown
    try { input = validateCapabilityInput(manifest, invocation.input) } catch { return reject('invalid capability input') }
    if (capabilityNeedsApproval(manifest, input) && !invocation.approved) return reject('approval required for write operation')
    if (manifest.approvalMode === 'reauth') {
        const proof = invocation.approvalProof
        const age = proof ? Date.now() - proof.confirmedAt : Number.POSITIVE_INFINITY
        if (!proof || age < 0 || age > 5 * 60_000) return reject('recent re-authentication required')
    }
    return { allowed: true, manifest, input, audit: { capabilityId: invocation.capabilityId, idempotencyKey: invocation.idempotencyKey, scope: invocation.scope, dryRun: invocation.dryRun, decision: 'allowed', reason: 'authorized', riskLevel: manifest.riskLevel, approvalMode: manifest.approvalMode } }
}

/** Idempotency helper for callers that retain invocation keys. It is pure and
 * returns a new key set, so concurrent execution/persistence remains the
 * caller's responsibility. */
export function authorizeCapabilityOnce(
    registry: CapabilityRegistry,
    request: unknown,
    seenKeys: ReadonlySet<string>
): { authorization: CapabilityAuthorization; nextKeys: ReadonlySet<string> } {
    const authorization = authorizeCapability(registry, request)
    if (!authorization.allowed) return { authorization, nextKeys: seenKeys }
    if (seenKeys.has(authorization.audit.idempotencyKey)) {
        const audit: CapabilityAudit = { ...authorization.audit, decision: 'rejected', reason: 'duplicate idempotency key' }
        return { authorization: { allowed: false, reason: 'duplicate idempotency key', audit }, nextKeys: seenKeys }
    }
    const nextKeys = new Set(seenKeys)
    nextKeys.add(authorization.audit.idempotencyKey)
    return { authorization, nextKeys }
}

// Descriptive alias for consumers that prefer invocation terminology.
export const authorizeInvocation = authorizeCapability
