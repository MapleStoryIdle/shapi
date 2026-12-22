import { DatabaseWriteDecisionSchema, DatabaseWriteOutcomeSchema, CliPluginAdminSchema, CliPluginSummarySchema, MAX_PENDING_CLI_IMPORTS } from './cliPlugins'
import { z } from 'zod'
import { SealedCredentialSchema } from './credentialSchemas'
import { MailRequestSchema, MailResultSchema } from './mailSchemas'
import { ApiAdminSchema, ApiPanelSchema } from './apiServices'

export const sessionMcpTools = [
    'change_title', 'display_image', 'display_data', 'list_peers', 'inspect_peer'
] as const
export const databaseMcpTools = ['db_list', 'db_tables', 'db_schema', 'db_search', 'db_query', 'db_explain', 'db_add_connection', 'db_connect_temp', 'db_disconnect'] as const
export const memoryMcpTools = ['memory_search', 'memory_suggest', 'memory_save'] as const
export const shapiMcpTools = [...sessionMcpTools, ...databaseMcpTools, ...memoryMcpTools, 'plugin_read', 'logs_configure'] as const
const tool = z.enum(shapiMcpTools)
export type ShapiMcpTool = z.infer<typeof tool>
export const McpPolicySchema = z.strictObject({
    enabled: z.boolean(),
    disabled: z.array(tool).max(shapiMcpTools.length)
})
export type McpPolicy = z.infer<typeof McpPolicySchema>

const directory = z.string().min(1).max(4096).regex(/^[^\x00-\x1f]+$/)
const temporarySession = { directory, sessionId: z.string().min(1).max(512) }
export const McpSettingsRequestSchema = z.discriminatedUnion('action', [
    DatabaseWriteDecisionSchema,
    z.strictObject({ action: z.literal('mail'), request: MailRequestSchema }),
    z.strictObject({ action: z.literal('apiServices'), request: ApiAdminSchema }),
    z.strictObject({ action: z.literal('toolAudit'), daysAgo: z.number().int().min(0).max(6) }),
    z.strictObject({ action: z.literal('cliPlugins'), request: CliPluginAdminSchema }),
    z.strictObject({ action: z.literal('get') }),
    z.strictObject({ action: z.literal('toggle'), tool: tool.optional(), enabled: z.boolean() }),
    z.strictObject({ action: z.literal('restoreTools') }),
    z.strictObject({ action: z.literal('check'), directory }),
    z.strictObject({ action: z.literal('prepareTemporaryDatabase'), ...temporarySession }),
    z.strictObject({ action: z.literal('stageTemporaryDatabase'), ...temporarySession, ticket: z.uuid(), envelope: SealedCredentialSchema }),
    z.strictObject({ action: z.literal('stageDatabase'), directory, envelope: SealedCredentialSchema })
])
export type McpSettingsRequest = z.infer<typeof McpSettingsRequestSchema>
// Owner-facing diagnostics only. No command output, filesystem paths or credential values.
export const CliApprovalFailureSchema = z.strictObject({
    code: z.enum([
        'STALE', 'BUSY', 'OFFLINE', 'CONFLICT', 'SOURCE_CHANGED', 'SOURCE_UNAVAILABLE',
        'INVALID_CREDENTIAL', 'INVALID_VERSION', 'INVALID_OUTPUT', 'MANIFEST_REQUIRED', 'JSON_REQUIRED',
        'PLUGIN_EXITED', 'PLUGIN_TIMEOUT', 'RESULT_TOO_LARGE', 'PLUGIN_LIMIT', 'SAVE_FAILED', 'UNAVAILABLE'
    ]),
    phase: z.enum(['version', 'help']).optional(),
    exitCode: z.number().int().optional()
})
export type CliApprovalFailure = z.infer<typeof CliApprovalFailureSchema>
// Only aggregate labels leave the Runner. No transcript text, commands or identifiers.
export const ToolAuditReportSchema = z.strictObject({
    day: z.iso.date(),
    sessions: z.number().int().nonnegative(),
    calls: z.number().int().nonnegative(),
    partial: z.boolean(),
    rows: z.array(z.strictObject({
        route: z.enum(['shapi', 'direct', 'help', 'mcp', 'system']),
        name: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/),
        count: z.number().int().positive(),
        sessions: z.number().int().positive(),
        last: z.number().int().positive()
    })).max(256)
})
export type ToolAuditReport = z.infer<typeof ToolAuditReportSchema>

export const McpSettingsResultSchema = z.strictObject({
    policy: McpPolicySchema,
    mail: MailResultSchema.optional(),
    apiServices: ApiPanelSchema.optional(),
    toolAudit: ToolAuditReportSchema.optional(),
    logTest: z.enum(['ok', 'failed', 'disabled']).optional(),
    cliApprovalFailure: CliApprovalFailureSchema.optional(),
    writeOutcome: DatabaseWriteOutcomeSchema.optional(),
    cliPluginDirectory: z.string().min(1).max(4096).optional(),
    // 9 builtins, 128 grants, 128 candidates, plus pending imports.
    cliPlugins: z.array(CliPluginSummarySchema).max(9 + 128 + 128 + MAX_PENDING_CLI_IMPORTS).optional(),
    ticket: z.uuid().optional(),
    temporary: z.strictObject({ ticket: z.uuid(), publicKey: z.base64().max(1024) }).optional(),
    grant: z.strictObject({
        memory: z.boolean(), memoryExpires: z.number().int().positive().optional()
    }).optional()
})
export type McpSettingsResult = z.infer<typeof McpSettingsResultSchema>
