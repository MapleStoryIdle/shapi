import { excludedByProfile, memoryTerms, mismatchedAttribute, needsLiveData, rankMemories } from '@hapi/protocol/memoryRank'
import { judgeAnswer, missingVersionEvidence } from './memoryAnswer'
import { memoryRules, type GrowthItem, type RecallPreset } from '@hapi/protocol/schemas'
import { customSearchGate, meetsSemanticLead, recallDepth, reciprocalRanks, semanticWinner, topicOnly } from './adaptiveMemory'
import type { MemoryThresholdProbe } from './memoryThresholdProbe'
import type { memoryKeywords } from './memoryKeywords'
import type { MemoryMatches } from './memoryProvider'
import type { MemoryRecallDiagnostic, SearchPath } from './memorySearchAudit'
import { blocksAutomaticMemory } from './memoryRisk'
import { reviewContrast, reviewNovelty, reviewScorer, reviewWitness } from './memoryFusion'
import type { ScopedLexicalPool } from './memoryIndex'

type Keywords = ReturnType<typeof memoryKeywords>
export type RecallTrace = { local?: number; ranked?: number; semantic?: number; bm25?: boolean; rejected?: 'weak' | 'mismatch'
    hasRank?: boolean; judged?: boolean; passed?: boolean; fused?: boolean; reordered?: boolean
    reviewExperiment?: boolean; reviewContrast?: boolean; reviewShortlist?: boolean; reviewDiversity?: boolean; reviewConsensus?: boolean
    present?: boolean; unsupported?: boolean; riskBlocked?: boolean; lead?: boolean; unverifiedRescue?: string; path?: SearchPath
    diagnostic?: MemoryRecallDiagnostic; leadOrder?: string[]; probe?: MemoryThresholdProbe }

function rejectEvidence(trace: RecallTrace, id: string) {
    trace.probe?.reject(id, 'evidence')
    if (!trace.diagnostic) return
    const ids = (trace.diagnostic.rejected ??= [])
    if (!ids.includes(id)) ids.push(id)
}

// Revalidate the bounded batch after async retrieval. The margin MUST be
// measured before dropping stale revisions: never promote a runner-up.
export function vectorCandidates(matches: MemoryMatches, read: (ids: string[]) => GrowthItem[], auto: boolean, rules = memoryRules) {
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
    let strongestMissingScore: number | undefined
    for (const id of ids) {
        if (notes.has(id)) scores.set(id, matches.scores.get(id)!)
        else strongestMissingScore ??= matches.scores.get(id)!
    }
    const winner = semanticWinner(matches.scores, auto, rules)
    const leader = winner && notes.get(winner.id)
    const gap = leader && !winner?.needsOverlap && ids.length > 1
        ? matches.scores.get(ids[0])! - matches.scores.get(ids[1])! : 0
    return { notes, scores, leader, needsOverlap: winner?.needsOverlap, gap, strongestMissingScore }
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
export function rerankPool(lexical: GrowthItem[], vector: Vectors, text: string, keywords: Keywords, supported?: readonly GrowthItem[]) {
    const pool = new Map([...lexical, ...vector.notes.values()].map(n => [n.id, n]))
    const fusion = reciprocalRanks(lexical.map(n => n.id), [...vector.scores.keys()])
    const accepted = supported && new Set(supported.map(item => item.id))
    return [...fusion].sort((a, b) => b[1] - a[1]).map(([id]) => pool.get(id)!)
        .filter(note => (!accepted || accepted.has(note.id)) && !excludedByProfile(text, note.profile) && !keywords.conflicts(note.text))
        .slice(0, memoryRules.rerankDepth)
}

export function canDiscoverReview(text: string, keywords: Keywords, auto: boolean, fts: boolean, preset: RecallPreset) {
    return fts && keywords.review && !auto && preset !== 'strict' && !keywords.required &&
        !keywords.softPriorityIdentifier && !needsLiveData(text)
}

// Request-scoped only. Keep validated references outside the model batch
// and outside diagnostics, for slots freed by deduplication or size limits.
export type ReviewWindow = ScopedLexicalPool & { reserve?: GrowthItem[] }

export function rankCandidates(lexical: GrowthItem[] | undefined, vector: Vectors | undefined, text: string,
    keywords: Keywords, auto: boolean, now: number, trace: RecallTrace, fts: boolean, preset: RecallPreset = 'default',
    discovery = false, window?: ReviewWindow, rules = memoryRules) {
    const explore = discovery && canDiscoverReview(text, keywords, auto, fts, preset)
    if (explore) {
        trace.reviewExperiment = true
        trace.lead = false
        trace.leadOrder = undefined
        trace.unverifiedRescue = undefined
    }
    const local = lexical?.map(n => n.id) ?? []
    const semantic = vector ? [...vector.scores.keys()] : []
    const fusion = vector && lexical && fts ? reciprocalRanks(local, semantic) : undefined
    const legacy = rankDefault(lexical, vector, text, keywords, auto, now, trace, fts, preset, { local, semantic, fusion, explore }, rules)
    if (!explore) return legacy
    if (window?.ordered && !vector) trace.reviewShortlist = true
    const shortlist = (window?.ordered ?? lexical)?.slice(0, recallDepth) ?? []
    return rerankReview(legacy, shortlist, vector, text, keywords, now, trace, shortlist.length ? fusion : undefined, window, rules)
}

// The original policy supplies eligible answers, not an irrevocable order.
// Keep exact lookups and automatic, strict and degraded paths out of the experiment.
function rerankReview(legacy: GrowthItem[], local: GrowthItem[], vector: Vectors | undefined,
    text: string, keywords: Keywords, now: number, trace: RecallTrace, fusion?: ReadonlyMap<string, number>, window?: ReviewWindow, rules = memoryRules) {
    const score = reviewScorer(text, vector, fusion, rules)
    const answers: GrowthItem[] = []
    const leads: GrowthItem[] = []
    const scores = new Map<string, number>()
    const lexical = new Set(local.map(item => item.id))
    let witness: string | null | undefined
    const valid = (item: GrowthItem) => item.state === 'active' && item.useful !== false &&
        (item.expiresAt === undefined || item.expiresAt > now) && (item.validFrom === undefined || item.validFrom <= now) &&
        (item.validUntil === undefined || item.validUntil > now) && !item.supersededById &&
        !excludedByProfile(text, item.profile) && !keywords.conflicts(item.text) &&
        !mismatchedAttribute(text, item.text) && !missingVersionEvidence(text, item.text) &&
        (!keywords.action || keywords.action(item.text))
    for (const item of legacy) {
        if (scores.has(item.id)) continue
        if (!valid(item)) {
            rejectEvidence(trace, item.id)
            continue
        }
        // Without a BM25 vote, only the validated original vector winner
        // may survive. A runner-up cannot inherit its vote after rejection.
        if (vector && !lexical.has(item.id) && item.id !== vector.leader?.id) continue
        const evidence = score(item)
        const dense = (vector?.scores.get(item.id) ?? 0) >= rules.search.score
        const unconfirmed = vector?.needsOverlap && vector.leader?.id === item.id && !lexical.has(item.id)
        const provisional = trace.lead || unconfirmed || trace.unverifiedRescue === item.id
        // Concentration can preserve an already verified answer with one
        // original phrase, never rescue a failed verdict or a new candidate.
        if (witness === undefined && !provisional && !evidence.anchored && evidence.edges > 0 &&
            window?.complete && window.ordered) {
            witness = reviewWitness(text, window.ordered, vector, rules) ?? null
        }
        const consensus = !provisional && !evidence.anchored && evidence.edges > 0 && item.id === witness
        if (consensus) trace.reviewConsensus = true
        if (!evidence.anchored && !consensus && !(dense && evidence.edges)) continue
        const lead = provisional || !(evidence.anchored || consensus)
        if (lead && !vector && evidence.score < memoryRules.strict.searchCoverage) continue
        scores.set(item.id, lead ? evidence.reference : evidence.score)
        if (lead) leads.push(item)
        else answers.push(item)
    }

    // New candidates are references only. Fusion cannot turn a failed
    // evidence check into an answer, even when both sources agree.
    for (const note of answers.length ? [] : local) {
        const item = vector ? vector.notes.get(note.id) : note
        if (!item || scores.has(item.id)) continue
        if (!valid(item)) {
            rejectEvidence(trace, item.id)
            continue
        }
        const strong = (vector?.scores.get(item.id) ?? 0) >= rules.search.score
        if (vector && !strong && vector.leader !== item) continue
        const evidence = score(item)
        if (!evidence.anchored && !(strong && evidence.edges)) continue
        if (!vector && evidence.score < memoryRules.strict.searchCoverage) continue
        scores.set(item.id, evidence.reference)
        trace.judged = true
        leads.push(item)
    }
    const ranked = answers.length ? answers : leads
    let original: ReadonlyMap<string, number> | undefined
    if (ranked.length > 1 && new Set(ranked.map(item => scores.get(item.id))).size < ranked.length) {
        trace.reviewContrast = true
        original = reviewContrast(text, ranked)
    }
    ranked.sort((a, b) => scores.get(b.id)! - scores.get(a.id)! ||
        (original ? original.get(b.id)! - original.get(a.id)! : 0))
    trace.passed = answers.length > 0
    trace.lead = !trace.passed && !!ranked.length
    trace.hasRank ||= !!ranked.length
    trace.unsupported ||= trace.lead || (!ranked.length && !!legacy.length)
    if (!trace.lead) return ranked
    // Diminishing returns on source coverage and on overlapping original
    // text in a truncated reference list. Never reserve a slot or change admission.
    const limit = memoryRules.searchLimit
    if (fusion && vector && ranked.length > limit) {
        trace.reviewDiversity = true
        const remaining = ranked.map(item => ({ item, source: Number(lexical.has(item.id)) + 2 * Number(vector.scores.has(item.id)) }))
        const exposures = new Map<number, number>()
        const novelty = reviewNovelty(ranked)
        const unseen = new Map(ranked.map(item => [item.id, 1]))
        const chosen: GrowthItem[] = []
        while (chosen.length < limit) {
            let best = 0
            const gain = (row: typeof remaining[number]) => scores.get(row.item.id)! * unseen.get(row.item.id)! /
                (1 + (exposures.get(row.source) ?? 0))
            for (let i = 1; i < remaining.length; i++) if (gain(remaining[i]) > gain(remaining[best])) best = i
            const [next] = remaining.splice(best, 1)
            exposures.set(next.source, 1 + (exposures.get(next.source) ?? 0))
            chosen.push(next.item)
            if (chosen.length < limit) for (const { item } of remaining) {
                unseen.set(item.id, Math.min(unseen.get(item.id)!, novelty(item.id, next.item.id)))
            }
        }
        trace.leadOrder = trace.diagnostic ? [...chosen, ...remaining.map(row => row.item)].map(item => item.id) : undefined
        if (window) window.reserve = remaining.slice(0, limit).map(row => row.item)
        return chosen
    }
    trace.leadOrder = trace.diagnostic ? ranked.map(item => item.id) : undefined
    if (window && ranked.length > limit) window.reserve = ranked.slice(limit, limit * 2)
    return ranked.slice(0, limit)
}

// RRF compares positions, not raw BM25 against cosine. The second pass
// scores original documents independently of cosine.
function rankDefault(lexical: GrowthItem[] | undefined, vector: Vectors | undefined, text: string,
    keywords: Keywords, auto: boolean, now: number, trace: RecallTrace, fts: boolean, preset: RecallPreset,
    votes: { local: string[]; semantic: string[]; fusion?: ReadonlyMap<string, number>; explore: boolean }, rules: typeof memoryRules) {
    // Undefined means adaptive already searched the lexical pool and
    // abstained. Do not give its rejected candidates another lexical vote.
    const { local, semantic, fusion } = votes
    trace.bm25 ||= !!(fts && lexical && keywords.fts.terms.length)
    let docs = lexical ?? []
    if (lexical && vector) {
        const pool = new Map(docs.map(n => [n.id, n]))
        for (const [id, note] of vector.notes) pool.set(id, note)
        docs = [...pool.values()]
    }
    if (keywords.rankQuery !== text) docs = docs.filter(n => !excludedByProfile(text, n.profile))
    const matches = rankMemories(docs, keywords.rankQuery, undefined, now, trace,
        !auto || keywords.required ? keywords : undefined, rules.confidence)
    if (trace.probe) {
        if (vector) trace.probe.semantic(vector.scores, vector.notes, rules, vector.strongestMissingScore)
        for (const row of matches) trace.probe.candidate(row.item, row.confidence, row.threshold)
    }
    const action = keywords.action
    const rows = action ? matches.filter(r => {
        if (action(r.item.text)) return true
        rejectEvidence(trace, r.item.id)
        return false
    }) : matches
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

    const gate = auto ? rules.auto : rules.search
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
            rejectEvidence(trace, item.id)
            trace.probe?.reject(item.id, 'risk')
            continue
        }
        if (best && keyword !== best) continue
        if (!best && index && (!vector || auto)) break
        const pair = !best && !row.decisive && !row.hint && (!row.direct || row.coverage < coverage)
        if (!best) {
            if (row.confidence < row.threshold) trace.probe?.reject(item.id, 'confidence')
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
            else rejectEvidence(trace, item.id)
            continue
        }
        if (trace.probe) {
            const reported = trace.probe.candidate(item)
            reported.via = 'lexical'
            if (best) delete reported.threshold
        }
        eligible.push(item)
    }
    if (!vector) {
        trace.passed = !!eligible.length
        if (eligible.length || !leads.length) return eligible
        trace.lead = true
        return leads
    }
    // The legacy rescue can insert a weak semantic match ahead of an
    // independent lexical result. In the experiment it gets no such vote.
    if (votes.explore && eligible.length && !vector.gap) return eligible

    const { leader, scores, needsOverlap } = vector
    // A custom semantic gate is final for the vector path, including
    // supplementary review rescues. Independent lexical answers still stand.
    const custom = !auto && customSearchGate(rules)
    if (custom && !leader) {
        trace.passed = !!eligible.length
        return eligible
    }
    // For an explicit memory-system review, route semantic competition through
    // memory-domain notes first. The raw scores remain untouched; only the
    // candidate shortlist changes, so thresholds and audit values still refer
    // to the model's original cosine scores. Auto/check never use this prior.
    // A missing original cannot be classified into a narrower domain.
    // Compare with the original challengers if a revision was vetoed.
    const domainScores = !custom && vector.strongestMissingScore === undefined && !auto && keywords.review && memorySystemQuery(text)
        ? new Map([...scores.entries()].filter(([id]) => memorySystemNote(vector.notes.get(id)?.text ?? '')))
        : undefined
    const semanticScores = domainScores?.size ? domainScores : scores
    const domainLeader = domainScores?.size ? vector.notes.get([...domainScores.keys()][0]) : undefined
    // A near-tied semantic pool normally abstains.  For an explicit MCP
    // review, retain the lexical winner when the vector top is the same note:
    // this is independent text corroboration, not a free semantic promotion.
    // Auto/check and vector-only candidates still fail closed.
    const contenders = semanticScores.entries()
    const [semanticTop, top] = contenders.next().value ?? []
    const tiedLexicalLeader = !leader && !domainLeader && !auto && keywords.review && semanticTop &&
        lexical?.[0]?.id === semanticTop && (semanticScores.get(semanticTop) ?? 0) >= memoryRules.corroborated.score
        ? vector.notes.get(semanticTop) : undefined
    const selectedLeader = domainLeader ?? leader ?? tiedLexicalLeader
    const selectedNeedsOverlap = domainLeader ? false : leader ? needsOverlap : !!tiedLexicalLeader
    const runner = contenders.next().value?.[1]
    const missing = vector.strongestMissingScore
    const challenger = runner === undefined || missing === undefined ? runner ?? missing : Math.max(runner, missing)
    const margin = top === undefined ? 0 : top - (challenger ?? 0.5)
    // MCP-only semantic rescue. Explicit review can tolerate a lower cosine
    // than automatic injection, but only with a clear lead, two independent
    // topic terms and a supported original note. Auto/check remain unchanged.
    if (!auto && keywords.review && !keywords.required && !keywords.softPriorityIdentifier && semanticTop) {
        const scoreFloor = custom ? gate.score : domainLeader ? 0.50 : 0.55
        const marginFloor = custom ? gate.margin : domainLeader && (domainScores?.size ?? 0) <= 1 ? 0 : 0.01
        const candidate = vector.notes.get(semanticTop)
        const overlap = candidate ? topicOverlap(text, candidate.text) : 0
        const topicRescue = candidate ? memoryTopicAnchor(text, candidate.text) : false
        const systemRescue = candidate ? memorySystemQuery(text) && memorySystemNote(candidate.text) : false
        const evidence = overlap >= 2 || topicRescue || systemRescue
        const judged = candidate && judgeAnswer(text, keywords, candidate, { kind: 'semantic', corroborate: false })
        if (candidate && top !== undefined && top >= scoreFloor && meetsSemanticLead(margin, marginFloor) &&
            !eligible.includes(candidate) &&
            evidence &&
            !excludedByProfile(text, candidate.profile) && !keywords.conflicts(candidate.text) &&
            !missingVersionEvidence(text, candidate.text) &&
            (!keywords.action || keywords.action(candidate.text)) &&
            (judged !== 'rejected' || ((topicRescue || systemRescue) && !mismatchedAttribute(text, candidate.text)) ||
                (overlap >= 2 && !mismatchedAttribute(text, candidate.text)))) {
            eligible.unshift(candidate)
            trace.judged = true
            trace.passed = true
            if (votes.explore && judged !== 'supported') {
                // In the experiment a legacy topical rescue cannot upgrade
                // a failed original-evidence judgement into an answer.
                trace.unverifiedRescue = candidate.id
                rejectEvidence(trace, candidate.id)
            }
            return eligible
        }
    }
    const softPriority = keywords.softPriorityIdentifier && keywords.review && !auto
    if (softPriority) {
        const pass = top !== undefined && selectedLeader && selectedLeader.id === semanticTop && top >= 0.70 && margin >= 0.10 &&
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
        const lowScoreAuto = auto && (semanticScores.get(selectedLeader.id) ?? 0) < rules.auto.score + 0.02
        // Automatic injection must not answer an open-ended relationship
        // question from a single moderate vector; explicit MCP review can.
        const autoRelationshipQuestion = auto && /有关|相关|有关系|关系吗/.test(text)
        if (auto && blocksAutomaticMemory(text, selectedLeader.text)) {
            trace.riskBlocked = true
            trace.unsupported = true
            rejectEvidence(trace, selectedLeader.id)
            trace.probe?.reject(selectedLeader.id, 'risk')
        } else if (autoRelationshipQuestion || (lowScoreAuto && !semanticAnchor(text, selectedLeader.text))) {
            trace.rejected = 'weak'
            trace.unsupported = true
        } else if (judgeAnswer(text, keywords, selectedLeader, { kind: 'semantic', corroborate: !!selectedNeedsOverlap }) === 'rejected') {
            trace.unsupported = true
            rejectEvidence(trace, selectedLeader.id)
        } else {
            // A moderate vector needs corroboration from the original
            // note, plus independent BM25 agreement or lexical confidence.
            const agrees = fts && local[0] === selectedLeader.id
            const [evidence] = rankMemories([selectedLeader], text, selectedNeedsOverlap && !agrees ? undefined : semanticScores,
                now, undefined, undefined, rules.confidence)
            if (evidence && trace.probe) {
                trace.probe.candidate(selectedLeader, evidence.confidence, evidence.threshold)
                if (evidence.confidence < evidence.threshold) trace.probe.reject(selectedLeader.id, 'confidence')
            }
            const supported = selectedNeedsOverlap && agrees ? evidence?.relevant : evidence?.confident
            if (supported) {
                if (trace.probe) trace.probe.candidate(selectedLeader).via = selectedNeedsOverlap ? 'corroborated' : 'semantic'
                eligible.push(selectedLeader)
            }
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
