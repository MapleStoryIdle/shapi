import { z } from 'zod'

export const memorySearchAliases = {
    mode: 'kind', searchType: 'kind', type: 'kind',
    query: 'text', q: 'text', keywords: 'text', searchText: 'text',
    maxResults: 'limit', count: 'limit', pageSize: 'limit',
    subgoals: 'intents', goals: 'intents', steps: 'intents',
    plugin: 'pluginId', plugin_id: 'pluginId', action: 'actionId', action_id: 'actionId'
} as const

export const databaseAliases = {
    connection: 'connectionId', connection_id: 'connectionId', databaseId: 'connectionId', dbId: 'connectionId',
    tableName: 'table', table_name: 'table', schemaName: 'schema', schema_name: 'schema',
    environment: 'env', database: 'alias', databaseAlias: 'alias',
    query: 'sql', statement: 'sql', sqlQuery: 'sql',
    maxResults: 'maxRows', limit: 'maxRows', rowLimit: 'maxRows'
} as const

export const ticketAliases = {
    ticketId: 'ticket', requestId: 'ticket', connection: 'connectionId', connection_id: 'connectionId'
} as const

const keyForm = (value: string) => value.replace(/[^A-Za-z0-9]/g, '').toLowerCase()

/**
 * Accept a documented alias, then let the canonical strict schema validate the
 * value. If both names are supplied we keep the alias so strict validation
 * rejects the ambiguous request instead of choosing one silently.
 */
export function withInputAliases(schema: z.ZodObject, aliases: Readonly<Record<string, string>>) {
    // MCP advertises a top-level z.preprocess as an empty object. Publish the
    // canonical schema and normalize aliases before validating against it.
    const metadata = z.toJSONSchema(schema, { io: 'input', target: 'draft-7' })
    return z.looseObject({}).check(ctx => {
        const input = ctx.value
        const output = { ...input }
        const byCanonical = new Map<string, string[]>()
        const canonicalNames = [...new Set(Object.values(aliases))]
        for (const source of Object.keys(input)) {
            const targets = [
                ...Object.entries(aliases)
                    .filter(([alias]) => source === alias || keyForm(source) === keyForm(alias))
                    .map(([, canonical]) => canonical),
                ...canonicalNames.filter(canonical => keyForm(source) === keyForm(canonical))
            ]
            for (const canonical of new Set(targets)) {
                const sources = byCanonical.get(canonical) ?? []
                if (!sources.includes(source)) sources.push(source)
                byCanonical.set(canonical, sources)
            }
        }
        for (const [canonical, sources] of byCanonical) {
            // Never pick a winner when two spellings were supplied. Keeping
            // both keys lets strict Zod validation reject the request instead
            // of silently sending an arbitrary value.
            if (sources.length !== 1 || Object.hasOwn(input, canonical)) continue
            const source = sources[0]
            output[canonical] = input[source]
            delete output[source]
        }
        const parsed = schema.safeParse(output)
        if (parsed.success) ctx.value = parsed.data
        else for (const { path, message } of parsed.error.issues) ctx.issues.push({ code: 'custom', path, message, input })
    }).meta(metadata)
}
