import { mkdir, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
    McpPolicySchema, McpSettingsRequestSchema, sessionMcpTools, shapiMcpTools, type McpPolicy, type McpSettingsResult
} from '@hapi/protocol/schemas'
import { databaseBinding, digest, projectGrant, verifiedMemoryContext, writePrivate } from './grants'
import type { Capabilities } from './service'
import { createToolAudit, type AuditFiles } from './toolAudit'
import { approvalFailure } from '../cliPlugins/approval'

function settingsFile(home: string, scope: string) {
    if (!/^[0-9a-f]{64}$/.test(scope)) throw new Error('Invalid MCP scope')
    return join(home, 'project-mcp', scope, 'settings.json')
}

async function load(home: string, scope: string): Promise<McpPolicy> {
    try {
        return McpPolicySchema.parse(JSON.parse(await readFile(settingsFile(home, scope), 'utf8')))
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: true, disabled: [] }
        throw error
    }
}

// Fail closed on a corrupt policy. An unpaired standalone CLI has no Runner settings.
export async function toolPolicy(home: string, scope?: string) {
    const policy = scope ? await load(home, scope).catch(() => null) : { enabled: true, disabled: [] }
    return { enabled: !!policy?.enabled, blocked: new Set<string>(policy?.enabled ? policy.disabled : shapiMcpTools) }
}

export async function disabledMcpTools(home: string, scope?: string): Promise<ReadonlySet<string>> {
    return (await toolPolicy(home, scope)).blocked
}

// Register even if everything is off: MCP tools/list must return [] rather
// than method-not-found. The SDK also rejects calls to disabled handles.
export function applySessionPolicy(tools: Record<typeof sessionMcpTools[number], {
    enabled: boolean; disable(): void; enable(): void
}>, disabled: ReadonlySet<string>) {
    for (const name of sessionMcpTools) {
        const tool = tools[name]
        if (disabled.has(name) && tool.enabled) tool.disable()
        else if (!disabled.has(name) && !tool.enabled) tool.enable()
    }
}

export function createMcpSettingsHandler(home: string, identity: string, service?: Pick<Capabilities, 'decideWrite' | 'managePlugins' | 'invalidatePlugins' | 'stageDatabase' | 'prepareTemporaryDatabase' | 'stageTemporaryDatabase' | 'clearTemporaryDatabases' | 'manageApi' | 'manageMail'>, auditFiles?: AuditFiles) {
    const readAudit = auditFiles && createToolAudit(auditFiles)
    const scope = digest(identity)
    let writing = false
    return async (value: unknown): Promise<McpSettingsResult> => {
        if (!identity) throw new Error('Paired Runner required')
        const request = McpSettingsRequestSchema.parse(value)
        if (writing) throw new Error('MCP settings busy')
        const changingPolicy = request.action === 'toggle' || request.action === 'restoreTools'
        writing = changingPolicy
        try {
            const policy = await load(home, scope)
            if ((request.action === 'apiServices' || request.action === 'cliPlugins') && request.request.op === 'index'
                && (!policy.enabled || policy.disabled.includes('memory_search'))) throw Error('Discovery disabled')
            if (request.action === 'mail') {
                if (!service) throw Error('Runner unavailable')
                return { policy, mail: await service.manageMail(request.request) }
            }
            if (request.action === 'apiServices') {
                if (!service) throw Error('Runner unavailable')
                return { policy, apiServices: await service.manageApi(request.request) }
            }
            if (request.action === 'toolAudit') {
                if (!readAudit) throw Error('Runner audit unavailable')
                return { policy, toolAudit: await readAudit(request.daysAgo) }
            }
            if (request.action === 'decideDatabaseWrite') {
                if (!service || !policy.enabled || policy.disabled.includes('db_query')) {
                    return { policy, writeOutcome: { status: 'unavailable' } }
                }
                return { policy, writeOutcome: await service.decideWrite(request) }
            }
            if (request.action === 'cliPlugins') {
                if (request.request.op === 'testLogs') {
                    if (!policy.enabled || policy.disabled.includes('plugin_read')) return { policy, logTest: 'disabled' }
                    if (!service) return { policy, logTest: 'failed' }
                    try {
                        await service.managePlugins(request.request)
                        return { policy, logTest: 'ok' }
                    } catch {
                        // Never forward backend errors, log contents or connection details.
                        return { policy, logTest: 'failed' }
                    }
                }
                try {
                    if (!service) throw Error('Runner unavailable')
                    return { policy, cliPluginDirectory: join(home, 'project-mcp', scope, 'cli', 'plugins'),
                        cliPlugins: await service.managePlugins(request.request) }
                } catch (error) {
                    if (request.request.op !== 'enable' && request.request.op !== 'setCommands') throw error
                    return { policy, cliApprovalFailure: approvalFailure(error) }
                }
            }
            if ('directory' in request) {
                if (!isAbsolute(request.directory)) throw new Error('Absolute project path required')
                if ('sessionId' in request) {
                    if (!service || !policy.enabled || policy.disabled.includes('db_connect_temp')
                        || policy.disabled.includes('db_disconnect')) return { policy }
                    const binding = await databaseBinding(home, request.directory, scope, request.sessionId)
                    if (!binding) return { policy }
                    const key = digest(binding.token)
                    return request.action === 'prepareTemporaryDatabase'
                        ? { policy, temporary: await service.prepareTemporaryDatabase(key) }
                        : { policy, ticket: service.stageTemporaryDatabase(key, request.ticket, request.envelope) }
                }
                if (request.action === 'stageDatabase') {
                    if (!service || !policy.enabled || policy.disabled.includes('db_add_connection')) return { policy }
                    const db = await databaseBinding(home, request.directory, scope)
                    return db ? { policy, ticket: service.stageDatabase(digest(db.token), request.envelope) } : { policy }
                }
                // Memory still requires an explicit project grant.
                const binding = await projectGrant(home, request.directory).catch(() => null)
                const grant = binding?.current.scope === scope ? binding.grant : undefined
                const memory = !!grant?.memory && !!await verifiedMemoryContext(grant)
                return { policy, grant: {
                    memory,
                    memoryExpires: memory ? grant?.memoryExpires : undefined
                } }
            }
            if (changingPolicy) {
                if (request.action === 'restoreTools') policy.disabled = []
                else if (!request.tool) policy.enabled = request.enabled
                else {
                    const tools = new Set(policy.disabled)
                    if (request.enabled) tools.delete(request.tool)
                    else tools.add(request.tool)
                    policy.disabled = [...tools]
                }
                await mkdir(join(home, 'project-mcp', scope), { recursive: true, mode: 0o700 })
                await writePrivate(settingsFile(home, scope), JSON.stringify(policy))
                service?.invalidatePlugins()
                if (!policy.enabled || policy.disabled.includes('db_connect_temp') || policy.disabled.includes('db_disconnect')) {
                    service?.clearTemporaryDatabases()
                }
            }
            return { policy }
        } finally {
            if (changingPolicy) writing = false
        }
    }
}
