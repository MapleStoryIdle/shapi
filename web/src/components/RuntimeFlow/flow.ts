import { isObject } from '@hapi/protocol'
import { splitMemoryReference } from '@hapi/protocol/memoryReference'
import { isSubagentToolName } from '@/chat/subagentTool'
import { isTerminalExecutionTool } from '@/chat/terminalTool'
import type { ChatBlock, ChatToolCall, ToolCallBlock, ToolPermission } from '@/chat/types'
import { getTerminalCommand } from '../ToolCard/fileAccess'

type Branch = 'MCP' | 'CLI' | 'API' | 'Skill'
type Operation = 'knowledge' | 'capability' | 'suggest' | 'save' | 'database' | 'internal' | 'external'
    | 'catalog' | 'plugin' | 'request' | 'skillRead' | 'skill' | 'shell' | 'direct' | 'agent' | 'system'
type Origin = { op: Operation; branch?: Branch; target?: string; action?: string; unknownServer?: boolean }
export type FlowEvent = Origin & {
    id: string
    agent: string
    time: number
    duration?: number
    permission?: ToolPermission['status']
    state: ChatToolCall['state'] | 'unknown' | 'denied' | 'canceled'
    hits?: number
    credentialError?: boolean
    learning?: 'pending' | 'saved'
}
const tools = new Map<string, Operation>([
    ['memory_suggest', 'suggest'], ['memory_save', 'save'],
    ['db_query', 'database'], ['db_schema', 'database'], ['db_search', 'database'],
    ['db_list', 'database'], ['db_connect_temp', 'database'], ['db_disconnect', 'database']
])
const known = new Map<string, string>([
    ['gitlab', 'GitLab'], ['github', 'GitHub'], ['yunxiao', 'Yunxiao'], ['cnb', 'CNB'],
    ['bc-prod-obs', 'bc-prod-obs'], ['dbcli', 'dbcli'], ['gh', 'gh'], ['kubectl', 'kubectl'],
    ['openviking', 'OpenViking'], ['viking', 'Viking'], ['cua_repl', 'Computer Use']
])
const child = (name: string) => name === 'CodexAgent' || isSubagentToolName(name)

// Only read public identifier slots, never search text, stdin, paths or arbitrary argv.
function identifier(value: unknown) {
    if (typeof value !== 'string' || !/^[a-zA-Z][\w.-]{0,47}$/.test(value)
        || /(?:secret|token|password|api[-_]?key|^sk-|^gh[pousr]_|[a-f0-9]{20}|[a-z0-9]{32})/i.test(value)) return
    return value
}

function target(id: string) {
    return known.get(id) ?? identifier(id)
}

function skillName(path: string) {
    return identifier(/(?:^|\/)skills\/(?:\.system\/)?([^/]+)\/SKILL\.md$/.exec(path)?.[1])
}

// Native subcommands are positional arguments, not trusted metadata. Allow
// named operations only, and stop before any user-supplied resource or flag.
const nativeActions = new Map<string, readonly string[]>([
    ['gh', ['pr list', 'pr view', 'pr checks', 'pr diff', 'pr create', 'pr merge', 'issue list', 'issue view',
        'run list', 'run view', 'repo view', 'workflow list', 'api']],
    ['kubectl', ['get pods', 'get services', 'get deployments', 'logs', 'describe']],
    ['bc-prod-obs', ['logs', 'inventory', 'dms guide', 'dms']]
])
function nativeAction(id: string, args: string[], start: number) {
    const actions = nativeActions.get(id)
    const first = args[start]
    if (first === '--help' || first === '--version') return first
    if (!actions || !first) return
    const pair = first + ' ' + args[start + 1]
    return actions.find(action => action === pair || action === first)
}

const catalogActions = new Set(['list', 'search', 'info', 'help', 'inspect', 'doctor', 'discover', 'refresh', 'import'])

function classify(tool: ChatToolCall): Origin {
    const name = tool.name
    const input = isObject(tool.input) ? tool.input : {}
    if (child(name) || name === 'spawn_agent') return { op: 'agent' }
    const local = /^(?:(?:mcp__)?(?:hapi|shapi|shapi_project|happy)__)([\w-]+)$/.exec(name)
    const method = local?.[1] ?? name
    if (method === 'memory_search' || tools.has(method) || local) {
        const op = method === 'memory_search' ? (input.kind === 'capability' ? 'capability' : 'knowledge')
            : tools.get(method) ?? 'internal'
        return { op, branch: 'MCP', target: local ? 'SHAPI' : undefined, action: identifier(method), unknownServer: !local }
    }
    const mcp = /^mcp__([\w.-]+?)__(.+)$/.exec(name)
    if (mcp) return { op: 'external', branch: 'MCP', target: target(mcp[1]), action: identifier(mcp[2]) }
    if (name === 'Skill') return { op: 'skill', branch: 'Skill', target: identifier(input.skill) }
    if (name === 'Read' && typeof input.file_path === 'string' && /(?:^|\/)SKILL\.md$/.test(input.file_path)) {
        return { op: 'skillRead', branch: 'Skill', target: skillName(input.file_path) }
    }
    if (!isTerminalExecutionTool(name)) return { op: 'system' }
    // A command line is evidence of an invocation attempt, not of authorization
    // or an upstream request. Never evaluate shell text or surface raw argv.
    const raw = input.command ?? input.cmd
    if (Array.isArray(raw) && raw.length > 64 || typeof raw === 'string' && raw.length > 4096) return { op: 'shell' }
    const command = getTerminalCommand(input)
    if (!command || command.length > 4096) return { op: 'shell' }
    // Recognize a single stdin heredoc header only, never scan its body.
    const line = command.match(/^(shapi (?:api request|plugin run) [\w.-]+[\w .-]* --input-stdin)\s*<<\s*'?[a-zA-Z_]\w*'?\r?\n/)?.[1] ?? command
    if (/[\n\r;&|$<>\x60]/.test(line)) return { op: 'shell' }
    const args = line.split(/\s+/, 20).map(arg => arg.replace(/^(['"])([\w.-]+)\1$/, '$2'))
    const [cmd, product, verb, id, actionId] = args
    if (cmd === 'shapi' || cmd === 'hapi') {
        if (product === 'api') {
            if (verb === 'request') return { op: 'request', branch: 'API', target: target(id) }
            if (verb === 'list' || verb === 'info') return { op: 'catalog', branch: 'API', action: verb,
                target: verb === 'info' ? target(id) : undefined }
        }
        if (product === 'plugin' && verb === 'run') {
            const split = args.indexOf('--', 5)
            const action = split >= 0 ? nativeAction(id, args, split + 1) : undefined
            const named = id && /^[a-z][a-z0-9-]{0,47}$/.test(id) && actionId !== 'native' && actionId !== 'run'
                ? identifier(actionId) : undefined
            return { op: 'plugin', branch: 'CLI', target: target(id), action: action ?? named }
        }
        if (product === 'plugin' && catalogActions.has(verb)) {
            const single = !['search', 'list', 'discover'].includes(verb)
            return { op: 'catalog', branch: 'CLI', action: verb, target: single ? target(id) : undefined }
        }
    }
    if (cmd === 'cat' && /^(?:[^ ]*\/)?SKILL\.md$/.test(product)) {
        return { op: 'skillRead', branch: 'Skill', target: skillName(product) }
    }
    const executable = cmd.split('/').pop()!
    if (['bc-prod-obs', 'dbcli', 'gh', 'kubectl', 'openviking', 'viking'].includes(executable)) {
        return { op: 'direct', target: known.get(executable), branch: 'CLI', action: nativeAction(executable, args, 1) }
    }
    return { op: 'shell' }
}

// Some clients return parsed MCP results, others a single JSON text part.
// Only extract bounded aggregate data, never copy result text into the view.
function summary(raw: unknown) {
    let value = raw
    for (let level = 0; level < 4; level++) {
        if (typeof value === 'string') {
            if (value.length > 16384 || !/^\s*[\[{]/.test(value)) return
            try { value = JSON.parse(value) as unknown } catch { return }
        } else if (Array.isArray(value)) {
            if (value.length !== 1 || !isObject(value[0]) || value[0].type !== 'text') return
            value = value[0].text
        } else if (isObject(value)) {
            if (value.isError || value.is_error || value.ok !== undefined || Array.isArray(value.items) || value.saved === true || value.pending === true) return value
            value = value.content ?? value.output ?? value.stdout
        } else return
    }
    return isObject(value) ? value : undefined
}

function observe(block: ToolCallBlock, agent: string, live: boolean): FlowEvent {
    const t = block.tool
    const origin = classify(t)
    const result = isObject(t.result) ? t.result : {}
    const body = ['capability', 'knowledge', 'suggest', 'save', 'request', 'plugin', 'database'].includes(origin.op) ? summary(t.result) : undefined
    const permission = t.permission?.status
    const exit = result.exit_code ?? result.exitCode
    const failed = t.state === 'error' || result.isError === true || result.is_error === true || body?.ok === false
        || typeof exit === 'number' && exit !== 0
    const state = permission === 'denied' || permission === 'canceled' ? permission
        : failed ? 'error' : t.resultUnavailableAt != null ? 'unknown'
        : t.state === 'completed' ? 'completed' : !live ? 'unknown' : permission === 'pending' ? 'pending' : t.state
    const duration = t.durationMs ?? (t.startedAt != null && t.completedAt != null ? t.completedAt - t.startedAt : undefined)
    const hits = state === 'completed' && Array.isArray(body?.items)
        ? origin.op === 'capability' && body.ok === true
            ? body.items.length + (Array.isArray(body.services) ? body.services.length : 0)
            : origin.op === 'knowledge' ? body.items.length : undefined
        : undefined
    const learning = (origin.op === 'suggest' || origin.op === 'save') && state === 'completed'
        ? body?.pending === true ? 'pending' : body?.saved === true ? 'saved' : undefined
        : undefined
    return {
        ...origin, id: block.id, agent, time: t.startedAt ?? block.createdAt, state, permission, hits, learning,
        duration: duration != null && duration >= 0 && Number.isFinite(duration) ? duration : undefined,
        credentialError: origin.op === 'request' && body?.ok === false && body.error === 'api_credential_unavailable'
    }
}

export type FlowSource = {
    blocks: readonly ChatBlock[]
    running: boolean
    waiting: boolean
    incomplete?: boolean
    machineId?: string
    flavor?: string | null
    native?: boolean
}

const blockLimit = 500

// Reconciled tool/user blocks retain identity when only assistant text streams.
// Do not re-parse the whole turn for each token. Stop at the same turn/window
// boundary as the projection, including queued messages and child snapshots.
export function sameFlow(a: FlowSource, b: FlowSource) {
    if (a.running !== b.running || a.waiting !== b.waiting || a.incomplete !== b.incomplete
        || a.machineId !== b.machineId || a.native !== b.native || a.flavor !== b.flavor) return false
    if (a.blocks === b.blocks) return true
    if (a.blocks.length !== b.blocks.length) return false
    for (let i = a.blocks.length - 1; i >= Math.max(0, a.blocks.length - blockLimit); i--) {
        const left = a.blocks[i]
        const right = b.blocks[i]
        if (left.kind !== right.kind) return false
        if (left.kind === 'tool-call' && left !== right) return false
        if (left.kind === 'user-text') {
            if (left !== right) return false
            if (left.status !== 'queued' && left.status !== 'failed') break
        }
    }
    return true
}

export function runtimeFlow(source: FlowSource) {
    const { blocks, running, waiting } = source
    const events: FlowEvent[] = []
    const agents: string[] = []
    const seen = new Set<string>()
    const limit = 200
    let remaining = blockLimit
    let truncated = false
    let turn: string | undefined
    let references: number | undefined
    // Resolve the boundary before reading tool payloads, even if the event
    // budget later truncates this turn. Never backfill from a partial page.
    let start = blocks.length - 1
    if (!source.incomplete) {
        for (; start >= Math.max(0, blocks.length - blockLimit); start--) {
            const b = blocks[start]
            if (b.kind !== 'user-text' || b.status === 'queued' || b.status === 'failed') continue
            turn = b.id
            const ref = splitMemoryReference(b.text)
            if (ref?.automatic) references = ref.count
            break
        }
    }
    function collect(rows: readonly ChatBlock[], agent: string, depth: number) {
        for (let i = rows.length - 1; i >= (depth ? 0 : start + 1); i--) {
            const b = rows[i]
            if (remaining-- <= 0 || events.length >= limit) { truncated = true; return }
            if (b.kind !== 'tool-call') continue
            const key = JSON.stringify([agent, b.tool.id || b.id])
            if (seen.has(key)) continue
            seen.add(key)
            const sub = child(b.tool.name)
            if (sub) agents.push(b.id)
            events.push(observe(b, sub ? b.id : agent, running || waiting))
            if (b.children.length) {
                if (depth < 6) collect(b.children, sub ? b.id : agent, depth + 1)
                else truncated = true
            }
        }
    }
    if (turn) collect(blocks, '', 0)
    else truncated = !source.incomplete && blocks.length > blockLimit
    events.sort((a, b) => b.time - a.time)
    return { turn, references, events, agents: agents.reverse(), truncated }
}
