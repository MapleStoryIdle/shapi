import { PipelineReadRequestSchema, type PipelineCardProvider, type PipelineReadResponse, type ApiRequest } from './schemas'
import { parseCliJson } from './cliRedaction'

const MAX_BODY_BYTES = 1_048_576

export function isYunxiaoMemberSearch(input: ApiRequest): boolean {
    return input.service === 'yunxiao' && input.method === 'POST'
        && /^\/oapi\/v1\/platform(?:\/organizations\/[\w-]{1,128})?\/members:search$/.test(input.path)
}

export function approvedPipelineOrigin(value: string, provider: PipelineCardProvider, allowlist = process.env.SHAPI_PIPELINE_ALLOWED_ORIGINS): string | null {
    try {
        const url = new URL(value)
        if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
        if (!['https:', 'http:'].includes(url.protocol)) return null
        if (provider === 'github' || provider === 'cnb') {
            const official = provider === 'github' ? 'https://api.github.com' : 'https://api.cnb.cool'
            return url.origin === official ? official : null
        }
        const permitted = provider === 'gitlab' ? 'https://gitlab.com' : 'https://openapi-rdc.aliyuncs.com'
        return url.origin === permitted || (allowlist ?? '').split(',').map(origin => origin.trim()).includes(url.origin)
            ? url.origin : null
    } catch {
        return null
    }
}

function supportedPath(provider: PipelineCardProvider, path: string): boolean {
    if (provider === 'github') {
        return path === '/user' || /^\/repos\/[\w.-]+\/[\w.-]+\/actions\/runs(?:\/\d{1,24}(?:\/jobs)?)?$/.test(path)
    }
    if (provider === 'cnb') {
        return path === '/user/whoami' || /^\/[\w.-]+(?:\/[\w.-]+)+\/-\/build\/(?:logs|status\/[\w.-]+)$/.test(path)
    }
    if (provider === 'gitlab') {
        return path === '/api/v4/user' ||
            /^\/api\/v4\/projects\/[A-Za-z0-9_.%~-]+\/(?:pipelines(?:\/\d{1,24}(?:\/jobs)?)?|merge_requests\/[1-9]\d{0,15}\/pipelines|repository\/branches\/[A-Za-z0-9_.%~!'()+-]+|repository\/commits\/[0-9a-f]{7,39}|repository\/commits\/[0-9a-f]{40,64}\/statuses)$/.test(path)
    }
    return /^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/pipelines(?:\/\d{1,24}(?:\/runs(?:\/\d{1,24})?)?)?$/.test(path) ||
        /^\/oapi\/v1\/codeup(?:\/organizations\/[\w-]+)?\/repositories\/[A-Za-z0-9_.%~-]+\/commits\/[0-9a-f]{40,64}\/statuses$/.test(path)
}

// Yunxiao authorizes operations with the configured token. Keep the credential
// on the OpenAPI origin and bind explicit organization selectors to the connection.
// Global endpoints (e.g. /platform/user) and Region URLs have no organization segment.
function yunxiaoPath(input: ApiRequest, organizationId?: string | null) {
    const { path } = input
    if (!/^\/oapi\/[\w-]+\/[\w-]+(?:\/|$)/.test(path) || path.includes('//')) return
    if (input.method === 'HEAD' && input.body !== undefined) return
    let decoded: string
    try { decoded = decodeURIComponent(path) } catch { return }
    if (/[\\\x00-\x1f\x7f]|%(?:25|2e|2f|5c)/i.test(decoded) || decoded.split('/').some(part => part === '..' || part === '.')) return
    // Hub supplies the connection binding. Runner separately validates the
    // transport and exact path, without having access to workspace settings.
    if (organizationId !== undefined) {
        const org = /^\/oapi\/[^/]+\/[^/]+\/organizations\/([^/]+)/i.exec(decoded)?.[1]
        if (org && org !== organizationId) return
        if (input.query?.organizationId !== undefined && String(input.query.organizationId) !== organizationId) return
        if (input.body && typeof input.body === 'object' && 'organizationId' in input.body
            && input.body.organizationId !== organizationId) return
    }
    return path
}

export function inheritedPath(provider: PipelineCardProvider, input: ApiRequest, organizationId?: string | null) {
    if (provider !== 'gitlab' && provider !== 'yunxiao') return
    if (input.service !== provider || input.ticket !== undefined) return
    const method = input.method ?? 'GET'
    const write = method !== 'GET'
    if (!write && input.body !== undefined) return
    if (Object.keys(input.query ?? {}).some(k => /^(?:_?method|.*method.?override|private_token|access_token|api_key|authorization|sudo)$/i.test(k))) return
    if (provider === 'yunxiao') return yunxiaoPath(input, organizationId)
    const path = '/api/v4' + input.path
    if (!write && supportedPath(provider, path)) return path
    const mr = /^\/projects\/(?:[1-9]\d*|[\w-][\w.-]*(?:%2[fF][\w-][\w.-]*)+)\/merge_requests(?:\/([1-9]\d*)(?:\/(diffs|approvals|discussions|merge))?)?$/.exec(input.path)
    if (!mr) return
    if (!write) return mr[2] !== 'merge' ? path : undefined
    if (!input.body || typeof input.body !== 'object' || Array.isArray(input.body) || input.query) return
    if (method === 'POST' && !mr[1]) return path
    if (method === 'PUT' && mr[1]) {
        if (!mr[2]) return path
        if (mr[2] === 'merge' && 'sha' in input.body && typeof input.body.sha === 'string'
            && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(input.body.sha)) return path
    }
    return undefined
}

export async function readPipelineApi(
    input: unknown,
    fetcher: typeof fetch = globalThis.fetch,
    allowlist?: string
): Promise<PipelineReadResponse> {
    const parsed = PipelineReadRequestSchema.safeParse(input)
    if (!parsed.success) return { status: 400 }
    // Login references are only executable on the selected Runner, never by HTTP fallback.
    if ('githubAccount' in parsed.data) return { status: 403 }
    const { provider, origin, token, trigger, path, query, inherited } = parsed.data
    const approved = approvedPipelineOrigin(origin, provider, allowlist)
    const allowedWrite = provider === 'gitlab'
        ? /^\/api\/v4\/projects\/[A-Za-z0-9_.%~-]+\/pipeline$/.test(path) && !trigger?.source && !trigger?.branchMode
        : /^\/oapi\/v1\/flow(?:\/organizations\/[\w-]+)?\/pipelines\/\d{1,24}\/runs$/.test(path) && Boolean(trigger?.source)
    if (!approved || ((provider === 'github' || provider === 'cnb') && (trigger || inherited))) return { status: 403 }
    if (inherited) {
        if (trigger || query || inheritedPath(provider, inherited) !== path) return { status: 403 }
    } else if (trigger ? !allowedWrite || Boolean(query) : !supportedPath(provider, path)) return { status: 403 }
    const url = new URL(path, approved)
    if (url.origin !== approved) return { status: 403 }
    // Disallow percent-decoded traversal/control bytes even inside an encoded project segment.
    try {
        const decoded = decodeURIComponent(path)
        if (url.pathname !== path || decoded.split('/').some(segment => segment === '..' || segment === '.')
            || /[\\\x00-\x1f\x7f]/.test(decoded)) return { status: 403 }
    } catch { return { status: 400 } }
    const params = new URLSearchParams(query)
    for (const [key, value] of Object.entries(inherited?.query ?? {})) params.set(key, String(value))
    url.search = params.toString()
    try {
        const body = trigger ? JSON.stringify(provider === 'gitlab' ? { ref: trigger.branch } : {
            params: JSON.stringify({
                runningBranchs: { [trigger.source!]: trigger.branch },
                ...(trigger.branchMode ? { branchModeBranchs: [trigger.branch] } : {})
            })
        }) : JSON.stringify(inherited?.body)
        const response = await fetcher(url, {
            method: trigger ? 'POST' : inherited?.method ?? 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
            ...(body ? { body } : {}),
            headers: {
                accept: 'application/json',
                ...(provider === 'github' || provider === 'cnb'
                    ? { Authorization: 'Bearer ' + token, 'User-Agent': 'SHAPI-Pipelines' }
                    : { [provider === 'gitlab' ? 'PRIVATE-TOKEN' : 'x-yunxiao-token']: token }),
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
            json += decoder.decode()
            return { status: response.status, body: json ? (inherited ? parseCliJson(json) : JSON.parse(json) as unknown) : null }
        } finally {
            void reader.cancel().catch(() => {})
        }
    } catch {
        // Never include the request URL, headers, or upstream error body in the result.
        return { status: 502 }
    }
}
