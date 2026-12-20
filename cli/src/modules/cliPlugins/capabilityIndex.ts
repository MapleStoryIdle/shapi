import type { DiscoveryHints } from '@hapi/protocol/schemas'

// Index metadata is not an instruction, an action, or a grant. Never derive it
// from arbitrary argv, raw help text, environment values, credentials or Skill bodies.
export type SearchCard<T> = {
    key: string
    kind?: 'cli' | 'mcp' | 'skill'
    /** Reviewed managed skills require an explicit route action. */
    managed?: boolean
    name: string
    product?: string
    title: string
    topics: string[]
    actions: string[]
    discovered?: readonly string[]
    mutating?: boolean
    hints?: DiscoveryHints
    /** Declarative provider routing/eligibility constraints. */
    policy?: CapabilityProviderPolicy
    value: T
}

/**
 * Provider metadata, not ranking code. Each inner array is an OR group; all
 * groups must match. This lets a provider declare its environment and task
 * prerequisites without adding provider IDs to the matcher.
 */
export type CapabilityProviderPolicy = {
    eligibleAll?: readonly (readonly string[])[]
    routeAll?: readonly (readonly string[])[]
    routeExclude?: readonly string[]
}

// Generic vocabulary, not a catalog of external products. A registration can
// supply richer, reviewed hints; local registration must work without a model.
const concepts = [
    ['表结构', '列定义', '字段类型', '列类型', '数据字典', 'schema'],
    ['主键', '外键', '索引', '约束', '复合索引', '联合索引'],
    ['慢查询', '慢sql', '执行计划', 'explain'],
    ['分支', 'branch', 'branches'], ['未提交', '工作区', '本地改动', '工作树'],
    ['流水线', '构建', 'pipeline', 'ci'], ['计划任务', '定时任务', '自动化任务'],
    ['排障', '排查', '故障定位', 'troubleshoot'], ['日志', 'logs', 'log'],
    ['链路', 'trace', 'traceid', '追踪号'], ['作业号', '作业id', '供应商作业', '轮询日志', '任务回包'],
    ['日志查询', '查日志', '日志搜索', '日志检索'], ['文档用法', '文档帮助'], ['知识库用法', '知识库帮助'], ['监控', 'metrics', 'monitoring'],
    ['插件诊断', '插件健康', '插件绑定', '插件授权'],
    ['开发环境', '项目环境', '环境配置'], ['项目经验', '历史记忆', '踩坑'],
    ['文档', 'docs', 'documentation'], ['知识库', 'wiki'],
    ['图表', '可视化', 'visualization'], ['演示文稿', '幻灯片', 'slides', 'ppt'],
    ['游戏界面', '战斗界面', '游戏ui', 'hud'], ['界面设计', '交互设计', 'ui', 'ux'],
    ['图片', '图像', 'image'], ['视频', 'video'], ['音频', 'audio'],
    ['容器', 'containers', 'container'], ['部署', 'deployment', 'rollout'],
    ['消息推送', '通知推送', '推送消息'], ['发帖', '发布帖子', '论坛发帖'],
    // Cross-language concepts are deliberately generic. They bridge the
    // wording used by an agent with a reviewed card's title/alias; they do
    // not name a provider or grant an action.
    ['合并请求', 'merge request', 'pull request', 'pullrequest', 'mr'],
    ['访问令牌', '访问 token', 'credential', 'credentials', 'access token'],
    ['运行器', 'runner', '执行器'],
    ['安装包', '包体', 'artifact', 'artifacts', 'apk', 'ipa'],
    ['云存档', 'cloud save', 'cloudsave'], ['激励视频', 'rewarded video', 'rewarded ads']
]
const weak = new Set('查询 查看 搜索 列出 怎么 如何 帮我 一下 打开 状态 记录 信息 详情 结果 项目 当前 最近 历史 今天 真实 任务 执行 创建 新建 启用 停用 暂停 删除 管理 修改 触发 重跑 插入 更新 操作 使用 服务 用法 命令 配置 支持 说明 这个 可以 需要 提交 帮助 功能 运行 列表 确认 数据 外部 接入 诊断 评估 验证 只读 端口 健康 核验 核对 页面 网页 响应 访问 内容 工具 能力 调用 审计 统计 以及 通过 the for and use show cli mcp skill get list run command help update insert'.split(' '))
const environmentTerm = (term: string) => /^(?:生产|线上|环境|测试|开发|非生|prod|production|dev|test|staging)$/i.test(term)

// Old log adapters remain in historical prompts and saved agent plans. Treat
// them as aliases of the canonical provider before scoring; otherwise the
// environment words in the same request can incorrectly promote another tool.
export function normalizeCapabilityText(value: string) {
    return value.normalize('NFKC').replace(/\bbc-logs-(?:cli|search)\b/gi, 'bc-logs')
}

function markerMatches(text: string, marker: string) {
    const value = marker.normalize('NFKC').toLowerCase()
    const normalized = text.normalize('NFKC').toLowerCase()
    if (/^[a-z0-9][a-z0-9._-]*$/.test(value)) {
        const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp('(?:^|[^a-z0-9-])' + escaped + '(?:$|[^a-z0-9-])', 'i').test(normalized)
    }
    return normalized.replace(/\s+/g, '').includes(value.replace(/\s+/g, ''))
}

function policyGroupsMatch(text: string, groups: readonly (readonly string[])[] | undefined) {
    return !groups || groups.every(group => group.some(marker => markerMatches(text, marker)))
}

export function matchesCapabilityPolicy(text: string, policy: CapabilityProviderPolicy) {
    return policyGroupsMatch(text, policy.routeAll) &&
        policyGroupsMatch(text, policy.eligibleAll) &&
        !(policy.routeExclude?.some(marker => markerMatches(text, marker)) ?? false)
}

function toolId<T>(card: SearchCard<T>) {
    const separator = card.key.indexOf('/')
    return separator > 0 ? card.key.slice(0, separator) : card.key
}

const actionVocabulary = new Set('查 查看 查询 检索 搜索 获取 读取 列出 检查 排查 诊断 审计 核查 核实 核验 浏览 枚举 列举 显示 展示 解释 评估 验证 比较 构建 部署 发布 上传 创建 触发 管理 撤销 分享 写入 更新 删除 运行 执行 接入 注册 配置 设置 隐藏 置顶 添加 播放 加载'.split(' '))
const writeActionVocabulary = new Set('创建 新建 生成 上传 触发 撤销 分享 写入 更新 删除 运行 执行 接入 注册 添加 播放'.split(' '))
const equivalentActions = [
    ['查询', '查看', '列出', '检索', '搜索', '查', '获取', '读取', '核对', '核验', '检查', '排查', '诊断', '审计', '核查', '核实', '浏览', '枚举', '列举', '显示', '展示'],
    ['创建', '新建', '生成'],
    ['修改', '更新', '变更', '设置', '配置'],
    ['删除', '撤销', '取消', '移除'],
    ['触发', '运行', '执行', '启动']
] as const

// Normalize only generic action verbs. Product nouns and safety verbs remain
// untouched, so "查看流水线" can match a declared "查询流水线" action while
// "删除流水线" cannot match it.
function canonicalAction(value: string) {
    let result = value.normalize('NFKC').toLowerCase()
        .replace(/[\p{P}\p{S}]+/gu, '')
        .replace(/\s+/g, '')
    for (const [canonical, ...aliases] of equivalentActions) {
        for (const alias of aliases) result = result.replaceAll(alias, canonical)
    }
    return result
}

function actionFamily(value: string) {
    const normalized = value.normalize('NFKC').toLowerCase()
    return equivalentActions.find(group => group.some(alias => normalized.includes(alias)))?.[0]
}

function actionMatches(text: string, action: string) {
    // “执行/运行状态(结果/记录)” is a read request, not consent to trigger
    // a job. Keep this generic guard ahead of action-family normalization.
    if ((/(?:执行|运行|触发)(?:状态|结果|记录|历史)/.test(text)
        || /(?:不|不要|无需|不用|禁止|不能)(?:触发|运行|执行)/.test(text))
        && /^(?:触发|运行|执行)/.test(action)) {
        return false
    }
    const query = canonicalAction(text)
    const declared = canonicalAction(action)
    if (!declared) return false
    if (query.includes(declared)) {
        return true
    }
    // A reviewed generic concept can bridge Chinese and English action
    // wording, but it is still checked against the declared action text.
    const queryFamily = actionFamily(text)
    const declaredFamily = actionFamily(action)
    if (!queryFamily || queryFamily !== declaredFamily) return false
    return concepts.some(group => group.some(term => markerMatches(text, term))
        && group.some(term => markerMatches(action, term)))
}

export type CapabilityIntentSlots = {
    environment: string[]
    action: string[]
    topic: string[]
    target: string[]
}

// A small, model-free intent parser. It deliberately extracts generic slots
// from the query rather than naming products or writing per-tool branches.
export function parseIntentSlots(value: string): CapabilityIntentSlots {
    const text = normalizeCapabilityText(value)
    const all = [...new Set(terms(text))]
    const environment = all.filter(environmentTerm)
    const action = all.filter(term => actionVocabulary.has(term))
    const target = all.filter(term => /^[a-z][a-z0-9]{2,47}$/i.test(term) && !environmentTerm(term))
    const topic = all.filter(term => !weak.has(term) && !environmentTerm(term) && !target.includes(term) && !action.includes(term))
    return { environment, action, topic, target }
}

function contextDependent(slots: CapabilityIntentSlots, text: string) {
    // Do not let an old session topic leak into a complete new request. Only
    // short/elliptical follow-ups or explicit references may borrow context.
    return /这个|它|上面|刚才|继续|同样|相关|再查|仍然|该问题|这个任务/i.test(text)
        || slots.topic.length === 0 && slots.target.length === 0 && text.length <= 24
}

function terms(value: string) {
    const words: string[] = []
    for (const token of value.normalize('NFKC').toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []) {
        if (/^[a-z0-9]/.test(token)) words.push(token)
        else for (let i = 1; i < token.length; i++) words.push(token.slice(i - 1, i + 1))
    }
    return words
}

export function keywords(text: string) {
    const parts = text.slice(0, 512).replace(/([a-z])([A-Z])/g, '$1 $2')
    return new Set(terms(parts + (parts !== text ? ' ' + text.slice(0, 512) : '')).filter(t => !weak.has(t) && (/^[a-z][a-z0-9]{2,47}$/.test(t) || /^[\p{Script=Han}]{2}$/u.test(t))))
}

export function indexDescription<T>(card: SearchCard<T>) {
    const raw = [card.name, card.title, ...card.topics, ...card.actions].join(' ').toLowerCase()
    const words = new Set(terms(raw))
    const aliases = concepts.filter(group => group.some(term => /^[a-z]/.test(term) ? words.has(term) : raw.includes(term)))
        .flat().filter(term => !raw.includes(term))
    return [raw, ...aliases, card.hints?.summary, ...card.hints?.aliases ?? []].join(' ')
}

type Posting = { index: number; score: number }

// Capability search must abstain rather than turn a weak lexical overlap into
// an execution suggestion. These values operate on the composite score below;
// exact product/action matches receive large explicit bonuses and bypass the
// ambiguity check naturally.
export const CAPABILITY_RESULT_LIMIT = 3
export const CAPABILITY_MIN_SCORE = 2
export const CAPABILITY_MIN_MARGIN = 0.5
// Secondary results must be close enough to the leading evidence. Returning
// every lexical overlap is the main source of irrelevant tool context.
export const CAPABILITY_SECONDARY_RATIO = 0.65
const CAPABILITY_STRONG_SCORE = 10

// Resolve high-confidence environment/product conflicts against *eligible*
// cards only. Missing test bindings must never fall through to production.
function preferred<T>(text: string, cards: SearchCard<T>[]) {
    // An explicitly named provider is resolved by the normal exact-ID scorer;
    // no routing policy may override the user's selection.
    if (cards.some(card => !card.key.includes('/') && markerMatches(text, card.key))) return undefined
    for (const [index, card] of cards.entries()) {
        if (!card.policy) continue
        if (!policyGroupsMatch(text, card.policy.routeAll)) continue
        if (card.policy.routeExclude?.some(marker => markerMatches(text, marker))) continue
        return index
    }
    return undefined
}

export function buildIndex<T>(cards: SearchCard<T>[]) {
    cards = cards.slice().sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    const postings = new Map<string, Posting[]>()
    const topicTerms = cards.map(card => new Set(terms([card.name, card.title, ...card.topics, ...card.actions,
        card.hints?.summary ?? '', ...card.hints?.aliases ?? []].join(' '))))
    // Isolate machine-observed names from the curated corpus: never affect IDF,
    // displace a known match, manufacture an action or infer a write.
    const secondary = new Map<string, number | number[]>()
    const observedByCard = cards.map(() => new Set<string>())
    const lengths = cards.map((card, index) => {
        if (card.discovered && !card.mutating) {
            const keys = new Set<string>()
            for (const name of card.discovered.slice(0, 96)) {
                if (/^[a-z][a-z0-9]{2,47}$/.test(name)) {
                    if (!weak.has(name)) keys.add(name)
                } else {
                    for (const word of keywords(name)) keys.add(word)
                }
                if (keys.size >= 128) break
            }
            for (const word of keys) observedByCard[index].add(word)
            for (const word of keys) {
                const hits = secondary.get(word)
                if (hits === undefined) secondary.set(word, index)
                else if (typeof hits === 'number') secondary.set(word, [hits, index])
                else hits.push(index)
            }
        }
        const tokens = terms(indexDescription(card))
        const counts = new Map<string, number>()
        for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1)
        for (const [term, score] of counts) {
            let list = postings.get(term)
            if (!list) postings.set(term, list = [])
            list.push({ index, score })
        }
        return tokens.length
    })
    const avg = lengths.reduce((sum, n) => sum + n, 0) / cards.length || 1
    for (const hits of postings.values()) {
        const idf = Math.log(1 + (cards.length - hits.length + 0.5) / (hits.length + 0.5))
        for (const hit of hits) {
            hit.score = idf * hit.score * 2.5 / (hit.score + 1.5 * (0.25 + 0.75 * lengths[hit.index] / avg))
        }
    }

    function rank(input: string, context = '') {
        const text = normalizeCapabilityText(input).trim().toLowerCase()
        const slots = parseIntentSlots(text)
        const contextualSlots = context && contextDependent(slots, text) ? parseIntentSlots(context) : undefined
        const kind = /\b(cli|mcp|skills?)\b/.exec(text)?.[1]?.replace(/s$/, '')
        const compact = text.replace(/\s+/g, '')
        const target = !kind || kind === 'cli' ? preferred(text, cards) : undefined
        if (target !== undefined) {
            return cards[target].mutating ? [] : [{ index: target, score: 1 }]
        }
        // "查看建表语句" is a metadata request, not consent to create a table.
        const createTable = /(?:申请|执行)建表/.test(compact)
        const alterTable = /(?:修改|变更|删除)(?:表|字段|列)?(?:注释|默认值)|(?:注释|默认值).{0,6}改[成为]/.test(compact)
        const definition = /\bddl\b|show\s+create\s+table\b/.test(text)
            || /建表(?:语句|原文|文件|脚本|定义|sql|代码)|完整表结构|表的?(?:原始|完整)定义|(?:字段|列|表)的?注释|字段默认值|表结构.{0,12}(?:默认值|常量|注释)/.test(compact)
        const ascii = new Set(text.match(/[a-z0-9._-]+/g))
        const contains = (value: string) => {
            const term = value.toLowerCase()
            return !!term && (/^[a-z0-9._-]+$/.test(term) ? ascii.has(term) : compact.includes(term.replace(/\s+/g, '')))
        }
        const retrievalTerms = new Map<string, number>()
        for (const term of new Set(terms(text))) retrievalTerms.set(term, 1)
        // Expand only through the reviewed generic vocabulary. This recovers
        // cross-language and paraphrased requests (for example “合并请求” ↔
        // “Pull Request”, or “浏览流水线” ↔ “查询流水线”) without adding a
        // provider-specific branch or treating a description as authority.
        const addExpansion = (value: string, weight: number) => {
            for (const term of terms(value)) {
                if (!weak.has(term)) retrievalTerms.set(term, Math.max(retrievalTerms.get(term) ?? 0, weight))
            }
        }
        for (const action of slots.action) {
            const group = equivalentActions.find(group => group.some(term => term === action))
            for (const alias of group ?? []) addExpansion(alias, .4)
        }
        for (const group of concepts.filter(group => group.some(term => contains(term)))) {
            for (const alias of group) addExpansion(alias, .45)
        }
        if (contextualSlots) {
            for (const term of [...contextualSlots.topic, ...contextualSlots.target]) {
                retrievalTerms.set(term, Math.max(retrievalTerms.get(term) ?? 0, .35))
            }
        }
        const scores = new Map<number, number>()
        for (const [term, weight] of retrievalTerms) {
            for (const { index, score } of postings.get(term) ?? []) {
                // Environment words select the deployment layer, not the
                // task. Keep them as a weak tie-breaker so "生产" cannot
                // outrank a card whose task topic is a better match.
                scores.set(index, (scores.get(index) ?? 0) + weight * (environmentTerm(term) ? score * .15 : score))
            }
        }
        const taskTerms = new Set([...slots.topic, ...slots.target])
        const contextualTerms = contextualSlots
            ? new Set([...contextualSlots.topic, ...contextualSlots.target])
            : undefined
        const hits: { index: number; score: number }[] = []
        for (const [index, bm] of scores) {
            const c = cards[index]
            // Generic words like “完整” and “原文” alone are not a table read.
            if (c.key === 'db/ddl' && (!definition || createTable || alterTable)) continue
            if (definition && !createTable && c.key === 'db/execute') continue
            const product = c.product !== undefined && contains(c.product)
            const exact = (!c.product && text === c.name.toLowerCase()) || text === c.key
            const explicitProduct = !c.key.includes('/') && contains(c.key)
            const explicitTool = markerMatches(text, toolId(c))
            const namePartMatches = c.name.toLowerCase().split(/[\s_./-]+/)
                .filter(part => part.length >= 2 && !weak.has(part))
                .filter(part => ascii.has(part)).length
            if (c.policy && !explicitTool && !policyGroupsMatch(text, c.policy.eligibleAll)) continue
            const related = product || (!c.product && contains(c.name)) || c.topics.some(contains)
            const action = c.actions.some(t => (related || !weak.has(t.toLowerCase())) && actionMatches(compact, t))
            const topicMatches = [...taskTerms].filter(term => topicTerms[index].has(term)).length
            const actionSlotMatches = slots.action.filter(term => topicTerms[index].has(term)).length
            const targetMatches = slots.target.filter(term => topicTerms[index].has(term)).length
            const contextMatches = contextualTerms
                ? [...contextualTerms].filter(term => topicTerms[index].has(term)).length
                : 0
            const topicEvidence = topicMatches > 0 || contextMatches > 0
            const observedMatches = [...retrievalTerms.keys()].filter(term => observedByCard[index].has(term)).length
            const actionId = c.key.includes('/') ? c.key.slice(c.key.lastIndexOf('/') + 1) : undefined
            const parentId = c.key.includes('/') ? c.key.slice(0, c.key.lastIndexOf('/')) : undefined
            const explicitAction = !!actionId && !!parentId && contains(parentId) && contains(actionId)
            const namedAction = explicitAction || product && (contains(c.name) || contains(c.title) || action)
            const titleEvidence = terms(c.title).some(term => !weak.has(term) && !environmentTerm(term) && term.length > 1 && contains(term))
            const aliasEvidence = c.hints?.aliases.some(contains) ?? false
            // Managed skills are reviewed routes, not general-purpose product
            // descriptions. Do not let a generic word from their summary leak
            // into unrelated requests; use their declared route actions.
            const managedRoute = c.managed || c.key.startsWith('managed:')
            const managedAction = managedRoute && c.actions.some(action => actionMatches(compact, action))
            if (managedRoute && !managedAction && !exact) continue
            const metadata = [c.name, c.title, ...c.topics, ...c.actions].join(' ').toLowerCase()
            const conceptEvidence = concepts.some(group => group.some(term => contains(term)
                && !weak.has(term.toLowerCase()) && !actionVocabulary.has(term.toLowerCase()))
                && group.some(term => metadata.includes(term.toLowerCase())))
            const specificTargetMatches = slots.target.filter(term => !weak.has(term) && topicTerms[index].has(term)).length
            if (product && !namedAction && !exact) continue
            // A declared action is a safety boundary for every card, not only
            // write-capable cards. Do not let a concept synonym (for example
            // “合并请求” ↔ “Pull Request”) turn a delete/execute request into
            // a read suggestion when the card has no matching action.
            const writeIntent = slots.action.some(term => writeActionVocabulary.has(term))
            if (writeIntent && c.actions.length && !action && !exact && !namedAction) continue
            // Authentication/integration setup is not a read-only inbox or
            // documentation lookup. Require a declared setup action instead
            // of admitting a broad provider profile on “OAuth 登录接入”.
            const integrationIntent = /oauth|登录(?:接入|配置)?|(?:接入|集成)(?:账号|服务|邮箱)|扩展/.test(compact)
            if (integrationIntent && !action && !exact && !namedAction) continue
            // Navigation is only an offer to open an owner-operated panel.
            // A write request still requires an explicit, scoped action.
            const negatedWrite = /(?:不|不要|无需|不用|禁止|不能)(?:触发|运行|执行)/.test(compact)
            if (c.mutating && (negatedWrite || !action) && !exact && !namedAction) continue
            // A posting alone is not evidence: it may come from a broad
            // description or an observed name. Require a curated title,
            // product/action, topic, alias, or exact match to admit a card.
            // A single title token is not enough evidence. It is common for
            // unrelated tools to mention the same generic verb (for example
            // "接入", "诊断" or "部署"). Require either a product/alias hit,
            // a multi-token task match, or a concrete action before admitting
            // a card. This is deliberately catalog-agnostic.
            const taskEvidence = topicMatches >= 2 || related && topicMatches > 0
                || specificTargetMatches > 0 || contextMatches > 0 || aliasEvidence
            const evidence = exact || explicitProduct || namedAction || action || namePartMatches > 0 || observedMatches > 0 || taskEvidence
                || titleEvidence && (topicMatches >= 2 || specificTargetMatches > 0)
                || conceptEvidence
            if (!evidence) continue
            const score = bm + (explicitAction ? 70 : explicitProduct ? 45 : namedAction ? 12 : 0) + (definition && c.key === 'db/ddl' ? 16 : 0) + (kind && c.kind === kind ? 5 : 0) + (exact ? 30 : 0) + (related ? 2 : 0)
                + (titleEvidence || conceptEvidence ? 2 : 0)
                + Math.min(topicMatches, 4) * 1.5
                + Math.min(actionSlotMatches, 2) * .35
                + Math.min(targetMatches, 2) * .75
                + Math.min(namePartMatches, 3) * 8
                + Math.min(observedMatches, 2) * 3
                + Math.min(contextMatches, 2) * 1.25
                + (action ? c.mutating ? 10 : 5 : 0)
                + (c.hints?.aliases.some(contains) ? 2 : 0)
            if (score < CAPABILITY_MIN_SCORE) continue
            hits.push({ index, score })
        }
        if (!hits.length) {
            const votes = new Map<number, number>()
            const vote = (index: number) => {
                const card = cards[index]
                const explicitTool = markerMatches(text, toolId(card))
                if ((!card.policy || explicitTool || policyGroupsMatch(text, card.policy.eligibleAll))
                    && (!kind || card.kind === kind)) votes.set(index, (votes.get(index) ?? 0) + 1)
            }
            for (const word of keywords(input)) {
                const matches = secondary.get(word)
                if (typeof matches === 'number') vote(matches)
                else matches?.forEach(vote)
            }
            for (const [index, score] of votes) hits.push({ index, score: CAPABILITY_MIN_SCORE + score * .25 })
        }
        const ordered = hits.sort((a, b) => b.score - a.score || a.index - b.index)
        const uniqueOrdered: { index: number; score: number }[] = []
        const seenTools = new Set<string>()
        for (const hit of ordered) {
            const id = toolId(cards[hit.index])
            if (seenTools.has(id)) continue
            seenTools.add(id)
            uniqueOrdered.push(hit)
        }
        const [lead, runnerUp] = uniqueOrdered
        if (lead && runnerUp && lead.score < CAPABILITY_STRONG_SCORE
            && lead.score - runnerUp.score < CAPABILITY_MIN_MARGIN) return []
        const confident = lead
            ? uniqueOrdered.filter((hit, index) => index === 0
                || hit.score >= lead.score * CAPABILITY_SECONDARY_RATIO
                && hit.score >= CAPABILITY_MIN_SCORE + 0.5)
            : uniqueOrdered
        return confident.slice(0, CAPABILITY_RESULT_LIMIT)
    }
    return (text: string, intents: readonly string[] = [], limit = CAPABILITY_RESULT_LIMIT, context = ''): T[] => {
        const combined = new Map<number, { original: number; intent: number; first: boolean; priority: number }>()
        const queries = [...new Set([text, ...intents])]
        for (const [part, query] of queries.entries()) {
            const hits = rank(part && /测试|非生产|开发环境|\b(?:test|dev|staging)\b/i.test(text)
                && !/生产|线上|\bprod(?:uction)?\b/i.test(query) ? '测试 ' + query : query, context)
            for (const [i, hit] of hits.entries()) {
                const row = combined.get(hit.index) ?? { original: 0, intent: 0, first: false, priority: Number.POSITIVE_INFINITY }
                const relative = hit.score / hits[0].score
                if (!part) row.original = relative
                else row.intent = Math.max(row.intent, relative)
                if (!i && (part || intents.includes(query))) row.first = true
                if (!i) row.priority = Math.min(row.priority, part === 0 ? -1 : part)
                combined.set(hit.index, row)
            }
        }
        const ordered = [...combined].sort(([i, a], [j, b]) => a.priority - b.priority
            || Number(b.first) - Number(a.first)
            || (b.original + b.intent) - (a.original + a.intent) || i - j)
        const output: T[] = []
        const seenTools = new Set<string>()
        for (const [i] of ordered) {
            const id = toolId(cards[i])
            if (seenTools.has(id)) continue
            seenTools.add(id)
            output.push(cards[i].value)
            if (output.length >= Math.min(CAPABILITY_RESULT_LIMIT, limit)) break
        }
        return output
    }
}
