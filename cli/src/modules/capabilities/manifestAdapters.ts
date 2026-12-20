import {
    CapabilityInvocationSchema,
    authorizeCapability,
    createPlatformCapabilityRegistry,
    validateCapabilityOutput,
    CliCapabilityInputSchema,
    McpCapabilityInputSchema,
    type McpCapabilityInput
} from '@hapi/protocol'
import type { CliInvocation } from '@hapi/protocol/schemas'

export type RunnerManifestContext = {
    signal: AbortSignal
}

export type RunnerManifestAdapter = {
    capabilityId: string
    execute(input: unknown, context: RunnerManifestContext): Promise<unknown>
}

export type CliPluginExecutor = (input: CliInvocation, context: RunnerManifestContext) => Promise<unknown>
export type McpToolExecutor = (input: McpCapabilityInput, context: RunnerManifestContext) => Promise<unknown>

/** Adapter for the existing, grant-aware CLI Plugin Service. */
export function createCliPluginAdapter(execute: CliPluginExecutor): RunnerManifestAdapter {
    return {
        capabilityId: 'cli.plugin',
        async execute(input, context) {
            const parsed = CliCapabilityInputSchema.parse(input)
            return execute(parsed, context)
        }
    }
}

/** Adapter for the Runner-owned managed MCP bridge. External MCP servers are
 * intentionally rejected by the injected executor and remain direct-client
 * integrations. */
export function createMcpToolAdapter(execute: McpToolExecutor): RunnerManifestAdapter {
    return {
        capabilityId: 'mcp.tool',
        async execute(input, context) {
            const parsed = McpCapabilityInputSchema.parse(input)
            const result = await execute(parsed, context)
            const failed = result && typeof result === 'object' && 'isError' in result && result.isError === true
            return failed ? { ok: false, error: 'managed MCP tool failed' } : { ok: true, result }
        }
    }
}

export function createRunnerManifestDispatcher(adapters: readonly RunnerManifestAdapter[]) {
    const registry = createPlatformCapabilityRegistry()
    const byId = new Map(adapters.map(adapter => [adapter.capabilityId, adapter]))
    return {
        async dispatch(input: unknown) {
            const request = CapabilityInvocationSchema.safeParse(input)
            if (!request.success) return { ok: false as const, error: 'invalid manifest invocation' }
            const adapter = byId.get(request.data.capabilityId)
            if (!adapter) return { ok: false as const, error: 'manifest adapter unavailable' }
            const authorization = authorizeCapability(registry, request.data)
            if (!authorization.allowed) return { ok: false as const, error: authorization.reason }
            try {
                const signal = AbortSignal.timeout(authorization.manifest.timeoutMs)
                const aborted = new Promise<never>((_, reject) => {
                    signal.addEventListener('abort', () => reject(new DOMException('Capability timed out', 'TimeoutError')), { once: true })
                })
                const result = await Promise.race([
                    adapter.execute(authorization.input, { signal }),
                    aborted
                ])
                return { ok: true as const, result: validateCapabilityOutput(authorization.manifest, result) }
            } catch (error) {
                if (error instanceof DOMException && error.name === 'TimeoutError') return { ok: false as const, error: 'capability timeout' }
                return { ok: false as const, error: 'capability execution failed' }
            }
        }
    }
}
