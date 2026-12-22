import { CliPluginRoutingSchema, DiscoveryHintsSchema, type CliPluginRouting, type CapabilityHit, type DiscoveryHints } from '@hapi/protocol/schemas'
import type { Action, Manifest } from './adapters'
import type { CapabilityProviderPolicy } from './capabilityIndex'

// Provider metadata. The index consumes these declaratively; it does not know
// any provider IDs or environment semantics.
const production = ['生产', '线上', 'prod', 'production'] as const
const testEnvironment = ['测试', '开发', '非生产', '预发', 'dev', 'test', 'staging', 'qa'] as const
const logs = ['日志', 'log', 'logs', 'trace', 'traceid'] as const
const productionSignals = [...logs, '排障', '故障', '异常排查', '监控', '慢查询', '慢 SQL', '容器重启', '探针', 'ack', 'arms', 'cms',
    'prometheus', 'rds', 'rocketmq', 'es', 'pod', '资源清单', '供应商作业', '任务回包']

const standard: CliPluginRouting = { recommended: true, environment: 'any', keywords: [], replacement: null }
const backend = CliPluginRoutingSchema.parse({ ...standard, recommended: false, environment: 'production', replacement: 'bc-prod-obs' })
const presets = new Map<string, CliPluginRouting>([
    ['bc-prod-obs', CliPluginRoutingSchema.parse({ ...standard, environment: 'production', keywords: productionSignals })],
    ['bc-logs', backend], ['bc-logs-cli', backend], ['bc-logs-search', backend],
    ['logs', { ...standard, environment: 'test' }], ['db', { ...standard, environment: 'test' }]
])

export function defaultRouting(id: string): CliPluginRouting {
    return presets.get(id) ?? standard
}

const policies: Record<string, CapabilityProviderPolicy> = {
    dws: { names: ['钉钉', 'alidocs'], linkHosts: ['alidocs.dingtalk.com'], eligibleAll: [['钉钉', 'dws', 'alidocs']] },
    gh: { names: ['GitHub'] },
    'lark-cli': { names: ['飞书', 'Lark'] },
    'taptap-cli': { names: ['TapTap'] },
    'bc-prod-obs': {
        eligibleAll: [['贝才', 'beicai', 'bc'], production],
        routeAll: [['贝才', 'beicai', 'bc'], production, ['dms', 'sql', '数据库', '生产库', '查表', '表结构']],
        // Log and incident searches share the front door, not the broader DMS vocabulary.
        routeAlternatives: [
            [['sls']],
            [['trace', 'traceid'], ['日志', 'logs', 'log']]
        ],
        routeExclude: testEnvironment
    },
    kubectl: { names: ['Kubernetes', 'K8s'], routeAll: [logs, ['kubectl', 'kubernetes', 'k8s', 'pod', 'pods']] },
    docker: { routeAll: [logs, ['docker']] },
    'logs/sources': { routeAll: [['日志源', 'source'], testEnvironment] },
    'logs/search': { routeAll: [[...logs, 'sls'], testEnvironment] },
    'db/list': {
        routeAll: [testEnvironment, ['测试库', '开发库', '数据库', '非生产库']],
        routeExclude: ['表', '字段', '索引', 'sql', '执行计划', '写入', '删除', '修改', '更新', '数据源']
    }
}

export function providerPolicy(pluginId: string, actionId?: string): CapabilityProviderPolicy | undefined {
    return policies[actionId ? pluginId + '/' + actionId : pluginId]
        ?? policies[pluginId]
}

// Public product documentation only. This data cannot register a program,
// grant an action, provide arguments, or change execution policy.
const descriptions = new Map<string, DiscoveryHints>([
    ['gh', DiscoveryHintsSchema.parse({
        summary: 'GitHub CLI，仓库、PR、Issue、Actions、Release 与工作流。',
        aliases: ['GitHub', 'GitHub Actions', 'GitHub PR', 'GitHub Release', 'GitHub Issue', '工作流运行']
    })],
    ['taptap-cli', DiscoveryHintsSchema.parse({
        summary: 'TapTap 开发者工具，应用、游戏发布、测试、安装包、广告与开发者服务。',
        aliases: ['TapTap', 'TapTap 应用', 'TapTap 广告', 'TapTap 游戏', 'TapTap 上传', 'TapTap 发布']
    })],
    ['aliyun-cli', DiscoveryHintsSchema.parse({
        summary: '阿里云 CLI，云资源、ECS、OSS、DMS、消息队列与云监控。',
        aliases: ['阿里云', 'aliyun', '云资源', 'ECS', 'OSS', 'DMS', '云监控']
    })],
    ['kubectl', DiscoveryHintsSchema.parse({
        summary: 'Kubernetes 集群、命名空间、Pod、Deployment、服务与事件。',
        aliases: ['Kubernetes', 'K8s', 'Pod', '命名空间', '集群上下文', 'Deployment']
    })],
    ['docker', DiscoveryHintsSchema.parse({
        summary: 'Docker 容器、镜像、运行状态、容器日志、构建与 Compose。',
        aliases: ['Docker', 'Docker 容器', '容器日志', 'Docker 镜像', '镜像构建', 'Compose']
    })],
    ['bc-logs', DiscoveryHintsSchema.parse({
        summary: '阿里云 SLS 业务日志检索，支持查询语句、Trace ID、时间范围与排序。可按供应商作业 ID 检索轮询回包。',
        aliases: ['SLS 日志', '业务日志', 'Trace ID', '供应商作业', '轮询日志', '任务回包', '日志查询']
    })],
    ['lark-cli', DiscoveryHintsSchema.parse({
        summary: '飞书 CLI，可查询内置指南、消息、通讯录、云文档、知识库、日程、任务和多维表格。',
        aliases: ['飞书', 'Lark', '飞书指南', '飞书消息', '飞书文档', '飞书待办', '多维表格']
    })],
    ['bc-prod-obs', DiscoveryHintsSchema.parse({
        summary: '生产环境排障，阿里云 SLS 业务日志、Trace ID、服务资源清单、ACK 容器重启与探针、CMS ARMS Prometheus 监控、RDS DAS 慢 SQL、RocketMQ 和 ES 监控。DMS 查可见库表和字段、自定义 SELECT 导出工单、审批执行后取回结果。',
        aliases: ['生产日志', '资源映射', 'inventory', 'logs', '慢查询', 'Pod 重启', 'DMS 工单', 'SQL 结果集导出']
    })]
])

// Never convert the adapters into aliases for a different executable or
// carry their grants across. Keep explicit lookups usable until removal.
export function legacyLogAdapter(id: string) {
    return id === 'bc-logs-cli' || id === 'bc-logs-search'
}

// Product aliases are for ranking. No verbs or executable arguments come from these descriptions.
export function nativeProduct(id: string) {
    return descriptions.has(id)
}

export function profileHints(manifest: Manifest, reviewed?: DiscoveryHints) {
    return reviewed ?? descriptions.get(manifest.pluginId)
}

// Read only the declared, fixed action, never help output or runtime inputs.
// Describing usage does not provide access to the underlying business operation.
export function helpOnly(action: Action) {
    return action.risk === 'read' && !action.inputs.length &&
        (action.argvPrefix.some(s => s === '--help' || s === '-h' || s === 'help') || /用法$/.test(action.title))
}

// Build the hint only from the executable grant, never profile text or aliases.
export function nativeHelp(pluginId: string, action: Action, revision: number) {
    if (action.risk !== 'native' || action.argvPrefix.length) return
    return 'shapi plugin run ' + pluginId + ' ' + action.id + ' --rev ' + revision + ' -- --help'
}

export function cliProfile(manifest: Manifest, reviewed: DiscoveryHints | undefined, actions: Action[] = manifest.actions):
    Extract<CapabilityHit, { kind: 'cli-profile' }> {
    const helpOnlyActions = actions.filter(helpOnly).map(a => a.id)
    return {
        kind: 'cli-profile', pluginId: manifest.pluginId, origin: 'external', executable: false,
        summary: profileHints(manifest, reviewed)?.summary ?? manifest.description ?? manifest.pluginId,
        actions: actions.map(a => a.id), ...(helpOnlyActions.length && { helpOnlyActions })
    }
}
