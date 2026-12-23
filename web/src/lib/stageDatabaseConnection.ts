import { CredentialInputSchema, isProductionCredential } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { sealCredential } from './sealCredential'

const keys: Record<string, string> = {
    '主机': 'host', '地址': 'host', '端口': 'port', '用户名': 'username', user: 'username',
    '密码': 'password', '数据库名': 'database', '库名': 'database', '别名': 'alias', '环境': 'env',
    '驱动': 'driver', '类型': 'driver'
}

// Parse one URL or one flat Spring-style block. Do not merge multiple targets
// or treat arbitrary YAML/quoted terminal output as instructions.
function fields(config: string) {
    const values = new Map<string, string>()
    function put(key: string, value: string) {
        if (values.has(key)) throw Error('Duplicate field')
        values.set(key, value)
    }
    for (const raw of config.split('\n')) {
        const line = raw.trim()
        if (!line || /^(?:```(?:ya?ml)?|(?:spring\.)?datasource:)$/i.test(line)) continue
        if (/^(jdbc:)?(?:mysql|postgres(?:ql)?):\/\//i.test(line)) {
            put('url', line)
            continue
        }
        const match = /^(?:spring\.datasource\.)?([\p{L}_-]+)\s*[:=：]\s*(.+)$/u.exec(line)
        if (!match) throw Error('Invalid connection line')
        const name = match[1]!.toLowerCase()
        const key = keys[name] ?? name
        if (!['url', 'host', 'port', 'username', 'password', 'database', 'driver', 'alias', 'env', 'tls'].includes(key)) {
            throw Error('Unknown field')
        }
        put(key, match[2]!.replace(/^(['"])(.*)\1$/, '$2'))
    }
    const source = values.get('url')
    if (source) {
        const url = new URL(source.replace(/^jdbc:/i, ''))
        if (url.hash || !url.pathname.startsWith('/') || url.pathname.slice(1).includes('/')) throw Error('Invalid URL')
        put('driver', url.protocol.slice(0, -1))
        put('host', url.hostname.replace(/^\[|\]$/g, ''))
        put('database', decodeURIComponent(url.pathname.slice(1)))
        if (url.port) put('port', url.port)
        if (url.username) put('username', decodeURIComponent(url.username))
        if (url.password) put('password', decodeURIComponent(url.password))
        for (const [key, value] of url.searchParams) {
            if (key === 'user' || key === 'password') put(key === 'user' ? 'username' : key, value)
            if (key.toLowerCase() === 'usessl') put('tls', value)
            if (key === 'sslmode') put('tls', value === 'disable' ? 'false' : 'true')
        }
    }
    return Object.fromEntries(values)
}

export async function stageConnection(api: ApiClient, sessionId: string, config: string, temporary = false): Promise<{ error: string } | { ticket: string }> {
    let params: Record<string, string>
    try {
        params = fields(config)
    } catch {
        return { error: '配置格式不明确，请只提供一个连接' }
    }
    const { host, database, username, password, env = 'dev', alias = database, tls = 'true' } = params
    const driver = params.driver?.toLowerCase().replace(/^postgresql$/, 'postgres')
    if (!driver || !host || !database || !alias || !username || !password || !/^(true|false)$/i.test(tls)) {
        return { error: '请检查驱动、地址、库名和账号配置' }
    }
    if (isProductionCredential(env, alias) || isProductionCredential(host, database)) return { error: temporary ? 'MCP 不允许查询生产库' : 'MCP 不允许添加生产库' }
    const { session } = await api.getSession(sessionId)
    const { machineId, path } = session.metadata ?? {}
    if (!machineId || !path || session.id !== sessionId) return { error: '当前会话没有项目目录或 Runner' }
    const parsed = CredentialInputSchema.safeParse({
        kind: 'database', plugin: 'database', driver, host, database, username, password, alias, env,
        port: Number(params.port ?? (driver === 'mysql' ? 3306 : 5432)), tls: tls.toLowerCase() === 'true',
        production: false, projects: temporary ? [] : [{ root: path, alias, isDefault: false, expiresAt: null }]
    })
    if (!parsed.success) return { error: '请检查数据库配置' }
    if (temporary) {
        const binding = { sessionId, directory: path }
        const { temporary: challenge } = await api.mcpSettings(machineId, { action: 'prepareTemporaryDatabase', ...binding })
        const unavailable = { error: '请检查 Runner 连接和临时数据库 MCP 开关' }
        if (!challenge) return unavailable
        const envelope = await sealCredential(challenge.publicKey, 0, parsed.data, challenge.ticket)
        if (envelope.action !== 'save') return unavailable
        const { ticket } = await api.mcpSettings(machineId, {
            action: 'stageTemporaryDatabase', ...binding, ticket: challenge.ticket, envelope
        })
        return ticket === challenge.ticket ? { ticket } : unavailable
    }
    const vault = await api.credentialAction(machineId, { action: 'status' })
    if (!vault.ok) return { error: '凭据库不可用' }
    const envelope = await sealCredential(vault.publicKey, vault.revision, parsed.data)
    if (envelope.action !== 'save') throw Error('Invalid envelope')
    const { ticket } = await api.mcpSettings(machineId, { action: 'stageDatabase', directory: path, envelope })
    if (!ticket) return { error: '请检查 Runner 连接、MCP 总开关和 db_add_connection 开关' }
    return { ticket }
}
