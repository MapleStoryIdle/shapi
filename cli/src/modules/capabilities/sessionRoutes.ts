import { z } from 'zod'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { CapabilityHitSchema, type CapabilityHit } from '@hapi/protocol/schemas'
import type { Grant } from './grants'

type Direct = { kind: 'shapi'; tool: string; arguments?: { kind: 'knowledge' } | { detail: 'ddl' | 'indexes' } }
const reads = new Set(['list', 'tables', 'schema', 'search', 'query', 'explain', 'ddl', 'inspect'])

// Only adapt discovery results in the managed MCP response. Standalone CLI
// consumers and explicit help/run requests retain the original command surface.
export function sessionRoutes(items: CapabilityHit[], grant: Pick<Grant, 'database' | 'memory'>, disabled: ReadonlySet<string>) {
    const output: (CapabilityHit | Direct)[] = []
    const hits = new Map<string, Set<string>>()
    for (const item of items) {
        if (item.kind !== 'cli' || item.origin !== 'external') continue
        const actions = hits.get(item.pluginId) ?? new Set<string>()
        actions.add(item.actionId)
        hits.set(item.pluginId, actions)
    }
    // A weak indexes hit must not hide a higher-ranked table structure hit.
    // DDL is different: the index only admits it on an explicit definition request.
    const schemaActions = items.flatMap(i => i.kind === 'cli' && i.origin === 'builtin' && i.pluginId === 'db'
        && ['ddl', 'schema', 'inspect'].includes(i.actionId) ? [i.actionId] : [])
    const detailed = schemaActions.includes('ddl') || schemaActions[0] === 'inspect'
    for (const item of items) {
        if (item.kind === 'cli-profile') {
            // Avoid repeating the product card. Preserve grants for actions that
            // did not receive their own exact hit; profiles are not executable.
            const visible = hits.get(item.pluginId)
            if (!visible || item.authorizedActions.some(id => !visible.has(id))) output.push(item)
            continue
        }
        if (item.kind === 'cli' && item.origin === 'builtin') {
            if (grant.database && item.pluginId === 'db' && reads.has(item.actionId)) {
                if (detailed && item.actionId === 'schema') continue
                const detail = item.actionId === 'ddl' ? 'ddl' : item.actionId === 'inspect' ? 'indexes' : undefined
                const tool = detail ? 'db_schema' : 'db_' + item.actionId
                if (!disabled.has(tool)) output.push({ kind: 'shapi', tool, ...(detail && { arguments: { detail } }) })
                continue
            }
            if (grant.memory && item.pluginId === 'memory' && item.actionId === 'search') {
                if (!disabled.has('memory_search')) {
                    output.push({ kind: 'shapi', tool: 'memory_search', arguments: { kind: 'knowledge' } })
                }
                continue
            }
        }
        output.push(item)
    }
    // Schema/search aliases and overlapping knowledge hints must not
    // advertise the same MCP route twice. Keep DDL and index requests distinct.
    const direct = new Set<string>()
    return output.filter(hit => {
        if (hit.kind !== 'shapi') return true
        const key = hit.tool + ':' + (hit.arguments && 'detail' in hit.arguments ? hit.arguments.detail : '')
        if (direct.has(key)) return false
        direct.add(key)
        return true
    })
}

const search = z.looseObject({ ok: z.literal(true), items: z.array(CapabilityHitSchema).max(8) })

export function routeSearchReply(reply: CallToolResult, grant: Pick<Grant, 'database' | 'memory'>, disabled: ReadonlySet<string>): CallToolResult {
    const first = reply.content[0]
    if (reply.isError || reply.content.length !== 1 || first?.type !== 'text') return reply
    let decoded: unknown
    try { decoded = JSON.parse(first.text) } catch { return reply }
    const result = search.safeParse(decoded)
    if (!result.success) return reply
    const items = sessionRoutes(result.data.items, grant, disabled)
    return { ...reply, content: [{ ...first, text: JSON.stringify({ ...result.data, items }) }] }
}
