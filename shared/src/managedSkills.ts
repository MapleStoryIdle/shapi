import { z } from 'zod'

export const MANAGED_SKILL_MAX_FILES = 128
export const MANAGED_SKILL_MAX_FILE_BYTES = 2 * 1024 * 1024
export const MANAGED_SKILL_MAX_BUNDLE_BYTES = 10 * 1024 * 1024
const MANAGED_SKILL_MAX_ENCODED_FILE_BYTES = Math.ceil(MANAGED_SKILL_MAX_FILE_BYTES / 3) * 4

export const ManagedSkillIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
export const ManagedSkillVersionSchema = z.string().regex(/^\d+\.\d+\.\d+$/)
export const ManagedSkillDigestSchema = z.string().regex(/^[0-9a-f]{64}$/)

export const ManagedSkillFileSchema = z.object({
    path: z.string().min(1).max(240),
    contentBase64: z.string().max(MANAGED_SKILL_MAX_ENCODED_FILE_BYTES),
    sha256: ManagedSkillDigestSchema,
    executable: z.boolean()
}).strict()

export type ManagedSkillFile = z.infer<typeof ManagedSkillFileSchema>

export const ManagedSkillDefinitionSchema = z.object({
    id: ManagedSkillIdSchema,
    name: z.string().min(1).max(100),
    description: z.string().min(1).max(1000),
    descriptions: z.object({
        en: z.string().min(1).max(1000).optional(),
        'zh-CN': z.string().min(1).max(1000).optional()
    }).strict().optional(),
    version: ManagedSkillVersionSchema,
    minimumRunnerVersion: ManagedSkillVersionSchema,
    files: z.array(ManagedSkillFileSchema).min(1).max(MANAGED_SKILL_MAX_FILES)
}).strict()

export const ManagedSkillPayloadSchema = z.object({
    id: ManagedSkillIdSchema,
    version: ManagedSkillVersionSchema,
    sha256: ManagedSkillDigestSchema,
    files: z.array(ManagedSkillFileSchema).min(1).max(MANAGED_SKILL_MAX_FILES)
}).strict()

export type ManagedSkillPayload = z.infer<typeof ManagedSkillPayloadSchema>

export const ManagedSkillInstallStateSchema = z.enum(['ready', 'missing', 'outdated', 'conflict', 'error'])
export type ManagedSkillInstallState = z.infer<typeof ManagedSkillInstallStateSchema>

export const ManagedSkillStatusSchema = z.object({
    id: ManagedSkillIdSchema,
    version: ManagedSkillVersionSchema.nullable(),
    sha256: ManagedSkillDigestSchema.nullable(),
    state: ManagedSkillInstallStateSchema,
    error: z.string().max(1000).optional()
}).strict()
export type ManagedSkillStatus = z.infer<typeof ManagedSkillStatusSchema>

export const ManagedSkillReconcileResponseSchema = z.object({
    success: z.boolean(),
    status: ManagedSkillStatusSchema
}).strict()
export type ManagedSkillReconcileResponse = z.infer<typeof ManagedSkillReconcileResponseSchema>

export type ManagedSkillDefinition = z.infer<typeof ManagedSkillDefinitionSchema>

export type ManagedSkillCatalogEntry = Omit<ManagedSkillDefinition, 'files'> & {
    sha256: string
    visibility: 'public' | 'personal'
}
export type ManagedSkillMachineState = {
    machineId: string
    displayName: string
    active: boolean
    runnerVersion: string | null
    desiredVersion: string | null
    installedVersion: string | null
    state: 'ready' | 'missing' | 'outdated' | 'conflict' | 'offline' | 'unsupported' | 'error'
    error?: string
}
export type ManagedSkillControlResponse = {
    skills: Array<ManagedSkillCatalogEntry & { enabled: boolean; machines: ManagedSkillMachineState[] }>
}

// One intent gate for Hub cache delivery and Runner discovery. Business vocabulary
// belongs to external registration metadata, not these product-independent actions.
export const integrationSkill = 'shapi-capability-integration'
export const integrationActions = [
    '接入外部 CLI', '接入一个 CLI', '接入 CLI', '接入外部 API', '接入外部 MCP', '接入外部 Skill',
    '接入 SHAPI', '接入到 SHAPI', 'SHAPI 接入', 'SHAPI 增加一个能力', '外部能力接入',
    '优化能力发现', '优化插件发现', '优化这个插件的能力发现', 'Agent 找不到工具', 'Agent 找不到这个工具',
    '更新能力索引', '刷新能力索引', '同步新增能力', 'CLI 新增命令', 'MCP 新增工具', '同步新接口到 SHAPI',
    'CLI 新增功能', 'CLI 新增能力', 'MCP 新增能力', 'SHAPI 如何感知', 'SHAPI 怎么发现新能力',
    'CLI 升级后', 'MCP 升级后', '插件升级后', '同步到 SHAPI', '同步 SHAPI',
    '更新插件能力', '验收新增能力', '检查新增能力', '插件新增命令', '补齐插件能力'
]
const integrationPhrases = integrationActions.map(s => s.toLowerCase().replaceAll(' ', ''))
export function integrationIntent(text?: string): boolean {
    if (!text || text.startsWith('$')) return false
    const input = text.slice(0, 512).toLowerCase().replace(/\s/g, '')
    return integrationPhrases.some(p => input.includes(p))
        || /(?:补齐|补充|新增|扩展|增加|升级)(?:[a-z0-9]+-[a-z0-9-]+|(?:外部)?(?:cli|mcp|插件|工具))[^，。！？]{0,48}(?:能力|命令|功能)/.test(input)
        || /接入[a-z0-9._-]{1,48}(?:cli|mcp|api)/.test(input)
}
