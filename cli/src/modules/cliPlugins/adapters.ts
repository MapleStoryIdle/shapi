import { isAbsolute } from 'node:path'
import { SkillSourceSchema, CliCategorySchema, ExternalMcpReferenceSchema, executionReceipt } from '@hapi/protocol/schemas'
import { parseCliJson, protectCliResult } from '@hapi/protocol/cliRedaction'
import { z } from 'zod'

const word = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/)
const identifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/)
const label = z.string().min(1).max(80).regex(/^[\p{L}\p{N} ._-]+$/u)
const flags = { name: identifier, flag: z.string().regex(/^--[a-z][a-z0-9-]{0,47}$/), required: z.boolean() }
const field = z.discriminatedUnion('type', [
    z.strictObject({ ...flags, type: z.literal('enum'), values: z.array(word).min(1).max(20) }),
    z.strictObject({ ...flags, type: z.literal('text') }),
    z.strictObject({ ...flags, type: z.literal('integer'), min: z.number().int().optional(), max: z.number().int().optional(), fallback: z.number().int().optional() })
])
const argv = z.array(z.string().regex(/^-{0,2}[a-zA-Z][a-zA-Z0-9.-]{0,47}$/)).max(5)
const jsonPath = z.array(identifier).min(1).max(5)
const absolutePath = z.string().max(4096).regex(/^[^\x00-\x1f]+$/).refine(isAbsolute)
const action = z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/), title: label, intents: z.array(label).max(10),
    argvPrefix: argv, helpArgv: argv, inputs: z.array(field).max(10),
    helpFlagsPath: jsonPath.optional(),
    fixedFlags: z.array(z.strictObject({ flag: flags.flag, value: word })).max(10).optional(),
    result: z.strictObject({
        format: z.enum(['auto', 'json', 'jsonl', 'text']), fields: z.array(identifier).min(1).max(20).optional(),
        path: jsonPath.optional(), many: z.boolean().optional(), auto: z.literal(true).optional()
    }),
    risk: z.enum(['read', 'write', 'owner-confirmation', 'native'])
}).refine(a => new Set(a.inputs.map(i => i.name)).size === a.inputs.length
    && new Set([...a.inputs, ...(a.fixedFlags ?? [])].map(i => i.flag)).size === a.inputs.length + (a.fixedFlags?.length ?? 0))
export const manifestSchema = z.strictObject({
    schemaVersion: z.literal(1), pluginId: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    description: z.string().trim().min(1).max(160).regex(/^[^\x00-\x1f\x7f]+$/).optional(),
    topics: z.array(label).max(12).optional(), category: CliCategorySchema.optional(), executable: absolutePath.optional(), versionPath: jsonPath.optional(),
    configDirectory: z.strictObject({ env: z.string().regex(/^[A-Z][A-Z0-9_]{1,40}_DIR$/), path: absolutePath }).optional(),
    credentialKind: z.enum(['token', 'login']).optional(),
    credentialPrefix: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/).optional(),
    mcp: ExternalMcpReferenceSchema.optional(), skill: SkillSourceSchema.optional(),
    adapter: z.enum(['typed-flags-v1', 'native-argv-v1', 'mcp-reference-v1', 'skill-reference-v1']), versionArgv: argv, actions: z.array(action).max(16)
}).refine(m => new Set(m.actions.map(a => a.id)).size === m.actions.length && (!m.credentialPrefix || !!m.credentialKind))
    .refine(m => m.adapter === 'mcp-reference-v1' || m.adapter === 'skill-reference-v1'
        ? (m.adapter === 'mcp-reference-v1' ? !!m.mcp && !m.skill : !!m.skill && !m.mcp) && !m.actions.length && !m.credentialKind && !m.configDirectory && !m.versionArgv.length && !m.executable
        : !m.skill && !m.mcp && m.actions.length > 0)
    .refine(m => m.actions.every(a => {
        const view = a.result
        if (view.fields ? view.format !== 'json' : view.path || view.many) return false
        if (m.adapter === 'native-argv-v1') {
            return a.risk === 'native' && !a.inputs.length && !a.fixedFlags && !view.fields && !view.auto
                && !a.helpArgv.length && !a.helpFlagsPath
        }
        return a.risk !== 'native' && a.argvPrefix.length && a.helpArgv.length && m.versionArgv.length
    }))
export type Manifest = z.infer<typeof manifestSchema>
export type Action = Manifest['actions'][number]

const base = { schemaVersion: 1, adapter: 'typed-flags-v1', versionArgv: ['version'] } as const
function text(name: string, required = false) {
    return { name, type: 'text', flag: '--' + name.toLowerCase(), required }
}
function integer(name: string, max?: number, fallback?: number) {
    return { name, type: 'integer', flag: '--' + name.toLowerCase(), required: false, min: 1, max, fallback }
}
function builtin(pluginId: string, actions: { id: string; title: string; intents: string[]; inputs: unknown[]; risk?: 'write' | 'owner-confirmation' }[], topics: string[] = [], category?: Manifest['category']) {
    return manifestSchema.parse({ ...base, pluginId, topics, category, actions: actions.map(a => ({
        ...a, risk: a.risk ?? 'read', argvPrefix: [a.id], helpArgv: ['help'],
        result: { format: 'json', fields: ['data'] }
    })) })
}
const connection = text('connectionId')
const table = text('table', true)
const rows = integer('maxRows', 100, 100)
const metadata = [connection, text('schema'), rows]
const sql = text('sql', true)
export const db = builtin('db', [
    { id: 'tables', title: '列出项目数据库表', intents: ['表名', 'tables', '表清单', '列出表', '有哪些表', '表列表'], inputs: metadata },
    { id: 'schema', title: '查看数据库表结构', intents: ['表结构', '字段', 'schema', '列定义'], inputs: [table, ...metadata] },
    { id: 'ddl', title: '只读查看表的完整 DDL 建表语句 含默认值 常量和注释',
        intents: ['ddl', 'show create table', '建表语句', '建表原文', '建表SQL', '完整表结构', '表注释', '字段注释', '列注释', '字段默认值'],
        inputs: [table, connection, text('schema')] },
    { id: 'list', title: '列出已授权非生产数据库', intents: ['列库', '数据库连接', '有哪些库', '可用数据库', '数据库列表', '项目环境', '开发环境', '环境概览'], inputs: [] },
    { id: 'search', title: '搜索表和列名', intents: ['搜表', '字段名', '查列', '搜索表', '找表', '搜索字段'], inputs: [text('search', true), ...metadata] },
    { id: 'inspect', title: '分析列和完整索引顺序及约束', intents: ['主键', '外键', '索引', '约束', '关联表'], inputs: [table, connection, text('schema')] },
    { id: 'query', title: '执行单条只读查询', intents: ['查库', '查询数据', 'select', 'sql', '数据查询', '数据库查询'], inputs: [sql, connection, rows] },
    { id: 'explain', title: '查看只读查询执行计划', intents: ['执行计划', '慢查询', 'explain', '慢sql'], inputs: [sql, connection, rows] },
    { id: 'execute', risk: 'owner-confirmation', title: '申请单条写入或建表删表 需主人逐次确认',
        intents: ['修改数据', '数据修改', '插入数据', '删除数据', '建表', '删表', '更新数据', 'insert', 'update', 'drop table'], inputs: [sql, connection] },
    { id: 'status', title: '查看本会话数据库变更结果', intents: ['变更结果', '审批状态'], inputs: [text('ticket', true)] }
], ['dbcli', '数据库', 'mysql', 'postgresql'], 'database')
export const logs = builtin('logs', [
    { id: 'search', title: '按业务 环境 服务或 traceId 查询日志', intents: ['日志', '异常堆栈', '服务报错', 'trace', 'traceid', '测试日志', '查日志'],
        inputs: [text('source'), text('business'), text('environment'), text('scenario'), text('query'), text('contains'), text('traceId'), integer('lastMinutes'), integer('limit')] },
    { id: 'sources', title: '列出当前可用的日志源和业务环境', intents: ['日志源', '服务列表', '环境概览'], inputs: [] }
], ['日志'], 'observability')

const memory = builtin('memory', [
    { id: 'search', title: '检索项目历史记忆与经验', intents: ['历史记忆', '项目经验', '知识检索', '之前怎么', '历史经验', '项目记忆', '查记忆', '以前怎么'], inputs: [text('text', true)] }
], ['记忆', 'openviking', 'viking'], 'knowledge')
function choice(name: string, values: string[], required = true) {
    return { name, flag: '--' + name, type: 'enum', values, required }
}
const mail = builtin('mail', [
    { id: 'accounts', title: '列出当前项目授权的邮箱账号', intents: ['邮箱账号', '邮箱列表', 'mail accounts'], inputs: [] },
    { id: 'search', title: '查询指定邮箱收件箱 按发件人或主题搜索邮件', intents: ['搜索邮件', '查邮件', '收件箱', '未读邮件', '最新邮件', 'inbox', 'search email'],
        inputs: [text('account', true), text('query'), choice('unread', ['yes', 'no'], false), text('cursor'), integer('limit', 20, 10)] },
    { id: 'read', title: '只读查看指定邮箱的邮件正文', intents: ['读邮件', '邮件正文', '查看邮件', 'read email'],
        inputs: [text('account', true), text('message', true)] }
], ['邮件', '邮箱', '收件箱', 'imap', 'email'], 'knowledge')
const pipeline = builtin('pipeline', [
    { id: 'list', title: '查看会话流水线 构建记录和失败节点 按项目和名称查询云效流水线列表 ID 或按 MR 编号 分支 提交 SHA 查询 GitLab CI',
        intents: ['流水线', '构建失败', '构建状态', '流水线运行记录', 'ci失败', 'ci状态', '失败节点', 'MR', '分支CI', 'SHA'],
        inputs: [integer('mr'), text('branch'), text('sha'), text('project'), choice('provider', ['gitlab', 'yunxiao'], false),
            text('pipelineName'), text('pipelineId'), text('runId'), integer('page', 1000),
            choice('status', ['running', 'success', 'failed', 'waiting', 'canceled'], false)] },
    { id: 'trigger', risk: 'write', title: '触发指定远程分支的 GitLab 或云效流水线', intents: ['触发', '重跑', '重试构建', '重新构建', '启动构建', '运行流水线', '跑流水线', '触发流水线'],
        inputs: [text('branch', true), text('project'), choice('provider', ['gitlab', 'yunxiao'], false), text('pipelineId')] }
], ['流水线', '云效', 'gitlab ci'], 'build')
const zentao = builtin('zentao', [
    { id: 'list', title: '按编号或当前会话查看禅道 Bug 进度', intents: ['禅道', '缺陷列表', 'bug进度', 'bug列表', 'bug状态'], inputs: [integer('id')] },
    { id: 'manage', risk: 'write', title: '指派 评论或解决禅道 Bug', intents: ['处理bug', '指派bug', '评论bug', 'bug管理', '解决bug', '处理缺陷'],
        inputs: [{ ...integer('id'), required: true }, text('version', true), choice('operation', ['assign', 'comment', 'resolve']),
            text('account'), text('comment'), choice('resolution', ['fixed', 'bydesign', 'notrepro'], false), text('build')] }
], ['禅道'], 'tasks')
const automation = builtin('automation', [
    { id: 'list', title: '查询本机自动化任务和执行结果 当前会话优先', intents: ['自动化任务', '定时任务', '计划任务', '任务执行记录', '任务运行情况', '任务列表'], inputs: [] },
    { id: 'plan', title: '预览定时任务计划与配置和下一次执行时间 不会保存', intents: ['规划定时任务', '预览定时任务', '定时任务计划', '计划定时推送', '定时任务预览', '自动化计划', '预览一个定时任务', '预览每天', '条件停止', '执行次数上限'],
        inputs: [text('config', true)] },
    { id: 'create', risk: 'owner-confirmation', title: '确认后创建定时任务并绑定当前会话', intents: ['创建定时任务', '新建定时任务', '定时推送', '定时触发当前会话'],
        inputs: [text('config', true), text('planId', true), choice('confirmation', ['confirmed'])] },
    { id: 'manage', risk: 'write', title: '暂停 恢复 立即执行或删除当前会话的自动化任务', intents: ['暂停', '启用', '停用', '恢复', '执行一次', '立即执行', '删除定时任务', '删除自动化任务'],
        inputs: [text('id', true), choice('operation', ['pause', 'resume', 'run', 'delete']), choice('confirmation', ['confirmed'], false)] }
], ['自动化', '定时任务', '计划任务'], 'tasks')
const dws = builtin('dws', [
    { id: 'read', title: '读取钉钉在线文档', intents: ['读取钉钉文档', '读取钉钉文件', '读取钉钉在线文档'],
        inputs: [text('url', true), text('password')] }
], ['钉钉', 'DWS', 'alidocs', '钉钉文档'], 'knowledge')
// Never repurpose a retired built-in ID as an executable from PATH or a saved registration.
export const retiredBuiltinIds = new Set(['dev', 'plugins', 'repo', 'gitlab-mr'])
export const builtins = new Map([db, logs, memory, mail, pipeline, zentao, automation, dws].map(m => [m.pluginId, m]))

const nativeInput = z.strictObject({ argv: z.array(z.string().refine(arg => !arg.includes('\0'))) })
export function compile(a: Action, data: Record<string, unknown>) {
    if (a.risk === 'native') {
        const parsed = nativeInput.safeParse(data)
        return parsed.success ? a.argvPrefix.concat(parsed.data.argv) : undefined
    }
    if (Object.keys(data).some(key => !a.inputs.some(f => f.name === key))) return
    const args = [...a.argvPrefix, ...(a.fixedFlags ?? []).flatMap(f => [f.flag, f.value])]
    for (const f of a.inputs) {
        const value = data[f.name]
        if (value === undefined && !f.required) continue
        if (f.type === 'integer') {
            if (typeof value !== 'number' || !Number.isSafeInteger(value) || f.min !== undefined && value < f.min || f.max !== undefined && value > f.max) return
        } else if (typeof value !== 'string' || value.includes('\0')
            || f.type === 'enum' && !f.values.includes(value)) return
        // The reviewed manifest owns the flags. Preserve the value as one
        // literal argv entry, never shell text or a second CLI option.
        if (typeof value === 'string' && /^[-@]/.test(value)) args.push(f.flag + '=' + value)
        else args.push(f.flag, String(value))
    }
    return args
}

// Only literal property lookups. A manifest cannot load code or evaluate expressions.
function select(data: unknown, path?: string[]) {
    let value = data
    for (const key of path ?? []) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw Error('Missing field')
        value = (value as Record<string, unknown>)[key]
    }
    return value
}

function json(output: string): unknown {
    const value = parseCliJson(output)
    if (value && typeof value === 'object' && 'ok' in value && value.ok === false) throw Error('Unsuccessful command')
    return value
}

export function parseVersion(manifest: Manifest, output: string) {
    const value = manifest.versionPath ? select(json(output), manifest.versionPath) : output.trim().split(/\s+/).at(-1)
    return z.string().max(64).regex(/^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/).parse(value).replace(/^v/, '')
}

export function checkHelp(a: Action, output: string) {
    const flags = a.helpFlagsPath
        ? z.array(z.object({ name: z.string() })).max(256).parse(select(json(output), a.helpFlagsPath)).map(f => f.name)
        : output.split(/[\s,=\[\]]+/)
    const names = new Set(flags)
    if (!output.trim() || output.includes('\ufffd') || ![...a.inputs, ...(a.fixedFlags ?? [])].every(f => names.has(f.flag))) {
        throw Error('Incompatible')
    }
}

// An explicit projection still limits which scalar values can be returned.
const scalar = z.union([z.string(), z.boolean(), z.number(), z.null()])
// A projection can hide an outer failure or expose a row's own "status".
// Preserve only the original bounded receipt, never the unprojected output.
const projected = new WeakMap<object, ReturnType<typeof executionReceipt>>()
export function cliReceipt(result: object) {
    return projected.has(result) ? projected.get(result) : executionReceipt(result, 'cli')
}

export function projectOutput(a: Action, output: string, secrets: readonly string[] = []) {
    const fields = a.result.fields
    if (!fields) throw Error('Expected explicit projection')
    const parsed = json(output)
    const value = select(parsed, a.result.path)
    const truncated = !!parsed && typeof parsed === 'object' && 'truncated' in parsed && parsed.truncated === true
    const project = (row: unknown) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Expected record')
        const keys = a.result.auto ? fields.filter(key => Object.hasOwn(row, key)) : fields
        if (!keys.length) throw Error('No supported fields')
        return Object.fromEntries(keys.map(key => [key, scalar.parse(select(row, [key]))]))
    }
    const finish = (row: unknown, truncated: boolean) => {
        const { data, redacted } = protectCliResult(row, secrets)
        const result = { data, truncated, ...(redacted && { redacted: true as const }) }
        projected.set(result, executionReceipt({ data: parsed, truncated }, 'cli'))
        return result
    }
    if (!a.result.many && !(a.result.auto && Array.isArray(value))) return finish(project(value), truncated)
    if (!Array.isArray(value)) throw Error('Expected list')
    const data = []
    let bytes = 0
    for (const row of value) {
        const item = project(row)
        bytes += Buffer.byteLength(JSON.stringify(item)) + 1
        if (bytes > 12000) break
        data.push(item)
    }
    return finish(data, truncated || data.length !== value.length)
}
