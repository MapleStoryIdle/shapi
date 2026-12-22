import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { DatabaseWebRequestSchema, type DatabaseWebRequest, type DatabaseResult } from '@hapi/protocol/schemas'
import { DatabaseError } from './error'
import { ddlResult } from './ddl'
import { formatRows } from './result'
import { checkedWrite } from './write'
import { inspection } from './inspect'
import { buildStatement } from './statement'

export { DatabaseError }

export type DatabaseConnection = {
    driver: 'mysql' | 'postgres'
    host: string
    port: number
    database: string
    username: string
    password: string
    tls: boolean
    mysqlPin?: string
}

const timeout = 15_000
let active = 0

function open(c: DatabaseConnection, path?: string) {
    if (path) {
        return new Bun.SQL({ adapter: 'mysql', path, database: c.database, username: c.username,
            password: c.password, max: 1, connectionTimeout: 5, bigint: true })
    }
    // Bun 1.3: tls:true alone negotiates TLS but does not require certificate
    // validation. Pass verify-full via the URL, actual credentials as options only.
    return new Bun.SQL(`${c.driver}://localhost/shapi?sslmode=${c.tls ? 'verify-full' : 'disable'}`, {
        adapter: c.driver, hostname: c.host, port: c.port, database: c.database,
        username: c.username, password: c.password, max: 1, connectionTimeout: 5, bigint: true
    })
}

function isTimeout(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false
    return ('code' in error && (error.code === '57014' || error.code === 'ERR_POSTGRES_CONNECTION_TIMEOUT'))
        || ('errno' in error && error.errno === 3024)
}

// One connection per request: no session state, stale password or pooled grant
// survives revocation. Reserve it for the entire transaction, including rollback.
export async function runDatabase(connection: DatabaseConnection, request: DatabaseWebRequest, signal?: AbortSignal): Promise<DatabaseResult> {
    const checked = DatabaseWebRequestSchema.safeParse(request)
    if (!checked.success || Buffer.byteLength(JSON.stringify(checked.data)) > 65_536) {
        throw new DatabaseError('db_invalid_request')
    }
    const ddl = checked.data.action === 'ddl' || checked.data.action === 'schema' && checked.data.detail === 'ddl'
    const maxRows = checked.data.action === 'ddl' ? 1 : checked.data.maxRows ?? 100
    const statement = buildStatement(connection, checked.data)
    return read(connection, statement, maxRows, ddl, signal)
}

export function inspectTable(connection: DatabaseConnection, table: string, schema?: string, signal?: AbortSignal) {
    return read(connection, inspection(connection.driver, connection.database, table, schema), 100, false, signal)
}

function read(connection: DatabaseConnection, statement: ReturnType<typeof buildStatement>, maxRows: number, ddl: boolean, signal?: AbortSignal) {
    return withConnection(connection, async tx => {
        if (connection.driver === 'mysql') await tx.unsafe('SET SESSION MAX_EXECUTION_TIME = 15000')
        if (ddl && connection.driver === 'mysql') {
            // Use doubled quotes so CONNECTION options can be distinguished from quoted text.
            await tx.unsafe("SET SESSION sql_mode = 'NO_BACKSLASH_ESCAPES', sql_quote_show_create = 1")
        }
        await tx.unsafe('START TRANSACTION READ ONLY')
        if (connection.driver === 'postgres') await tx.unsafe('SET LOCAL statement_timeout = 15000')
        signal?.throwIfAborted()
        const rows = await tx.unsafe<Record<string, unknown>[]>(statement.text, statement.params)
        await tx.unsafe('ROLLBACK')
        return ddl ? ddlResult(connection.driver, rows[0]) : formatRows(rows, maxRows)
    }, signal)
}

// Called only by the owner decision handler, never DatabaseCallSchema or db_query.
// Autocommit a single statement. A lost reply after dispatch has unknown outcome.
export function executeApprovedWrite(connection: DatabaseConnection, input: string, allowed: () => boolean) {
    const sql = checkedWrite(input)
    return withConnection(connection, async (tx, current) => {
        if (connection.driver === 'postgres') {
            await tx.unsafe('SET statement_timeout = 15000')
            await tx.unsafe('SET search_path = public')
        } else {
            await tx.unsafe('SET SESSION lock_wait_timeout = 10, innodb_lock_wait_timeout = 10')
        }
        if (!current() || !allowed()) throw new DatabaseError('db_unavailable')
        const result = await tx.unsafe(sql)
        return typeof result.count === 'number' && Number.isSafeInteger(result.count) && result.count >= 0
            ? result.count : undefined
    })
}

type Client = ReturnType<typeof open>
type Reserved = Awaited<ReturnType<Client['reserve']>>
async function withConnection<T>(connection: DatabaseConnection, run: (tx: Reserved, current: () => boolean) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    if (active >= AGENT_REQUEST_LIMIT) throw new DatabaseError('db_busy')
    active++
    let db: ReturnType<typeof open> | undefined
    let tunnel: { path: string; close(): Promise<void> } | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    let connected = false
    let current = true
    async function execute(client: Client) {
        const tx = await client.reserve()
        try {
            connected = true
            return await run(tx, () => current)
        } finally { tx.release() }
    }
    try {
        if (connection.mysqlPin !== undefined) {
            if (!connection.tls || connection.driver !== 'mysql') throw new DatabaseError('db_unavailable')
            const { pinnedSocket } = await import('./pinnedMysql')
            tunnel = await pinnedSocket(connection, connection.mysqlPin)
        }
        signal?.throwIfAborted()
        db = open(connection, tunnel?.path)
        return await Promise.race([
            execute(db),
            new Promise<never>((_, reject) => {
                abort = () => reject(new DatabaseError('db_unavailable'))
                signal?.addEventListener('abort', abort, { once: true })
                timer = setTimeout(() => reject(new DatabaseError('db_timeout')), timeout)
            })
        ])
    } catch (error) {
        if (error instanceof DatabaseError) throw error
        if (isTimeout(error)) throw new DatabaseError('db_timeout')
        throw new DatabaseError(connected ? 'db_query_failed' : 'db_unavailable')
    } finally {
        if (abort) signal?.removeEventListener('abort', abort)
        current = false
        clearTimeout(timer)
        // On any failure (including timeout) disconnect, aborting the transaction.
        await db?.close({ timeout: 0 }).catch(() => undefined)
        await tunnel?.close().catch(() => undefined)
        active--
    }
}
