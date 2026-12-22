import { DatabaseCallSchema, type DatabaseReply, type DatabaseResult } from '@hapi/protocol/schemas'
import type { createCredentialVault } from '../credentials'

export function databaseTool(id: string) {
    if (id === 'inspect' || id === 'ddl') return 'db_schema'
    if (id === 'execute' || id === 'status') return 'db_query'
    return 'db_' + id
}

function sample(result: DatabaseResult) {
    const { columns, rows } = result
    let bytes = Buffer.byteLength(JSON.stringify(columns))
    const data = []
    for (const row of rows) {
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1
        if (bytes > 12000) break
        data.push(row)
    }
    if (rows.length && !data.length) return { ok: false, code: 'RESULT_TOO_LARGE' } as const
    const truncated = result.truncated || rows.length > data.length
    return { ok: true, data: { columns, rows: data, truncated }, truncated } as const
}

export async function runRead(vault: ReturnType<typeof createCredentialVault>,
    database: (cwd: string, input: unknown, signal: AbortSignal) => Promise<DatabaseReply>,
    project: string, action: string, input: Record<string, unknown>, valid: () => boolean, signal: AbortSignal) {
    // Action selection and project scope are never controlled by the payload.
    if (Object.hasOwn(input, 'action') || input.detail === 'ddl' || action === 'ddl' && Object.hasOwn(input, 'detail')
        || action === 'list' && Object.hasOwn(input, 'connectionId')) {
        return { ok: false, code: 'INVALID_INPUT' } as const
    }
    const { connectionId, ...args } = input
    const checked = DatabaseCallSchema.safeParse({
        selector: {}, ...(connectionId !== undefined && { entryId: connectionId }),
        request: action === 'ddl'
            ? { ...args, action: 'schema', detail: 'ddl' }
            : { ...args, action: action === 'inspect' ? 'schema' : action }
    })
    if (!checked.success) return { ok: false, code: 'INVALID_INPUT' } as const
    const { request, entryId } = checked.data
    if (action === 'inspect' && request.action === 'schema') {
        const { inspectTable } = await import('../database')
        return vault.useDatabase(project, { mcp: true, allowProduction: false, entryId }, async connection => {
            if (!valid()) throw Error('Revoked')
            return sample(await inspectTable(connection, request.table, request.schema, signal))
        })
    }
    const reply = await database(project, checked.data, signal)
    if (!reply.ok) return { ok: false, code: reply.error } as const
    if ('result' in reply) return action === 'ddl'
        ? { ok: true, data: reply.result, truncated: reply.result.truncated } as const
        : sample(reply.result)
    const targets = []
    let bytes = 0
    for (const target of reply.targets) {
        bytes += Buffer.byteLength(JSON.stringify(target)) + 1
        if (bytes > 12000) break
        targets.push(target)
    }
    return { ok: true, targets, truncated: targets.length !== reply.targets.length } as const
}
