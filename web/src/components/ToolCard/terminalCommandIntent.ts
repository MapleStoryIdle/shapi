import {
    decodeJsStringLiteral, getOrchestratedTerminalCommands, getRemoteSpec,
    getSshHost, getTransferOperands, isCodexOrchestration, safeHost
} from '@hapi/protocol/remoteCommand'
import { formatFileLineRange, getTerminalCommand, getTerminalReadRequests, type FileReadTarget } from '@/components/ToolCard/fileAccess'
import { executionEn } from '@/lib/locales/execution'
import { shapiAction, shapiToolAction, type ShapiAction } from './shapiCommand'
import { hintText, terminalActivity, wrapperCalls } from './activityHints'
import { getInputStringAny } from '@/lib/toolInputUtils'

type ServiceOperation = 'inspect' | 'start' | 'stop' | 'restart' | 'reload'

export type TerminalCommandIntent =
    | { kind: 'orchestration'; source: string }
    | { kind: 'skill-script'; skill: string; script: string }
    | { kind: 'read-request'; targets: FileReadTarget[] }
    | { kind: 'search-files'; files: string[]; directory?: string; symbol?: string }
    | { kind: 'inspect-git'; action?: GitAction }
    | { kind: 'run-tests' }
    | { kind: 'run-checks' }
    | { kind: 'typecheck' }
    | { kind: 'build-project' }
    | { kind: 'browse-files' }
    | { kind: 'request-url'; method: string | null; host: string | null; path: string | null }
    | {
        kind: 'remote-command'
        executable: string
        host: string | null
        mode: 'connect' | 'execute' | 'transfer'
        action: TerminalCommandIntent | null
        files: string[]
    }
    | { kind: 'inspect-processes' }
    | { kind: 'wait' }
    | { kind: 'query-database'; database: string | null; tables: string[] }
    | { kind: 'inspect-output'; files: string[] }
    | { kind: 'manage-service'; operation: ServiceOperation | null; service: string | null }
    | { kind: 'manage-hapi'; action?: ShapiAction }
    | { kind: 'stop-process' }
    | { kind: 'manage-files'; files: string[]; move: { from: string; to: string } | null }
    | { kind: 'format-code' }
    | { kind: 'run-program'; program: string; formatJson?: true }

type Translator = (key: string, params?: Record<string, string | number>) => string
type ReadRequestSubject = 'skill' | 'agentRules' | 'tests' | 'source' | 'configuration' | 'documentation'

const COMMAND_START = String.raw`(?:^|[;&\n]\s*)`
const TEST_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?(?:test(?:[:\\w-]+)?|vitest|jest|playwright)\\b|(?:bun\\s+x|bunx|npx|pnpm\\s+exec|yarn\\s+dlx)\\s+(?:vitest|jest|playwright)\\b|(?:vitest|jest|playwright)\\b)`,
    'i'
)
const CHECK_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?(?:typecheck|lint(?:[:\\w-]+)?)\\b|tsc\\b[^;\\n]*--noEmit\\b)`,
    'i'
)
const TYPECHECK_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?typecheck\\b|tsc\\b[^;\\n]*--noEmit\\b)`,
    'i'
)
const BUILD_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:(?:bun|npm|pnpm|yarn)\\s+(?:run\\s+)?build(?:[:\\w-]+)?\\b|(?:vite|next|astro)\\s+build\\b)`,
    'i'
)
const SEARCH_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:rg|grep|git\\s+grep|fd|ag|ack|findstr|select-string)\\b`,
    'i'
)
type GitAction = Extract<keyof typeof executionEn, `execution.git.${string}`>
const gitActions = new Map<string, GitAction>([
    ['status', 'execution.git.status'], ['diff', 'execution.git.diff'], ['log', 'execution.git.log'],
    ['show', 'execution.git.show'], ['ls-files', 'execution.git.files'], ['blame', 'execution.git.blame'],
    ['describe', 'execution.git.describe'], ['rev-parse', 'execution.git.revision']
])
const GIT_INSPECTION_RE = new RegExp(
    `${COMMAND_START}git(?:\\s+-C\\s+\\S+)*\\s+(status|diff|log|show|branch|rev-parse|ls-files|blame|remote|tag|describe)(?=\\s|$|[;|&])`,
    'i'
)
const BROWSE_COMMAND_RE = new RegExp(
    `${COMMAND_START}(?:ls|dir|find|tree|pwd|which|where)\\b`,
    'i'
)

const HTTP_COMMANDS = new Set(['curl', 'wget', 'http', 'httpie'])
const REMOTE_COMMANDS = new Set(['ssh', 'scp', 'sftp', 'rsync'])
const PROCESS_INSPECTION_COMMANDS = new Set(['ps', 'pgrep', 'pidof', 'lsof', 'ss', 'netstat'])
const DATABASE_COMMANDS = new Set(['sqlite3', 'mysql', 'psql', 'redis-cli', 'mongosh'])
const OUTPUT_INSPECTION_COMMANDS = new Set(['tail', 'head', 'nl', 'jq', 'wc', 'stat', 'file', 'strings', 'awk'])
const SERVICE_COMMANDS = new Set(['systemctl', 'service', 'launchctl', 'journalctl'])
const STOP_PROCESS_COMMANDS = new Set(['kill', 'pkill', 'killall'])
const FILE_MANAGEMENT_COMMANDS = new Set([
    'mkdir', 'rmdir', 'rm', 'unlink', 'mv', 'cp', 'chmod', 'chown', 'touch', 'mktemp',
    'tar', 'gzip', 'gunzip', 'zip', 'unzip'
])
const FORMAT_COMMANDS = new Set(['gofmt', 'prettier', 'black'])
const SHELL_PREFIX_COMMANDS = new Set(['command', 'exec', 'nohup', 'sudo', 'time'])
const SHELL_NOISE_COMMANDS = new Set([
    ':', 'cd', 'echo', 'export', 'false', 'popd', 'printf', 'pushd', 'set', 'true', 'unset'
])
const SHELL_CONTROL_WORDS = new Set([
    'case', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'function', 'if', 'in', 'then', 'until', 'while'
])

type ExecutableToken = {
    executable: string
    normalizedExecutable: string
}

type ShellInvocation = ExecutableToken & {
    executableIndex: number
    tokens: string[]
}

function stripHeredocBodies(command: string): string {
    const visibleLines: string[] = []
    let delimiter: string | null = null

    for (const line of command.split(/\r?\n/)) {
        if (delimiter !== null) {
            if (line.trim() === delimiter) delimiter = null
            continue
        }

        visibleLines.push(line)
        const match = line.match(/<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/)
        if (match) delimiter = match[1]!
    }

    return visibleLines.join('\n')
}

// Keep quoted regex alternations and whitespace inside the same argument.
// An incomplete quote makes the remaining segment unsafe to describe.
function* shellSegments(source: string) {
    let start = 0
    let quote = ''
    for (let i = 0; i < source.length; i++) {
        const ch = source[i]!
        if (ch === '\\' && quote !== "'") { i++; continue }
        if (quote) {
            if (ch === quote) quote = ''
        } else if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch
        } else if (ch === '|' || ch === ';' || ch === '\n' || (ch === '&' && source[i + 1] === '&')) {
            yield source.slice(start, i)
            if (ch === '&') i++
            start = i + 1
        }
    }
    if (!quote) yield source.slice(start)
}

function tokenizeShellSegment(segment: string): string[] {
    return segment.match(/(?:[^\s'"\\]+|\\.|"(?:\\.|[^"\\])*"|'[^']*')+/g) ?? []
}

function normalizeExecutableToken(token: string): ExecutableToken | null {
    const unquoted = token.replace(/^['"]|['"]$/g, '')
    const executable = unquoted.split(/[\\/]/).filter(Boolean).pop() ?? ''
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(executable)) return null

    return {
        executable,
        normalizedExecutable: executable.toLowerCase()
    }
}

function extractShellInvocations(command: string): ShellInvocation[] {
    const invocations: ShellInvocation[] = []
    const segments = shellSegments(stripHeredocBodies(command))

    for (const segment of segments) {
        const tokens = tokenizeShellSegment(segment.trim())
        if (tokens.length === 0) continue
        if (SHELL_CONTROL_WORDS.has(tokens[0]!.toLowerCase())) continue

        let index = 0
        while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!)) index += 1

        let invocation = normalizeExecutableToken(tokens[index] ?? '')
        while (invocation && SHELL_PREFIX_COMMANDS.has(invocation.normalizedExecutable)) {
            index += 1
            while (index < tokens.length && (
                tokens[index]!.startsWith('-')
                || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!)
            )) index += 1
            invocation = normalizeExecutableToken(tokens[index] ?? '')
        }

        if (!invocation || SHELL_NOISE_COMMANDS.has(invocation.normalizedExecutable)) continue

        invocations.push({
            ...invocation,
            executableIndex: index,
            tokens
        })
    }

    return invocations
}

function unquoteShellToken(token: string): string {
    const first = token[0]
    const last = token[token.length - 1]
    if (token.length >= 2 && (first === "'" || first === '"') && last === first) {
        return token.slice(1, -1)
    }
    return token
}

function safeFileName(value: string, allowPattern = false): string | null {
    const unquoted = unquoteShellToken(value).trim().replace(/[\\/]+$/, '')
    if (
        !unquoted
        || unquoted === '.'
        || unquoted === '..'
        || unquoted.startsWith('-')
        || /[\r\n`$<>|;&]/.test(unquoted)
        || unquoted.includes('://')
    ) return null

    const name = unquoted.split(/[\\/]/).filter(Boolean).pop() ?? ''
    if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null
    if (!allowPattern && /[*?\[\]{}]/.test(name)) return null
    return name
}

function isLikelyFileName(name: string): boolean {
    return name.startsWith('.')
        || name.includes('.')
        || /[*?\[\]]/.test(name)
        || /^(?:Dockerfile|Makefile|README|LICENSE|AGENTS?|CHANGELOG)$/i.test(name)
}

function unique(values: Array<string | null>, limit: number | null = 4): string[] {
    const uniqueValues = values
        .filter((value): value is string => value !== null)
        .filter((value, index, all) => all.indexOf(value) === index)
    return limit === null ? uniqueValues : uniqueValues.slice(0, limit)
}

function getInvocationArgs(invocation: ShellInvocation): string[] {
    return invocation.tokens.slice(invocation.executableIndex + 1).map(unquoteShellToken)
}

const searchValues = new Set([
    '-m', '--max-count', '-A', '-B', '-C', '--after-context', '--before-context', '--context',
    '-t', '--type', '-T', '--type-not', '-M', '--max-columns', '--max-depth', '--max-filesize',
    '--encoding', '--color', '--colors', '--engine', '--sort', '--sortr', '--threads', '-j',
    '--exclude', '--exclude-dir', '--include-dir', '--ignore-file', '--path-separator', '--context-separator'
])
const searchFlags = new Set([
    '--files', '--hidden', '--no-ignore', '--no-heading', '--heading', '--line-number', '--count',
    '--files-with-matches', '--fixed-strings', '--ignore-case', '--smart-case', '--follow',
    '--multiline', '--multiline-dotall', '--pcre2', '--word-regexp', '--column', '--no-config'
])
const codeKeyword = /^(?:const|let|var|function|return|import|export|async|await|class|interface|type|from|new|if|else|for|while)$/

function getSearchTargets(invocation: ShellInvocation): { files: string[]; directory?: string; symbol?: string } {
    let args = getInvocationArgs(invocation)
    if (invocation.normalizedExecutable === 'git' && args[0] === 'grep') args = args.slice(1)

    const namedPatterns: string[] = []
    let hasExplicitPattern = false
    let listsFiles = false
    const positional: string[] = []
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        if (arg === '--') {
            positional.push(...args.slice(index + 1))
            break
        }
        if (!arg.startsWith('-')) {
            positional.push(arg)
            continue
        }
        if (arg === '--files') listsFiles = true
        if (arg === '-g' || arg === '--glob' || arg === '--iglob' || arg === '--include' || arg === '-name' || arg === '-iname') {
            const name = safeFileName(args[index + 1] ?? '', true)
            if (name) namedPatterns.push(name)
            index += 1
            continue
        }
        if (arg === '-e' || arg === '--regexp' || arg === '-f' || arg === '--file') {
            hasExplicitPattern = true
            index += 1
            continue
        }
        if (searchValues.has(arg)) {
            index += 1
            continue
        }
        const inline = arg.match(/^(?:--glob|--iglob|--include)=(.+)$/)?.[1]
        const name = inline ? safeFileName(inline, true) : null
        if (name) namedPatterns.push(name)
        if (/^--(?:regexp|file)=|^-[ef].+/.test(arg)) hasExplicitPattern = true
        else if (!searchFlags.has(arg) && !/^--[\w-]+=|^-[aAbBCmMj]\d+$|^-[inNHsSlLrwRuxXvFoUPhcEIzq]+$/.test(arg)) {
            // An unknown option may consume the following word. Don't guess a directory.
            return { files: [] }
        }
    }
    const pathArgs = hasExplicitPattern || listsFiles ? positional : positional.slice(1)
    // Only a short literal identifier belongs in the activity summary.
    // Leave regexes, URLs and shell expressions in the command viewer.
    const query = !hasExplicitPattern && !listsFiles ? positional[0] : null
    const symbol = query && !codeKeyword.test(query) && /^[\p{L}_][\p{L}\d_]{1,31}$/u.test(query)
        && !/password|secret|token|credential|api_?key/i.test(query) ? query : null
    const pathNames = pathArgs.map(arg => {
        const name = safeFileName(arg, true)
        return name && !arg.endsWith('/') && name !== '.git' && isLikelyFileName(name) ? name : null
    })
    const directoryArg = pathArgs.find(arg => {
        if (arg === '.' || arg === './') return true
        const name = safeFileName(arg, true)
        return name !== null && !codeKeyword.test(name) && /^(?:\.git|[\p{L}_][\p{L}\d_-]*)$/u.test(name)
    })
    const directory = directoryArg === '.' || directoryArg === './'
        ? '.'
        : directoryArg ? safeFileName(directoryArg, true)
            : pathArgs.length === 0 && ['rg', 'fd', 'ag', 'ack'].includes(invocation.normalizedExecutable) ? '.' : null
    return { files: unique([...namedPatterns, ...pathNames], null), ...(directory ? { directory } : {}), ...(symbol ? { symbol } : {}) }
}

function getOutputFiles(invocation: ShellInvocation): string[] {
    return unique(getInvocationArgs(invocation).map((arg) => {
        const name = safeFileName(arg)
        return name && isLikelyFileName(name) ? name : null
    }))
}

function getManagedFiles(invocation: ShellInvocation): { files: string[]; move: { from: string; to: string } | null } {
    const executable = invocation.normalizedExecutable
    const args = getInvocationArgs(invocation)

    if (executable === 'find') {
        const names = args.flatMap((arg, index) => (
            arg === '-name' || arg === '-iname' ? [safeFileName(args[index + 1] ?? '', true)] : []
        ))
        return { files: unique(names), move: null }
    }

    const positional = args.filter((arg) => !arg.startsWith('-'))
    let pathArgs = positional
    if (executable === 'chmod' || executable === 'chown') pathArgs = positional.slice(1)
    if (executable === 'tar') {
        const archiveIndex = args.findIndex((arg) => arg === '-f' || arg === '--file')
        pathArgs = archiveIndex >= 0 ? [args[archiveIndex + 1] ?? ''] : positional
    }

    const files = unique(pathArgs.map((arg) => safeFileName(arg, true)))
    if ((executable === 'mv' || executable === 'cp') && files.length >= 2) {
        return {
            files,
            move: { from: files[files.length - 2]!, to: files[files.length - 1]! }
        }
    }
    return { files, move: null }
}

const HTTP_OPTIONS_WITH_VALUE = new Set([
    '-A', '--cert', '--connect-to', '--cookie', '--cookie-jar', '--data', '--data-ascii', '--data-binary',
    '--data-raw', '--data-urlencode', '--form', '--header', '--key', '--output', '--proxy', '--proxy-header',
    '--proxy-user', '--referer', '--request', '--resolve', '--upload-file', '--user', '--user-agent',
    '-b', '-c', '-d', '-e', '-F', '-H', '-o', '-T', '-u', '-X'
])

function getHttpUrl(args: string[]): string | null {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        if (arg === '--url') {
            const url = args[index + 1]
            return url && /^https?:\/\//i.test(url) ? url : null
        }
        const inlineUrl = arg.match(/^--url=(https?:\/\/.*)$/i)?.[1]
        if (inlineUrl) return inlineUrl
        if (HTTP_OPTIONS_WITH_VALUE.has(arg)) {
            index += 1
            continue
        }
        if (arg.startsWith('-')) continue
        if (/^https?:\/\//i.test(arg)) return arg
    }
    return null
}

function getHttpRequestIntent(invocation: ShellInvocation): Extract<TerminalCommandIntent, { kind: 'request-url' }> {
    const args = getInvocationArgs(invocation)
    let method: string | null = null
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        const explicit = arg === '-X' || arg === '--request' ? args[index + 1] : arg.match(/^--request=(.+)$/)?.[1]
        if (explicit && /^[A-Za-z]{2,12}$/.test(explicit)) method = explicit.toUpperCase()
    }
    if (!method && args.some((arg) => arg === '-I' || arg === '--head')) method = 'HEAD'
    if (!method && args.some((arg) => /^(?:-d|--data(?:-ascii|-binary|-raw|-urlencode)?|--form|-F)$/.test(arg) || /^--data[^=]*=/.test(arg))) method = 'POST'
    if (!method && args.some((arg) => /^(?:-T|--upload-file)$/.test(arg) || /^--upload-file=/.test(arg))) method = 'PUT'
    if (!method) method = 'GET'

    const rawUrl = getHttpUrl(args)
    if (!rawUrl) return { kind: 'request-url', method, host: null, path: null }

    try {
        const url = new URL(rawUrl)
        const host = safeHost(url.host)
        const path = url.pathname !== '/' && url.pathname.length <= 160 ? url.pathname : null
        return { kind: 'request-url', method, host, path }
    } catch {
        return { kind: 'request-url', method, host: null, path: null }
    }
}

function safeServiceName(value: string | undefined): string | null {
    if (!value) return null
    const name = unquoteShellToken(value).replace(/\.service$/i, '')
    return /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,79}$/.test(name) ? name : null
}

function getServiceIntent(invocation: ShellInvocation): Extract<TerminalCommandIntent, { kind: 'manage-service' }> {
    const args = getInvocationArgs(invocation)
    let operation: ServiceOperation | null = null
    let service: string | null = null

    if (invocation.normalizedExecutable === 'systemctl') {
        const actionIndex = args.findIndex((arg) => /^(?:status|is-active|show|start|stop|restart|reload)$/.test(arg))
        const action = actionIndex >= 0 ? args[actionIndex]! : null
        operation = action === 'status' || action === 'is-active' || action === 'show'
            ? 'inspect'
            : action as ServiceOperation | null
        service = actionIndex >= 0 ? safeServiceName(args.slice(actionIndex + 1).find((arg) => !arg.startsWith('-'))) : null
    } else if (invocation.normalizedExecutable === 'service') {
        service = safeServiceName(args.find((arg) => !arg.startsWith('-')))
        const action = args.find((arg) => /^(?:status|start|stop|restart|reload)$/.test(arg))
        operation = action === 'status' ? 'inspect' : action as ServiceOperation | null
    } else if (invocation.normalizedExecutable === 'journalctl') {
        const unitIndex = args.findIndex((arg) => arg === '-u' || arg === '--unit')
        service = unitIndex >= 0 ? safeServiceName(args[unitIndex + 1]) : null
        operation = 'inspect'
    }

    return { kind: 'manage-service', operation, service }
}

function safeSqlIdentifier(value: string): string | null {
    const parts = value.split('.').map((part) => part.trim().replace(/^([`"\[])(.*)[`"\]]$/, '$2'))
    if (parts.length === 0 || parts.length > 3) return null
    if (parts.some((part) => !/^[A-Za-z_][A-Za-z0-9_$-]{0,63}$/.test(part))) return null
    return parts.join('.')
}

function stripSqlValues(sql: string): string {
    return sql
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/--[^\r\n]*/g, ' ')
        .replace(/'(?:''|\\.|[^'])*'/g, ' ')
        .replace(/"(?:""|\\.|[^"])*"/g, ' ')
}

function getDatabaseIntent(invocation: ShellInvocation): Extract<TerminalCommandIntent, { kind: 'query-database' }> {
    const args = getInvocationArgs(invocation)
    let database: string | null = null
    const databaseFlags = new Set(['-d', '-D', '--database', '--dbname', '--db'])
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        if (databaseFlags.has(arg)) {
            database = safeSqlIdentifier(args[index + 1] ?? '')
            break
        }
        const inline = arg.match(/^--(?:database|dbname|db)=(.+)$/)?.[1]
        if (inline) {
            database = safeSqlIdentifier(inline)
            break
        }
    }

    if (!database && invocation.normalizedExecutable === 'sqlite3') {
        const path = args.find((arg) => !arg.startsWith('-'))
        database = path ? safeFileName(path) : null
    }

    const sql = stripSqlValues(args.filter((arg) => /\b(?:select|insert|update|delete|with|create|alter|drop)\b/i.test(arg)).join(' '))
    const identifierPattern = String.raw`(?:[A-Za-z_][A-Za-z0-9_$-]*|\`[^\`]+\`|\[[^\]]+\])(?:\s*\.\s*(?:[A-Za-z_][A-Za-z0-9_$-]*|\`[^\`]+\`|\[[^\]]+\]))?`
    const tablePattern = new RegExp(String.raw`\b(?:from|join|update|into|table)\s+(${identifierPattern})`, 'gi')
    const tables: string[] = []
    for (const match of sql.matchAll(tablePattern)) {
        const identifier = safeSqlIdentifier((match[1] ?? '').replace(/\s+/g, ''))
        if (identifier && !tables.includes(identifier)) tables.push(identifier)
    }

    const useDatabase = sql.match(new RegExp(String.raw`\buse\s+(${identifierPattern})`, 'i'))?.[1]
    if (!database && useDatabase) database = safeSqlIdentifier(useDatabase.replace(/\s+/g, ''))
    return { kind: 'query-database', database, tables: tables.slice(0, 4) }
}

function getRemoteIntent(invocation: ShellInvocation): Extract<TerminalCommandIntent, { kind: 'remote-command' }> {
    const args = getInvocationArgs(invocation)
    if (invocation.normalizedExecutable === 'ssh') {
        const target = getSshHost(args)
        const remoteCommand = target.hostIndex >= 0 ? args.slice(target.hostIndex + 1).join(' ').trim() : ''
        const action = remoteCommand ? getTerminalCommandIntent({ command: remoteCommand }) : null
        return {
            kind: 'remote-command',
            executable: invocation.normalizedExecutable,
            host: target.host,
            mode: remoteCommand ? 'execute' : 'connect',
            action: action?.kind === 'remote-command' ? null : action,
            files: []
        }
    }

    const operands = getTransferOperands(args)
    const remote = operands.map(getRemoteSpec).find((value): value is { host: string; path: string } => value !== null) ?? null
    const files = unique(operands.map((arg) => {
        const spec = getRemoteSpec(arg)
        return safeFileName(spec?.path ?? arg, true)
    }))
    return {
        kind: 'remote-command',
        executable: invocation.normalizedExecutable,
        host: remote?.host ?? (invocation.normalizedExecutable === 'sftp' ? safeHost(operands[0] ?? '') : null),
        mode: 'transfer',
        action: null,
        files
    }
}

function friendlyProgramName(invocation: ShellInvocation): string {
    if (/^python(?:\d+(?:\.\d+)*)?$/.test(invocation.normalizedExecutable)) return 'Python'
    if (invocation.normalizedExecutable === 'node') return 'Node.js'
    if (invocation.normalizedExecutable === 'ruby') return 'Ruby'
    if (invocation.normalizedExecutable === 'swift') return 'Swift'
    if (invocation.normalizedExecutable === 'mvn' || invocation.normalizedExecutable === 'mvnw') return 'Maven'
    if (invocation.normalizedExecutable === 'codex') return 'Codex'
    if (invocation.normalizedExecutable === 'ov') return 'OpenViking'
    return invocation.executable
}

// A Skill script can be followed by log filtering, checks or output polling.
// Recognize only an executable (or an interpreter's script), never a search
// pattern, an arbitrary path argument or the contents of a heredoc.
function getSkillScript(command: string): Extract<TerminalCommandIntent, { kind: 'skill-script' }> | null {
    if (!command.includes('/scripts/')) return null
    for (const invocation of extractShellInvocations(command)) {
        const interpreter = /^(?:ba|z)?sh$|^(?:python[\d.]*|node|bun|ruby)$/.test(invocation.normalizedExecutable)
        const path = unquoteShellToken(invocation.tokens[invocation.executableIndex + (interpreter ? 1 : 0)] ?? '')
        const match = path.match(/(?:^|\/)skills\/(?:[.\w-]+\/)*([\w-]+)\/scripts\/([\w.-]+)$/)
        if (match) return { kind: 'skill-script', skill: match[1]!, script: match[2]! }
    }
    return null
}

function classifyShellInvocation(command: string, rawCommand: string): TerminalCommandIntent | null {
    const calls = extractShellInvocations(command)
    // umask is often a setup step before the real operation.
    const [first, next] = calls[0]?.normalizedExecutable === 'umask' && calls.length > 1
        ? calls.filter(call => call.normalizedExecutable !== 'umask') : calls
    const invocation = first?.normalizedExecutable === 'sleep' && next && ['hapi', 'shapi'].includes(next.normalizedExecutable)
        ? next : first
    if (!invocation) return null

    const executable = invocation.normalizedExecutable
    if (HTTP_COMMANDS.has(executable)) return getHttpRequestIntent(invocation)
    if (REMOTE_COMMANDS.has(executable)) return getRemoteIntent(invocation)
    if (PROCESS_INSPECTION_COMMANDS.has(executable)) return { kind: 'inspect-processes' }
    if (executable === 'sleep') return { kind: 'wait' }
    if (DATABASE_COMMANDS.has(executable) || executable.endsWith('dbcli')) return getDatabaseIntent(invocation)
    if (OUTPUT_INSPECTION_COMMANDS.has(executable)) return { kind: 'inspect-output', files: getOutputFiles(invocation) }
    if (SERVICE_COMMANDS.has(executable)) return getServiceIntent(invocation)
    if (executable === 'hapi' || executable === 'shapi') {
        return { kind: 'manage-hapi', action: shapiAction(getInvocationArgs(invocation), rawCommand) }
    }
    if (executable.includes('hapi') && executable.endsWith('.sh')) return { kind: 'manage-hapi' }
    if (STOP_PROCESS_COMMANDS.has(executable)) return { kind: 'stop-process' }
    if (FILE_MANAGEMENT_COMMANDS.has(executable)) return { kind: 'manage-files', ...getManagedFiles(invocation) }
    if (FORMAT_COMMANDS.has(executable)) return { kind: 'format-code' }

    const program = friendlyProgramName(invocation)
    if (program === 'Python' && getInvocationArgs(invocation).slice(0, 2).join(' ') === '-m json.tool') {
        return { kind: 'run-program', program, formatJson: true }
    }
    return { kind: 'run-program', program }
}

/**
 * Classify only terminal intents that are safe to describe from their command
 * text. File reads remain requests: a shell command does not prove access.
 */
export function getTerminalCommandIntent(input: unknown): TerminalCommandIntent | null {
    const rawCommand = getTerminalCommandForSummary(input)
    if (rawCommand && (isCodexOrchestration(rawCommand) || /^eval\(\s*load\(/.test(rawCommand))) {
        const action = rawCommand.length <= 16384 ? orchestrationAction(rawCommand) : undefined
        return action ? { kind: 'manage-hapi', action } : { kind: 'orchestration', source: rawCommand }
    }
    if (!rawCommand) return null
    const skillScript = getSkillScript(rawCommand)
    if (skillScript) return skillScript
    const readTargets = getTerminalReadRequests({ command: rawCommand })
    if (readTargets.length > 0) {
        return { kind: 'read-request', targets: readTargets }
    }

    const command = stripHeredocBodies(rawCommand)

    const isTest = TEST_COMMAND_RE.test(command)
    const isCheck = CHECK_COMMAND_RE.test(command)
    if (isTest && isCheck) return { kind: 'run-checks' }
    if (isTest) return { kind: 'run-tests' }
    if (isCheck) return { kind: 'typecheck' }
    if (BUILD_COMMAND_RE.test(command)) return { kind: 'build-project' }
    if (SEARCH_COMMAND_RE.test(command)) {
        const invocation = extractShellInvocations(command).find((item) => (
            ['rg', 'grep', 'fd', 'ag', 'ack', 'findstr', 'select-string'].includes(item.normalizedExecutable)
            || item.normalizedExecutable === 'git' && getInvocationArgs(item)[0] === 'grep'
        ))
        return { kind: 'search-files', ...(invocation ? getSearchTargets(invocation) : { files: [] }) }
    }
    const git = GIT_INSPECTION_RE.exec(command)
    if (git) {
        const verb = git[1]!.toLowerCase()
        const rest = command.slice(git.index + git[0].length).trimStart()
        let action = gitActions.get(verb)
        if ((verb === 'branch' && /^--show-current(?:\s|$|[;|&])/.test(rest))
            || (verb === 'rev-parse' && /^--abbrev-ref\s+HEAD(?:\s|$|[;|&])/.test(rest))) action = 'execution.git.currentBranch'
        else if (verb === 'branch' && /^(?:$|--list\b|-[arv]+(?:\s|$)|[;|&])/.test(rest)) action = 'execution.git.branches'
        if (verb === 'remote' && /^(?:$|-v\b|get-url\b|show\b|[;|&])/.test(rest)) action = 'execution.git.remote'
        if (verb === 'tag' && /^(?:$|-l\b|--list\b|[;|&])/.test(rest)) action = 'execution.git.tags'
        if (verb === 'status' && /^[^;&\n]*[;&]+\s*git\s+diff\b/.test(rest)) action = 'execution.git.changes'
        return { kind: 'inspect-git', action }
    }

    // `find -delete` and `find -exec` are not browsing operations.
    if (BROWSE_COMMAND_RE.test(command) && !/\bfind\b[^;\n]*(?:-delete|-exec)\b/i.test(command)) {
        return { kind: 'browse-files' }
    }

    if (/\bfind\b[^;\n]*(?:-delete|-exec)\b/i.test(command)) {
        const invocation = extractShellInvocations(command).find((item) => item.normalizedExecutable === 'find')
        return { kind: 'manage-files', ...(invocation ? getManagedFiles(invocation) : { files: [], move: null }) }
    }
    const invocationIntent = classifyShellInvocation(command, rawCommand)
    if (invocationIntent && invocationIntent.kind !== 'run-program') return invocationIntent
    if (getTerminalCommandSummary(input)) return null
    return invocationIntent
}

export function getTerminalCommandIntentTitle(intent: TerminalCommandIntent, t?: Translator): string {
    if ((intent.kind === 'manage-hapi' || intent.kind === 'inspect-git') && intent.action) {
        return t ? t(intent.action) : executionEn[intent.action]
    }
    if (intent.kind === 'skill-script') {
        if (intent.skill === 'hapi-upgrade' && intent.script === 'upgrade_local_hapi.sh') {
            return t ? t('execution.action.upgradeRunner') : 'Upgrade local Runner'
        }
        if (intent.skill === 'hapi-upgrade' && intent.script === 'restart_local_hapi_runner.sh') {
            return t ? t('execution.shapi.runnerRestart') : 'Restart Runner'
        }
        if (intent.skill === 'hapi-upgrade' && intent.script === 'upgrade_remote_hapi_hub.sh') {
            return t ? t('execution.action.deployHub') : 'Run Hub/Web deployment script'
        }
        return t ? t('tool.semanticTitle.runProgram', { program: intent.script }) : `Run ${intent.script}`
    }
    if (intent.kind === 'orchestration') {
        return getCodexOrchestrationTitle({ command: intent.source }, t)
            ?? (t ? t('terminal.execution.execCommandFallback') : 'Run command')
    }
    if (intent.kind === 'run-program') {
        if (/^(?:const|let|var|await|eval|async|function|umask)$/.test(intent.program)) {
            return t ? t('execution.action.run') : executionEn['execution.action.run']
        }
        if (intent.formatJson) return t ? t('execution.action.json') : executionEn['execution.action.json']
        return t
            ? t('tool.semanticTitle.runProgram', { program: intent.program })
            : `Run ${intent.program}`
    }

    if (intent.kind === 'request-url') {
        return intent.method ?? (t ? t('tool.semanticTitle.request-url') : 'Request URL')
    }

    if (intent.kind === 'remote-command') {
        return intent.executable
    }

    if (intent.kind === 'manage-service' && intent.operation) {
        const service = intent.service
        const fallback: Record<ServiceOperation, string> = {
            inspect: service ? `Inspect ${service} service` : 'Inspect service',
            start: service ? `Start ${service} service` : 'Start service',
            stop: service ? `Stop ${service} service` : 'Stop service',
            restart: service ? `Restart ${service} service` : 'Restart service',
            reload: service ? `Reload ${service} service` : 'Reload service'
        }
        return t
            ? service
                ? t(`tool.semanticTitle.service.${intent.operation}`, { service })
                : t(`tool.semanticTitle.service.${intent.operation}Generic`)
            : fallback[intent.operation]
    }

    const key = intent.kind === 'read-request'
        ? 'tool.semanticTitle.readFile'
        : `tool.semanticTitle.${intent.kind}`
    const fallback: Record<Exclude<TerminalCommandIntent['kind'], 'run-program' | 'orchestration' | 'skill-script'>, string> = {
        'read-request': 'Read file',
        'search-files': 'Search files',
        'inspect-git': 'Inspect Git',
        'run-tests': 'Run tests',
        'run-checks': 'Run checks',
        typecheck: 'Type check',
        'build-project': 'Build project',
        'browse-files': 'Browse files',
        'request-url': 'Request URL',
        'remote-command': 'Connect remotely',
        'inspect-processes': 'Inspect processes',
        wait: 'Wait',
        'query-database': 'Execute SQL',
        'inspect-output': 'Inspect output',
        'manage-service': 'Manage service',
        'manage-hapi': 'Run SHAPI command',
        'stop-process': 'Stop process',
        'manage-files': 'Manage files',
        'format-code': 'Format code'
    }
    return t ? t(key) : fallback[intent.kind]
}

export function usesTerminalCommandAsLabel(intent: TerminalCommandIntent): boolean {
    return intent.kind === 'inspect-git' && !intent.action
        || intent.kind === 'search-files'
        || intent.kind === 'run-tests'
        || intent.kind === 'run-checks'
        || intent.kind === 'typecheck'
        || intent.kind === 'build-project'
        || intent.kind === 'browse-files'
}

function formatNames(names: string[]): string | null {
    if (names.length === 0) return null
    const visible = names.slice(0, 2)
    const remaining = names.length - visible.length
    return remaining > 0 ? `${visible.join(' · ')} · +${remaining}` : visible.join(' · ')
}

function formatFileNamesOrCount(names: string[], t?: Translator): string | null {
    if (names.length <= 1) return formatNames(names)
    const subject = getReadRequestSubject(names)
    if (!subject) {
        return t
            ? t('toolGroup.compact.fileCount', { n: names.length })
            : `${names.length} files`
    }
    return t
        ? t(`toolGroup.compact.targetBatch.${subject}`, { first: names[0]!, n: names.length })
        : `${names[0]} · … and ${names.length} ${getReadSubjectFallbackName(subject, names.length)}`
}

function getReadRequestSubject(rawPaths: string[]): ReadRequestSubject | null {
    const paths = rawPaths.map(path => path.replace(/\\/g, '/'))
    const names = paths.map(path => path.split('/').filter(Boolean).pop() ?? '')
    const all = (predicate: (path: string, name: string) => boolean) => (
        paths.length > 0 && paths.every((path, index) => predicate(path, names[index]!))
    )

    if (all((path, name) => (
        name === 'SKILL.md'
        || /\/(?:\.codex|\.agents)\/skills\//.test(path)
        || /\/skills\/[^/]+\/(?:references|scripts|assets)\//.test(path)
    ))) return 'skill'
    if (all((_path, name) => /^AGENTS?\.md$/i.test(name))) return 'agentRules'
    if (all((_path, name) => /(?:^|[._-])(?:test|spec)\.[^.]+$/i.test(name))) return 'tests'
    if (all((_path, name) => (
        /^(?:package\.json|bun\.lockb?|tsconfig(?:\.[^.]+)?\.json|vite\.config\.[^.]+|vitest\.config\.[^.]+|\.env(?:\..+)?|Dockerfile|Makefile)$/i.test(name)
        || /\.(?:json|ya?ml|toml|ini|conf|config)$/i.test(name)
    ))) return 'configuration'
    if (all((_path, name) => /\.(?:md|mdx|txt|rst|adoc)$/i.test(name))) return 'documentation'
    if (all((_path, name) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|php|cs|cpp|cc|c|h|hpp|sh|bash|zsh|fish)$/i.test(name))) return 'source'
    return null
}

function getReadSubjectFallbackName(subject: ReadRequestSubject, count: number): string {
    const plural = count === 1 ? '' : 's'
    const names: Record<ReadRequestSubject, string> = {
        skill: `Skill file${plural}`,
        agentRules: `agent rule file${plural}`,
        tests: `test file${plural}`,
        source: `source file${plural}`,
        configuration: `configuration file${plural}`,
        documentation: count === 1 ? 'document' : 'documents'
    }
    return names[subject]
}

function getReadTargetDisplayName(path: string): string | null {
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
    const parts = normalized.split('/').filter(Boolean)
    const name = safeFileName(normalized, true)
    if (!name) return null
    if (name === 'SKILL.md' && parts.length >= 2) return `${parts[parts.length - 2]}/SKILL.md`
    return name
}

export function getTerminalReadRequestLabel(
    intent: Extract<TerminalCommandIntent, { kind: 'read-request' }>,
    t?: Translator
): string {
    const count = intent.targets.length
    const names = intent.targets.map(target => getReadTargetDisplayName(target.path)).filter((name): name is string => name !== null)
    const subject = getReadRequestSubject(intent.targets.map(target => target.path))
    if (count === 1 && names[0]) {
        const range = formatFileLineRange(intent.targets[0]?.lineRange ?? null)
        const first = range ? `${names[0]} · ${range}` : names[0]
        return t
            ? t('toolGroup.compact.row.readNamed', { first })
            : `Read ${first}`
    }
    if (!subject) {
        if (count > 1) return t ? t('toolGroup.compact.row.readBatch', { n: count }) : `Read ${count} files`
        return t ? t('tool.semanticTitle.readFile') : 'Read file'
    }
    const first = names[0]
    if (!first) return t ? t('toolGroup.compact.row.readBatch', { n: count }) : `Read ${count} files`
    return t
        ? t(`toolGroup.compact.row.readSubject.${subject}.many`, { first, n: count })
        : `Read ${first} · … and ${count} ${getReadSubjectFallbackName(subject, count)}`
}

function formatDatabaseDetail(intent: Extract<TerminalCommandIntent, { kind: 'query-database' }>): string | null {
    if (intent.tables.length === 0) return intent.database
    const database = intent.database
    if (!database) return formatNames(intent.tables)

    const tableNames = intent.tables.map((table) => (
        table.startsWith(`${database}.`) ? table.slice(database.length + 1) : table
    ))
    if (tableNames.length === 1) return `${database}.${tableNames[0]}`
    const visible = tableNames.slice(0, 2)
    const remaining = tableNames.length - visible.length
    return `${database} · ${visible.join(', ')}${remaining > 0 ? ` +${remaining}` : ''}`
}

export function getTerminalCommandIntentDetail(intent: TerminalCommandIntent, t?: Translator): string | null {
    if (intent.kind === 'read-request') {
        return formatFileNamesOrCount(intent.targets.map((target) => {
            const name = getReadTargetDisplayName(target.path)
            if (!name) return ''
            const range = formatFileLineRange(target.lineRange)
            return range ? `${name} · ${range}` : name
        }).filter(Boolean), t)
    }
    if (intent.kind === 'search-files') return intent.directory ? null : formatFileNamesOrCount(intent.files, t)
    if (intent.kind === 'request-url') {
        if (!intent.host) return null
        return `${intent.host}${intent.path ?? ''}`
    }
    if (intent.kind === 'remote-command') {
        const files = formatFileNamesOrCount(intent.files, t)
        return [intent.host, files].filter(Boolean).join(' · ') || null
    }
    if (intent.kind === 'query-database') return formatDatabaseDetail(intent)
    if (intent.kind === 'inspect-output') return formatFileNamesOrCount(intent.files, t)
    if (intent.kind === 'manage-files') {
        if (intent.move) return `${intent.move.from} → ${intent.move.to}`
        return formatFileNamesOrCount(intent.files, t)
    }
    return null
}

function summarizeTerminalSegment(segment: string): string | null {
    const command = segment.trim().replace(/\s+/g, ' ')
    if (!command || /^(?:echo|printf|true|:|do|done|then|fi)\b/.test(command) || /^(?:\*\*\*|@@|---|\+\+\+)/.test(command)) return null

    const packageRunner = command.match(/\b(?:bun\s+x|bunx|npx|pnpm\s+exec|yarn\s+dlx)\s+([\w.-]+)/)
    if (packageRunner) return packageRunner[0]

    const packageScript = command.match(/\b(?:bun|npm|pnpm|yarn)(?:\s+run)?\s+([\w:@.-]+)/)
    if (packageScript) return packageScript[0]

    const git = command.match(/\bgit(?:\s+-C\s+\S+)*\s+(status|diff|log|show|branch|rev-parse|ls-files|blame|remote|tag|describe|add|commit|push|pull|fetch|merge|rebase|switch|checkout|restore|reset|stash|cherry-pick|config|check-ignore)\b/)
    if (git) return `git ${git[1]}`

    const search = command.match(/\b(rg|grep|git\s+grep|fd|ag|ack|findstr|select-string)\b/i)
    if (search) return search[1]!.toLowerCase()

    const browse = command.match(/\b(find|ls|dir|tree|pwd|which|where)\b(?:\s+([^\s|;&]+))?/i)
    if (browse) {
        if (browse[1]?.toLowerCase() === 'find' && /\bfind\b[^;\n]*(?:-delete|-exec)\b/i.test(command)) return null
        const path = browse[2] && !browse[2].startsWith('-') ? ` ${browse[2]}` : ''
        return `${browse[1]!.toLowerCase()}${path}`
    }

    const cat = command.match(/\bcat\s+(?:--\s+)?([^\s|;&<>]+)/)
    if (cat) {
        const path = cat[1]!.replace(/^['"]|['"]$/g, '')
        const parts = path.split('/').filter(Boolean)
        return `cat ${parts.slice(-2).join('/') || path}`
    }

    if (/\bsed\b/.test(command)) return 'sed -n'

    if (/\bapply_patch\b/.test(command)) return 'apply_patch'

    return null
}

function orchestrationCalls(raw: string) {
    if (!raw.includes('tools')) return []
    return [...wrapperCalls(raw)].filter(match => match[1])
}

function orchestrationAction(raw: string, calls = orchestrationCalls(raw)): ShapiAction | undefined {
    if (calls.length === 0 && /\bALL_TOOLS\s*\.\s*(?:find|filter|map|some)\s*\(/.test(raw)) {
        return 'execution.shapi.capabilities'
    }
    const call = calls.length === 1 ? calls[0] : undefined
    if (call && raw.length <= 16384) {
        // Recognize only a literal leading discriminator, never evaluate wrapper code.
        const args = raw.slice(call.index! + call[0].length)
        const field = /^\s*\{\s*["']?(kind|detail)["']?\s*:\s*["'](\w+)["']\s*[,}]/.exec(args)
        return shapiToolAction(call[1]!, field ? { [field[1]!]: field[2] } : {})
    }
    return undefined
}

function getCodexOrchestrationTitle(input: unknown, t?: Translator): string | null {
    const raw = getTerminalCommand(input) ?? getInputStringAny(input, ['command', 'cmd'])?.trim()
    if (!raw || !isCodexOrchestration(raw)) return null

    if (raw.length > 16384) return t ? t('terminal.execution.execCommandFallback') : 'Run command'
    const calls = orchestrationCalls(raw)
    const commands = calls.some(call => call[1] === 'exec_command') ? getOrchestratedTerminalCommands(raw) : []
    if (commands.length === 1) {
        return getTerminalCommandDisplayTitle({ command: commands[0] }, t)
    }
    if (commands.length > 1) {
        return getTerminalCommandSummary({ command: commands.join('\n') })
    }

    const action = orchestrationAction(raw, calls)
    if (action) return t ? t(action) : executionEn[action]
    // Only operator-facing browser titles, never title fields embedded in code/data.
    const titleMatches = calls.length === 1 && /^(?:browser_check|.*__js)$/.test(calls[0]![1]!) ? [...raw.matchAll(/\btitle\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)] : []
    const explicitTitle = decodeJsStringLiteral(titleMatches[titleMatches.length - 1]?.[1] ?? '')
        ?.replace(/\s+/g, ' ')
        .trim()
    if (explicitTitle) {
        return explicitTitle.length > 96 ? `${explicitTitle.slice(0, 95)}…` : explicitTitle
    }

    // Classify literal stdin calls only. Never execute the wrapper or guess
    // the original command from a session id or a dynamic chars expression.
    if (calls.length === 1) {
        switch (calls[0]?.[1]) {
            case 'apply_patch': return t ? t('tool.semanticTitle.applyPatch') : 'Modify code'
            case 'view_image': return t ? t('execution.action.viewImage') : 'View image'
            case 'image_gen__imagegen': return t ? t('execution.action.generateImage') : 'Generate image'
            case 'web__run': return t ? t('toolGroup.friendly.openWeb') : 'Browse the web'
        }
    }
    if (calls.length === 1 && calls[0]?.[1] === 'write_stdin') {
        const args = raw.slice(calls[0].index! + calls[0][0].length).match(/^\s*\{([^{}]*)\}\s*\)/)?.[1]
        if (args !== undefined) {
            const chars = args.match(/(?:\bchars\b|["']chars["'])\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*(?=,|$)/)
            const value = chars ? decodeJsStringLiteral(chars[1]!) : /\bchars\b/.test(args) ? null : ''
            if (value !== null) {
                return value === ''
                    ? t ? t('terminal.execution.readCommandOutput') : 'Read command output'
                    : t ? t('terminal.execution.sendCommandInput') : 'Send command input'
            }
        }
    }
    return t ? t('terminal.execution.execCommandFallback') : 'Run command'
}

/** Recover literal nested terminal commands for a transcript or command detail. */
export function getTerminalCommandForDetail(input: unknown): string | null {
    const raw = getInputStringAny(input, ['command', 'cmd'])?.trim() ?? getTerminalCommand(input)
    if (!raw) return null

    const orchestratedCommands = getOrchestratedTerminalCommands(raw)
    if (orchestratedCommands.length > 0) {
        return orchestratedCommands.join('\n')
    }

    return raw
}

function getTerminalCommandForSummary(input: unknown): string | null {
    const source = getTerminalCommand(input)
    if (source?.includes('tools.exec_command') && isCodexOrchestration(source)
        && (source.length > 16384 || !orchestrationCalls(source).some(call => call[1] === 'exec_command'))) return source
    const raw = getTerminalCommandForDetail(input)
    if (!raw) return null

    // Historical Codex traces can carry malformed nested shell quotes. The
    // display summary may still safely inspect their command text.
    const shell = raw.match(/^(?:\S*\/)?(?:zsh|bash|sh)\s+-lc\s+(['"])([\s\S]*)$/)
    const payload = shell?.[2]?.trim()
    const command = payload && shell ? (payload.endsWith(shell[1]!) ? payload.slice(0, -1) : payload).trim() : raw
    return command.replace(/^bun\s+run\s+--cwd\s+(?:web|hub|cli|shared)\s+(?=(?:test|vitest|jest|typecheck|build)\b)/, 'bun run ')
}

/** Counts only recognized checks; lint is not a type check. */
export function getTerminalVerificationIntent(input: unknown): {
    test: boolean
    typecheck: boolean
    build: boolean
    tracksExitStatus: boolean
} {
    const raw = getTerminalCommandForSummary(input)
    const command = raw && !isCodexOrchestration(raw) ? stripHeredocBodies(raw) : ''
    return {
        test: TEST_COMMAND_RE.test(command),
        typecheck: TYPECHECK_COMMAND_RE.test(command),
        build: BUILD_COMMAND_RE.test(command),
        // An exit code for a shell list/pipeline may only report the final
        // executable. A conjunction cannot succeed after a failed check.
        tracksExitStatus: Boolean(command) && !/[;|\r\n]|\b(?:exit|return)\b/.test(command)
    }
}

/** Presentation only: never apply this to executable or copied command text. */
export function joinTerminalSummaryParts(parts: readonly (string | null | undefined)[]): string {
    return parts
        .map((part) => part?.replace(/^[\s;]+|[\s;]+$/g, '') ?? '')
        .filter(Boolean)
        .join('; ')
}

/** Return one or two meaningful commands, never the complete shell script. */
export function getTerminalCommandSummary(input: unknown): string | null {
    const rawCommand = getTerminalCommandForSummary(input)
    if (!rawCommand || isCodexOrchestration(rawCommand)) return null
    const command = stripHeredocBodies(rawCommand)

    const summaries = command
        .split(/(?:&&|\|\||;|\r?\n)/)
        .map(summarizeTerminalSegment)
        .filter((summary): summary is string => summary !== null)
        .filter((summary, index, values) => values.indexOf(summary) === index)

    if (summaries.length === 0) return null
    const visible = summaries.slice(0, 2)
    const remaining = summaries.length - visible.length
    return joinTerminalSummaryParts([...visible, remaining > 0 ? `+${remaining}` : null])
}

export function getTerminalCommandIntentLabel(
    input: unknown,
    intent: TerminalCommandIntent,
    t?: Translator
): string {
    if (intent.kind === 'read-request') return getTerminalReadRequestLabel(intent, t)
    if (intent.kind === 'search-files' && intent.directory) {
        if (intent.directory === '.') return t ? t('tool.semanticTitle.searchCurrentDirectory') : 'Search current directory'
        return t
            ? t('tool.semanticTitle.searchDirectory', { directory: intent.directory })
            : `Search directory ${intent.directory}`
    }
    const commandSummary = getTerminalCommandSummary(input)
    if (commandSummary && usesTerminalCommandAsLabel(intent)) return commandSummary
    return getTerminalCommandIntentTitle(intent, t)
}

export function getTerminalCommandDisplayTitle(input: unknown, t?: Translator): string | null {
    const intent = getTerminalCommandIntent(input)
    const hint = terminalActivity(input, intent)
    if (hint) return hintText(hint, t)
    const orchestrationTitle = getCodexOrchestrationTitle(input, t)
    if (orchestrationTitle) return orchestrationTitle
    if (intent) {
        const title = getTerminalCommandIntentLabel(input, intent, t)
        if (intent.kind === 'read-request' || intent.kind === 'search-files' && intent.directory) return title
        const detail = getTerminalCommandIntentDetail(intent, t)
        return detail ? `${title} · ${detail}` : title
    }
    return getTerminalCommandSummary(input)
}
