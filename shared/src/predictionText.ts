import { isObject } from './utils'
import { normalizeCodexUserMessageContent } from './codexUserMessage'
import { extractAssistantPlainText, unwrapRoleWrappedRecordEnvelope } from './messages'
import type { ClosingIntent, DecryptedMessage, PromptPredictionInput } from './schemas'

// Only learn explicit requests. Discussion, quoted commands and negative
// constraints are not examples of how the user normally ships changes.
export function forbidsClosing(text: string) {
    return /(?:不(?:要|用|许|能)?|别|禁止|暂缓|停止|避免|无需|取消|勿)[^。！？\n]{0,15}(?:提交|合并|推送|部署|发布|上线|改代码|执行|动代码)|(?:仅|只)(?:给|做|要|需)?(?:建议|方案|分析|本地|预览|讨论)|(?:do not|don't|never|no|avoid|without|skip)\b[^.!?\n]{0,40}\b(?:commit|push|merge|deploy|publish|release|execute|changes?)\b/i.test(text)
}

export function closingIntent(input: string): ClosingIntent | undefined {
    const text = input.trim()
    if (!text || text.length > 180 || /[?？`]|^[!/$#]|如何|怎么|为什么|能否|可否|要不要|吗|是不是|建议|方案|流程|命令|解释|预写|预测|比如|例如|\b(?:why|how|should|could|explain|example|suggest|plan)\b/i.test(text)
        || forbidsClosing(text)) return
    if (/混合部署|\bhybrid deploy(?:ment)?\b/i.test(text)) return 'hybridDeploy'
    if (/(?:部署|发布|上线).{0,6}测试|测试环境.{0,5}(?:部署|发布)|\bdeploy (?:to )?(?:the )?(?:test|staging)\b/i.test(text)) return 'testDeploy'
    if (/(?:^|请|直接|现在|然后|再|就|后|并|帮我|开始|[，, ])(?:部署|上线|发布)(?!记录|功能|状态|页面|卡片|按钮|失败|成功|了)|\b(?:deploy(?:ing)?|publish|release)\b/i.test(text)) return 'deploy'
    const push = /推送|推一下|\bpush\b/i.test(text) && !/消息推送|推送通知|推送消息|\bpush notifications?\b/i.test(text)
    if (/(?:^|请|直接|帮我|然后|并|再|[，, ])合并(?:到|至|本次|代码|分支|推送|并|一下|后|[，, ]|$)|\bmerge\b/i.test(text)) return push ? 'mergePush' : 'merge'
    if (push) return /提交|\bcommit\b/i.test(text) ? 'commitPush' : 'push'
    return undefined
}

// A reported failure overrides a learned deploy habit, even if the text
// model mistakenly tagged this reply as ready. Don't chase an earlier failure
// the same reply says has already been resolved.
export function nextDiagnostic(context: PromptPredictionInput['context']) {
    const reply = context.at(-1)
    if (reply?.role !== 'assistant' || forbidsClosing(context.slice().reverse().find(row => row.role === 'user')?.text ?? '')) return
    const text = reply.text.replace(/[*_]/g, '').trim()
    if (/[?？]$|等待确认|需要你确认|\bawaiting confirmation\b/i.test(text)) return
    const failure = text.match(/(?:流水线|测试|验证|构建|编译|类型检查)\s*(?:仍然?|有\s*)?(?:[1-9]\d*\s*项?\s*)?(?:失败|没通过|未通过|不通过)|\b(?:ci|pipeline|build|tests?|typecheck) (?:failed|failing)\b/i)
    if (!failure) return
    const after = text.slice((failure.index ?? 0) + failure[0].length)
    if (/已(?:修复|解决)|(?:重跑|复测|重新运行|最终|现在).{0,10}(?:通过|成功)|\b(?:resolved|fixed|now passing)\b/i.test(after)) return
    return /流水线|\b(?:ci|pipeline)\b/i.test(failure[0]) ? 'checkCi' as const : 'diagnoseChecks' as const
}

// Only offer fixed, non-authorizing actions. Ambiguous or stale evidence goes to the model.
export function localPrediction(context: PromptPredictionInput['context']) {
    const reply = context.at(-1)
    const user = context.slice().reverse().find(row => row.role === 'user')?.text ?? ''
    if (reply?.role !== 'assistant' || forbidsClosing(user)) return
    const text = reply.text.replace(/[*_]/g, '').trim()
    if (/[?？]$|等待确认|需要你确认|例如|假设|如果|\b(?:example|if|awaiting confirmation)\b/i.test(text)) return
    const failure = nextDiagnostic(context)
    if (failure && !/(?:无需|不用|不要|禁止).{0,8}(?:分析|排查|检查)|\b(?:skip|do not|don't) (?:diagnose|investigate)\b/i.test(user)) return failure
    if (/(?:失败|未通过|未完成|阻塞)|\b(?:failed|blocked|incomplete)\b/i.test(text)) return
    if (/(?:流水线|\bci\b).{0,8}(?:运行中|排队中|running|queued)/i.test(text)
        && !/(?:结束|已通过|取消|完成|passed|cancelled|finished)/i.test(text)) return 'watch'
    if (/(?:代码|改动|修改|功能)(?:已经?实现|修改完成|已修改|已完成)|已(?:经)?(?:完成|修改|更新)(?:了)?代码|\b(?:implemented|updated the code)\b/i.test(text)
        && /(?:尚未|还未|未)(?:执行|运行|进行)?(?:测试|验证)|\btests? not run\b/i.test(text)
        && !/不要|禁止|无需|只读|不用|不跑|不测试|\b(?:skip|no|don't|do not)\b/i.test(user)) return 'test'
    if (!/(?:不要|不用|无需|禁止|别)|\b(?:skip|don't|do not)\b/i.test(user)
        && /(?:评审|审查|检查).{0,8}(?:方案|设计)|\breview (?:the )?(?:plan|design)\b/i.test(user)
        && /(?:方案|设计)(?:已完成|如下)|\b(?:plan|design) is ready\b/i.test(text)
        && !/风险|评审结果|审查结果|\brisks?\b/i.test(text)) return 'reviewPlan'
    return undefined
}

// Automatic suggestions should only see chat prose, never fenced code, file
// payloads, raw credentials or signed URLs. Apply before transport and on Hub.
export function predictionProse(text: string): string {
    return text
        .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g, ' ')
        .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, ' ')
        .replace(/(?:https?:\/\/|data:|file:\/\/)\S+/gi, '[url]')
        .replace(/(?:bearer\s+|(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|密码|密钥)["']?\s*[:=：]\s*)[^\n]+/gi, '[redacted]')
        .replace(/\b(?:sk-|gh[pousr]_|github_pat_|sp[wr][._-]?|eyJ)[A-Za-z0-9._-]{10,}|[a-zA-Z0-9_+/=-]{48,}/g, '[redacted]')
        .replace(/^(?:\s{4}|\t|diff --git |@@ |Traceback |at \w+\.).*$/gm, '')
        .trim()
}

type Context = PromptPredictionInput['context']

// Keep the beginning (goal) and end (constraints/result) rather than just the tail.
export function predictionExcerpt(text: string, limit: number) {
    if (text.length <= limit) return text
    if (limit < 5) return text.slice(-limit)
    const head = Math.floor(limit / 2)
    return text.slice(0, head) + '…' + text.slice(-(limit - head - 1))
}

export function compactPredictionContext(context: Context): Context {
    const rows = context.map(row => ({ role: row.role, text: predictionProse(row.text) }))
    if (!rows.at(-1)?.text) return []
    const goal = rows.find(row => row.role === 'user')
    const latest = rows.slice().reverse().find(row => row.role === 'user')
    const constraints = rows.filter(row => row.role === 'user' &&
        /必须|仅限|禁止|不要|不能|保留|限制|只允许|\b(?:must|never|only|avoid|don't|do not)\b/i.test(row.text))
    const complex = /分阶段|跨模块|兼容|迁移|架构|验收标准|\b(?:migration|architecture|multi-step)\b/i.test(
        (latest?.text ?? '') + rows.at(-1)!.text)
    const [count, budget] = constraints.length >= 2 ? [8, 6000] : complex ? [6, 4000]
        : rows.length <= 2 && !constraints.length && (latest?.text.length ?? 0) < 160 ? [2, 1200] : [4, 2500]
    const priority = [rows.at(-1), latest, ...constraints.reverse(), goal, ...rows.slice().reverse()]
    const selected = new Set<Context[number]>()
    const seen = new Set<string>()
    for (const row of priority) {
        if (!row?.text || seen.has(row.role + ':' + row.text)) continue
        selected.add(row)
        seen.add(row.role + ':' + row.text)
        if (selected.size === count) break
    }
    const picked = rows.filter(row => selected.has(row))
    // Short rows give their unused allowance to longer ones.
    let left = budget
    for (const [i, row] of picked.slice().sort((a, b) => a.text.length - b.text.length).entries()) {
        row.text = predictionExcerpt(row.text, Math.floor(left / (picked.length - i)))
        left -= row.text.length
    }
    return picked
}

export function predictionCodexData(content: unknown) {
    return isObject(content) && content.type === 'codex' && isObject(content.data) ? content.data : null
}

type PredictionMessage = Pick<DecryptedMessage, 'id' | 'content' | 'localId' | 'invokedAt'>

// Managed sessions emit a separate outcome; native transcripts attach it to
// the last text. Neither a trailing ready nor another snapshot starts a turn.
export function predictionTurn(rows: readonly PredictionMessage[]) {
    let outcome: unknown
    for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]
        const message = unwrapRoleWrappedRecordEnvelope(row.content)
        if (message?.role === 'user') {
            if (row.localId && row.invokedAt === null) continue
            return { id: row.localId ?? row.id, aborted: outcome === 'aborted' }
        }
        if (message?.role !== 'agent' || outcome !== undefined) continue
        const data = predictionCodexData(message.content)
        outcome = data?.type === 'turn-outcome' ? data.outcome : data?.turnOutcome
    }
    return { id: '', aborted: outcome === 'aborted' }
}

// Only inspect bounded, already persisted SHAPI messages. Never read an
// external desktop transcript, tool arguments, reasoning or pending drafts.
export function recentPredictionReply(rows: readonly PredictionMessage[]) {
    const recent = rows.slice(-48)
    if (predictionTurn(recent).aborted) return
    const context: PromptPredictionInput['context'] = []
    let replyId = ''
    let remaining = 8000
    const streams = new Set<string>()
    for (const row of recent.reverse()) {
        const wrapped = unwrapRoleWrappedRecordEnvelope(row.content)
        if (!wrapped) continue
        const data = predictionCodexData(wrapped.content)
        // The composer renders local actions for this entire turn, including
        // a later prose summary. Do not prefetch a second draft behind it.
        if (data?.type === 'data-view' && typeof data.dataId === 'string'
            && !context.some(item => item.role === 'user')) return
        if (!replyId && data?.type === 'turn-outcome' && data.outcome !== 'completed') return
        let prose: string | null = null
        if (wrapped.role === 'user') {
            if (!replyId) return
            if (row.localId && row.invokedAt === null) continue
            prose = normalizeCodexUserMessageContent(wrapped.content)
        } else if (wrapped.role === 'agent') {
            prose = data?.type === 'message-snapshot' && typeof data.message === 'string'
                ? data.message : extractAssistantPlainText(wrapped.content)
            if (prose && typeof data?.streamId === 'string') {
                if (streams.has(data.streamId)) continue
                streams.add(data.streamId)
            }
        }
        if (!prose || prose.length > 64000) continue
        const visible = prose.split(/<shapi-(?:review|delivery)>/, 1)[0]
        const text = predictionExcerpt(predictionProse(visible), Math.min(1200, remaining)).trim()
        if (!text) continue
        replyId ||= row.id
        context.unshift({ role: wrapped.role === 'user' ? 'user' : 'assistant', text })
        remaining -= text.length
        if (!remaining || context.length === 8) break
    }
    return replyId ? { replyId, context } : undefined
}
