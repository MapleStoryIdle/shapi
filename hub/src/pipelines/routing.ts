import type { GitPushReceipt, PipelineCardProvider, PipelineConnection } from '@hapi/protocol/schemas'

type Target = Pick<GitPushReceipt, 'host' | 'project'>

// Git destinations select an existing grant, never an API origin.
function hostOf(conn: PipelineConnection) {
    if (conn.provider === 'github') return 'github.com'
    if (conn.provider === 'cnb') return 'cnb.cool'
    return conn.gitHost ?? (conn.provider === 'yunxiao' ? '' : new URL(conn.baseUrl).host)
}

function scopeOf(conn: PipelineConnection) {
    const scope = conn.scope ?? ''
    return conn.provider === 'github' ? scope.toLowerCase() : scope
}

export function connectionConflict(connections: PipelineConnection[], input: PipelineConnection) {
    const others = connections.filter(c => c.provider !== input.provider || c.slot !== input.slot)
    return others.length >= 24 || others.some(c => c.provider === input.provider &&
        hostOf(c) === hostOf(input) && scopeOf(c) === scopeOf(input))
}

export function matchConnections(connections: PipelineConnection[], git: Target) {
    const selected = new Map<PipelineCardProvider, PipelineConnection>()
    const host = git.host.toLowerCase()
    for (const provider of ['gitlab', 'github', 'cnb', 'yunxiao'] as const) {
        let best = -1
        let match: PipelineConnection | undefined
        const project = provider === 'github' ? git.project.toLowerCase() : git.project
        for (const conn of connections) {
            if (conn.provider !== provider) continue
            const domain = hostOf(conn)
            if (domain) {
                if (domain !== host && !(provider === 'github' && host === 'ssh.github.com')) continue
            } else if (host !== 'codeup.aliyun.com' && host !== 'codeup-ssh.aliyun.com' &&
                host !== new URL(conn.baseUrl).host && !selected.has('gitlab')) continue
            const scope = scopeOf(conn)
            const group = scope.endsWith('/*')
            if (scope && (group ? !project.startsWith(scope.slice(0, -1)) : scope !== project)) continue
            const score = (scope ? group ? scope.length : 2048 : 0) * 2 + Number(!!domain)
            if (score > best) {
                best = score
                match = conn
            } else if (score === best) match = undefined
        }
        // Don't fall back to a broader credential if a specific rule was paused.
        if (match && match.cardEnabled !== false) selected.set(provider, match)
    }
    return selected
}
