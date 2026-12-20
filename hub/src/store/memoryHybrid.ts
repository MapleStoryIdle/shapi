import { excludedByProfile, memoryTerms, mismatchedAttribute, rankMemories } from '@hapi/protocol/memoryRank'
import { judgeAnswer } from './memoryAnswer'
import { memoryRules, type GrowthItem, type RecallPreset } from '@hapi/protocol/schemas'
import { recallDepth, reciprocalRanks, semanticWinner, topicOnly } from './adaptiveMemory'
import type { memoryKeywords } from './memoryKeywords'
import type { MemoryMatches } from './memoryProvider'
import type { SearchPath } from './memorySearchAudit'
import { blocksAutomaticMemory } from './memoryRisk'

type Keywords = ReturnType<typeof memoryKeywords>
export type RecallTrace = { local?: number; ranked?: number; semantic?: number; rejected?: 'weak' | 'mismatch'
    hasRank?: boolean; judged?: boolean; passed?: boolean; fused?: boolean; reordered?: boolean
    present?: boolean; unsupported?: boolean; riskBlocked?: boolean; lead?: boolean; path?: SearchPath }

// Revalidate the bounded batch after async retrieval. The margin MUST be
// measured before dropping stale revisions: never promote a runner-up.
export function vectorCandidates(matches: MemoryMatches, read: (ids: string[]) => GrowthItem[], auto: boolean) {
    const ids = [...matches.scores.keys()].slice(0, recallDepth)
    const notes = new Map<string, GrowthItem>()
    if (ids.length) {
        for (const item of read(ids)) {
            if (!matches.revisions || matches.revisions.get(item.id) === item.revision) notes.set(item.id, item)
        }
    }
    // A rejected first revision must not transfer its rank to a runner-up.
    if (ids.length && !notes.has(ids[0])) notes.clear()
    const scores = new Map<string, number>()
    for (const id of ids) if (notes.has(id)) scores.set(id, matches.scores.get(id)!)
    const winner = semanticWinner(matches.scores, auto)
    const leader = winner && notes.get(winner.id)
    return { notes, scores, leader, needsOverlap: winner?.needsOverlap }
}

type Vectors = ReturnType<typeof vectorCandidates>

// A low-score automatic candidate must share a concrete subject with the
// approved note. Control verbs alone ("保留", "按钮", "确认") are not enough:
// they describe the requested edit, not the preference being recalled.
const weakAutoControls = new Set(['只保', '保留', '不要', '按钮', '点击', '展开', '展示', '确认', '优化',
    '当前', '优先', '支持', '需要', '实现', '方案', '测试', '功能', '可以', '操作', '设置', '调整', '查看'])
function semanticAnchor(query: string, note: string) {
    const noteTerms = new Set(memoryTerms(note))
    return memoryTerms(query).some(term => noteTerms.has(term) && !weakAutoControls.has(term))
}

function topicOverlap(query: string, note: string) {
    const noteTerms = new Set(memoryTerms(note))
    return new Set(memoryTerms(query).filter(term => noteTerms.has(term) && !weakAutoControls.has(term))).size
}

// Explicit memory-domain words can be enough topic evidence for a reviewed
// lookup when the approved note itself is a memory rule. This remains MCP-only
// and never affects automatic injection.
function memoryTopicAnchor(query: string, note: string) {
    return /记忆|检索|召回|向量(?:数据库)?|openviking|\brag\b|embedding/i.test(query) &&
        /记忆|检索|召回|向量|openviking|\brag\b|embedding/i.test(note)
}

// A reviewed query about the memory subsystem should not let an unrelated
// project note win solely because the short query is semantically close to
// several notes. Keep the routing vocabulary generic: this is a subsystem
// prior, not a query/session/id allow-list. Queries that merely ask to recall
// a stored project fact do not enter this path unless they also carry a system
// or evaluation signal.
function memorySystemQuery(text: string) {
    const direct = /记忆|记住|memory|openviking|rag|embedding|向量|检索|召回|recall|retrieval/i.test(text)
    const memoryRelation = /记忆.{0,12}(?:检索|召回|向量|功能|系统|库存|存储|策略|规则|筛选|校验|效果|水平|现状|初始化|添加|入库|范围|目录|管理|架构|性能|成本|能力|知识)|(?:检索|召回|向量|embedding|rag).{0,12}(?:记忆|命中|误报|效果|阈值|方案|测试|验证|评估|率|策略|算法|相关性|准入|候选)/i.test(text)
    const evaluationAnchors = (text.match(/命中率|误报(?:率)?|误召回|候选|可回答|阈值|语义检索|关键词(?:精确)?召回|盲测|独立测试|召回率|评测|相关性|准入|弱候选/gi) ?? []).length
    const retrievalVerb = /分析|优化|评估|问题|建议|效果|验证|测试|改进|回放|复测|基准/i.test(text)
    return memoryRelation || (direct && (evaluationAnchors >= 1 || retrievalVerb && /检索|召回|向量|embedding|rag|recall|retrieval/i.test(text))) ||
        (evaluationAnchors >= 2 && /检索|召回|向量|语义|memory|rag|embedding/i.test(text))
}

function memorySystemNote(text: string) {
    return /记忆|memory|openviking|rag|embedding|向量|检索|召回/i.test(text)
}

// Same scoped, unlabelled pre-admission pool for live and offline reranking.
export function rerankPool(lexical: GrowthItem[], vector: Vectors, text: string, keywords: Keywords) {
    const pool = new Map([...lexical, ...vector.notes.values()].map(n => [n.id, n]))
    const fusion = reciprocalRanks(lexical.map(n => n.id), [...vector.scores.keys()])
    return [...fusion].sort((a, b) => b[1] - a[1]).map(([id]) => pool.get(id)!)
        .filter(note => !excludedByProfile(text, note.profile) && !keywords.conflicts(note.text))
        .slice(0, memoryRules.rerankDepth)
}

// RRF compares positions, not raw BM25 against cosine. The second pass
// scores original documents (including vector-only candidates) independently
// of cosine so a moderate vector cannot corroborate itself.
export function rankCandidates(lexical: GrowthItem[] | undefined, vector: Vectors | undefined, text: string,
    keywords: Keywords, auto: boolean, now: number, trace: RecallTrace, fts: boolean, preset: RecallPreset = 'default') {
    // Undefined means adaptive already searched the lexical pool and
    // abstained. Do not give its rejected candidates another lexical vote.
    const local = lexical?.map(n => n.id) ?? []
    const semantic = vector ? [...vector.scores.keys()] : []
    const fusion = vector && lexical && fts ? reciprocalRanks(local, semantic) : undefined
    let docs = lexical ?? []
    if (lexical && vector) {
        const pool = new Map(docs.map(n => [n.id, n]))
        for (const [id, note] of vector.notes) pool.set(id, note)
        docs = [...pool.values()]
    }
    if (keywords.rankQuery !== text) docs = docs.filter(n => !excludedByProfile(text, n.profile))
    const matches = rankMemories(docs, keywords.rankQuery, undefined, now, trace, !auto || keywords.required ? keywords : undefined)
    const action = keywords.action
    const rows = action ? matches.filter(r => action(r.item.text)) : matches
    if (lexical) {
        const localIds = vector && new Set(local)
        trace.local = local.length
        trace.ranked = localIds ? rows.filter(r => localIds.has(r.item.id)).length : rows.length
        if (trace.path) Object.assign(trace.path, { local, ranked: rows.map(r => r.item.id) })
    }
    trace.hasRank ||= !!(rows.length || vector?.leader)
    trace.fused ||= !!(fusion && local.length && semantic.length)
    trace.semantic = semantic.length
    if (trace.path) trace.path.semantic = semantic
    if (matches.length && !rows.length) trace.rejected = 'mismatch'
    if (rows.length || semantic.length) trace.rejected ??= 'weak'

    const gate = auto ? memoryRules.auto : memoryRules.search
    const strict = preset === 'strict'
    const coverage = auto ? (strict ? memoryRules.strict.autoCoverage : memoryRules.auto.coverage)
        : strict ? memoryRules.strict.searchCoverage : keywords.review && preset === 'review' ? memoryRules.reviewCoverage : memoryRules.search.coverage
    const best = auto ? 0 : rows.reduce((n, row) => Math.max(n, row.keyword), 0)
    const eligible: GrowthItem[] = []
    const leads: GrowthItem[] = []
    for (const [index, row] of rows.entries()) {
        const { item, keyword } = row
        if (auto && blocksAutomaticMemory(text, item.text)) {
            trace.riskBlocked = true
            trace.unsupported = true
            continue
        }
        if (best && keyword !== best) continue
        if (!best && index && (!vector || auto)) break
        const pair = !best && !row.decisive && !row.hint && (!row.direct || row.coverage < coverage)
        if (!best) {
            if (!row.confident || (pair && (index || strict || row.confidence < gate.pairScore ||
                row.coverage < gate.pairCoverage))) continue
            if (!row.decisive && !row.hint && topicOnly(text, item.text)) continue
            const margin = pair ? gate.pairRatio : strict ? 1.25 : 1.1
            if ((auto || pair) && rows.slice(1).some(other => row.score < other.score * margin &&
                (!auto || strict || !keywords.incompatible(other.item.text)))) continue
        }
        trace.judged = true
        const consensus = !!(fts && keyword && vector?.leader === item && local[0] === item.id)
        const verdict = judgeAnswer(text, keywords, item, pair ? { kind: 'pair' } : {
            kind: 'lexical', matched: auto ? undefined : keyword,
            consensus,
            allowLead: !!(best && keywords.review && !vector && !strict)
        })
        if (verdict !== 'supported') {
            trace.unsupported = true
            if (verdict === 'lead') leads.push(item)
            continue
        }
        eligible.push(item)
    }
    if (!vector) {
        trace.passed = !!eligible.length
        if (eligible.length || !leads.length) return eligible
        trace.lead = true
        return leads
    }

    const { leader, scores, needsOverlap } = vector
    // For an explicit memory-system review, route semantic competition through
    // memory-domain notes first. The raw scores remain untouched; only the
    // candidate shortlist changes, so thresholds and audit values still refer
    // to the model's original cosine scores. Auto/check never use this prior.
    const domainScores = !auto && keywords.review && memorySystemQuery(text)
        ? new Map([...scores.entries()].filter(([id]) => memorySystemNote(vector.notes.get(id)?.text ?? '')))
        : undefined
    const semanticScores = domainScores?.size ? domainScores : scores
    const domainLeader = domainScores?.size ? vector.notes.get([...domainScores.keys()][0]) : undefined
    // A near-tied semantic pool normally abstains.  For an explicit MCP
    // review, retain the lexical winner when the vector top is the same note:
    // this is independent text corroboration, not a free semantic promotion.
    // Auto/check and vector-only candidates still fail closed.
    const semanticTop = [...semanticScores.keys()][0]
    const tiedLexicalLeader = !leader && !domainLeader && !auto && keywords.review && semanticTop &&
        lexical?.[0]?.id === semanticTop && (semanticScores.get(semanticTop) ?? 0) >= memoryRules.corroborated.score
        ? vector.notes.get(semanticTop) : undefined
    const selectedLeader = domainLeader ?? leader ?? tiedLexicalLeader
    const selectedNeedsOverlap = domainLeader ? false : leader ? needsOverlap : !!tiedLexicalLeader
    // MCP-only semantic rescue. Explicit review can tolerate a lower cosine
    // than automatic injection, but only with a clear lead, two independent
    // topic terms and a supported original note. Auto/check remain unchanged.
    if (!auto && keywords.review && !keywords.required && !keywords.softPriorityIdentifier && semanticTop) {
        const ordered = [...semanticScores.entries()]
        const top = ordered[0]
        const scoreFloor = domainLeader ? 0.50 : 0.55
        const marginFloor = domainLeader && (domainScores?.size ?? 0) <= 1 ? 0 : 0.01
        const candidate = vector.notes.get(semanticTop)
        const margin = top ? top[1] - (ordered[1]?.[1] ?? 0.5) : 0
        const overlap = candidate ? topicOverlap(text, candidate.text) : 0
        const topicRescue = candidate ? memoryTopicAnchor(text, candidate.text) : false
        const systemRescue = candidate ? memorySystemQuery(text) && memorySystemNote(candidate.text) : false
        const evidence = overlap >= 2 || topicRescue || systemRescue
        const judged = candidate && judgeAnswer(text, keywords, candidate, { kind: 'semantic', corroborate: false })
        const versionQuestion = /版本号|哪个版本|什么版本|版本是多少/.test(text)
        const versionEvidence = !versionQuestion || /\bv?\d+(?:\.\d+)+\b/i.test(candidate?.text ?? '') ||
            /版本(?:号)?\s*(?:是|为|[:：]|后缀|前缀)/.test(candidate?.text ?? '')
        if (candidate && top && top[1] >= scoreFloor && margin >= marginFloor &&
            !eligible.includes(candidate) &&
            evidence &&
            !excludedByProfile(text, candidate.profile) && !keywords.conflicts(candidate.text) &&
            versionEvidence &&
            (!keywords.action || keywords.action(candidate.text)) &&
            (judged !== 'rejected' || ((topicRescue || systemRescue) && !mismatchedAttribute(text, candidate.text)) ||
                (overlap >= 2 && !mismatchedAttribute(text, candidate.text)))) {
            eligible.unshift(candidate)
            trace.judged = true
            trace.passed = true
            return eligible
        }
    }
    const softPriority = keywords.softPriorityIdentifier && keywords.review && !auto
    if (softPriority) {
        const ordered = [...semanticScores.entries()]
        const top = ordered[0]
        const margin = top ? top[1] - (ordered[1]?.[1] ?? 0.5) : 0
        const pass = !!top && selectedLeader?.id === top[0] && top[1] >= 0.70 && margin >= 0.10 &&
            topicOverlap(text, selectedLeader.text) >= 2
        if (!pass) {
            trace.rejected = 'weak'
            trace.unsupported = true
            trace.passed = !!eligible.length
            return eligible
        }
        // A priority label is the one deliberate exception to the normal
        // semantic-answerability gate.  The caller asked for a reviewed P0-P3
        // task, so the bounded score/margin/topic gate above is the admission
        // proof.  Keep profile and contradictory-target vetoes in force.
        if (selectedLeader && !excludedByProfile(text, selectedLeader.profile) &&
            !keywords.conflicts(selectedLeader.text)) {
            if (!eligible.includes(selectedLeader)) eligible.unshift(selectedLeader)
            trace.judged = true
            trace.passed = true
            return eligible
        }
    }
    if (selectedLeader && !eligible.includes(selectedLeader) && (!eligible.length || (!best && !auto))) {
        trace.judged = true
        const lowScoreAuto = auto && (semanticScores.get(selectedLeader.id) ?? 0) < memoryRules.auto.score + 0.02
        // Automatic injection must not answer an open-ended relationship
        // question from a single moderate vector; explicit MCP review can.
        const autoRelationshipQuestion = auto && /有关|相关|有关系|关系吗/.test(text)
        if (autoRelationshipQuestion || (lowScoreAuto && !semanticAnchor(text, selectedLeader.text))) {
            trace.rejected = 'weak'
            trace.unsupported = true
        } else if (judgeAnswer(text, keywords, selectedLeader, { kind: 'semantic', corroborate: !!selectedNeedsOverlap }) === 'rejected') {
            trace.unsupported = true
        } else {
            // A moderate vector needs corroboration from the original
            // note, plus independent BM25 agreement or lexical confidence.
            const agrees = fts && local[0] === selectedLeader.id
            const [evidence] = rankMemories([selectedLeader], text, selectedNeedsOverlap && !agrees ? undefined : semanticScores, now)
            const supported = selectedNeedsOverlap && agrees ? evidence?.relevant : evidence?.confident
            if (supported) eligible.push(selectedLeader)
        }
    }
    // Weak votes and near ties cannot reorder independent lexical answers.
    if (fusion && !auto && eligible.length > 1 && selectedLeader && !selectedNeedsOverlap && eligible.includes(selectedLeader)) {
        eligible.sort((a, b) => fusion.get(b.id)! - fusion.get(a.id)! ||
            (semanticScores.get(b.id) ?? 0) - (semanticScores.get(a.id) ?? 0))
    }
    trace.passed = !!eligible.length
    return eligible
}

// Scores are pairwise, and admission is independent of them. Evaluating only
// the swappable slots is equivalent to scoring the whole shortlist then
// discarding the rejected rows. Never move an unscored item out of its slot.
export function orderSupported(eligible: GrowthItem[], order: Map<string, number>, trace: RecallTrace) {
    const scored = eligible.filter(item => order.has(item.id)).sort((a, b) => order.get(b.id)! - order.get(a.id)!)
    let i = 0
    return eligible.map(item => {
        if (!order.has(item.id)) return item
        const next = scored[i++]
        if (item !== next) trace.reordered = true
        return next
    })
}
