import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import chalk from 'chalk'
import { initializeToken } from '@/ui/tokenInit'
import { HAPI_SESSION_ID_ENV } from '@/agent/hapiSessionEnv'
import {
    PingPeerError,
    exitCodeForPingPeerError,
    formatPeerSessionsList,
    listPeerSessions,
    peerListFetchLimit,
    pingPeer,
    type PeerMessagePreview
} from '@/modules/pingPeer/pingPeer'
import type { CommandDefinition } from './types'
import { printHapiCliCapabilities } from './capabilities'

export type ParsedPingPeerArgs = {
    help: boolean
    list: boolean
    sessionIdPrefix?: string
    message?: string
    messageFile?: string
    waitActiveSecs?: number
}

function showHelp(): void {
    console.log(`
${chalk.bold('shapi ping-peer')} - 唤醒（如需要）并向同一 Hub 的另一个会话发送消息

${chalk.bold('Usage:')}
  shapi ping-peer <session-id-prefix> <message-text>
  shapi ping-peer <session-id-prefix> --message-file <path>
  shapi ping-peer --list

${chalk.bold('Machine-readable contract:')}
  输入是同一 namespace 下唯一的会话 ID 或前缀；输出仅表示投递结果。
  不支持通过参数指定 Hub 主机，始终使用 HAPI_API_URL / 当前登录配置。
  也可传入 [title](/sessions/<id>) 或 Copy-reference 文本；多个引用会拒绝执行。
  发送必须在交互式终端核对收件会话和正文，并逐条确认。
  SHAPI Agent 会话只能用 --list 查看列表，不能发送消息。

${chalk.bold('Options:')}
  --list                 列出最近活跃会话（只读）
  --message-file <path>  从文件读取消息
  --wait <seconds>       等待被唤醒会话激活的最长时间，默认 60
`)
}

/** 解析 ping-peer 参数；单独导出以便其他 CLI 前端和自动化复用。 */
export function parsePingPeerArgs(args: string[]): ParsedPingPeerArgs {
    const result: ParsedPingPeerArgs = { help: false, list: false }
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!
        if (arg === '--help' || arg === '-h') {
            result.help = true
        } else if (arg === '--list') {
            result.list = true
        } else if (arg === '--message-file' || arg.startsWith('--message-file=')) {
            const value = arg === '--message-file' ? args[++i] : arg.slice('--message-file='.length)
            if (!value) throw new PingPeerError('bad_args', '--message-file requires a path')
            result.messageFile = value
        } else if (arg === '--wait' || arg.startsWith('--wait=')) {
            const value = arg === '--wait' ? args[++i] : arg.slice('--wait='.length)
            if (!value) throw new PingPeerError('bad_args', '--wait requires seconds')
            result.waitActiveSecs = Number(value)
        } else if (arg.startsWith('-')) {
            throw new PingPeerError('bad_args', `unexpected flag: ${arg}`)
        } else if (!result.sessionIdPrefix) {
            result.sessionIdPrefix = arg
        } else if (result.message === undefined) {
            result.message = arg
        } else {
            throw new PingPeerError('bad_args', `unexpected arg: ${arg}`)
        }
    }
    if (result.waitActiveSecs !== undefined && (!Number.isFinite(result.waitActiveSecs) || result.waitActiveSecs <= 0)) {
        throw new PingPeerError('bad_args', '--wait must be a positive number of seconds')
    }
    if (result.list && (result.sessionIdPrefix || result.message || result.messageFile)) {
        throw new PingPeerError('bad_args', '--list cannot be combined with a target session or message')
    }
    return result
}

async function readMessage(parsed: ParsedPingPeerArgs): Promise<string> {
    if (parsed.messageFile === undefined) return parsed.message ?? ''
    if (parsed.message !== undefined) {
        throw new PingPeerError('bad_args', 'provide a message argument or --message-file, not both')
    }
    return await readFile(parsed.messageFile, 'utf8')
}

function envWaitActiveSecs(): number | undefined {
    const raw = process.env.HAPI_WAIT_ACTIVE_SECS
    if (!raw) return undefined
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) {
        throw new PingPeerError('bad_args', 'HAPI_WAIT_ACTIVE_SECS must be a positive number')
    }
    return value
}

async function confirmSend(preview: PeerMessagePreview): Promise<boolean> {
    const prompt = createInterface({ input: process.stdin, output: process.stderr })
    try {
        // JSON escapes terminal control characters supplied by the name or message.
        console.error(JSON.stringify(preview, null, 4))
        const answer = await prompt.question('Send this message? [y/N] ')
        return answer.trim().toLowerCase() === 'y'
    } finally {
        prompt.close()
    }
}

export async function handlePingPeerCommand(args: string[]): Promise<void> {
    if (args.length === 1 && args[0] === '--hapi-help-json') {
        printHapiCliCapabilities('ping-peer')
        return
    }
    const parsed = parsePingPeerArgs(args)
    if (parsed.help) {
        showHelp()
        return
    }

    if (parsed.list) {
        await initializeToken()
        const maxRows = 30
        const sessions = await listPeerSessions({ limit: peerListFetchLimit(maxRows) })
        console.log(formatPeerSessionsList(sessions, { maxRows, hasMore: sessions.length > maxRows }))
        return
    }

    if (!parsed.sessionIdPrefix) {
        showHelp()
        throw new PingPeerError('bad_args', 'missing session id; usage: shapi ping-peer <session-id> <message>')
    }
    if (process.env[HAPI_SESSION_ID_ENV]?.trim() || !process.stdin.isTTY || !process.stderr.isTTY || parsed.messageFile === '-') {
        throw new PingPeerError('not_approved', 'Agents cannot send messages to other SHAPI sessions. Send the message yourself in the target chat or a separate interactive terminal.')
    }
    const message = await readMessage(parsed)
    if (!message) {
        throw new PingPeerError('bad_args', 'missing message; provide an argument or --message-file')
    }

    await initializeToken()
    const result = await pingPeer({
        sessionIdPrefix: parsed.sessionIdPrefix,
        message,
        confirmSend,
        waitActiveSecs: parsed.waitActiveSecs ?? envWaitActiveSecs(),
        onProgress: (line) => console.log(`shapi ping-peer: ${line}`)
    })
    console.log(chalk.green(`shapi ping-peer: OK - delivered to ${result.sessionId}`))
}

export const pingPeerCommand: CommandDefinition = {
    name: 'ping-peer',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        try {
            await handlePingPeerCommand(commandArgs)
        } catch (error) {
            if (error instanceof PingPeerError) {
                console.error(chalk.red('shapi ping-peer:'), error.message)
                process.exit(exitCodeForPingPeerError(error))
            }
            console.error(chalk.red('shapi ping-peer:'), error instanceof Error ? error.message : 'Unknown error')
            process.exit(1)
        }
    }
}
