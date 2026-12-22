import { isObject } from '@hapi/protocol'
import { decodeJsStringLiteral, isCodexOrchestration } from '@hapi/protocol/remoteCommand'
import { executionEn } from '@/lib/locales/execution'
import { getTerminalCommand } from './fileAccess'
import type { TerminalCommandIntent } from './terminalCommandIntent'

type HintSuffix<K> = K extends `execution.hint.${infer Name}` ? Name : never
type Hint = HintSuffix<keyof typeof executionEn>
type Translate = (key: string, params?: Record<string, string | number>) => string

export function hintText(hint: Hint, t?: Translate): string {
    const key = `execution.hint.${hint}` as const
    return t ? t(key) : executionEn[key]
}

const native = new Map<string, Hint>([
    ['send_message', 'message'], ['send_input', 'message'], ['send_message_to_user_async', 'notify'],
    ['request_user_input_async', 'ask'], ['request_user_input', 'ask'], ['wait', 'wait'],
    ['wait_agent', 'agentWait'], ['list_agents', 'agents'], ['followup_task', 'assign'],
    ['list_mcp_resources', 'tools'], ['list_mcp_resource_templates', 'tools'],
    ['apply_patch', 'edit']
])
const webActions = new Map<string, Hint>([
    ['open', 'webOpen'], ['click', 'webOpen'], ['find', 'webFind'], ['search_query', 'webSearch'],
    ['image_query', 'webImage'], ['literature_search_query', 'papers'], ['screenshot', 'capture']
])

function webHint(keys: string[]) {
    const actions = new Set(keys.map(key => webActions.get(key)).filter(Boolean))
    return actions.size > 1 ? 'webResearch' : actions.values().next().value
}

export function nativeActivity(name: string, input: unknown): Hint | undefined {
    const method = name.replace(/^(?:collaboration|functions|message_user)(?:__|\.)/, '')
    if ((method === 'web__run' || method === 'web.run') && isObject(input)) {
        return webHint([...webActions.keys()].filter(key => Array.isArray(input[key]) && input[key].length))
    }
    return native.get(method)
}

// Presentation only. Never resolve helper definitions, evaluate expressions,
// or use inferred commands as evidence of a successful check or a file change.
const MAX_SOURCE = 16_384
const MAX_ACTIONS = 24
const readers = new Set<Hint>(['read', 'section', 'head', 'tail', 'info'])
const inspectors = new Set<Hint>(['search', 'directory', 'diff', 'status', 'log', 'compare'])
const diagnostics = new Set<Hint>(['load', 'disk', 'cpu', 'process', 'memory', 'network'])
const commands = new Map<string, Hint>([
    ['cat', 'read'], ['less', 'read'], ['head', 'head'], ['tail', 'tail'], ['wc', 'info'],
    ['stat', 'info'], ['file', 'info'], ['diff', 'compare'], ['cmp', 'compare'],
    ['ls', 'directory'], ['pwd', 'directory'], ['tree', 'directory'], ['which', 'toolPath'],
    ['rg', 'search'], ['grep', 'search'], ['ag', 'search'], ['fd', 'search'],
    ['uptime', 'load'], ['vm_stat', 'memory'], ['free', 'memory'], ['vmstat', 'memory'],
    ['df', 'disk'], ['du', 'disk'], ['iostat', 'disk'], ['lscpu', 'cpu'], ['mpstat', 'cpu'],
    ['ps', 'process'], ['pgrep', 'process'], ['top', 'process'], ['htop', 'process'],
    ['ping', 'network'], ['traceroute', 'network'], ['nslookup', 'network'], ['dig', 'network'],
    ['netstat', 'network'], ['ifconfig', 'network'], ['ss', 'network'],
    ['vitest', 'test'], ['jest', 'test'], ['apply_patch', 'edit']
])

function combine(hints: Hint[]): Hint | undefined {
    if (hints.length <= 1) return hints[0]
    const actions = new Set(hints)
    if (actions.size === 1) return hints[0]
    if (actions.has('edit')) return 'edit'
    if (actions.has('write')) return 'write'
    if (actions.has('test') && actions.has('type')) return 'checks'
    for (const key of ['capture', 'page', 'test', 'type', 'build', 'report', 'data'] as const) {
        if (actions.has(key)) return key
    }
    const system = [...actions].filter(item => diagnostics.has(item))
    // A quick uptime preflight shouldn't obscure the main read/search.
    if (system.length === 1 && system[0] === 'load' && actions.size > 1) actions.delete('load')
    else if (system.length) return system.length > 1 ? 'system' : system[0]
    const read = [...actions].filter(item => readers.has(item))
    const inspect = [...actions].filter(item => inspectors.has(item))
    if (read.length && inspect.some(item => item !== 'directory')) return 'analyze'
    if (inspect.length === 1 && inspect[0] === 'directory' && read.length) return read.length === 1 ? read[0] : 'read'
    if (inspect.length > 1 && actions.has('search')) return 'analyze'
    if (inspect.length) return inspect[0]
    if (read.length) return read.length > 1 ? 'read' : read[0]
    return actions.values().next().value
}

// Inspect API calls, not comments, quoted descriptions or arbitrary names.
function scriptHint(source: string): Hint | undefined {
    const body = source.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|(?:#|\/\/)[^\n]*/g, ' ')
    if (/\b(?:page|locator|element|browser|driver)\.(?:screenshot|save_screenshot|get_screenshot_as_file)\s*\(/.test(body)) return 'capture'
    if (/\bpage\.(?:goto|locator|getByRole|evaluate|setViewportSize)\s*\(/.test(body) && /\b(?:assert|expect)\b/.test(body)) return 'page'
    if (/\b(?:writeFileSync|writeFile|write_text|write_bytes)\s*\(/.test(body)) return 'write'
    if (/\b(?:json\.loads?|JSON\.parse|pd\.read_\w+|csv\.(?:DictReader|reader))\s*\(/.test(body)) {
        if (/\b(?:numFailedTests|testResults|numPassedTests|testSuites)\b/.test(body)) return 'report'
        if (/\b(?:Counter|sum|mean|groupby|reduce|filter|aggregate|pivot_table)\s*\(/.test(body)) return 'data'
        if (/\b(?:json\.loads?|JSON\.parse)\s*\(/.test(body)) return 'json'
    }
    if (/\b(?:readFileSync|readFile|read_text|read_bytes)\s*\(/.test(body)) return 'read'
    return undefined
}

function segmentHint(line: string): Hint | undefined {
    const match = /^(?:[\w./-]+\/)?([\w.-]+)(?:\s+([\s\S]*))?$/.exec(line)
    if (!match) return
    const command = match[1]!
    const args = match[2] ?? ''
    if (command === 'cat' && /(?:^|[^0-9])>>?\s*[^&\s]/.test(args)) {
        return /\/dev\/null/.test(args) ? undefined : 'write'
    }
    if (command === 'sed') {
        if (/^-i/.test(args)) return 'write'
        if (/^-n\b/.test(args)) return 'section'
    }
    if (command === 'find' && !/-(?:exec|delete|ok)\b/.test(args)) return 'directory'
    if (command === 'git') {
        const verb = args.replace(/^-C\s+\S+\s+/, '').split(/\s/, 1)[0]
        if (verb === 'status') return 'status'
        if (verb === 'diff') return 'diff'
        if (verb === 'log' || verb === 'show') return 'log'
        if (verb === 'grep') return 'search'
    }
    if (/^(?:bunx?|npm|pnpm|yarn|npx)$/.test(command)) {
        const task = args.replace(/^(?:run|exec|x)\s+/, '').replace(/^--cwd\s+\S+\s+/, '')
        if (/^(?:test|vitest|jest|playwright\s+test)\b/.test(task)) return 'test'
        if (/^typecheck\b/.test(task)) return 'type'
        if (/^build\b/.test(task)) return 'build'
    }
    if (command === 'tsc' && /--noEmit\b/.test(args)) return 'type'
    if (/^ps\b/.test(command) && /(?:%mem|rss|pmem)\b/i.test(args)) return 'memory'
    if (/^(?:ps|top)$/.test(command) && /(?:%cpu|pcpu|cpu)\b/i.test(args)) return 'cpu'
    return commands.get(command)
}

function shellHints(source: string): Hint[] {
    const hints: Hint[] = []
    // Script bodies and quoted search expressions are data, not shell commands.
    if (/^umask(?:\s+-(?:S|p))?\s*;?$/.test(source.trim())) return ['viewMask']
    if (/^umask\s+(?:[0-7]{1,4}|[ugoa]+[=+-][rwx,]+)\s*;?$/.test(source.trim())) return ['setMask']
    let command = source
    if (source.includes('<<')) {
        const lines = source.split('\n')
        const shell: string[] = []
        for (let i = 0; i < lines.length && shell.length < MAX_ACTIONS; i++) {
            const line = lines[i]!
            const marker = /<<-?[ \t]*['"]?(\w{1,64})['"]?\s*$/.exec(line)
            if (!marker) {
                shell.push(line)
                continue
            }
            const prefix = line.slice(0, marker.index)
            const start = ++i
            while (i < lines.length && lines[i]!.trim() !== marker[1]) i++
            if (i < lines.length && /(?:^|[;\n&|])\s*(?:python(?:3(?:\.\d+)?)?|node|bun)\s+(?:-\s*)?$/.test(prefix)) {
                const action = scriptHint(lines.slice(start, i).join('\n'))
                if (action) hints.push(action)
            }
            if (!/^\s*cat\s*$/.test(prefix)) shell.push(prefix)
        }
        command = shell.join('\n')
    }
    const inline = /^(?:python(?:3(?:\.\d+)?)?\s+-c|(?:bun|node)\s+-e)\s+(['"])([\s\S]*)\1$/.exec(command.trim())
    if (inline) {
        const action = scriptHint(inline[2]!)
        if (action) hints.push(action)
    }
    const masked = command.replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'|`[^`]*`|#[^\n]*/g, '?')
    // Filters after a pipe format output; they aren't separate file reads.
    for (const part of masked.split(/&&|\|\||[;\n]/, MAX_ACTIONS)) {
        const line = part.split('|', 1)[0]!.trim().replace(/^(?:\w+=\S+\s+)+/, '')
        if (!line || /^(?:cd|export|set|echo|printf|true|:)\b/.test(line)) continue
        const hint = segmentHint(line)
        if (hint) hints.push(hint)
    }
    return hints
}

const jsString = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/y

function literalAt(source: string, start: number) {
    jsString.lastIndex = start
    const token = jsString.exec(source)?.[0]
    if (!token || !/^\s*[,})]/.test(source.slice(start + token.length))) return
    // Dynamic arguments are opaque. Keep only the surrounding fixed syntax.
    const literal = token.startsWith('`') ? token.replace(/\$\{[^{}]*\}/g, '?') : token
    return decodeJsStringLiteral(literal)
}

function webCall(source: string) {
    if (!source.startsWith('{')) return
    const keys: string[] = []
    let depth = 0
    for (const token of source.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[{}[\]]|\w+/g)) {
        const value = token[0]
        if (value === '{' || value === '[') depth++
        else if (value === '}' || value === ']') {
            if (--depth === 0) break
        } else if (depth === 1 && value.length < 32 && /^\s*:\s*\[\s*[^\s\]]/.test(source.slice(token.index + value.length))) {
            keys.push(value.replace(/^['"]|['"]$/g, ''))
        }
    }
    return webHint(keys)
}

// Shared by the existing orchestration title fallback so strings and comments
// cannot turn into tool calls after the more specific classifier declines.
export function* wrapperCalls(source: string) {
    const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\bstore\s*\(|\btools\s*\.\s*([\w$]+)\s*\(\s*|\beval\(\s*load\(\s*['"]([\w.-]{0,64})['"]\s*\)\s*\)\s*\(\s*(?:String\.raw)?/g
    for (const match of source.matchAll(tokens)) {
        if (match[1] || match[2] !== undefined || match[0].startsWith('store')) yield match
    }
}

function wrapperHint(source: string): Hint | undefined {
    const hints: Hint[] = []
    let stored = false
    let scripted = false
    // Skip strings and comments first. Only literal call sites can contribute
    // an action; never look through the body of a stored helper definition.
    for (const match of wrapperCalls(source)) {
        if (hints.length >= MAX_ACTIONS) break
        const method = match[1]
        const helper = match[2]
        const offset = match.index + match[0].length
        if (match[0].startsWith('store')) {
            stored = true
            scripted ||= /^\s*['"][\w.-]*['"]\s*,\s*['"`](?:async\s*)?(?:function\b|\([^)]{0,80}\)\s*=>)/.test(source.slice(offset, offset + 180))
            continue
        }
        if (method === 'web__run') return webCall(source.slice(offset))
        if (method === 'apply_patch') return 'edit'
        if (method === 'exec_command') {
            const args = /^\{\s*["']?cmd["']?\s*:\s*(?:String\.raw)?/.exec(source.slice(offset))
            if (!args) continue
            const command = literalAt(source, offset + args[0].length)
            if (command) hints.push(...shellHints(command))
        }
        if (helper === undefined) continue
        const command = literalAt(source, offset)
        if (command?.trimStart().startsWith('*** Begin Patch')) return 'edit'
        if (command) hints.push(...shellHints(command))
        if (/^(?:poll|wait|readOutput)$/i.test(helper) && /^(?:\d+|["']\d+["'])\s*[,)]/.test(source.slice(offset))) {
            hints.push('wait')
        }
    }
    if (hints.length) return combine(hints)
    if (stored && !/\bawait\b/.test(source.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, ''))) {
        return scripted ? 'prepare' : 'cache'
    }
    return undefined
}

export function terminalActivity(input: unknown, intent: TerminalCommandIntent | null): Hint | undefined {
    // Keep existing concrete targets, SHAPI operations, remote and verification semantics.
    if (intent && !['orchestration', 'run-program', 'browse-files', 'inspect-processes',
        'inspect-output', 'read-request', 'search-files'].includes(intent.kind)) return
    const source = getTerminalCommand(input)
    if (!source || source.length > MAX_SOURCE) return
    const wrapper = intent?.kind === 'orchestration' || isCodexOrchestration(source) || /^eval\(\s*load\(/.test(source)
    const combined = wrapper ? wrapperHint(source) : combine(shellHints(source))
    if (intent?.kind === 'read-request' || intent?.kind === 'search-files') {
        if (combined === 'analyze') return combined
        if (intent.kind === 'search-files' && !intent.symbol && !intent.files.length && !intent.directory) return 'search'
        return
    }
    if (intent?.kind === 'inspect-output' && intent.files.length) return
    if (intent?.kind === 'browse-files' && combined === 'directory') return
    return combined
}
