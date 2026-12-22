import { GrowthTextSchema, MemoryResultSchema, transientMemory } from '@hapi/protocol/schemas'
import { confidence, resultBlocker } from './memoryDiscovery'
import { digest, type StoredItem } from './memoryIndex'
import { learningDay } from './predictionLearning'

// Explicit, paged inventory report for session-bound memory_search. The
// installed Runner accepts only counts in kind=inventory. Its text channel
// supports short, labelled diagnostic pages without upgrading the Runner.
// This is NOT a retrieval hit: no stored text, IDs, embeddings or tickets.
export const pendingInventoryQuery = /^SHAPI 记忆库存诊断 待学习 第([1-9]\d{0,2})页$/
const bounded = (v: number) => Number.isSafeInteger(v) ? Math.max(0, Math.min(v, 9999)) : 0

function describe(item: StoredItem, since: number, now: number) {
    const source = item.source === 'mcp' ? 'MCP' : item.source === 'manual' ? '手动'
        : item.source === 'managed' ? '受管' : '原生'
    const kind = item.kind === 'preference' ? '偏好' : item.kind === 'success' ? '成功' : '经验'
    const age = bounded(learningDay(now) - learningDay(item.lastSeen))
    const queued = now - (item.queuedAt ?? item.lastSeen)
    const o = { kind: item.kind, text: item.text, event: '', at: item.lastSeen }
    const proof = item.evidence
    const evidence = !proof ? '无' : proof.at <= since ? '过期' : proof.repeated ? '跨会话' : '单次'
    // Current eligibility, never an assertion about a past scheduler decision.
    const gate = item.source === 'manual' || item.source === 'mcp' ? '仅审核'
        : transientMemory(item.text) || queued >= 7 * 86_400_000 ? '待归档'
        : item.revision !== 1 ? '非初版'
        : item.kind === 'preference' ? !item.directAt ? '无直述标记' : '有直述标记'
        : resultBlocker(o) ?? (!GrowthTextSchema.safeParse(item.text).success ? '格式'
            : evidence !== '跨会话' ? '缺复现' : '待配额与试检')
    // Hypothetical direct preference classification does not establish intent.
    const direct = item.kind !== 'preference' ? '' : confidence(o, true) === 'confirm' ? '·需确认'
        : confidence(o, true) === 'auto' ? '·长期句式' : '·需重复'
    return source + kind + ' ' + bounded(item.seen) + '次 v' + bounded(item.revision) + ' 距' + age + '天 证据' + evidence + ' ' + gate + direct
}

export function pendingInventoryReport(rows: StoredItem[], page: number, limit: number | undefined, now: number,
    state: { enabled: boolean; since: number; night?: { day: number } }, truncated: boolean) {
    const groups = Math.min(limit ?? 3, 3)
    const start = (page - 1) * groups * 3
    const today = learningDay(now)
    rows.sort((a, b) => b.lastSeen - a.lastSeen || a.id.localeCompare(b.id))
    const snapshot = digest(today, rows.map(i => [i.id, i.revision, i.seen, i.lastSeen])).slice(0, 8)
    const last = state.night ? '复盘距' + bounded(today - state.night.day) + '天' : '无复盘'
    const head = '库存诊断·非知识 ' + snapshot + ' 第' + page + '页 共' + rows.length +
        (truncated ? '条以上' : '条') + (state.enabled ? ' 学习开 ' : ' 学习关 ') + last
    const items: { scope: 'project'; text: string }[] = []
    for (let i = 0; i < groups; i++) {
        const offset = start + i * 3
        const chunk = rows.slice(offset, offset + 3)
        if (!chunk.length && i) break
        const labels = chunk.map((item, j) => (offset + j + 1) + ' ' + describe(item, state.since, now))
        items.push({ scope: 'project', text: (i ? '库存诊断·非知识' : head) + '；' + labels.join('；') })
    }
    return MemoryResultSchema.parse({ items })
}
