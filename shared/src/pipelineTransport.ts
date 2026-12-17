import { PipelineReadRequestSchema, type PipelineProvider, type PipelineReadResponse } from './schemas'

const MAX_BODY_BYTES = 1_048_576

export function approvedPipelineOrigin(value: string, provider: PipelineProvider, allowlist = process.env.SHAPI_PIPELINE_ALLOWED_ORIGINS): string | null {
    try {
        const url = new URL(value)
        if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
        if (!['https:', 'http:'].includes(url.protocol)) return null
        const permitted = provider === 'gitlab' ? 'https://gitlab.com' : 'https://openapi-rdc.aliyuncs.com'
        return url.origin === permitted || (allowlist ?? '').split(',').map(origin => origin.trim()).includes(url.origin)
            ? url.origin : null
    } catch {
        return null
    }
}

function supportedPath(provider: PipelineProvider, path: string): boolean {
    if (provider === 'gitlab') {
        return path === '/api/v4/user' ||
            /^\/api\/v4\/projects\/[A-Za-z0-9_.%~-]+\/(?:pipelines(?:\/\d{1,24}(?:\/jobs)?)?|repository\/commits\/[0-9a-f]{40,64}\/statuses)$/.test(path)
    }
    return /^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/pipelines(?:\/\d{1,24}(?:\/runs(?:\/\d{1,24})?)?)?$/.test(path) ||
        /^\/oapi\/v1\/codeup(?:\/organizations\/[\w-]+)?\/repositories\/[A-Za-z0-9_.%~-]+\/commits\/[0-9a-f]{40,64}\/statuses$/.test(path)
}

export async function readPipelineApi(
    input: unknown,
    fetcher: typeof fetch = globalThis.fetch,
    allowlist?: string
): Promise<PipelineReadResponse> {
    const parsed = PipelineReadRequestSchema.safeParse(input)
    if (!parsed.success) return { status: 400 }
    const { provider, origin, path, query, token, trigger } = parsed.data
    const approved = approvedPipelineOrigin(origin, provider, allowlist)
    const allowedWrite = provider === 'gitlab'
        ? /^\/api\/v4\/projects\/[A-Za-z0-9_.%~-]+\/pipeline$/.test(path) && !trigger?.source && !trigger?.branchMode
        : /^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/pipelines\/\d{1,24}\/runs$/.test(path) && Boolean(trigger?.source)
    if (!approved || (trigger ? !allowedWrite || Boolean(query) : !supportedPath(provider, path))) return { status: 403 }
    const url = new URL(path, approved)
    // Disallow percent-decoded traversal/control bytes even inside an encoded project segment.
    try {
        const decoded = decodeURIComponent(path)
        if (url.pathname !== path || decoded.split('/').some(segment => segment === '..' || segment === '.')
            || /[\\\x00-\x1f\x7f]/.test(decoded)) return { status: 403 }
    } catch { return { status: 400 } }
    url.search = new URLSearchParams(query).toString()
    try {
        const body = trigger ? JSON.stringify(provider === 'gitlab' ? { ref: trigger.branch } : {
            params: JSON.stringify({
                runningBranchs: { [trigger.source!]: trigger.branch },
                ...(trigger.branchMode ? { branchModeBranchs: [trigger.branch] } : {})
            })
        }) : undefined
        const response = await fetcher(url, {
            method: trigger ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
            ...(body ? { body } : {}),
            headers: {
                accept: 'application/json',
                [provider === 'gitlab' ? 'PRIVATE-TOKEN' : 'x-yunxiao-token']: token,
                ...(body ? { 'Content-Type': 'application/json' } : {})
            }
        })
        const reader = response.body?.getReader()
        if (!response.ok || !reader) {
            void reader?.cancel().catch(() => {})
            return { status: response.status }
        }
        const decoder = new TextDecoder()
        let size = 0
        let json = ''
        try {
            for (;;) {
                const next = await reader.read()
                if (next.done) break
                size += next.value.byteLength
                if (size > MAX_BODY_BYTES) return { status: 502 }
                json += decoder.decode(next.value, { stream: true })
            }
            return { status: response.status, body: JSON.parse(json + decoder.decode()) as unknown }
        } finally {
            void reader.cancel().catch(() => {})
        }
    } catch {
        // Never include the request URL, headers, or upstream error body in the result.
        return { status: 502 }
    }
}
