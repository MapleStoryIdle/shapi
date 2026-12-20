import { parseArgs } from 'node:util'
import { CliPluginRequestSchema, type CliPluginRequest, type ApiCliRequest } from '@hapi/protocol/schemas'
import { configuration } from '@/configuration'
import { loadEndpoint } from '@/modules/capabilities/grants'
import { getInvokedCwd } from '@/utils/invokedCwd'
import type { CommandDefinition } from './types'
import { printHapiCliCapabilities } from './capabilities'

export function parsePlugin(args: string[], stdin?: string) {
    const split = args.indexOf('--')
    const { positionals, values } = parseArgs({ args: split < 0 ? args : args.slice(0, split), allowPositionals: true, strict: true, options: {
        json: { type: 'boolean' }, rev: { type: 'string' }, 'input-stdin': { type: 'boolean' },
        origin: { type: 'string' }, offset: { type: 'string' }, intent: { type: 'string', multiple: true }, limit: { type: 'string' }
    } })
    const [op, pluginId, actionId] = positionals
    const single = ['doctor', 'info', 'inspect', 'import', 'refresh'].includes(op)
    const arity = op === 'list' || op === 'discover' ? 1 : op === 'search' || single ? 2 : 3
    if (positionals.length !== arity || split >= 0 && op !== 'run'
        || (op !== 'list' && (values.origin !== undefined || op !== 'discover' && values.offset !== undefined))
        || (op !== 'run' && values.rev !== undefined)
        || (op !== 'run' && op !== 'import' && values['input-stdin'])
        || (op !== 'search' && (values.intent || values.limit !== undefined))) throw Error('Invalid arguments')
    if (op === 'list') return CliPluginRequestSchema.parse({ op, origin: values.origin, offset: Number(values.offset ?? 0) })
    if (op === 'search') return CliPluginRequestSchema.parse({ op, text: pluginId,
        ...(values.intent && { intents: values.intent }), ...(values.limit !== undefined && { limit: Number(values.limit) }) })
    if (op === 'discover') return CliPluginRequestSchema.parse({ op, offset: Number(values.offset ?? 0) })
    if (op === 'import' && values['input-stdin']) {
        if (!stdin || Buffer.byteLength(stdin) > 4096) throw Error('Invalid metadata')
        return CliPluginRequestSchema.parse({ op, pluginId, hints: JSON.parse(stdin) })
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
        if (!commandArgs.length || options.includes('--help')) return console.log(
            'shapi plugin discover [--offset N] | inspect ID | import ID [--input-stdin: {summary,aliases}] (owner review) | refresh ID | list [--origin builtin|external] [--offset N] | search TEXT [--intent TEXT ...] [--limit 1-8] | info ID | doctor ID | help ID ACTION | run ID ACTION --rev N [--json] (--input-stdin | -- ARG...)')
        let request
        try {
            request = parsePlugin(commandArgs, options.includes('--input-stdin') ? await readInput() : undefined)
        } catch {
            process.exitCode = 2
            return console.log(JSON.stringify({ ok: false, code: 'INVALID_INPUT' }))
        }
        await runManaged(request)
    }
}

export async function callManaged(request: CliPluginRequest | ApiCliRequest): Promise<unknown> {
    let dispatched = false
    try {
        const handle = process.env.HAPI_CLI_PLUGIN_HANDLE
        const sessionId = process.env.HAPI_SESSION_ID
        if (!handle || !sessionId) throw Error('Managed session required')
        const { port } = await loadEndpoint(configuration.happyHomeDir)
        dispatched = true
        const res = await fetch('http://127.0.0.1:' + port + '/plugin', {
            method: 'POST', signal: AbortSignal.timeout(22000), redirect: 'error',
            headers: { Authorization: 'Bearer ' + handle, 'Content-Type': 'application/json' },
            body: JSON.stringify({ cwd: getInvokedCwd(), sessionId, request })
        })
        if (!res.ok) throw Error('Runner unavailable')
        return await res.json()
    } catch {
        const uncertain = dispatched && request.op === 'api' && (request.action === 'register'
            || request.action === 'request' && !['GET', 'HEAD'].includes(request.args.method ?? 'GET'))
        return { ok: false, code: uncertain ? 'api_outcome_unknown' : 'NOT_AVAILABLE' }
    }
}

export async function runManaged(request: CliPluginRequest | ApiCliRequest) {
    const result = await callManaged(request)
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) process.exitCode = 1
    console.log(JSON.stringify(result))
}
