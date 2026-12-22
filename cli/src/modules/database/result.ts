import type { DatabaseResult } from '@hapi/protocol/schemas'
import { DatabaseError } from './error'

// Leave headroom for the RPC envelope. The SQL limit bounds rows at the source;
// this separate budget bounds serialized bytes even for multi-byte strings.
const maxBytes = 1024 * 1000
const secret = /pass(?:word|wd|phrase)|secret|token|credential|api[-_ ]?key|private[-_ ]?key|access[-_ ]?key|authorization|cookie|session[-_ ]?id|密码|密钥|令牌/i
const masked = '[redacted]'
type Cell = DatabaseResult['rows'][number][number]

function cellValue(name: string, value: unknown): Cell {
    if (value == null) return null
    if (secret.test(name)) return masked
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') return Number.isFinite(value) ? value : String(value)
    if (typeof value === 'bigint') return value.toString()
    if (value instanceof Date) return value.toISOString()
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[binary]'
    if (typeof value === 'string') {
        if (value.length > maxBytes) throw new DatabaseError('db_result_too_large')
        if (!/^\s*[\[{]/.test(value) || !secret.test(value)) return value
        try {
            value = JSON.parse(value) as unknown
        } catch {
            return masked
        }
    }
    return JSON.stringify(value, (key, field: unknown) =>
        secret.test(key) ? masked : typeof field === 'bigint' ? field.toString() : field)
}

export function formatRows(source: Record<string, unknown>[], maxRows: number): DatabaseResult {
    const columns = Object.keys(source[0] ?? {})
    if (columns.length > 256 || columns.some(name => name.length > 256)) {
        throw new DatabaseError('db_result_too_large')
    }
    const result: DatabaseResult = { columns, rows: [], truncated: source.length > maxRows }
    let size = Buffer.byteLength(JSON.stringify(result))
    for (let i = 0; i < Math.min(source.length, maxRows); i++) {
        const row: Cell[] = []
        size += 3
        for (const column of columns) {
            const value = cellValue(column, source[i][column])
            size += 1 + Buffer.byteLength(JSON.stringify(value))
            if (size > maxBytes) {
                if (!result.rows.length) throw new DatabaseError('db_result_too_large')
                return { ...result, truncated: true }
            }
            row.push(value)
        }
        result.rows.push(row)
    }
    return result
}
