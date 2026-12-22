import type { MemoryCheck, MemoryWriteMetric } from '@hapi/protocol/schemas'

type Labels = Record<NonNullable<MemoryCheck['reason']>, string>

const chinese: Labels = {
    pending: '相关记忆待审核', empty: '暂无生效记忆', scope: '当前范围无可用记忆',
    no_match: '有记忆但未匹配', weak: '匹配不够明确', mismatch: '主题或属性不符',
    skipped: '策略跳过', duplicate: '近期已注入', budget: '超过输出上限',
    already_present: '输入已包含', semantic_unavailable: '语义检索不可用且未命中'
}

const english: Labels = {
    pending: 'A related candidate still needs review.', empty: 'No active memories', scope: 'No usable memories in scope',
    no_match: 'No match', weak: 'Weak or ambiguous match', mismatch: 'Topic or attribute mismatch',
    skipped: 'Skipped by policy', duplicate: 'Recently injected', budget: 'Output limit exceeded',
    already_present: 'Already in input', semantic_unavailable: 'No hit with semantic search unavailable'
}

export function memoryReasons(locale: string) {
    return locale === 'zh-CN' ? chinese : english
}

const writeZh: Record<MemoryWriteMetric, string> = {
    created: '已新增', existing: '已有相同记忆', replayed: '重试确认，未重复写入',
    suggestion: '经验建议', external: '外部请求', no_exact_intent: '未匹配有效的「记住：原文」指令',
    not_consumed: '指令未确认送达', intent_expired: '指令已过 5 分钟有效期',
    conflict: '与已有记忆冲突', similar: '与已有记忆相似', capacity: '记忆库已满', review_required: '需要人工确认',
    memory_queue_full: '待审核队列已满', memory_save_changed: '原记忆已变更或失效', memory_write_rejected: '提交被拒绝',
    unconfirmed: '已送达指令到期未直接保存（可能待审核）'
}
const writeEn: Record<MemoryWriteMetric, string> = {
    created: 'New memory saved', existing: 'Already saved', replayed: 'Retry confirmed, no new copy',
    suggestion: 'Suggestion', external: 'External request', no_exact_intent: 'No matching valid remember directive',
    not_consumed: 'Directive delivery not confirmed', intent_expired: 'Five-minute window expired',
    conflict: 'Conflicting memory', similar: 'Similar memory', capacity: 'Library full', review_required: 'Review required',
    memory_queue_full: 'Review queue full', memory_save_changed: 'Original changed or expired', memory_write_rejected: 'Rejected',
    unconfirmed: 'Delivered directives without a direct save at expiry (may be pending)'
}

export function writeLabels(locale: string) {
    return locale === 'zh-CN' ? writeZh : writeEn
}
