import { isObject } from '@hapi/protocol'
import type { ShapiMcpTool } from '@hapi/protocol/schemas'
import type { executionEn } from '@/lib/locales/execution'

export type ShapiAction = Extract<keyof typeof executionEn, `execution.shapi.${string}`>

const toolActions: Record<ShapiMcpTool, ShapiAction> = {
    change_title: 'execution.shapi.rename',
    display_image: 'execution.shapi.image',
    display_data: 'execution.shapi.data',
    list_peers: 'execution.shapi.peers',
    inspect_peer: 'execution.shapi.peer',
    plugin_read: 'execution.shapi.pluginRead',
    logs_configure: 'execution.shapi.pluginRead',
    memory_search: 'execution.shapi.memory',
    memory_suggest: 'execution.shapi.suggest',
    memory_save: 'execution.shapi.save',
    db_list: 'execution.shapi.connections',
    db_tables: 'execution.shapi.tables',
    db_search: 'execution.shapi.fields',
    db_schema: 'execution.shapi.schema',
    db_query: 'execution.shapi.query',
    db_explain: 'execution.shapi.explain',
    db_add_connection: 'execution.shapi.addConnection',
    db_connect_temp: 'execution.shapi.connect',
    db_disconnect: 'execution.shapi.disconnect'
}

// Native transcripts can omit the namespace. Never match a similarly named
// tool from a different server, or use a payload's text/title as the action.
export function shapiToolAction(name: string, input: unknown): ShapiAction | undefined {
    const method = name.replace(/^(?:mcp__)?(?:shapi_project|shapi|hapi|happy)(?:__|\.|_)/, '')
    if (!Object.hasOwn(toolActions, method)) return
    if (isObject(input)) {
        if (method === 'plugin_read') {
            if (input.pluginId === 'automation' && input.actionId === 'plan') return 'execution.shapi.automationPlan'
            if (input.pluginId === 'automation' && input.actionId === 'list') return 'execution.shapi.automationList'
            if (input.pluginId === 'pipeline' && input.actionId === 'list') return 'execution.shapi.pipelineList'
        }
        if (method === 'memory_search') {
            if (input.kind === 'capability') return 'execution.shapi.capabilities'
            if (input.kind === 'feedback') return 'execution.shapi.feedback'
            if (input.kind === 'inventory') return 'execution.shapi.inventory'
        }
        if (method === 'db_schema' && input.detail === 'indexes') return 'execution.shapi.indexes'
        if (method === 'db_schema' && input.detail === 'ddl') return 'execution.shapi.ddl'
    }
    return toolActions[method as ShapiMcpTool]
}

// Only accept literal, bounded stdin bound to this invocation. Never evaluate
// shell expressions, read a redirected file or return any part of the payload.
function requestMetadata(command: string) {
    if (command.length > 16384) return
    const calls = /(?:^|[\s/|;])(?:shapi|hapi)\s+api\s+request\s+['"]?yunxiao['"]?\s+(?:--json\s+)?--input-stdin\b(?:\s+--json\b)?/gi
    const call = calls.exec(command)
    if (!call || calls.test(command)) return
    const after = command.slice(call.index + call[0].length).trimStart()
    const doc = /^<<-?\s*['"]?(\w+)['"]?[^\n]*\n/.exec(after)
    let literal: string | undefined
    if (doc) {
        const lines = after.slice(doc[0].length).split(/\r?\n/)
        const end = lines.findIndex(line => line.trim() === doc[1])
        if (end >= 0) literal = lines.slice(0, end).join('\n')
    } else {
        literal = /^<<<\s*'([^']+)'/.exec(after)?.[1]
            ?? /(?:^|[;\n])\s*(?:echo|printf(?:\s+['"]?%s(?:\\n)?['"]?)?)\s+'([^']+)'\s*\|\s*$/.exec(command.slice(0, call.index))?.[1]
    }
    if (!literal) return
    try {
        const data: unknown = JSON.parse(literal)
        if (isObject(data) && typeof data.path === 'string') return { path: data.path, method: data.method ?? 'GET' }
    } catch { /* Dynamic or malformed input: show just the API name. */ }
    return undefined
}

function yunxiaoAction(command: string): ShapiAction {
    const request = requestMetadata(command)
    if (request) {
        if (/^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/resourceMembers\/resourceTypes\/pipeline\/resourceIds\/\d+$/.test(request.path)) {
            if (request.method === 'GET') return 'execution.shapi.flowMembers'
            if (request.method === 'POST') return 'execution.shapi.flowAddMember'
        }
        if (request.method === 'POST' && /^\/oapi\/v1\/platform(?:\/organizations\/[\w-]+)?\/members:search$/.test(request.path)) {
            return 'execution.shapi.findMembers'
        }
        const match = /^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/pipelines(?:\/(\d+)(\/runs(?:\/\d+)?)?)?$/.exec(request.path)
        if (match && request.method === 'GET') {
            if (match[2]) return 'execution.shapi.flowRuns'
            return match[1] ? 'execution.shapi.flowConfig' : 'execution.shapi.flowList'
        }
        if (match && !match[1] && request.method === 'POST') return 'execution.shapi.flowCreate'
        if (match?.[1] && !match[2] && request.method === 'PUT') return 'execution.shapi.flowUpdate'
        if (request.method === 'GET' && /^\/oapi\/v1\/codeup(?:\/organizations\/[\w-]+)?\/changeRequests$/.test(request.path)) {
            return 'execution.shapi.codeup'
        }
    }
    return 'execution.shapi.yunxiao'
}

// Fixed labels only: no repository, token, branch, file name or raw arguments.
const operations = new Map<string, ShapiAction>([
    ['api list', 'execution.shapi.apiList'],
    ['api info', 'execution.shapi.apiInfo'],
    ['api register', 'execution.shapi.apiRegister'],
    ['plugin list', 'execution.shapi.pluginList'],
    ['plugin search', 'execution.shapi.pluginSearch'],
    ['plugin discover', 'execution.shapi.pluginDiscover'],
    ['plugin help', 'execution.shapi.pluginHelp'],
    ['plugin info', 'execution.shapi.pluginHelp'],
    ['plugin inspect', 'execution.shapi.pluginHelp'],
    ['plugin import', 'execution.shapi.pluginImport'],
    ['plugin refresh', 'execution.shapi.pluginRefresh'],
    ['runner status', 'execution.shapi.runnerStatus'],
    ['runner start', 'execution.shapi.runnerStart'],
    ['runner stop', 'execution.shapi.runnerStop'],
    ['runner restart', 'execution.shapi.runnerRestart']
])

const nativeActions = new Map<string, ShapiAction>([
    ['gh pr list', 'execution.shapi.prList'],
    ['gh pr view', 'execution.shapi.prView'],
    ['gh pr checks', 'execution.shapi.prChecks'],
    ['gh pr diff', 'execution.shapi.prDiff'],
    ['gh run list', 'execution.shapi.runList'],
    ['gh run view', 'execution.shapi.runView'],
    ['gh workflow run', 'execution.shapi.workflowRun'],
    ['kubectl get pods', 'execution.shapi.pods'],
    ['kubectl logs', 'execution.shapi.containerLogs'],
    ['bc-prod-obs inventory', 'execution.shapi.resources'],
    ['bc-prod-obs logs', 'execution.shapi.logs'],
    ['bc-prod-obs dms guide', 'execution.shapi.dmsGuide'],
    ['bc-prod-obs dms', 'execution.shapi.dms']
])

export function shapiAction(args: string[], command: string): ShapiAction | undefined {
    const [group, verb, id, action] = args
    if (group === '--version') return 'execution.shapi.version'
    if (group === 'inspect-peer') return 'execution.shapi.peer'
    if (group === 'ping-peer' && verb === '--list') return 'execution.shapi.peers'
    if (group === 'api' && verb === 'info' && id === 'yunxiao') return 'execution.shapi.yunxiaoInfo'
    if (group === 'plugin' && verb === 'help' && id === 'pipeline') return 'execution.shapi.pipelineHelp'
    if (group === 'api' && verb === 'request') {
        if (id === 'yunxiao') return yunxiaoAction(command)
        if (id === 'gitlab') return 'execution.shapi.gitlab'
        if (id === 'cnb') return 'execution.shapi.cnb'
        return 'execution.shapi.apiRequest'
    }
    if (group === 'plugin' && verb === 'run') {
        const split = action === 'native' ? args.indexOf('--', 4) : -1
        if (split >= 0) {
            if (args.includes('--help', split + 1)) return 'execution.shapi.pluginHelp'
            const first = id + ' ' + args[split + 1]
            const label = nativeActions.get(first + ' ' + args[split + 2]) ?? nativeActions.get(first)
            if (label) return label
        }
        if (id === 'pipeline' && action === 'list') return 'execution.shapi.pipelineList'
        if (id === 'pipeline' && action === 'trigger') return 'execution.shapi.pipelineTrigger'
        if (id === 'logs' && action === 'search') return 'execution.shapi.logs'
        if (id === 'gh') return 'execution.shapi.github'
        return 'execution.shapi.pluginRun'
    }
    return operations.get(group + ' ' + verb)
}
