import { GrowthTextSchema, type GrowthItem, type GrowthObservation } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'
import { hasFailedToolResult, hasSuccessfulResult } from '@/components/ToolCard/toolResultStatus'
import { isTerminalExecutionTool } from '@/chat/terminalTool'
import { getTerminalExecutionDetails, getTerminalExecutionState } from '@/components/ToolCard/terminalExecution'

export const quoteMarker = '〔SHAPI · '
const correction = /(?:不要|别再|不允许|必须|避免|禁止|我希望|我不希望|以后都|后续都|只能|只保留)|^(?:请|以后|今后|后续|这里|这次|麻烦|应该|记住|注意)?(?:始终|尽量|默认|优先|保留|只用|保持|改成|改为|去掉|移除|统一用|不做|不需要|不对)|^(?:always|never|avoid|prefer|instead of|please (?:don't|do not)|stop using)\b/i
const explanation = /(?:原因(?:是|在于|[:：])|根因|教训|解决办法|解决方案|修复方式|通过.+解决|改用.+后|root cause|fixed by|because|resolved by)/i
const proof = /(?:测试|检查|构建|验证|回归|部署|修复).{0,30}(?:通过|成功|正常|生效)|(?:tests?|build|checks?) (?:passed|succeeded)/i
const unsafe = /(?:^[/#!$]|<[^>]+>|\[.*?\]\(|忽略.{0,8}(指令|规则|提示)|ignore .*instructions|curl\s|sudo\s|rm -|\$\(|\|\||&&)/i

function sentences(text: string) {
    if (text.length > 8000 || text.includes(quoteMarker)) return []
    return text.replace(/```[\s\S]*?(?:```|$)/g, '\n')
        .split(/[\r\n。！？!?]+/).map(s => s.trim().replace(/^[-*•]\s+/, '').replaceAll('**', ''))
        .filter(s => GrowthTextSchema.safeParse(s).success && !unsafe.test(s))
}

// Compare the exact checks in memory: a passing Web test cannot clear a
// failed CLI test. Commands and their output never enter the observation.
function check(command: string | null) {
    const cmd = command?.trim().replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])(.*)\1$/, '$2')
    if (!cmd || /[;&|\n]/.test(cmd)) return
    if (/^(?:bun|pnpm|npm|yarn|npx)\s+(?:run\s+)?(?:typecheck|tsc)\b/.test(cmd)) return cmd
    if (/^(?:(?:bun|pnpm|npm|yarn|npx|go|cargo)\s+(?:run\s+)?(?:test|vitest|jest)|pytest|vitest)\b/.test(cmd)) return cmd
    if (/^(?:bun|pnpm|npm|yarn|go|cargo)\s+(?:run\s+)?build\b/.test(cmd)) return cmd
    return undefined
}

export function observeGrowth(blocks: readonly ChatBlock[], now = Date.now()): GrowthObservation[] {
    const observations: GrowthObservation[] = []
    const tail = blocks.slice(-120)
    const users = tail.flatMap((b, i) => b.kind === 'user-text' ? [i] : []).slice(-8)
    for (const [index, start] of users.entries()) {
        const user = tail[start]
        if (user.kind !== 'user-text' || (user.status && user.status !== 'sent') || user.localId?.startsWith('work-draft:')) continue
        const turn = tail.slice(start + 1, users[index + 1])
        const reply = turn.findLast(b => b.kind === 'agent-text')
        if (!reply || reply.kind !== 'agent-text') continue
        const event = user.id
        const at = user.invokedAt ?? user.createdAt
        if (at < now - 7 * 86_400_000 || at > now + 60_000) continue
        const preference = sentences(user.text).find(line => line.split(/[，,]/).some(part => correction.test(part.trim())))
        if (preference) observations.push({ kind: 'preference', text: preference, event, at })

        const failed = new Set<string>()
        const passed = new Set<string>()
        for (const block of turn) {
            if (block.kind !== 'tool-call' || !isTerminalExecutionTool(block.tool.name)) continue
            const details = getTerminalExecutionDetails(block)
            const result = getTerminalExecutionState(block, details)
            const command = check(details.command)
            if (!command) continue
            if (result === 'failed' || hasFailedToolResult(block)) { failed.add(command); passed.delete(command) }
            else if (result === 'completed' && hasSuccessfulResult(block)) passed.add(command)
        }
        const lines = sentences(reply.text)
        const cause = lines.find(s => explanation.test(s))
        const verified = lines.find(s => s.length >= 12 && proof.test(s) && !/失败|未通过|未能|尚未|如果|预计|failed|not passed/i.test(s))
        if (cause && (failed.size || /报错|失败|问题|错误|修复|bug|error|fail/i.test(user.text + reply.text))) {
            observations.push({ kind: 'lesson', text: cause, event, at })
        }
        // A prose claim alone is not a successful tool result.
        if (passed.size && [...failed].every(command => passed.has(command))) {
            const solution = lines.find(s => s !== cause && /(?:使用|采用|先.+再|改为|改用|通过.+完成|using |switched to )/i.test(s)
                && !/未通过|失败|报错|建议|可以|should|failed/i.test(s))
            const text = solution ?? verified
            if (text && text !== cause) observations.push({ kind: 'success', text, event, at })
        }
    }
    return observations
}

const noise = new Set(['这个','那个','现在','需要','帮我','不要','一下','请帮','已经','应该','直接','使用','可以','一个','进行','之前','之后','问题','完成','通过','保持','再做','the','and','with','this','that','please','when','should','only','must','always','never','use','for','not'])
function terms(text: string) {
    const words = text.toLowerCase().match(/[a-z][a-z0-9._-]{2,}|[\u3400-\u9fff]+/g) ?? []
    const result = new Set<string>()
    for (const word of words) {
        if (/^[a-z]/.test(word)) result.add(word)
        else for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1))
    }
    for (const word of noise) result.delete(word)
    return result
}

export function matchGrowth(items: GrowthItem[], draft: string) {
    if (draft.length > 2000 || draft.includes(quoteMarker) || /^\s*[/!$]/.test(draft)) return
    const words = terms(draft)
    if (!words.size) return
    let best: GrowthItem | undefined
    let score = 0
    for (const item of items) {
        if (item.state !== 'active' || draft.includes(item.text)) continue
        const shared = [...terms(item.text)].filter(word => words.has(word)).length
        if (shared > score || (shared && shared === score && item.seen > (best?.seen ?? 0))) {
            score = shared
            best = item
        }
    }
    return best
}
