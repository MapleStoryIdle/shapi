import { isObject } from '@hapi/protocol'
import { decodeJsStringLiteral } from '@hapi/protocol/remoteCommand'
import { shapiMcpTools, type ToolAuditReport } from '@hapi/protocol/schemas'

type Route = ToolAuditReport['rows'][number]['route']
export type Label = { route: Route; name: string }

const external = new Set(['bc-prod-obs', 'bc-logs', 'bc-logs-search', 'bc-logs-cli', 'dbcli', 'devcli',
    'mysql', 'psql', 'taptap-cli', 'lark-cli', 'aliyun', 'kubectl', 'gh', 'query_loki.py'])
const common = new Set(['ssh', 'scp', 'rsync', 'git', 'rg', 'python', 'python3', 'node', 'bun', 'curl', 'docker'])
const viking = new Set(['ov', 'ovcli', 'openviking', 'openviking-cli', 'viking'])
const known = new Set<string>(shapiMcpTools)
const basename = (s: string) => s.slice(s.lastIndexOf('/') + 1)
const help = /^(?:--help|-h|help|--version|version)$/
// Do not display arbitrary arguments, even for badly formed commands.
function actionLabel(name: string, action: string) {
    return /^(?:doctor|logs|plan|inventory|rds|dms|query|search|list|inspect|table|schema|explain)$/.test(action)
        ? name + '.' + action : name
}

// Count one observation per (outer call, route, label). This is not a process
// monitor: never evaluate model code, infer success, or copy argument values.
export function auditLabels(payload: Record<string, unknown>): Label[] {
    const labels = new Map<string, Label>()
    function add(route: Route, name: string) {
        if (labels.size < 32) labels.set(route + ':' + name, { route, name })
    }

    function tool(name: string) {
        const mcp = /^(?:mcp__|mcp\.)([\w-]+?)(?:__|\.)([\w-]+)$/.exec(name)
        if (mcp) {
            const [, server, method] = mcp
            if (server === 'hapi') add('shapi', known.has(method) ? method : 'hapi')
            else if (server === 'cua_repl') add('system', 'computer-use')
            else add('mcp', server.slice(0, 64))
        } else if (name === 'web__run' || name === 'web_search_call') add('system', 'web')
        else if (['view_image', 'apply_patch', 'image_gen__imagegen', 'spawn_agent'].includes(name)) add('system', name)
    }

    function command(args: string[]) {
        let i = 0
        if (args[0] === 'env') {
            i++
            while (args[i] === '-u') i += 2
        }
        while (args[i] && /^(?:env|sudo|time|command|then|do|if|!|\w+=.*)$/.test(args[i])) i++
        if (!args[i]) return
        let program = basename(args[i])
        if (/^python(?:3(?:\.\d+)?)?$/.test(program) && basename(args[i + 1] ?? '') === 'query_loki.py') {
            program = 'query_loki.py'
            i++
        }
        const action = args[i + 1]
        if (program === 'gh' && !/^(?:pr|repo|run|issue|auth|api|release|workflow|--help)$/.test(action)) return
        if (program === 'kubectl' && !/^(?:get|describe|logs|exec|config|rollout|apply|--help)$/.test(action)) return
        if (program === 'shapi' || program === 'hapi') {
            if (action !== 'plugin') return add('shapi', 'shapi')
            const verb = args[i + 2]
            if (!['run', 'help', 'info', 'inspect', 'doctor'].includes(verb)) return add('help', 'plugin')
            const id = args[i + 3] ?? ''
            const plugin = /^[a-z][a-z0-9-]{0,47}$/.test(id) ? 'plugin.' + id : 'plugin'
            add(verb === 'run' && !help.test(id) ? 'shapi' : 'help', actionLabel(plugin, args[i + 4]))
        } else if (external.has(program) || viking.has(program)) {
            add(args.slice(i + 1, i + 4).some(arg => help.test(arg)) ? 'help' : 'direct',
                actionLabel(viking.has(program) ? 'OpenViking' : program, action))
        } else if (common.has(program)) {
            add('system', program)
            if (program === 'curl' && args.some(a => /^https?:\/\/(?:localhost|127\.0\.0\.1):1933\/api\/v1\/search\//.test(a))) {
                add('direct', 'OpenViking')
            }
        }
    }

    function shell(source: string) {
        // Ignore heredoc bodies (patches, docs and fixtures). For Python only
        // recognize literal subprocess argv, not occurrences of CLI names.
        const scripts = new Set<string>()
        let stop = ''
        let python = false
        for (const line of source.split('\n')) {
            if (stop) {
                if (line.trim() === stop) stop = ''
                else if (python) {
                    const call = /(?:subprocess\.(?:run|Popen|check_output|check_call)\(\s*|^\s*(?:cmd|argv|args)\s*=\s*)\[([^\]]{1,2048})\]/.exec(line)
                    if (call && /^\s*['"]/.test(call[1])) command(Array.from(call[1].matchAll(/['"]([^'"]*)['"]/g), m => m[1]))
                }
                continue
            }
            const doc = /<<-?\s*['"]?(\w+)['"]?\s*(?:$|[|>])/.exec(line)
            if (doc) {
                stop = doc[1]
                python = /\bpython3?\b/.test(line)
            }
            const binding = /^\s*(\w+)=['"]?[^;\s]*\/query_loki\.py['"]?\s*(?:;|$)/.exec(line)
            if (binding) scripts.add('$' + binding[1])
            const args: string[] = []
            for (const [token] of line.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|[;&|()]|[^\s;&|()'"]+/g)) {
                if (token.startsWith('#')) break
                if (/^[;&|()]$/.test(token)) {
                    command(args)
                    args.length = 0
                } else {
                    const arg = token.replace(/^['"]|['"]$/g, '')
                    args.push(scripts.has(arg) ? 'query_loki.py' : arg)
                }
            }
            command(args)
        }
    }

    const name = String(payload.name ?? payload.type)
    tool(payload.namespace ? String(payload.namespace) + '.' + name : name)
    if (['exec_command', 'shell', 'shell_command', 'Bash'].includes(name)) {
        let input = payload.arguments ?? payload.input
        if (typeof input === 'string') {
            try { input = JSON.parse(input) } catch { return [] }
        }
        if (isObject(input)) {
            const cmd = input.cmd ?? input.command
            if (typeof cmd === 'string') shell(cmd)
            else if (Array.isArray(cmd) && cmd.every(s => typeof s === 'string')) {
                if (cmd[1] === '-lc' || cmd[1] === '-c') shell(cmd[2] ?? '')
                else command(cmd)
            }
        }
    }
    if (name === 'exec' && typeof payload.input === 'string') {
        // Tokenize literal arguments without searching inside quoted code.
        const js = payload.input
        const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\btools\.(\w+)\s*\(|\bfor\s*\(const (\w+) of \[([\w'", \n]{1,1024})\]\)\s*\{\s*(?:const \w+\s*=\s*)?await tools\[\2\]\(/g
        for (const match of js.matchAll(tokens)) {
            if (match[3]) {
                for (const server of match[3].matchAll(/['"](mcp__\w+)['"]/g)) tool(server[1])
                continue
            }
            if (match[1]) {
                tool(match[1])
                continue
            }
            if (match[0][0] === '/') continue
            const before = js.slice(Math.max(0, match.index! - 100), match.index)
            const literal = decodeJsStringLiteral(match[0]) ?? match[0].slice(1, -1)
            if (/\btools\[\s*$/.test(before)) tool(literal)
            if (/(?:\bcmd|['"]cmd['"])\s*:\s*$/.test(before) || /eval\(load\(['"]\w+['"]\)\)\s*\(\s*$/.test(before)) shell(literal)
        }
    }
    return [...labels.values()]
}
