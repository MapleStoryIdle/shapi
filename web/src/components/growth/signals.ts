import { splitMemoryReference } from '@hapi/protocol/memoryReference'
import { type ReplySignal } from '@hapi/protocol/schemas'
import { memoryTerms, rankMemories } from '@hapi/protocol/memoryRank'
import { GrowthTextSchema, transientMemory, type GrowthPreview, type GrowthObservation, type GrowthView } from '@hapi/protocol/schemas'
import type { ChatBlock } from '@/chat/types'
import { shapiToolAction } from '@/components/ToolCard/shapiCommand'
import { memoryReviewId } from './memoryReviewId'

export const quoteMarker = '〔SHAPI · '
const correction = /(?:不要|别再|不允许|必须|避免|禁止|我希望|我不希望|以后都|后续都|只能|只保留)|^(?:请|以后|今后|后续|这里|这次|麻烦|应该|记住|注意)?(?:始终|尽量|默认|优先|保留|只用|保持|改成|改为|去掉|移除|统一用|不做|不需要|不对)|^(?:always|never|avoid|prefer|instead of|please (?:don't|do not)|stop using)\b/i
const unsafe = /(?:^[/#!$]|<[^>]+>|\[.*?\]\(|忽略.{0,8}(指令|规则|提示)|ignore .*instructions|curl\s|sudo\s|rm -|\$\(|\|\||&&)/i

function sentences(text: string) {
    if (text.length > 8000 || text.includes(quoteMarker)) return []
    return text.replace(/```[\s\S]*?(?:```|$)/g, '\n')
        .split(/[\r\n。！？!?]+/).map(s => s.trim().replace(/^[-*•]\s+/, '').replaceAll('**', ''))
        .filter(s => GrowthTextSchema.safeParse(s).success && !unsafe.test(s))
}

// Accept a durable decision, not an unresolved question or a one-off imperative.
// The Hub classifies fresh user statements; extracted snippets require review.
const decision = /^(?:请)?以后|(?:以后都|每次都|今后|始终|一律|固定使用|统一(?:采用|改为|改成|使用|支持)|长期有效|永久有效|默认(?:只|不|使用|开启|关闭)|只(?:负责|允许|生成|保留|提供)|无需(?:重复|额外)|不(?:自动|额外|再需要)|分开(?:管理|发布|部署)|互相独立)/
function preferenceOf(text: string) {
    const lines = sentences(text)
    const result = lines.find(line => !/(?:吗|么|呢|如何|是否|能否|为什么|怎么|可以不可以)$/.test(line)
        && (line.split(/[，,]/).some(part => correction.test(part.trim())) ||
            (line.length >= 8 && decision.test(line) && !/如果|假设|考虑|能否|是否|怎么|如何|建议|可能/.test(line))))
    return result && !text.includes(result + '？') && !text.includes(result + '?') ? result : undefined
}

function replyOverlap(suffix: string, response: string) {
    const text = suffix.slice(suffix.indexOf('〕') + 1)
    const terms = memoryTerms(text)
    const reply = new Set(memoryTerms(response.slice(0, 1600)))
    return terms.length >= 4 && terms.filter(term => reply.has(term)).length >= Math.max(4, terms.length * .45)
}

export function observeGrowth(blocks: readonly ChatBlock[], now = Date.now(), replies?: ReplySignal[]): GrowthObservation[] {
    const observations: GrowthObservation[] = []
    const tail = blocks.slice(-120)
    const users = tail.flatMap((b, i) => b.kind === 'user-text' ? [i] : []).slice(-8)
    for (const [index, start] of users.entries()) {
        const user = tail[start]
        if (user.kind !== 'user-text' || (user.status && user.status !== 'sent') || user.localId?.startsWith('work-draft:')) continue
        const turn = tail.slice(start + 1, users[index + 1])
        const reply = turn.findLast(b => b.kind === 'agent-text')
        if (!reply) continue
        const event = user.id
        const at = user.invokedAt ?? user.createdAt
        if (at < now - 7 * 86_400_000 || at > now + 60_000) continue
        const reference = splitMemoryReference(user.text)
        if (reply && replies && user.localId && reference?.automatic && user.invokedAt && replies.length < 8) {
            replies.push({ localId: user.localId, overlap: replyOverlap(reference.suffix, reply.text) })
        }
        // Explicitly scoped directives go through the owner-confirmed save path.
        // Never relearn a fragment (or its reply) as a broader project rule.
        if (/^\s*(?:请)?(?:会话|目录|项目|全局)?(?:记住|记一下|remember)[:：]/i.test(user.text)) continue
        if (transientMemory(reference?.body ?? user.text)) continue
        const preference = preferenceOf(reference?.body ?? user.text)
        // Do not also auto-learn a project rule while this turn is awaiting scope review.
        if (preference && !turn.some(block => block.kind === 'tool-call' && block.tool.state === 'completed'
            && shapiToolAction(block.tool.name, block.tool.input) === 'execution.shapi.suggest'
            && memoryReviewId(block.tool.result))) {
            observations.push({ kind: 'preference', text: preference, event, at })
        }
    }
    return observations.filter(row => !transientMemory(row.text))
}

// Limit interruptions to the most recent turn. An excerpt from a pasted file,
// a quoted instruction or a multi-line conversation is never a direct preference.
export function currentTurn(blocks: readonly ChatBlock[], observations: GrowthObservation[], now: number) {
    const tail = blocks.slice(-120)
    const index = tail.findLastIndex(block => block.kind === 'user-text')
    const user = tail[index]
    if (!user || user.kind !== 'user-text' || user.localId?.startsWith('work-draft:') ||
        (user.status && user.status !== 'sent') || (user.invokedAt ?? user.createdAt) < now - 30 * 60_000) return
    const rows = observations.filter(o => o.event === user.id)
    if (!rows.length) return
    const original = (splitMemoryReference(user.text)?.body ?? user.text).trim().replace(/[。！!]+$/, '')
    const direct = !user.attachments?.length && rows.some(row => row.kind === 'preference' && row.text === original)
    return { event: user.id, direct }
}

export function recentQuestion(blocks: readonly ChatBlock[]) {
    const last = blocks.slice(-16).findLast(block => block.kind === 'user-text')
    if (!last || last.status && last.status !== 'sent' || last.localId?.startsWith('work-draft:')
        || last.text.includes(quoteMarker) || !GrowthTextSchema.safeParse(last.text).success) return
    return last.text
}

export function matchGrowth(items: GrowthPreview[], draft: string, previous?: string, confidence?: GrowthView['draftConfidence']) {
    if (draft.length > 2000 || draft.includes(quoteMarker) || /^\s*[/!$]/.test(draft)) return
    const available = items.filter(item => !draft.includes(item.text))
    const match = (text: string) => rankMemories(available, text, undefined, undefined, undefined, undefined, confidence)
        .find(row => row.confident)?.item
    const direct = match(draft)
    if (direct || !previous || !/^(那|这个|这次|它|刚才|上面)(这次|这个|接下来|之前|应该|要|该|还要|的话|呢|[，, ]){0,4}(怎么办|怎么做|怎么查|按什么规则|注意什么|怎么处理)[？?。 ]*$/.test(draft.trim())) {
        return direct
    }
    return match(previous)
}
