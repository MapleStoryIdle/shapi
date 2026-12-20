import type { ApiClient } from '@/api/client'

// Standalone imperatives only. Quoted logs, examples and connectivity questions
// are not authority to create a credential. Keep the normal send path synchronous.
const command = /^(?:(?:请|麻烦)?(?:帮我|给我)?(?:在当前项目)?(?:添加|新增|加入|保存|加|配置)(?:一下)?(?:这个|这条|一个|个|下)?(?:新的?)?(?:数据库|MySQL|PostgreSQL)(?:连接)?(?:配置)?|add (?:a )?database connection|\/db add)(?=$|[\s:：,，])/i

const temporary = /^(?:\/db[ \t]+temp|(?:请|帮我)?临时(?:查库|查询数据库|连接数据库))(?=$|[\s:：,，])/i
type TemporaryRequest = { question: string; config: string }

export function databaseCommand(text: string): string | TemporaryRequest | undefined {
    const input = text.trim()
    const temp = temporary.exec(input.slice(0, 128))
    if (temp) {
        // Only the question on the command line may reach the agent. Even a
        // malformed or incomplete command must stay out of drafts and chat.
        const end = input.indexOf('\n')
        const question = end < 0 ? '' : input.slice(temp[0].length, end).replace(/^[\s:：,，]+/, '').trim()
        if (question.length > 1024 || /:\/\/|password|密码|口令|用户名|账号|(?:host|username|user|pwd|地址)\s*[:=：]/i.test(question)) {
            return { question: '', config: '' }
        }
        return { question, config: end < 0 ? '' : input.slice(end + 1).trim() }
    }
    const first = command.exec(input.slice(0, 128))
    if (first) {
        const body = input.slice(first[0].length).replace(/^[\s:：,，]+/, '')
        if (!body || /(?:jdbc:|mysql:|postgres(?:ql)?:|password|密码|datasource|host|主机|username|用户名)/i.test(body)) return body
    }
    const end = input.lastIndexOf('\n')
    if (end < 0 || input.length - end > 128) return
    const last = input.slice(end + 1).trim()
    return command.exec(last)?.[0] === last ? input.slice(0, end).trim() : undefined
}

export async function prepareChatMessage(api: ApiClient, sessionId: string, config: string | TemporaryRequest, scheduled: boolean) {
    if (typeof config !== 'string') {
        const failed = (reason: string) => '临时查库失败：' + reason + '。请只报告失败原因，不要查询其他库或索要密码。'
        if (scheduled) return failed('不支持定时查询')
        if (!config.config || config.config.length > 12_000) return failed('首行使用 /db temp 加查询问题，下一行填写一份非生产库连接配置')
        try {
            const { stageConnection } = await import('./stageDatabaseConnection')
            const result = await stageConnection(api, sessionId, config.config, true)
            if ('error' in result) return failed(result.error)
            return '本次临时查库：' + (config.question || '请列出可用数据表。')
                + '\n请先调用 SHAPI db_connect_temp，一次性 ticket：' + result.ticket
                + '（10 分钟有效）。本次只用返回的 connectionId 只读查询，不登记、不切换数据库、不回显票据；成功或失败都调用 db_disconnect。'
        } catch {
            return failed('加密或提交失败，请检查 HTTPS 和 Runner 连接')
        }
    }
    // Never fall through to sending the source, even on chunk or network errors.
    const form = '[新增数据库连接](/plugins/mcp?add=database)'
    const failed = (reason: string) => '添加数据库连接：' + reason + '，未保存。请提示我使用' + form + '，不要询问密码或自行重试。'
    if (scheduled) return failed('不支持定时添加')
    if (!config || config.length > 12_000) return failed('需要一份完整的非生产库配置')
    try {
        const { stageConnection } = await import('./stageDatabaseConnection')
        const result = await stageConnection(api, sessionId, config)
        if ('error' in result) return failed(result.error)
        return '请立即调用 SHAPI db_add_connection 添加当前项目数据库连接。一次性 ticket：' + result.ticket
            + '（10 分钟有效）。只报告保存结果，不要回显编号或猜测连接信息。'
    } catch {
        return failed('加密或提交失败，请检查 HTTPS 和 Runner 连接')
    }
}
