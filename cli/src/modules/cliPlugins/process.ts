import { spawn } from 'node:child_process'
import { copyFile, chmod, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { hashFile } from './discovery'

// Probe and execute the same private verified copy. A changed source never replaces it mid-call.
export async function snapshot(source: string, path: string, expected: string) {
    const tmp = path + '.' + randomUUID()
    try {
        await copyFile(source, tmp)
        if (await hashFile(tmp) !== expected) throw Error('Source changed')
        await chmod(tmp, 0o500)
        await rename(tmp, path)
    } finally {
        await unlink(tmp).catch(() => {})
    }
}

// Bound a single response, not the CLI's own query or pagination parameters.
export const maxCliOutputBytes = 1024 * 1024

// Error streams can contain credentials, log lines and customer data. Only
// classify a bounded prefix; never forward the excerpt or use it as a hint.
function diagnose(text: string) {
    // Native plugins are expected to keep their stderr safe, but some SHAPI
    // plugins return a structured `{status: ...}` error there. Classify those
    // stable statuses too so callers can explain the failure without exposing
    // the original response (which may contain credentials or customer data).
    if (/not logged in|auth login|unauthenticated|unauthorized|bad credentials|HTTP 401\b|token expired|authentication_error|invalidaccesskey|invalidsecuritytoken|expiredtoken|profilenotfound|请先登录|未登录/i.test(text))
        return { reason: 'AUTH_REQUIRED', message: 'CLI 未登录或登录已失效，请核对本机登录授权。' }
    if (/forbidden|permission denied|permission_denied|access denied|insufficient scope|nopermission|无权限|权限不足/i.test(text))
        return { reason: 'PERMISSION_DENIED', message: 'CLI 或服务拒绝访问，请核对账号权限。' }
    if (/module not found|modulenotfounderror|command not found|executable file not found|missing dependency|未安装/i.test(text))
        return { reason: 'DEPENDENCY_MISSING', message: 'CLI 缺少依赖，请检查 Runner 上的安装和路径。' }
    if (/missing config|config(?:uration)? (?:file )?not found|not_configured|invalid_config|配置不存在|未配置/i.test(text))
        return { reason: 'CONFIG_MISSING', message: 'CLI 未找到配置，请核对配置目录或登录授权。' }
    if (/unknown command|no such command|invalid choice|未知命令/i.test(text))
        return { reason: 'COMMAND_UNSUPPORTED', message: '当前 CLI 可能不支持此命令，请核对版本。' }
    if (/unknown flag|unrecognized arguments|invalid argument|missing required|the following arguments are required|参数错误/i.test(text))
        return { reason: 'INVALID_ARGUMENTS', message: 'CLI 参数未通过校验，请核对命令帮助。' }
    if (/timed out|connection refused|network is unreachable|network_error|no such host|网络不可达/i.test(text))
        return { reason: 'NETWORK', message: 'CLI 无法连接目标服务，请检查网络。' }
    if (/DMS_ERROR:[A-Za-z]/i.test(text))
        return { reason: 'DMS_API_ERROR', message: 'DMS 接口失败，请检查 DMS 权限或库管控模式。' }
    return undefined
}

export class CliExecutionError extends Error {
    constructor(readonly code: 'PLUGIN_TIMEOUT' | 'RESULT_TOO_LARGE' | 'PLUGIN_EXITED' | 'SOURCE_UNAVAILABLE' | 'INVALID_OUTPUT',
        readonly exitCode?: number, readonly diagnostic?: ReturnType<typeof diagnose>) {
        super(code)
        // Exit codes are not portable across providers. An error also does
        // not establish that a potentially mutating command had no effect.
        if (diagnostic) return
        if (code === 'PLUGIN_EXITED') {
            this.diagnostic = { reason: 'UNCLASSIFIED_EXIT', message: '无法确定退出原因。用 shapi plugin help ID ACTION 核对参数和登录要求。写操作先核实结果，不要自动重试。' }
        } else if (code === 'PLUGIN_TIMEOUT') {
            this.diagnostic = { reason: code, message: '执行超时。只读查询可缩小范围；写操作先核实结果，不要自动重试。' }
        } else if (code === 'RESULT_TOO_LARGE') {
            this.diagnostic = { reason: code, message: '结果过大。只读查询请分页或缩小范围；写操作先核实结果，不要自动重试。' }
        }
    }
}

export function execute(path: string, args: string[], signal: AbortSignal, timeout: number, env?: Record<string, string>, cwd = dirname(path)) {
    signal.throwIfAborted()
    const probe = timeout <= 3000
    return new Promise<string>((resolve, reject) => {
        const child = spawn(path, args, {
            cwd, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
            env: { PATH: '/usr/bin:/bin', LANG: 'C', ...env }
        })
        let failure: CliExecutionError | undefined
        function stop(reason: 'PLUGIN_TIMEOUT' | 'RESULT_TOO_LARGE' | 'SOURCE_UNAVAILABLE') {
            if (failure) return
            failure = new CliExecutionError(reason)
            if (child.pid) {
                try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
            }
        }
        const onAbort = () => stop('SOURCE_UNAVAILABLE')
        const timer = setTimeout(() => stop('PLUGIN_TIMEOUT'), timeout)
        signal.addEventListener('abort', onAbort, { once: true })
        const chunks: Buffer[] = []
        let out = 0
        let err = 0
        child.stdout.on('data', (chunk: Buffer) => {
            if ((out += chunk.length) > (probe ? 65_536 : maxCliOutputBytes)) stop('RESULT_TOO_LARGE')
            else chunks.push(chunk)
        })
        let diagnostic = ''
        child.stderr.on('data', (chunk: Buffer) => {
            if (err < 8192) diagnostic += chunk.subarray(0, 8192 - err).toString('utf8')
            err += chunk.length
            if (probe && err > 8192) stop('RESULT_TOO_LARGE')
        })
        child.once('error', () => { failure ??= new CliExecutionError('SOURCE_UNAVAILABLE') })
        child.once('close', code => {
            clearTimeout(timer)
            signal.removeEventListener('abort', onAbort)
            if (failure || code !== 0) reject(failure ?? new CliExecutionError('PLUGIN_EXITED', code ?? undefined,
                diagnose(diagnostic) ?? diagnose(Buffer.concat(chunks, Math.min(8192, out)).toString('utf8'))))
            else resolve(Buffer.concat(chunks).toString('utf8'))
        })
    })
}
