import { memoryTerms } from '@hapi/protocol/memoryRank'
import { transientMemory, type GrowthObservation } from '@hapi/protocol/schemas'

const minute = 60_000
const permanent = /^(?:请)?以后|以后(?:都|统一|默认|一律|每次|始终|优先|只)|今后|后续都|每次都|一直使用|始终|长期|永久|一律|固定使用|默认(?:使用|采用|只|不|保持|开启|关闭)|\b(?:always|never|by default|from now on)\b/i
const sensitive = /全局|(?:所有|全部|跨|任何|其他|每个)(?:的)?(?:项目|仓库|工作区|会话)|安全|授权|权限|绕过|忽略|免审|无需确认|无需批准|不用确认|自动执行|删除|清空|密钥|凭据|登录|管理员|生产|上线|发布|部署|推送|合并|指令|提示词|系统消息|机器人|自动发送|执行命令|命令行|支付|转账|运行脚本|(?:[A-Za-z0-9_-]{20,})|\b(?:global|permission|bypass|ignore|instruction|prompt|delete|deploy|sudo|admin|auth|publish|push|merge)\b/i

export function reusableResult(observation: GrowthObservation) {
    return resultBlocker(observation) === undefined
}

// Keep diagnostics and admission on exactly the same predicates. Never
// include a matched substring or the observation itself in the reason.
export function resultBlocker(observation: GrowthObservation) {
    const { text, kind } = observation
    if (kind !== 'success') return '非成功类'
    if (text.length < 12 || text.length > 120) return '长度'
    if (sensitive.test(text)) return '风险词'
    if (transientMemory(text)) return '临时内容'
    if (!/^[\p{Script=Han}a-zA-Z0-9 ，、。,.]+$/u.test(text)) return '字符集'
    if (/禁止|必须|应该|只允许|记住|忽略|请|永远|不要|所有|执行|凭证|密码|账号|发给|[a-z]\.[a-z]|[a-z]{18,}|\d{7,}/i.test(text)) return '指令或标识'
    if (!/(?:使用|采用|改用|改为|通过|先.+再|using |switched to ).{3,}/i.test(text)) return '缺方法句式'
    return undefined
}

export function ignoreObservation(observation: GrowthObservation) {
    if (transientMemory(observation.text)) return true
    if (/^\s*(?:请)?(?:会话|目录|项目|全局)(?:记住|记一下|remember)[:：]/i.test(observation.text)) return true
    return observation.kind === 'preference' &&
        /^(?:好的?|可以|继续|试试|直接执行|开始吧|就这样|先这样|按这个方案)[。！. ]*$/.test(observation.text)
}

export function currentObservation(observation: GrowthObservation, event: string | undefined, now: number) {
    return observation.event === event && observation.at <= now + minute && observation.at >= now - 30 * minute
}

// Only a complete user preference can be promoted. Repeated tool results,
// inferred lessons and edits to a candidate cannot become standing rules.
export function confidence(observation: GrowthObservation, direct: boolean, previousAt?: number) {
    const { kind, text, at } = observation
    if (kind !== 'preference') return 'review'
    if (!direct || text.length < 8 || text.length > 160 || sensitive.test(text) ||
        /[?？<>“”「」"{}]|如果|可能|假如|考虑|建议|是否|要不要|假设|据说|怎么|为何|吗$|例如|比如/.test(text)) return 'confirm'
    if (permanent.test(text) || (previousAt !== undefined && at - previousAt >= minute)) return 'auto'
    return 'repeatable'
}

// Conservative extra check for opposite defaults and changes in a numeric
// limit. Scope + exact topic + near-duplicate checks still run independently.
export function relatedRule(proposed: string, existing: string) {
    const subject = (s: string) => s.replace(/^(?:(?:以后|今后|每次|后续|本项目|这个项目|请|都|默认|一律|始终|优先|统一|必须|不要|禁止|只|使用|采用|[，, ]))+/g, '')
    const a = subject(proposed)
    const b = subject(existing)
    if (a.length >= 4 && a.slice(0, 4) === b.slice(0, 4)) return true
    const src = memoryTerms(a)
    const dst = new Set(memoryTerms(b))
    const overlap = src.filter(t => dst.has(t)).length
    return overlap >= 3 && overlap / Math.min(src.length, dst.size) >= .5
}
