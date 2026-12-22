function unquoteShellToken(token: string): string {
    const first = token[0]
    const last = token[token.length - 1]
    if (token.length >= 2 && (first === "'" || first === '"') && last === first) {
        return token.slice(1, -1)
    }
    return token
}

export function safeHost(value: string): string | null {
    let host = unquoteShellToken(value).trim()
    if (!host || /[\s`$<>|;&/?#]/.test(host)) return null
    if (host.includes('@')) host = host.slice(host.lastIndexOf('@') + 1)
    if (!host || host.length > 253 || !/^[A-Za-z0-9_.:[\]-]+$/.test(host)) return null
    return host
}

const SSH_OPTIONS_WITH_VALUE = new Set([
    '-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-P', '-Q', '-R', '-S', '-W', '-w'
])
const TRANSFER_OPTIONS_WITH_VALUE = new Set([
    ...SSH_OPTIONS_WITH_VALUE,
    '--exclude', '--filter', '--include', '--password-file', '--rsync-path', '--rsh'
])

export function getSshHost(args: string[]): { host: string | null; hostIndex: number; port: string | null } {
    let port: string | null = null
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        if (arg === '-p') {
            const value = args[index + 1]
            port = value && /^\d{1,5}$/.test(value) ? value : null
            index += 1
            continue
        }
        const inlinePort = arg.match(/^-p(\d{1,5})$/)?.[1]
        if (inlinePort) {
            port = inlinePort
            continue
        }
        if (SSH_OPTIONS_WITH_VALUE.has(arg)) {
            index += 1
            continue
        }
        if (arg === '--') index++
        else if (arg.startsWith('-')) continue

        const host = safeHost(args[index] ?? '')
        if (!host) return { host: null, hostIndex: index, port }
        const withPort = port ? `${host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host}:${port}` : host
        return { host: withPort, hostIndex: index, port }
    }
    return { host: null, hostIndex: -1, port }
}

export function getRemoteSpec(value: string): { host: string; path: string } | null {
    const token = unquoteShellToken(value)
    if (/^[a-zA-Z]:[\\/]/.test(token) || token.includes('://')) return null
    const match = token.match(/^(?:([^@/:]+)@)?(\[[0-9a-fA-F:]+\]|[^/:]+):(.+)$/)
    if (!match) return null
    const host = safeHost(match[2] ?? '')
    if (!host) return null
    return { host, path: match[3] ?? '' }
}

export function getTransferOperands(args: string[]): string[] {
    const operands: string[] = []
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!
        if (arg === '--') {
            operands.push(...args.slice(index + 1))
            break
        }
        if (arg !== '-p' && TRANSFER_OPTIONS_WITH_VALUE.has(arg)) {
            index += 1
            continue
        }
        if (/^--(?:exclude|filter|include|password-file|rsync-path|rsh)=/.test(arg)) continue
        if (arg.startsWith('-')) continue
        operands.push(arg)
    }
    return operands
}

export function decodeJsStringLiteral(literal: string): string | null {
    if (literal.startsWith('"')) {
        try {
            const parsed = JSON.parse(literal)
            return typeof parsed === 'string' ? parsed : null
        } catch {
            return null
        }
    }
    if (literal.startsWith('`') && literal.endsWith('`') && !literal.includes('${')) {
        return literal.slice(1, -1).replace(/\\`/g, '`').replace(/\\n/g, '\n')
    }
    if (!literal.startsWith("'") || !literal.endsWith("'")) return null

    return literal
        .slice(1, -1)
        .replace(/\\(['\\])/g, '$1')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
}

/**
 * Codex Desktop records its orchestration wrapper as one `exec` tool call.
 * Recover only literal nested terminal commands; never show the surrounding
 * JavaScript or its arguments in the compact activity list.
 */
export function getOrchestratedTerminalCommands(raw: string): string[] {
    if (!/\btools\.exec_command\s*\(/.test(raw)) return []

    const commands: string[] = []
    const fieldPattern = /(?:\bcmd\b|["']cmd["'])\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)\s*(?=[,}])/g
    for (const match of raw.matchAll(fieldPattern)) {
        const command = decodeJsStringLiteral(match[1]!)?.trim()
        if (!command || commands.includes(command)) continue
        commands.push(command)
    }
    return commands
}

export function isCodexOrchestration(raw: string): boolean {
    const source = raw.replace(/^(?:\s*\/\/[^\n]*(?:\n|$))*/, '').trimStart()
    return /^(?:(?:const|let|var|await)\b|(?:tools|functions)\s*(?:\.|\[)|Promise\s*\.|(?:text|image|store)\s*\()/.test(source)
        || /\bALL_TOOLS\b/.test(source)
}

const terminals = new Set(['Bash', 'CodexBash', 'exec_command', 'shell_command', 'run_shell_command', 'shell', 'exec'])
export function isRemoteTerminal(name: string) { return terminals.has(name) }
export type RemoteTarget = {
    host: string
    executable: string
    mode: 'connect' | 'execute' | 'transfer'
    activity?: 'logs' | 'disk' | 'memory'
}

function target(tokens: string[], depth: number): RemoteTarget | null {
    let i = 0
    while (tokens[i] && /^(?:[a-zA-Z_]\w*=|(?:sudo|env|command|exec)$)/.test(tokens[i]!)) i++
    const executable = tokens[i]?.split('/').pop()
    if (!executable) return null
    const args = tokens.slice(i + 1)
    if (depth === 0 && /^(?:ba|z)?sh$/.test(executable) && /^-l?c$/.test(args[0] ?? '')) {
        return inspectShell(args[1] ?? '', 1)
    }
    if (executable === 'ssh') {
        const { host, hostIndex } = getSshHost(args)
        if (!host || args.slice(0, hostIndex).some(arg => /^-(?:G|V|Q|O)$/.test(arg))) return null
        const command = args.slice(hostIndex + 1).join(' ').trim()
        const activity = /^(?:sudo\s+)?(?:journalctl\b|(?:tail|cat|less)\s+.*(?:\.log\b|\/log\/))/.test(command)
            ? 'logs' : /^df\b/.test(command) ? 'disk' : /^free\b/.test(command) ? 'memory' : undefined
        return { host, executable, mode: command ? 'execute' : 'connect', activity }
    }
    if (executable !== 'scp' && executable !== 'sftp' && executable !== 'rsync') return null
    const operands = getTransferOperands(args)
    const host = operands.map(getRemoteSpec).find(Boolean)?.host ??
        (executable === 'sftp' ? safeHost(operands[0] ?? '') : null)
    return host ? { host, executable, mode: 'transfer' } : null
}

// Inspect executable positions only. Never evaluate expansions, read SSH config,
// scan tool output, or treat quoted examples / heredoc bodies as invocations.
function inspectShell(command: string, depth = 0): RemoteTarget | null {
    let words: string[] = []
    let word = '', quote = ''
    for (let i = 0; i <= command.length; i++) {
        const c = command[i] ?? '\n'
        if (c === '\\' && quote !== "'") {
            const next = command[++i]
            if (next && next !== '\n') word += next
        } else if (quote) {
            if (c === quote) quote = ''
            else word += c
        } else if (c === "'" || c === '"') {
            quote = c
        } else if ((!word && c === '#') || (c === '<' && command[i + 1] === '<')) {
            if (word) words.push(word)
            return target(words, depth)
        } else if (/[\s;&|]/.test(c)) {
            if (word) words.push(word)
            word = ''
            if (c === '\n' || c === ';' || c === '|' || c === '&') {
                const hit = target(words, depth)
                if (hit) return hit
                words = []
            }
        } else word += c
    }
    return null
}

export function remoteCommand(name: string, input: unknown): RemoteTarget | null {
    if (!isRemoteTerminal(name)) return null
    const args = input as { command?: unknown; cmd?: unknown } | null
    const value = typeof input === 'string' ? input : args?.command ?? args?.cmd
    if (Array.isArray(value)) {
        if (value.length > 128 || !value.every(v => typeof v === 'string' && v.length <= 8192)) return null
        return target(value, 0)
    }
    if (typeof value !== 'string') return null
    const command = value.slice(0, 8192)
    if (!/\b(?:ssh|scp|sftp|rsync)\b/.test(command)) return null
    if ((name === 'exec' || name === 'CodexBash') && isCodexOrchestration(command)) {
        for (const literal of getOrchestratedTerminalCommands(command)) {
            const hit = inspectShell(literal)
            if (hit) return hit
        }
        return null
    }
    return inspectShell(command)
}
