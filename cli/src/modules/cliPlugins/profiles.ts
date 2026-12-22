import { CliPluginRoutingSchema, DiscoveryHintsSchema, type CliPluginRouting, type CapabilityHit, type DiscoveryHints } from '@hapi/protocol/schemas'
import type { Action, Manifest } from './adapters'
import type { CapabilityProviderPolicy } from './capabilityIndex'

// Provider metadata. The index consumes these declaratively; it does not know
// any provider IDs or environment semantics.
const production = ['生产', '线上', 'prod', 'production'] as const
const testEnvironment = ['测试', '开发', '非生产', '预发', 'dev', 'test', 'staging', 'qa'] as const
const logs = ['日志', 'log', 'logs', 'trace', 'traceid'] as const
const productionSignals = [...logs, '排障', '故障', '监控', '慢查询', '慢 SQL', 'pod']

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
        // Positive shortcuts only. Ordinary profile and alias matches do not
        // require an organization name or an explicit environment.
        routeAll: [['bc'], production, ['dms', 'sql', '数据库', '生产库', '查表', '表结构']],
        // Log and incident searches share the front door, not the broader DMS vocabulary.
        routeAlternatives: [
            [['sls']],
            [['trace', 'traceid'], ['日志', 'logs', 'log']]
        ]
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

// Stable product domains only. Commands and their purposes come from the
// installed executable, never from this table or a version-specific template.
const descriptions = new Map<string, DiscoveryHints>([
    ['gh', DiscoveryHintsSchema.parse({
        summary: 'GitHub 仓库协作、PR、Issue、Actions 与发布。', aliases: ['GitHub']
    })],
    ['taptap-cli', DiscoveryHintsSchema.parse({
        summary: 'TapTap 开发者服务、应用和游戏发布。', aliases: ['TapTap']
    })],
    ['aliyun-cli', DiscoveryHintsSchema.parse({
        summary: '阿里云资源和云服务管理。', aliases: ['阿里云', 'aliyun', '云资源']
    })],
    ['kubectl', DiscoveryHintsSchema.parse({
        summary: 'Kubernetes 集群和工作负载管理。', aliases: ['Kubernetes', 'K8s']
    })],
    ['docker', DiscoveryHintsSchema.parse({
        summary: 'Docker 容器、镜像和构建。', aliases: ['Docker']
    })],
    ['bc-logs', DiscoveryHintsSchema.parse({
        summary: '阿里云 SLS 业务日志检索。', aliases: ['SLS 日志', '业务日志']
    })],
    ['lark-cli', DiscoveryHintsSchema.parse({
        summary: '飞书消息、文档和办公协作。', aliases: ['飞书', 'Lark']
    })],
    ['bc-prod-obs', DiscoveryHintsSchema.parse({
        summary: '生产环境运维与排障，日志、监控、数据库和云资源查询。', aliases: ['生产日志', 'DMS', 'SLS']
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
