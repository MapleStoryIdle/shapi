import { parseArgs } from 'node:util'
import { CliPluginRequestSchema, MemorySearchLimitSchema, type CliPluginRequest, type ApiCliRequest } from '@hapi/protocol/schemas'
import { configuration } from '@/configuration'
import { pluginLookup } from '@/modules/capabilities/apiGuides'
import { loadEndpoint, RunnerProbeError } from '@/modules/capabilities/grants'
import { getInvokedCwd } from '@/utils/invokedCwd'
import type { CommandDefinition } from './types'
import { printHapiCliCapabilities } from './capabilities'

export function parsePlugin(args: string[], stdin?: string) {
    const split = args.indexOf('--')
    const { positionals, values } = parseArgs({ args: split < 0 ? args : args.slice(0, split), allowPositionals: true, strict: true, options: {
        json: { type: 'boolean' }, rev: { type: 'string' }, 'input-stdin': { type: 'boolean' },
        origin: { type: 'string' }, offset: { type: 'string' }, intent: { type: 'string', multiple: true }, limit: { type: 'string' },
        diagnostics: { type: 'boolean' }, 'profile-rev': { type: 'string' }
    } })
    const [verb, pluginId, actionId] = positionals
    // A plugin name alone asks for its catalog, never a guessed action or a binary probe.
    const op = verb === 'help' && positionals.length === 2 ? 'info' : verb
    const edit = op === 'review' || op === 'update' || op === 'routing'
    const single = edit || ['doctor', 'info', 'inspect', 'import', 'refresh'].includes(op)
    const arity = op === 'list' || op === 'discover' ? 1 : op === 'search' || single ? 2 : 3
    if (positionals.length !== arity || split >= 0 && op !== 'run'
        || (op !== 'list' && (values.origin !== undefined || op !== 'discover' && values.offset !== undefined))
        || (!edit && (values['profile-rev'] !== undefined || op !== 'run' && values.rev !== undefined))
        || (!edit && op !== 'run' && op !== 'import' && values['input-stdin'])
        || (op !== 'search' && (values.intent || values.limit !== undefined || values.diagnostics))) throw Error('Invalid arguments')
    if (op === 'list') return CliPluginRequestSchema.parse({ op, origin: values.origin, offset: Number(values.offset ?? 0) })
    if (op === 'search') return CliPluginRequestSchema.parse({ op, text: pluginId,
        ...(values.intent && { intents: values.intent }),
        // Same bounded shortlist as memory_search. Validate before capping (no fractions or arbitrary large values).
        ...(values.limit !== undefined && { limit: Math.min(3, MemorySearchLimitSchema.unwrap().parse(Number(values.limit))) }),
        ...(values.diagnostics && { diagnostics: true }) })
    if (op === 'discover') return CliPluginRequestSchema.parse({ op, offset: Number(values.offset ?? 0) })
    if (edit || op === 'import' && values['input-stdin']) {
        if (!values['input-stdin'] || !stdin || Buffer.byteLength(stdin) > 4096) throw Error('Invalid metadata')
        const data: unknown = JSON.parse(stdin)
        return CliPluginRequestSchema.parse({ op, pluginId,
            ...(values.rev !== undefined && { expectedRevision: Number(values.rev) }),
            ...(values['profile-rev'] !== undefined && { expectedProfileRevision: Number(values['profile-rev']) }),
            ...(op === 'review' ? { review: data } : op === 'routing' ? { routing: data } : { hints: data }) })
    }
    if (single) return CliPluginRequestSchema.parse({ op, pluginId })
    if (op === 'help') return CliPluginRequestSchema.parse({ op, pluginId, actionId })
    if (split >= 0) {
        if (values['input-stdin'] || stdin !== undefined) throw Error('Choose one input source')
        return CliPluginRequestSchema.parse({ op, pluginId, actionId, revision: Number(values.rev), input: { argv: args.slice(split + 1) } })
    }
    if (op !== 'run' || !values['input-stdin'] || !stdin || Buffer.byteLength(stdin) > 65536) throw Error('Input required')
    return CliPluginRequestSchema.parse({ op, pluginId, actionId, revision: Number(values.rev), input: JSON.parse(stdin) })
}

export async function readInput() {
    const parts: Buffer[] = []
    let bytes = 0
    for await (const chunk of Bun.stdin.stream()) {
        if ((bytes += chunk.length) > 65536) throw Error('Input too large')
        parts.push(Buffer.from(chunk))
    }
    return Buffer.concat(parts).toString('utf8')
}

export const pluginCommand: CommandDefinition = {
    name: 'plugin', requiresRuntimeAssets: false,
    async run({ commandArgs }) {
        if (commandArgs[0] === '--hapi-help-json') return printHapiCliCapabilities('plugin')
        const split = commandArgs.indexOf('--')
        const options = split < 0 ? commandArgs : commandArgs.slice(0, split)
        const bareHelp = split < 0 && options[0] === 'help' && options.slice(1).every(arg => arg === '--json')
        if (!commandArgs.length || options.includes('--help') || bareHelp) {
            const usage = 'shapi plugin help [ID [ACTION]] [--json]   ID lists actions; ID ACTION shows revision and inputs.\n' +
                'shapi plugin search TEXT [--intent TEXT ...] [--limit 1-8, capped at 3] [--diagnostics]\n' +
                'shapi plugin run ID ACTION --rev N [--json] (--input-stdin | -- ARG...)\n' +
                'shapi plugin discover [--offset N] | inspect ID | import ID [--input-stdin: {summary,aliases}] (immediate registration) | refresh ID | list [--origin builtin|external] [--offset N] | info ID | doctor ID\n' +
                'shapi plugin review ID --input-stdin --rev N --profile-rev N   {fingerprint, discoveryChecked:true, regressionChecked:true} after checking discovery and regressions; no grant changes.\n' +
                'shapi plugin update ID --input-stdin [--rev N] [--profile-rev N]   {summary?, aliases?}\n' +
                'shapi plugin routing ID --input-stdin [--rev N] [--profile-rev N]  {keywords?, environment?, recommended?, replacement?}\n' +
                'Discovery metadata only. Omitted fields are preserved; arrays replace; JSON null resets the selected section.'
            return console.log(options.includes('--json') ? JSON.stringify({ ok: true, usage }) : usage)
        }
        let request
        try {
            request = parsePlugin(commandArgs, options.includes('--input-stdin') ? await readInput() : undefined)
        } catch {
            process.exitCode = 2
            const op = commandArgs[0]
            if (op === 'update' || op === 'routing') return console.log(JSON.stringify({
                ok: false, code: 'INVALID_INPUT',
                message: 'Provide a nonempty discovery metadata patch via --input-stdin, or JSON null to reset.',
                expected: op === 'update' ? ['summary', 'aliases'] : ['keywords', 'environment', 'recommended', 'replacement'],
                example: op === 'update' ? { aliases: ['Build history'] } : { keywords: ['Build history'] }
            }))
            if (commandArgs[0] === 'search') return console.log(JSON.stringify({
                ok: false, code: 'INVALID_INPUT', message: 'Check search arguments. Text and intents cannot be blank.',
                expected: ['text (1-512)', '--intent (1-100, up to 3)', '--limit (integer 1-8, capped at 3)'],
                example: 'shapi plugin search "测试日志 auditStatus=-2" --limit 3'
            }))
            if (op === 'run') {
                const [, pluginId, actionId] = options
                const target = CliPluginRequestSchema.safeParse({ op: 'help', pluginId, actionId })
                const missing = []
                if (!options.some(arg => arg === '--rev' || arg.startsWith('--rev='))) missing.push('--rev')
                if (!options.includes('--input-stdin') && split < 0) missing.push('--input-stdin or -- ARG...')
                return console.log(JSON.stringify({
                    ok: false, code: 'INVALID_INPUT', executed: false, missing,
                    message: 'No command ran. Check plugin help for the current revision and input format. For typed actions pass JSON on stdin ({} if no inputs); for native actions use -- before literal arguments.',
                    ...(target.success && { nextLookup: pluginLookup(pluginId, actionId) })
                }))
            }
            return console.log(JSON.stringify({
                ok: false,
                code: 'INVALID_INPUT',
                message: 'Invalid plugin arguments. Check shapi plugin --help for the requested operation. Do not guess parameters.'
            }))
        }
        await runManaged(request)
    }
}

export async function callManaged(request: CliPluginRequest | ApiCliRequest, expectedScope?: string): Promise<unknown> {
    let dispatched = false
    const unavailable = (message: string) => ({ ok: false, code: 'NOT_AVAILABLE', message })
    try {
        const handle = process.env.HAPI_CLI_PLUGIN_HANDLE
        const sessionId = process.env.HAPI_SESSION_ID
        if (!handle || !sessionId) return unavailable('Run inside the original Runner-managed SHAPI session. No session binding was supplied.')
        const { port, scope } = await loadEndpoint(configuration.happyHomeDir)
        if (expectedScope && scope !== expectedScope) return unavailable('Runner binding changed. Reopen the managed session.')
        dispatched = true
        const res = await fetch('http://127.0.0.1:' + port + '/plugin', {
            method: 'POST', signal: AbortSignal.timeout(22000), redirect: 'error',
            headers: { Authorization: 'Bearer ' + handle, 'Content-Type': 'application/json' },
            body: JSON.stringify({ cwd: getInvokedCwd(), sessionId, request })
        })
        if (res.status === 400) {
            const error: unknown = await res.json()
            if (error && typeof error === 'object' && 'ok' in error && error.ok === false
                && 'code' in error && error.code === 'INVALID_INPUT') return error
        }
        if (res.status === 401 || res.status === 403) return unavailable('Runner rejected the local session. Check the managed session binding.')
        if (!res.ok) throw Error('Runner unavailable')
        const result: unknown = await res.json()
        if (result && typeof result === 'object' && 'code' in result && result.code === 'NOT_AVAILABLE' && !('message' in result)) {
            return { ...result, message: 'This SHAPI route is unavailable for this session. For reads, use another verified native tool if permitted. Do not guess parameters or retry uncertain writes.' }
        }
        return result
    } catch (error) {
        if (!dispatched && error instanceof RunnerProbeError) {
            const nextLookup = request.op === 'run' || request.op === 'help' ? pluginLookup(request.pluginId, request.actionId)
                : request.op === 'info' ? pluginLookup(request.pluginId) : undefined
            return { ...unavailable('Cannot verify this SHAPI route from the current sandbox. No request sent. If available, use memory_search for documentation and plugin_read for supported reads. Do not retry writes or change sandbox permissions.'),
                executed: false, nextLookup }
        }
        const uncertain = dispatched && request.op === 'api' && (request.action === 'register'
            || request.action === 'request' && !['GET', 'HEAD'].includes(request.args.method ?? 'GET'))
        if (uncertain) return { ok: false, code: 'api_outcome_unknown' }
        if (dispatched && request.op === 'run' && request.pluginId === 'automation' && ['create', 'manage'].includes(request.actionId)) {
            return { ok: false, code: 'ACTION_OUTCOME_UNKNOWN', message: 'No Runner reply. Check automation list before any retry.' }
        }
        if (dispatched && request.op === 'configureLogs') {
            return { ok: false, code: 'ACTION_OUTCOME_UNKNOWN', message: 'No Runner reply. Check log sources before any retry.' }
        }
        if (dispatched && (request.op === 'review' || request.op === 'update' || request.op === 'routing')) {
            return { ok: false, code: 'ACTION_OUTCOME_UNKNOWN', message: 'No Runner reply. Check shapi plugin info ' + request.pluginId + ' before any retry.' }
        }
        return unavailable(dispatched ? 'No valid reply from the local Runner. Do not retry writes.'
            : 'Local Runner endpoint unavailable. Check whether the Runner is running.')
    }
}

export async function runManaged(request: CliPluginRequest | ApiCliRequest) {
    const result = await callManaged(request)
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) process.exitCode = 1
    console.log(JSON.stringify(result))
}
