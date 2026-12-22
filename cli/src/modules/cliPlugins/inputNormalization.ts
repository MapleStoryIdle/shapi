/**
 * Normalize only unambiguous, documented input aliases before a plugin action
 * is validated. Values are never coerced and unknown fields are retained so
 * the caller receives a useful diagnostic instead of a guessed request.
 */
export type ActionInputField = {
    name: string
    type: 'enum' | 'text' | 'integer' | 'boolean' | 'any' | 'json'
    required: boolean
    values?: string[]
    min?: number
    max?: number
}

export type NormalizedActionInput = {
    input: Record<string, unknown>
    aliases: { from: string; to: string }[]
    unknown: string[]
    conflicts: string[]
}

const semanticAliases: Record<string, string> = {
    query: 'text', q: 'text', keyword: 'text', keywords: 'text', searchtext: 'text', question: 'text',
    statement: 'sql', sqlquery: 'sql', sqltext: 'sql',
    maxresults: 'limit', count: 'limit', pagesize: 'limit',
    rowlimit: 'maxRows', rows: 'maxRows',
    mode: 'kind', searchtype: 'kind',
    subgoals: 'intents', goals: 'intents', steps: 'intents',
    plugin: 'pluginId', capability: 'pluginId',
    action: 'actionId', operationid: 'actionId',
    connection: 'connectionId', databaseid: 'connectionId', dbid: 'connectionId',
    tablename: 'table', schemaname: 'schema', environment: 'environment', env: 'environment',
    business: 'business', biz: 'business', businessname: 'business',
    database: 'alias', databasealias: 'alias', db: 'alias',
    service: 'source', servicename: 'source', logsource: 'source',
    context: 'scenario', case: 'scenario', trace: 'traceId', requestid: 'traceId',
    minutes: 'lastMinutes', windowminutes: 'lastMinutes', sinceminutes: 'lastMinutes',
    configuration: 'config', schedule: 'config', rule: 'config',
    previewid: 'planId',
    confirm: 'confirmation', confirmed: 'confirmation',
    taskid: 'id', automationid: 'id',
    mailbox: 'account', email: 'account', messageid: 'message', mailid: 'message',
    branchname: 'branch', repo: 'project', repository: 'project',
    platform: 'provider', flowid: 'pipelineId', flowname: 'pipelineName', pipelinerunid: 'runId',
    mergerequest: 'mr', mergerequestid: 'mr', mrid: 'mr', iid: 'mr',
    commit: 'sha', commitsha: 'sha',
    show: 'display', includehistory: 'display'
}

const keyForm = (value: string) => value.replace(/[^A-Za-z0-9]/g, '').toLowerCase()

function targetFor(key: string, fields: readonly ActionInputField[]) {
    const direct = fields.find(field => field.name === key || keyForm(field.name) === keyForm(key))
    if (direct) return direct.name
    const alias = semanticAliases[keyForm(key)]
    return alias && fields.some(field => field.name === alias) ? alias : undefined
}

export function normalizeActionInput(input: Record<string, unknown>, fields: readonly ActionInputField[]): NormalizedActionInput {
    const normalized: Record<string, unknown> = {}
    const aliases: { from: string; to: string }[] = []
    const unknown: string[] = []
    const conflicts: string[] = []
    const recognized = new Map<string, { key: string; value: unknown }[]>()
    for (const [key, value] of Object.entries(input)) {
        const target = targetFor(key, fields)
        if (!target) {
            normalized[key] = value
            unknown.push(key)
            continue
        }
        const entries = recognized.get(target) ?? []
        entries.push({ key, value })
        recognized.set(target, entries)
    }
    for (const [target, entries] of recognized) {
        if (entries.length !== 1) {
            for (const { key, value } of entries) normalized[key] = value
            conflicts.push(entries.map(entry => entry.key).join('/') + '/' + target)
            continue
        }
        const [{ key, value }] = entries
        normalized[target] = value
        if (key !== target) aliases.push({ from: key, to: target })
    }
    return { input: normalized, aliases, unknown, conflicts }
}

function validField(field: ActionInputField, value: unknown) {
    if (field.type === 'any') return true
    if (field.type === 'json') return typeof value === 'string' || (value !== null && typeof value === 'object' && !Array.isArray(value))
    if (field.type === 'text') return typeof value === 'string' && !value.includes('\0')
    if (field.type === 'integer') return typeof value === 'number' && Number.isSafeInteger(value)
        && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max)
    if (field.type === 'boolean') return typeof value === 'boolean'
    return typeof value === 'string' && !!field.values?.includes(value)
}

function exampleValue(field: ActionInputField): unknown {
    if (field.type === 'enum') return field.values?.[0] ?? 'value'
    if (field.type === 'integer') return field.min ?? 1
    if (field.type === 'boolean') return false
    return '...'
}

export function describeActionInput(pluginId: string, actionId: string, input: Record<string, unknown>, fields: readonly ActionInputField[], normalized: NormalizedActionInput) {
    const missing = fields.filter(field => field.required && normalized.input[field.name] === undefined).map(field => field.name)
    const invalid = fields.filter(field => normalized.input[field.name] !== undefined && !validField(field, normalized.input[field.name]))
        .map(field => field.name)
    const expected = fields.map(field => `${field.name}${field.required ? ' (required)' : ''}`)
    const aliases = Array.from(new Set([
        ...actionInputAliases(fields),
        ...normalized.aliases.map(alias => `${alias.from}→${alias.to}`)
    ])).slice(0, 16)
    const reasons = [
        missing.length && `missing: ${missing.join(', ')}`,
        invalid.length && `invalid: ${invalid.join(', ')}`,
        normalized.unknown.length && `unknown: ${normalized.unknown.join(', ')}`,
        normalized.conflicts.length && `conflicting aliases: ${normalized.conflicts.join(', ')}`
    ].filter(Boolean).join('; ') || 'the supplied values do not match the declared types'
    const example = Object.fromEntries(fields.filter(field => field.required).map(field => [field.name, exampleValue(field)]))
    return {
        valid: !missing.length && !invalid.length && !normalized.unknown.length && !normalized.conflicts.length,
        message: `Invalid parameters for ${pluginId}.${actionId}: ${reasons}. Use only the listed canonical names; do not guess or retry with different values.`,
        expected,
        aliases,
        received: Object.keys(input),
        example
    }
}

export function actionInputAliases(fields: readonly ActionInputField[]) {
    return fields.flatMap(field => Object.entries(semanticAliases)
        .filter(([, target]) => target === field.name)
        .map(([from]) => `${from}→${field.name}`)).slice(0, 16)
}
