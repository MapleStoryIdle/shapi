import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import type { CodeNavigation } from '@hapi/protocol/schemas'
import { Query, type Request } from './query'
import { javaNavigation } from './java'
import { scriptNavigation } from './javascript'

let active = 0

export async function navigateSource(root: string, request: Request): Promise<CodeNavigation> {
    if (active >= AGENT_REQUEST_LIMIT) return { resolution: 'partial', targets: [] }
    active++
    try {
        const query = new Query(root, request)
        const file = await query.load(request.path)
        if (!file) return { resolution: 'partial', targets: [] }
        if (file.version !== request.sourceVersion) return { resolution: 'stale', targets: [] }
        const at = file.tokens.findIndex(t => t.line === request.line && t.column === request.column && t.word === request.name)
        if (at < 0) return query.result()
        if (file.path.endsWith('.java')) await javaNavigation(query, file, at)
        else if (/\.[cm]?[tj]sx?$/.test(file.path)) await scriptNavigation(query, file, at)
        return query.result()
    } finally {
        active--
    }
}
