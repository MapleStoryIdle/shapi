import type { CapabilityDiscoverySource, CapabilityHit, CliPluginRouting, DiscoveryHints } from '@hapi/protocol/schemas'
import type { HelpEntry } from './observed'

// Index metadata is not an instruction, an action, or a grant. Never derive it
// from arbitrary argv, raw help text, environment values, credentials or Skill bodies.
export type SearchCard<T> = {
    key: string
    kind?: 'cli' | 'mcp' | 'skill' | 'api' | 'platform'
    source?: CapabilityDiscoverySource
    group?: string
    /** Reviewed managed skills require an explicit route action. */
    managed?: boolean
    name: string
    product?: string
    title: string
    topics: string[]
    actions: string[]
    discovered?: readonly string[]
    /** Local help evidence belongs to a product, never to an executable action. */
    commands?: readonly HelpEntry[]
    mutating?: boolean
    hints?: DiscoveryHints
    /** Declarative provider routing/eligibility constraints. */
    policy?: CapabilityProviderPolicy
    routing?: CliPluginRouting
    available?: boolean
    value: T
}

/**
 * Provider metadata, not ranking code. Each inner array is an OR group; all
 * groups must match. This lets a provider declare its environment and task
 * prerequisites without adding provider IDs to the matcher.
 */
type MarkerGroups = readonly (readonly string[])[]
export type CapabilityProviderPolicy = {
    /** Public product names and exact link destinations, not action evidence. */
    names?: readonly string[]
    linkHosts?: readonly string[]
    eligibleAll?: MarkerGroups
    routeAll?: MarkerGroups
    routeAlternatives?: readonly MarkerGroups[]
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

const urlToken = /(^|[^a-z0-9._/@-])((?:[a-z][a-z0-9+.-]*:\/\/|(?:[a-z0-9._%+-]+(?::[^@\s]+)?@)?(?:[a-z0-9-]+\.)+[a-z0-9-]+(?=[/:?@#]))[^\s，。；、！？]*)/gi

/** The host is routing evidence. A URL's other parts are never search prose. */
export function splitCapabilityLinks(input: string) {
    const hosts = new Set<string>()
    const repositoryHosts = new Set<string>()
    // A full-width comma separates prose here; an ASCII comma inside a
    // URL parameter does not. Keep that distinction until URLs are removed.
    const text = input.replace(urlToken, (_match, prefix: string, label: string) => {
        const value = label.replace(/[)\]}>,.;"'，。；]+$/, '')
        const scp = /^git@([a-z0-9.-]+):[^/?#]/i.exec(value)
        if (scp) repositoryHosts.add(scp[1].toLowerCase())
        const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'https://' + value
        if (!URL.canParse(absolute)) return prefix + ' '
        const link = new URL(absolute)
        if (!link.username && !link.password && (link.protocol === 'http:' || link.protocol === 'https:')) {
            hosts.add(link.hostname)
            repositoryHosts.add(link.hostname)
        } else if (!link.password && (!link.username || link.username === 'git')
            && (link.protocol === 'ssh:' || link.protocol === 'git:')) {
            repositoryHosts.add(link.hostname)
        }
        return prefix + ' '
    })
    return { text: text.normalize('NFKC'), hosts, repositoryHosts }
}

function markerMatches(text: string, marker: string) {
    const value = marker.normalize('NFKC').toLowerCase()
    const normalized = text.normalize('NFKC').toLowerCase()
    if (/^[a-z0-9][a-z0-9._-]*$/.test(value)) {
        if (!normalized.includes(value)) return false
        const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return new RegExp('(?:^|[^a-z0-9-])' + escaped + '(?:$|[^a-z0-9-])', 'i').test(normalized)
    }
    return normalized.replace(/\s+/g, '').includes(value.replace(/\s+/g, ''))
}

function policyGroupsMatch(text: string, groups: MarkerGroups | undefined) {
    return !groups || groups.every(group => group.some(marker => markerMatches(text, marker)))
}

function eligibleForRanking(text: string, policy: CapabilityProviderPolicy) {
    return policyGroupsMatch(text, policy.eligibleAll)
        && !policy.routeExclude?.some(marker => markerMatches(text, marker))
}

export function matchesCapabilityPolicy(text: string, policy: CapabilityProviderPolicy) {
    if (policy.routeExclude?.some(marker => markerMatches(text, marker))) return false
    return (policyGroupsMatch(text, policy.routeAll) && policyGroupsMatch(text, policy.eligibleAll))
        || !!policy.routeAlternatives?.some(groups => policyGroupsMatch(text, groups))
}

function toolId<T>(card: SearchCard<T>) {
    const separator = card.key.indexOf('/')
    return separator > 0 ? card.key.slice(0, separator) : card.key
}

function isActionCard(card: SearchCard<unknown>) {
    return (!card.kind || card.kind === 'cli') && card.key.includes('/')
}

function hasProviderRoute(policy: CapabilityProviderPolicy) {
    return !!(policy.routeAll || policy.routeAlternatives)
}

function productMarker(name: string) {
    const quoted = normalizeCapabilityText(name).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return /^[a-z0-9._-]+$/i.test(name)
        ? new RegExp('(^|[^a-z0-9._-])' + quoted + '(?=$|[^a-z0-9._-])', 'g')
        : new RegExp('()' + quoted, 'g')
}

function taskWords(text: string) {
    return terms(text).filter(term => !weak.has(term) && !actionVocabulary.has(term) && !environmentTerm(term))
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

function negatedWriteIntent(text: string) {
    return /(?:不|不要|无需|不用|禁止|不能)(?:触发|运行|执行|启动)/.test(text)
}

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

const actionSegmenter = new Intl.Segmenter('zh', { granularity: 'word' })
function actionWords(text: string) {
    return Array.from(actionSegmenter.segment(text.normalize('NFKC').toLowerCase()), entry => entry.isWordLike ? entry.segment : '')
        .filter(Boolean).map(word => equivalentActions.find(group => group.some(alias => alias === word))?.[0] ?? word)
}

function coversAction(query: ReadonlySet<string>, action: string) {
    const tokens = new Set(actionWords(action).filter(word => !weak.has(word) || actionVocabulary.has(word)))
    return tokens.size >= 2 && [...tokens].every(word => query.has(word))
}

function supportsMutation(card: SearchCard<unknown>, text: string) {
    return text === card.key
        || card.actions.some(action => actionMatches(text, action) && (!weak.has(action.toLowerCase())
            || taskWords(text).some(word => taskWords([card.title, ...card.topics].join(' ')).includes(word))))
}

function actionMatches(text: string, action: string) {
    // “执行/运行状态(结果/记录)” is a read request, not consent to trigger
    // a job. Keep this generic guard ahead of action-family normalization.
    if ((/(?:执行|运行|触发|启动)\s*(?:状态|结果|记录|历史|详情)/.test(text)
        || negatedWriteIntent(text))
        && /^(?:触发|运行|执行|启动)/.test(action)) {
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
    const text = normalizeCapabilityText(splitCapabilityLinks(value).text)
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

// Search sees the original input. Only public catalog labels are needed
// afterwards for follow-ups and learning, not arbitrary values from the query.
export function matchedCapabilityLabels(text: string, hits: CapabilityHit[]) {
    const labels = new Set(terms(hits.map(hit => [
        hit.kind === 'skill' || hit.kind === 'api' ? hit.name : hit.kind === 'platform' ? hit.capabilityId : hit.pluginId,
        hit.kind === 'cli' ? hit.actionId : '',
        hit.summary
    ].join(' ')).join(' ')))
    return [...new Set(terms(normalizeCapabilityText(splitCapabilityLinks(text).text)))]
        .filter(word => labels.has(word) || environmentTerm(word) || actionVocabulary.has(word)).join(' ')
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
    return [raw, ...aliases, card.hints?.summary, ...card.hints?.aliases ?? [], ...card.policy?.names ?? []].join(' ')
}

type Posting = { index: number; score: number }
// Keep volatile documentation out of the main corpus (and its IDF). Match a
// command name or multiple terms from one purpose, not scattered coincidences
// in a large CLI. A long command list cannot accumulate a larger vote.
function helpIndex<T>(cards: SearchCard<T>[]) {
    const postings = new Map<string, { index: number; entry: HelpEntry; name: boolean }[]>()
    for (const [index, card] of cards.entries()) {
        if (!card.commands || card.kind !== 'cli' || isActionCard(card) || card.mutating || card.available === false) continue
        for (const entry of card.commands.slice(0, 96)) {
            const names = new Set(terms(entry.name))
            for (const term of new Set([...names, ...entry.terms])) {
                if (weak.has(term) || environmentTerm(term) || actionVocabulary.has(term)) continue
                let list = postings.get(term)
                if (!list) postings.set(term, list = [])
                list.push({ index, entry, name: names.has(term) })
            }
        }
    }
    return (query: Set<string>) => {
        const best = new Map<number, number>()
        const matches = new Map<HelpEntry, number>()
        for (const term of query) {
            const list = postings.get(term)
            if (!list) continue
            for (const { index, entry, name } of list) {
                const count = (matches.get(entry) ?? 0) + (name ? 2 : 1)
                matches.set(entry, count)
                if (count >= 2) best.set(index, Math.max(best.get(index) ?? 0, count))
            }
        }
        return best
    }
}
type RankHit = Posting & { direct?: boolean; explicit?: boolean }
type SearchOptions<T> = {
    accept?: (card: SearchCard<T>, query: string) => boolean
    verify?: (card: SearchCard<T>) => boolean
    diagnostics?: (rows: CapabilityCoverage[]) => void
}
type Trace = { recalled: Set<number>; ranked: Set<number>; blocked: Set<number> }
export type CapabilityCoverage = {
    source: CapabilityDiscoverySource; catalog: number; notRecalled: number; filtered: number; rankedBelow: number; selected: number
}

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
type Environment = CliPluginRouting['environment']
function environmentOf(text: string): Environment {
    if (/测试|非生产|开发|预发|\b(?:test|dev|staging|qa|non-prod|non-production)\b/i.test(text)) return 'test'
    return /生产|线上|\bprod(?:uction)?\b/i.test(text) ? 'production' : 'any'
}

function inEnvironment(scope: Environment | undefined, environment: Environment) {
    return !scope || scope === 'any' || environment === 'any' || scope === environment
}

function actionAddresses(text: string) {
    return normalizeCapabilityText(text).toLowerCase()
        .matchAll(/(?:^|[^a-z0-9._/-])([a-z][a-z0-9-]*\/[a-z][a-z0-9.-]*)(?=$|[^a-z0-9._/-])/g)
}

export function hasCapabilityAction(input: string, exists: (id: string) => boolean) {
    for (const [, id] of actionAddresses(splitCapabilityLinks(input).text)) {
        if (exists(id) || exists(id.replace(/\.+$/, ''))) return true
    }
    return false
}

export function buildIndex<T>(cards: SearchCard<T>[]) {
    // Resolve one hop within this scoped catalog. Never rewrite an execution
    // request or inherit the source's action, revision or permissions.
    const sources = cards.filter(c => c.routing?.replacement && !c.product)
    cards = cards.filter(card => card.routing?.recommended !== false).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    const actionIds = new Map(cards.flatMap(({ key }, index) => key.includes('/') ? [[key, index] as const] : []))
    const namesByTool = new Map<string, Set<string>>()
    for (const card of cards) {
        const id = toolId(card)
        const names = namesByTool.get(id) ?? new Set<string>([id])
        if (!card.product && card.name) names.add(card.name)
        for (const name of card.policy?.names ?? []) names.add(name)
        namesByTool.set(id, names)
    }
    const markersByTool = new Map([...namesByTool].map(([id, names]) =>
        [id, [...names].sort((a, b) => b.length - a.length).map(productMarker)] as const))
    function withoutProduct(text: string, id: string) {
        let remaining = text
        for (const marker of markersByTool.get(id) ?? []) remaining = remaining.replace(marker, '$1 ')
        return remaining
    }
    const descriptions = cards.map(indexDescription)
    const objectTerms = cards.map((card, index) => new Set(taskWords(withoutProduct(descriptions[index], toolId(card)))))
    function explicitActions(text: string) {
        return [...new Set(Array.from(actionAddresses(text), ([, id]) => actionIds.get(id) ?? actionIds.get(id.replace(/\.+$/, '')))
            .filter(index => index !== undefined))]
    }
    const destinations = new Map<string, number>()
    for (const [index, card] of cards.entries()) {
        if (card.mutating || card.product) continue
        if (destinations.has(toolId(card)) && !/\/(?:list|search)$/.test(card.key)) continue
        destinations.set(toolId(card), index)
    }
    const routes: { index: number; scope: Environment; markers: string[]; names?: string[] }[] = []
    for (const source of sources) {
        const routing = source.routing
        if (!routing?.replacement) continue
        const index = destinations.get(routing.replacement)
        if (index === undefined || cards[index].available === false) continue
        const names = [...new Set([toolId(source), source.name, ...source.hints?.aliases ?? []])]
        routes.push({ index, scope: routing.environment, names, markers: routing.keywords })
    }
    for (const index of destinations.values()) {
        const policy = cards[index].routing
        if (policy?.keywords.length) routes.push({ index, scope: policy.environment, markers: policy.keywords })
    }
    // Environment-specific rules beat broad rules even when registered later.
    routes.sort((a, b) => Number(a.scope === 'any') - Number(b.scope === 'any'))
    const matchHelp = helpIndex(cards)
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
        const tokens = terms(descriptions[index])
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

    function rank(input: string, linkHosts: ReadonlySet<string>, context: string, environment: Environment,
        options?: SearchOptions<T>, trace?: Trace): RankHit[] {
        const text = normalizeCapabilityText(input).trim().toLowerCase()
        const slots = parseIntentSlots(text)
        const contextualSlots = context && contextDependent(slots, text) ? parseIntentSlots(context) : undefined
        const kind = /\b(cli|mcp|skills?)\b/.exec(text)?.[1]?.replace(/s$/, '')
        const compact = text.replace(/\s+/g, '')
        const denyWrite = negatedWriteIntent(compact)
        const writeIntent = slots.action.some(term => writeActionVocabulary.has(term))
        let words: Set<string> | undefined
        const supportsWrite = (card: SearchCard<T>) => !denyWrite && supportsMutation(card, text)
        const allowed = (card: SearchCard<T>) => inEnvironment(card.routing?.environment, environment) && (!options?.accept || options.accept(card, input))
        const verified = (index: number) => !options?.verify || options.verify(cards[index])
        const record = (hits: RankHit[]) => {
            const output: RankHit[] = []
            for (const hit of hits) {
                if (!verified(hit.index)) {
                    trace?.blocked.add(hit.index)
                    continue
                }
                trace?.ranked.add(hit.index)
                output.push(hit)
                if (output.length >= CAPABILITY_RESULT_LIMIT) break
            }
            return output
        }
        const selected = explicitActions(text)
        // A literal catalog address is stronger than fuzzy task routes, but
        // cannot override either environment boundaries or negated writes.
        if (selected.length) {
            for (const index of selected) trace?.recalled.add(index)
            return record(selected.filter(index => allowed(cards[index]) && (!cards[index].mutating || supportsWrite(cards[index])))
                .map(index => ({ index, score: 1, explicit: true })))
        }
        const explicit = cards.some(card => !card.key.includes('/') && allowed(card) && markerMatches(text, card.key))
        const route = !explicit && routes.find(rule => {
            const target = cards[rule.index]
            if (!allowed(target) || kind && kind !== target.kind || !inEnvironment(rule.scope, environment)) return false
            return rule.names?.some(m => markerMatches(text, m))
                || (rule.scope === 'any' || rule.scope === environment) && rule.markers.some(m => markerMatches(text, m))
        })
        if (route) {
            trace?.recalled.add(route.index)
            return record([{ index: route.index, score: 1 }])
        }
        const target = !explicit && (!kind || kind === 'cli')
            ? cards.findIndex(card => allowed(card) && !!card.policy && hasProviderRoute(card.policy)
                && matchesCapabilityPolicy(text, card.policy)) : -1
        if (target !== -1) {
            trace?.recalled.add(target)
            return cards[target].mutating ? [] : record([{ index: target, score: 1 }])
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
        const queryConcepts = concepts.filter(group => group.some(contains))
        for (const group of queryConcepts) {
            for (const alias of group) addExpansion(alias, .45)
        }
        const evidenceGroups = queryConcepts.filter(group => group.some(term => contains(term)
            && !weak.has(term.toLowerCase()) && !actionVocabulary.has(term.toLowerCase())))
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
        const linkedCards = new Set<number>()
        if (linkHosts.size) for (const [index, card] of cards.entries()) {
            if (card.policy?.linkHosts?.some(host => linkHosts.has(host))) {
                linkedCards.add(index)
                scores.set(index, scores.get(index) ?? CAPABILITY_MIN_SCORE)
            }
        }
        const taskTerms = new Set([...slots.topic, ...slots.target])
        const helpMatches = matchHelp(taskTerms)
        for (const [index, count] of helpMatches) {
            scores.set(index, (scores.get(index) ?? 0) + count * 1.5)
        }
        const contextualTerms = contextualSlots
            ? new Set([...contextualSlots.topic, ...contextualSlots.target])
            : undefined
        const hits: RankHit[] = []
        // Products often share the same verbs. Normalize each distinct one once per query.
        const actionMatchesQuery = new Map<string, boolean>()
        const coveredActions = new Map<string, boolean>()
        const namedObjects = new Map<string, string[] | null>()
        function objectsFor(id: string) {
            if (!namedObjects.has(id)) {
                const residual = withoutProduct(text, id)
                namedObjects.set(id, residual === text ? null : taskWords(residual))
            }
            return namedObjects.get(id) ?? null
        }
        function allowsPolicy(card: SearchCard<T>) {
            const policy = card.policy
            if (!policy || !isActionCard(card) && !hasProviderRoute(policy) || markerMatches(text, toolId(card))) return true
            return eligibleForRanking(text, policy)
        }
        const matchesAction = (term: string) => {
            const cached = actionMatchesQuery.get(term)
            if (cached !== undefined) return cached
            const match = actionMatches(compact, term)
            actionMatchesQuery.set(term, match)
            return match
        }
        // Segment a shared action label once per query, not once per card.
        const matchesOrCovers = (term: string) => {
            const cached = coveredActions.get(term)
            if (cached !== undefined) return cached
            const match = matchesAction(term) || coversAction(words ??= new Set(actionWords(text)), term)
            coveredActions.set(term, match)
            return match
        }
        for (const [index, bm] of scores) {
            trace?.recalled.add(index)
            const c = cards[index]
            if (!allowed(c)) continue
            // Generic words like “完整” and “原文” alone are not a table read.
            if (c.key === 'db/ddl' && (!definition || createTable || alterTable)) continue
            if (definition && !createTable && c.key === 'db/execute') continue
            const objects = objectsFor(toolId(c))
            const product = c.product !== undefined && contains(c.product)
            const declaredLink = linkedCards.has(index)
            const exact = (!c.product && text === c.name.toLowerCase()) || text === c.key
            const explicitProduct = !c.key.includes('/') && contains(c.key)
            const namedIdentity = !isActionCard(c) && objects !== null
            const namePartMatches = c.name.toLowerCase().split(/[\s_./-]+/)
                .filter(part => part.length >= 2 && !weak.has(part))
                .filter(part => ascii.has(part)).length
            if (!declaredLink && !allowsPolicy(c)) continue
            const related = objects !== null || (!c.product && contains(c.name)) || c.topics.some(contains)
            const action = c.mutating ? supportsWrite(c)
                : c.actions.some(t => (related || !weak.has(t.toLowerCase()))
                    && matchesOrCovers(t))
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
            const managedAction = managedRoute && c.actions.some(matchesAction)
            if (managedRoute && !managedAction && !exact) continue
            const metadata = [c.name, c.title, ...c.topics, ...c.actions].join(' ').toLowerCase()
            const conceptEvidence = evidenceGroups.some(group => group.some(term => metadata.includes(term.toLowerCase())))
            const specificTargetMatches = slots.target.filter(term => !weak.has(term) && topicTerms[index].has(term)).length
            if (product && !namedAction && !exact && !declaredLink) continue
            // Named product metadata stays visible even for an unfamiliar
            // object. Recommending a specific action requires more evidence.
            if (isActionCard(c) && objects?.length && !declaredLink && !explicitAction
                && !objects.some(term => objectTerms[index].has(term))) continue
            // A declared action is a safety boundary for every card, not only
            // write-capable cards. Do not let a concept synonym (for example
            // “合并请求” ↔ “Pull Request”) turn a delete/execute request into
            // a read suggestion when the card has no matching action.
            if (writeIntent && c.actions.length && !action && !exact && !namedAction) continue
            // Authentication/integration setup is not a read-only inbox or
            // documentation lookup. Require a declared setup action instead
            // of admitting a broad provider profile on “OAuth 登录接入”.
            const integrationIntent = /oauth|登录(?:接入|配置)?|(?:接入|集成)(?:账号|服务|邮箱)|扩展/.test(compact)
            if (integrationIntent && !action && !exact && !namedAction) continue
            // Navigation is only an offer to open an owner-operated panel.
            // A write request still requires an explicit, scoped action.
            if (c.mutating && !action) continue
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
            const evidence = exact || explicitProduct || namedIdentity || explicitAction || declaredLink || namedAction || action
                || namePartMatches > 0 || observedMatches > 0 || helpMatches.has(index) || taskEvidence
                || titleEvidence && (topicMatches >= 2 || specificTargetMatches > 0)
                || conceptEvidence
            if (!evidence) continue
            const identityScore = explicitAction ? 70 : declaredLink ? 55 : product && action ? 50 : explicitProduct ? 45 : namedAction ? 12 : 0
            const score = bm + identityScore + (definition && c.key === 'db/ddl' ? 16 : 0) + (kind && c.kind === kind ? 5 : 0) + (exact ? 30 : 0) + (related ? 2 : 0)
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
            hits.push({ index, score, direct: exact || explicitProduct || declaredLink || namedAction || action })
        }
        if (!hits.length) {
            const votes = new Map<number, number>()
            const vote = (index: number) => {
                trace?.recalled.add(index)
                const card = cards[index]
                if (!allowed(card) || card.mutating && !supportsWrite(card)) return
                const objects = objectsFor(toolId(card))
                if (isActionCard(card) && objects?.length
                    && !objects.some(term => observedByCard[index].has(term) || objectTerms[index].has(term))) return
                if (allowsPolicy(card) && (!kind || card.kind === kind)) votes.set(index, (votes.get(index) ?? 0) + 1)
            }
            for (const word of keywords(text)) {
                const matches = secondary.get(word)
                if (typeof matches === 'number') vote(matches)
                else matches?.forEach(vote)
            }
            for (const [index, score] of votes) hits.push({ index, score: CAPABILITY_MIN_SCORE + score * .25 })
        }
        const ordered = hits.sort((a, b) => b.score - a.score || a.index - b.index)
        const uniqueOrdered: typeof hits = []
        const seenTools = new Set<string>()
        for (const hit of ordered) {
            const id = cards[hit.index].group ?? toolId(cards[hit.index])
            if (seenTools.has(id)) continue
            seenTools.add(id)
            uniqueOrdered.push(hit)
        }
        const [lead, runnerUp] = uniqueOrdered
        for (const hit of uniqueOrdered) trace?.ranked.add(hit.index)
        if (lead && runnerUp && lead.score < CAPABILITY_STRONG_SCORE
            && lead.score - runnerUp.score < CAPABILITY_MIN_MARGIN) return []
        const confident = lead
            ? uniqueOrdered.filter((hit, index) => index === 0
                || (!lead.direct || hit.direct) && hit.score >= lead.score * CAPABILITY_SECONDARY_RATIO
                && hit.score >= CAPABILITY_MIN_SCORE + 0.5)
            : uniqueOrdered
        return record(confident)
    }
    const search = (text: string, intents: readonly string[] = [], limit = CAPABILITY_RESULT_LIMIT, context = '', options?: SearchOptions<T>): T[] => {
        const combined = new Map<number, { original: number; intent: number; first: boolean; priority: number; explicit: boolean }>()
        const trace: Trace | undefined = options?.diagnostics ? { recalled: new Set(), ranked: new Set(), blocked: new Set() } : undefined
        const queryText = [...new Set([text, ...intents])]
        const queries = queryText.map(splitCapabilityLinks)
        const denied = negatedWriteIntent(queries[0].text.replace(/\s+/g, ''))
        const main = normalizeCapabilityText(queries[0].text).trim().toLowerCase()
        const environments = queries.map(query => environmentOf(query.text))
        const scopes = [...new Set(environments.filter(scope => scope !== 'any'))]
        const environment = scopes.length === 1 ? scopes[0] : environments[0]
        const deferSummary = queries.length > limit || (scopes.length > 1 && environment === 'any')
        for (const [part, { text: query, hosts }] of queries.entries()) {
            const local = environments[part]
            const inherited = local === 'any' ? environment : 'any'
            const hits = rank(inherited === 'test' ? '测试 ' + query : inherited === 'production' ? '生产 ' + query : query,
                hosts, context, inherited === 'any' ? local : inherited, options, trace)
            for (const [i, hit] of hits.entries()) {
                // A generated intent cannot introduce a write unsupported by
                // the original text (including when it mentions a write's result).
                if (cards[hit.index].mutating && (denied || !supportsMutation(cards[hit.index], main))) {
                    trace?.blocked.add(hit.index)
                    continue
                }
                const row = combined.get(hit.index) ?? { original: 0, intent: 0, first: false, priority: Number.POSITIVE_INFINITY, explicit: false }
                const relative = hit.score / hits[0].score
                row.explicit ||= hit.explicit === true
                if (!part) row.original = relative
                else row.intent = Math.max(row.intent, relative)
                if (!i && (part || intents.includes(queryText[part]))) row.first = true
                // A broad summary must not displace one of three explicit subgoals.
                if (!i) row.priority = Math.min(row.priority, !part && deferSummary ? queries.length : part)
                combined.set(hit.index, row)
            }
        }
        const ordered = [...combined].sort(([i, a], [j, b]) => a.priority - b.priority
            || Number(b.first) - Number(a.first)
            || (b.original + b.intent) - (a.original + a.intent) || i - j)
        const output: T[] = []
        const resultIndexes = trace && new Set<number>()
        const group = (index: number) => cards[index].group ?? toolId(cards[index])
        const selectedTools = new Set(ordered.flatMap(([index, row]) => row.explicit ? [group(index)] : []))
        const seenTools = new Set<string>()
        for (const [i, row] of ordered) {
            const id = group(i)
            if (!row.explicit && (seenTools.has(id) || selectedTools.has(id))) continue
            // Combined entries already uniquely identify individual actions.
            // Only inferred matches share a single slot per product.
            if (!row.explicit) seenTools.add(id)
            resultIndexes?.add(i)
            output.push(cards[i].value)
            if (output.length >= Math.min(CAPABILITY_RESULT_LIMIT, limit)) break
        }
        if (trace) {
            const coverage = new Map<CapabilityDiscoverySource, CapabilityCoverage>()
            for (const [index, card] of cards.entries()) {
                const source = card.source ?? card.kind ?? 'cli'
                let row = coverage.get(source)
                if (!row) coverage.set(source, row = { source, catalog: 0, notRecalled: 0, filtered: 0, rankedBelow: 0, selected: 0 })
                row.catalog++
                if (resultIndexes?.has(index)) row.selected++
                else if (!trace.recalled.has(index)) row.notRecalled++
                else if (!trace.ranked.has(index) || trace.blocked.has(index)) row.filtered++
                else row.rankedBelow++
            }
            options?.diagnostics?.([...coverage.values()])
        }
        return output
    }
    return Object.assign(search, { hasExplicitAction: (text: string) => explicitActions(splitCapabilityLinks(text).text).length > 0 })
}
