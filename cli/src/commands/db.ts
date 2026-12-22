import { parseArgs } from 'node:util'
import { DatabaseCallSchema, DatabaseReplySchema, type DatabaseCall } from '@hapi/protocol/schemas'
import { configuration } from '@/configuration'
import { getInvokedCwd } from '@/utils/invokedCwd'
import { issueGrant, loadEndpoint } from '@/modules/capabilities/grants'
import { printHapiCliCapabilities } from './capabilities'
import type { CommandDefinition } from './types'

const usage = `shapi db list | tables | schema TABLE | ddl TABLE | search TEXT | query SQL | explain SQL
  --env ENV --database ALIAS --schema NAME --max-rows 1..100
  query/explain: --sql-stdin (instead of SQL), --params JSON
Read only. Selects an authorized database by real working directory.
DDL is non-production only; PostgreSQL returns a reconstructed preview. Other production reads require --env and --database. No automatic retries.`

export function parseDatabaseArgs(args: string[], stdin?: string): DatabaseCall {
    const { positionals: [action, value, ...other], values } = parseArgs({
        args, allowPositionals: true, strict: true, options: {
            env: { type: 'string' }, database: { type: 'string' }, schema: { type: 'string' },
            'max-rows': { type: 'string' }, 'sql-stdin': { type: 'boolean' }, params: { type: 'string' }
        }
    })
    const sql = action === 'query' || action === 'explain'
    if (other.length || (values['sql-stdin'] && (!sql || value !== undefined))
        || (value !== undefined && !sql && action !== 'schema' && action !== 'ddl' && action !== 'search')) throw Error('Invalid arguments')
    return DatabaseCallSchema.parse({
        selector: { alias: values.database, env: values.env },
        request: {
            ...(action === 'ddl' ? { action: 'schema', detail: 'ddl' } : { action }),
            ...(values.schema !== undefined && { schema: values.schema }),
            ...(values['max-rows'] !== undefined && { maxRows: Number(values['max-rows']) }),
            ...(values.params !== undefined && { params: JSON.parse(values.params) as unknown }),
            ...(sql && { sql: values['sql-stdin'] ? stdin : value }),
            ...((action === 'schema' || action === 'ddl') && { table: value }),
            ...(action === 'search' && { search: value })
        }
    })
}

export async function localDatabase(home: string, cwd: string, call: DatabaseCall) {
    const current = await loadEndpoint(home)
    const grant = await issueGrant(home, current, cwd, { database: true, production: true, memory: false }, true)
    try {
        const response = await fetch('http://127.0.0.1:' + current.port + '/db', {
            method: 'POST', body: JSON.stringify(call), redirect: 'error', signal: AbortSignal.timeout(22_000),
            headers: { Authorization: 'Bearer ' + grant.token, 'Content-Type': 'application/json' }
        })
        if (!response.ok) throw Error('Runner unavailable')
        return DatabaseReplySchema.parse(await response.json())
    } finally {
        await grant.remove()
    }
}

async function readSql() {
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of Bun.stdin.stream()) {
        bytes += chunk.length
        if (bytes > 65_536) throw Error('SQL exceeds limit')
        chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks).toString('utf8')
}

export const dbCommand: CommandDefinition = {
    name: 'db', requiresRuntimeAssets: false,
    async run({ commandArgs }) {
        if (commandArgs[0] === '--hapi-help-json') return printHapiCliCapabilities('db')
        if (!commandArgs.length || commandArgs.includes('--help')) return console.log(usage)
        let call: DatabaseCall
        try {
            const stdin = commandArgs.includes('--sql-stdin') ? await readSql() : undefined
            call = parseDatabaseArgs(commandArgs, stdin)
        } catch {
            process.exitCode = 2
            return console.log(JSON.stringify({ ok: false, error: 'db_invalid_request' }))
        }
        const result = await localDatabase(configuration.happyHomeDir, getInvokedCwd(), call)
            .catch(() => ({ ok: false, error: 'runner_unavailable' }))
        if (!result.ok) process.exitCode = 1
        console.log(JSON.stringify(result))
    }
}
