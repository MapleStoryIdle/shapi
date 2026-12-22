import { z } from 'zod'

const maxRows = z.number().int().min(1).max(100).optional()
const name = z.string().trim().min(1).max(128).regex(/^[^\u0000-\u001f]+$/)
const metadata = { schema: name.optional(), maxRows }
const query = {
    sql: z.string().trim().min(1).max(16_384),
    params: z.array(z.union([
        z.string().max(4096), z.number().refine(v => !Number.isInteger(v) || Number.isSafeInteger(v)),
        z.boolean(), z.null()
    ])).max(64).optional(),
    maxRows
}
export const DatabaseRequestSchema = z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('tables'), ...metadata }),
    z.strictObject({ action: z.literal('schema'), table: name, detail: z.enum(['indexes', 'ddl']).optional(), ...metadata })
        .refine(r => r.detail !== 'ddl' || r.maxRows === undefined),
    z.strictObject({ action: z.literal('search'), search: name, ...metadata }),
    z.strictObject({ action: z.literal('query'), ...query }),
    z.strictObject({ action: z.literal('explain'), ...query })
])

// Web-only metadata actions. DatabaseRequestSchema is also the MCP tool allowlist.
export const DatabaseWebRequestSchema = z.discriminatedUnion('action', [
    ...DatabaseRequestSchema.options,
    z.strictObject({
        action: z.literal('browse'), search: name.optional(), by: z.enum(['table', 'column']).optional(),
        after: name.optional(), maxRows
    }),
    z.strictObject({ action: z.literal('ddl'), table: name })
])
export type DatabaseWebRequest = z.infer<typeof DatabaseWebRequestSchema>

const cell = z.union([z.string().max(1_048_576), z.number(), z.boolean(), z.null()])
export const DatabaseResultSchema = z.strictObject({
    columns: z.array(z.string().max(256)).max(256),
    rows: z.array(z.array(cell).max(256)).max(100),
    truncated: z.boolean()
}).refine(result => result.rows.every(row => row.length === result.columns.length))

export type DatabaseRequest = z.infer<typeof DatabaseRequestSchema>
export type DatabaseResult = z.infer<typeof DatabaseResultSchema>
