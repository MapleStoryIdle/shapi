import { memoryRules, type GrowthPreview, type MemoryProfile } from './memorySchemas'

// Tokenize before indexing so that SQLite unicode61 and the offline composer
// agree on two-character Chinese terms, English identifiers and common aliases.
const aliases: [RegExp, string][] = [
    [/这(?:次|轮)|本次/g, '本轮'],
    [/(?:我)?(?:之前|以前|过去)问(?:过)?的?(?:问题)?/g, '历史提问'],
    [/昨日/g, '昨天'],
    [/移动端|手机端?|移动版|mobile/g, '移动端'],
    [/折叠|精简|简化/g, '收起'],
    [/不(?:要)?显示|不展示|消失|去掉/g, '隐藏'],
    [/字体大小/g, '字号'],
    [/对话|聊天/g, '会话'],
    [/新开会话|新会话/g, '新建会话'],
    [/正式环境|线上环境|生产库|线上库/g, '生产环境'],
    [/推到生产环境|发(?:布)?到(?:线上|服务器|生产环境)|发布上线|上线|发版|部署|\bdeploy(?:ment)?\b/g, '部署'],
    [/\bci(?:\/cd)?\b/g, '流水线'],
    [/打包/g, '构建'],
    [/照片|截图/g, '图片'],
    [/每天|每日/g, '每日'],
    [/修改|变更/g, '改动'],
    [/搜寻|搜索|查找/g, '检索'],
    [/\b(?:db|database)\b/g, '数据库']
]
const noise = new Set(('这个 那个 现在 需要 帮我 不要 一下 请帮 已经 应该 直接 使用 可以 一个 进行 之前 之后 问题 完成 通过 保持 再做 怎么 如何 什么 是否 时候 还有 继续 项目 优化 显示 展示 服务 环境 ' +
    'the and with this that please when should only must always never use for not').split(' '))

export function normalized(text: string) {
    let line = text.normalize('NFKC').toLowerCase()
    for (const [pattern, target] of aliases) line = line.replace(pattern, target)
    return line
}

export function memoryTerms(text: string) {
    return tokenize(normalized(text))
}

function tokenize(text: string) {
    const words = text.match(/[a-z][a-z0-9_-]*|[\u3400-\u9fff]+/g) ?? []
    const tokens = new Set<string>()
    for (const word of words) {
        if (/^[a-z]/.test(word)) {
            if (word.length >= 2) tokens.add(word)
        } else {
            for (let i = 1; i < word.length; i++) tokens.add(word.slice(i - 1, i + 1))
        }
    }
    return [...tokens].filter(term => !noise.has(term))
}

// Require both a subject and an intent. Expand only the query to legacy FTS
// terms: existing indexes and topic identities must not need a rebuild.
type Intent = { subject: RegExp; action: RegExp; anchors: string[] }
const ticket = /缺陷|故障单|工单|禅道|\bbugs?\b/
const intents: Intent[] = [
    {
        subject: /小(?:任务|改动|文案|修改|调整)|简单任务|轻微改动|低风险|琐事/, action: /确认|点头|批准|组队|单人|协作|多人|并行/,
        anchors: ['任务', '风险', '单人', '确认', '组队']
    },
    {
        subject: ticket, action: /已解决|标记解决|关单|关闭|结单|\bfixed\b/,
        anchors: ['fixed', '关闭', '解决', '关单', '结单']
    },
    {
        subject: ticket, action: /汇报|简报|(?:结案|修复|缺陷|处理)报告|反馈结果|收尾|总结/,
        anchors: ['汇报', '收尾', '报告', '简报', '总结', '反馈']
    },
    {
        subject: /复现|重现|再现/, action: /材料|补充|附件|核对|核实|验证|证据|评论/,
        anchors: ['复现', '重现', '再现']
    },
    {
        subject: /版本|最新版|升级|version/, action: /上报|判断|判定|字段|识别|检测/,
        anchors: ['版本', '上报', '升级', 'runnerversion', 'version']
    },
    {
        subject: /配置|参数|设置/, action: /跨项目|跨环境|隔离|混用|复用|共用|分开管理|开发.{0,24}(?:生产|线上)|测试.{0,24}(?:生产|线上)/,
        anchors: ['配置', '跨项', '隔离', '复用']
    },
    {
        subject: /白名单|允许访问|准入|允许列表|放行|allowlist/, action: /新增|加入|加了|增加|扩充|开放|添加/,
        anchors: ['白名', '放行', '准入', '允许', 'allowlist']
    },
    {
        subject: /主库|从库|主从|主数据源|读写分离|datasource/, action: /配置|必填|必须|可选|强制|启用|slave|replica/,
        anchors: ['主库', '从库', '据源', 'datasource', '主从']
    },
    {
        subject: /请求|路由|接口|网关|gateway|http/, action: /\b404\b|not found|(?:路径|路由|接口|资源).{0,4}(?:不存在|找不到|未找到)/,
        anchors: ['路由', '接口', 'gateway', 'http', '网关', '请求']
    }
]

function matchingIntents(text: string) {
    const line = text.normalize('NFKC').toLowerCase()
    return intents.filter(i => i.subject.test(line) && i.action.test(line))
}

// These terms are ranking features, not new index keys. Expand to the original
// spellings at lookup so that existing SQLite databases need no reindex.
const vocabulary = [
    ['缺陷', 'bug', '工单', '支持单', '故障单'], ['流水线', 'pipeline', '构建任务'], ['日志', 'log', 'logs'],
    // Structural retrieval expansion. These are relation/value paraphrases,
    // not product names: a grouping question should retrieve notes that state
    // the grouping key (编号/标识/单位) even when the wording differs.
    ['分组', '分流', '分配', '实验分流', '组织编号', '用户编号', '账号编号', '企业编号', '分组单位'],
    ['顺序', '先后', '次序', '序号'],
    ['剔除', '排除', '过滤', '退订', '黑名单', '屏蔽'],
    ['预发布', 'staging'], ['生产环境', '线上', 'prod'],
    ['只读', '只查不改', 'read-only'], ['回滚', '回退', '撤回版本', 'rollback'],
    ['分支', 'branch'], ['合并', '合入', 'merge'], ['仓库', '代码库', 'repo'],
    ['鉴权', '认证', '身份校验'], ['权限', '授权', '访问权'], ['审批', '审核', '复核'],
    ['失败', '异常', '报错'], ['排障', '定位', '排查'], ['限额', '上限', '配额'],
    ['有效期', '过期', '到期', '长期有效', '永久', '时效'],
    ['重试', '再试', '重跑'], ['缓存', 'cache'], ['订单', 'order'], ['退款', '退钱', '退费'],
    ['通知', '提醒', '告警'], ['发布', '部署'], ['镜像', 'image'],
    ['定时', '周期性', '定期'], ['接口', 'api'], ['网关', 'gateway'], ['测试环境', '测试区'],
    ['移动端', '小屏', '小屏幕'], ['收起', '减少', '简洁', '精简', '太复杂', '太多', '简化', '收起来', '少点'],
    ['预测', '预写', '预判', '猜到', '智能建议'], ['自动', '直接', '自行'], ['确认', '同意', '点头', '批准'],
    ['数据库', '数据源', '查库', '连哪', '选库', '查数'], ['多个', '多库', '歧义', '几个', '不确定'],
    ['到账', '入账', '收到'], ['备份', '副本', '存档'], ['会议', '开会'], ['重复', '反复'],
    ['差旅', '出差'], ['报销', '费用申请', '差旅费'], ['发票', '票据'],
    ['快递', '包裹', '快件', '货物'], ['丢失', '遗失', '不见'], ['赔偿', '索赔', '理赔'],
    ['报表', '报告', '统计'], ['每月', '月度'], ['导出', '下载'], ['周报', '每周总结', '周度汇报'],
    ['隐藏', '脱敏', '打码'], ['电话', '手机号'], ['资料', '名单'], ['入职', '报到'], ['新员工', '新人'],
    ['release notes', 'changelog'], ['总结', '汇报', '周报'], ['过程', '细节', '详情'],
    ['输入框', '编辑框'], ['页面', '界面'], ['加载', '载入'], ['关闭', '关掉', '停用']
].map(group => ({
    pattern: new RegExp(group.map(word => /^[a-z]/.test(word) ? '\\b' + word + '\\b' : word).join('|')),
    anchors: [...new Set(group.flatMap(memoryTerms))]
}))

// Agent-supplied hints are optional. Local writes never need a model call.
// Infer exclusions only from explicit exceptions, never from missing details.
export function describeMemory(text: string): MemoryProfile {
    const category = /偏好|我喜欢|我希望|我不|默认使用|习惯|优先用|prefer\b/i.test(text) ? 'preference'
        : /(?:时|前|后)[，,要需先]|先.{1,30}再|步骤|务必|必须|禁止|不要|遇到|如果|应当|需要/.test(text) ? 'procedure' : 'fact'
    const applies = text.match(/^([^，,。；;：:]{2,42}?)(?:时|之前|以后|之后|前|后)[，,要需先]/)?.[1]
    const excludes = text.match(/(?:不适用于|不包括|排除场景[：:])([^，,。；;]{2,40})/)?.[1]
    const aliases = text.match(/(?:又称|别名[：:]?|也叫)([^，,。；;]{2,32})/)?.[1]
    return { category, ...(applies && { applies }), ...(excludes && { excludes }), ...(aliases && { aliases: [aliases] }) }
}

export function profileTerms(text: string, profile?: MemoryProfile) {
    return [text, profile?.applies, ...profile?.aliases ?? []].filter(Boolean).join(' ')
}

function phraseMatch(line: string, value?: string) {
    return !!value && value.split(/[、，,；;]/).some(part => {
        const phrase = normalized(part.trim())
        return phrase.length >= 2 && line.includes(phrase)
    })
}

export function excludedByProfile(query: string, profile?: MemoryProfile) {
    return !!profile?.excludes && phraseMatch(normalized(query), profile.excludes)
}

// A related subject is not an answer to an explicit attribute question.
// Use the same rejection at the vector fallback boundary.
const attributes: [RegExp, RegExp][] = [
    [/价格|价钱|费用多少|收费|成本|定价|报价|多少(?:钱|费用|金额)|免费/, /价格|价钱|费用|收费|成本|定价|报价|免费|金额|元|人民币|美元|[¥￥$]/],
    [/货币|币种|汇率/, /货币|币种|汇率|人民币|美元|欧元|[¥￥$]|\b(?:cny|usd|eur)\b/i],
    [/重量|限重|多重$/, /重量|限重|公斤|千克|斤|吨|kg/i],
    [/容量|空间大小|多大空间/, /容量|磁盘|空间|[kmgt]i?b/i],
    [/有效期|到期|过期|有效时间|长期有效|永久|时效|失效/, /有效|过期|到期|永久|时效|失效|撤销|长期|[天周年月]/],
    [/抬头|税号/, /抬头|税号/], [/颜色|配色|色值/, /颜色|配色|色值|[红橙黄绿蓝紫黑白灰]色|#[0-9a-f]{6}/i]
]
// A suggestion may guide an action without answering a fact question. But
// automatic injection for an explicit dimension needs evidence in the note
// itself, not merely in the generated search hints.
// The third pattern admits additional evidence only for reviewed literal
// results, not for automatic injection or vector-only matches.
const dimensions: [RegExp, RegExp, RegExp?][] = [
    [/多久|多长时间|(?:几|多少)(?:个)?(?:工作)?(?:天|日|周|月|年|小时|分钟|秒)/, /[\d一二三四五六七八九十百两半]+\s*个?(?:工作)?(?:天|日|周|月|年|小时|分钟|秒)|永久|长期|不限|时长|有效期|每[日天周月年]/, /每(?:小时|分钟|秒|季度)|\b\d+\s*(?:ms|sec|min|hrs?)\b/i],
    [/(?:多少|几)(?:次|个|条|人|份|张|位)|数量上限/, /[\d一二三四五六七八九十百千万两]|不限|上限|数量/],
    [/谁(?:来|负责|处理|审批)|负责人是|(?:交给|给了|由)谁|哪[个些]部门/, /负责|部门|团队|人员|经理|主管|管理员|专员|工程师|同事|组长|法务|财务|人事|由[\u3400-\u9fff]{2,}/, /值班(?:组|小组|人)|(?:归|交给)[\u3400-\u9fff]{2,12}(?:处理|接手|审批)/]
]
// A literal search can locate an entity by name even if its address is a
// proper noun. Unsolicited references still need actual location evidence.
const asksLocation = /在哪(?:里|儿|个)|什么位置|哪个页面|哪里(?:看|找|查)/
const locationEvidence = /入口|位置|路径|目录|文件夹|地址|导航|菜单|页|界面|控制台|面板|链接|后台|平台|[左右上下][侧方角]|[左右][上下]|位于|坐落/

function compatibleDimensions(query: string, note: string, review = false) {
    return dimensions.every(([ask, evidence, lead]) => !ask.test(query) || evidence.test(note) || (review && lead?.test(note)))
}

export function supportsInjection(query: string, note: string) {
    return compatibleDimensions(query, note) && (!asksLocation.test(query) || locationEvidence.test(note))
}

// Shared, model-free answerability evidence. Ranking may use a broad semantic
// similarity, but a memory is not an answer until the requested facet is
// present in the original note. This bundle is consumed by both legacy and
// Fabric retrieval so the two paths cannot drift apart.
export type MemoryFacetKind = 'number' | 'time' | 'boolean' | 'location' | 'owner' | 'category' | 'platform' | 'environment'
export type MemoryValueKind = 'number' | 'time' | 'boolean' | 'category' | 'location' | 'owner' | 'platform' | 'environment'
export type MemoryEvidenceBundle = {
    facet?: MemoryFacetKind
    objectTerms: string[]
    valueKind?: MemoryValueKind
    facetEvidence: boolean
    objectEvidence: boolean
    valueEvidence: boolean
    subjectEvidence: boolean
    actionEvidence: boolean
    constraintsSatisfied: boolean
    answerable: boolean
}

const facetEvidence: Record<MemoryFacetKind, RegExp> = {
    // A bare numeral inside a date phrase ("下一个自然年") is not numeric
    // evidence for a quantity question. Require a quantity unit, or an
    // explicit count/limit marker. This prevents time/expiry notes from
    // answering a same-topic "多少积分/多少钱" query.
    number: /(?:\d+(?:\.\d+)?|[一二三四五六七八九十百千万两零]+)\s*(?:个|条|张|份|人|次|分|元|块|积分|点|%|百分之|像素|px|kb|mb|gb)|数量|总数|上限|最多|最大|多大|大小|尺寸|容量|限额|阈值|不限|若干/,
    time: /(?:\d|[一二三四五六七八九十百千万两零])\s*(?:个)?\s*(?:工作)?(?:天|日|周|月|年|小时|分钟|秒)|每[日周月年]|时间|时长|日期|上午|下午|点钟?|永久|长期|到期|有效期/,
    location: locationEvidence,
    owner: /负责|经办|审批|签字|部门|团队|人员|经理|主管|管理员|专员|工程师|同事|组长|法务|财务|人事|承运商|由.{2,}/,
    category: /包括|分别|类型|选项|可选|支持|接入|提供|厂商|供应商|品牌|牌子|型号|规格|分为|例如|、|和|以及|或|与/,
    platform: /安卓|android|苹果手机|ios|iphone|鸿蒙|harmony|移动端|手机端?|桌面端|电脑端|pc端|windows|linux|macos/i,
    environment: /生产环境|线上环境|线上库|生产库|预发|预发布|staging|开发环境|测试环境|压测环境/i
    ,boolean: /是|否|能|不能|可以|不可以|支持|不支持|会|不会|允许|禁止|开启|关闭/
}

const booleanEvidence = /是|否|能|不能|可以|不可以|支持|不支持|会|不会|允许|禁止|开启|关闭/

function answerObject(query: string, facet?: MemoryFacetKind) {
    const line = query.normalize('NFKC').toLowerCase().replace(/[?？。!！]+$/, '')
    const marker = facet === 'number' ? /多少|几(?:个|条|张|份|种|人|次|项|类|款|家|位|台|套|笔|分|元|块|%|百分比)?|多大|大小|尺寸|容量|限额|阈值/
        : facet === 'time' ? /多久|多长时间|什么时候|何时|几点|几分钟|几小时|几天|几周|几个月|几年|日期|时长|有效期|到期|失效时间/
        : facet === 'category' ? /哪些|哪几|哪种|哪款|哪个|哪一款|什么类型|什么牌子|哪个品牌|哪个型号|支持哪些|包括哪些|哪家/
            : facet === 'boolean' ? /算不算|是否|能否|可不可以|可以|能不能|会不会|有没有|吗$/ : /什么|叫什么|为什么|怎么|如何|哪里|哪儿|哪个|哪款/
    if (!marker) return ''
    const at = line.search(marker)
    if (at < 0) return ''
    const before = line.slice(0, at).replace(/(?:最大|最小|允许|可以|能|可|需要|应|要|有|是|的|每个|每次|上限|阈值|请|问|默认|支持|包括)+$/g, '')
    const after = line.slice(at + line.slice(at).match(marker)![0].length)
        .replace(/^(?:有|是|的|吗|呢|呀|啊|带|用|选|做|发|算|进|放|留|找)+/, '')
    const value = facet && facet !== 'boolean' ? (after.match(/[\u3400-\u9fff]{2,16}/)?.[0] ?? before)
        : before.match(/[\u3400-\u9fff]{2,16}$/)?.[0] ?? before
    return value.match(/[\u3400-\u9fff]{2,16}$/)?.[0] ?? ''
}

export function memoryFacet(query: string): MemoryFacetKind | undefined {
    const line = query.normalize('NFKC').toLowerCase().replace(/[?？。!！]+$/, '')
    if (/(?:多少|几)(?:个|条|张|份|种|人|次|项|类|款|家|位|台|套|笔|分|元|块|%|百分比|像素|px)?|多少(?:钱|费用|金额)|数量|上限|最多|最大数量|多大|大小|尺寸|容量|限额|阈值/.test(line) &&
        !/(?:多久|多长时间|多少分钟|多少小时|多少天|多少周|多少个月|多少年|几分钟|几小时|几天|几周|几个月|几年|几点|几时)/.test(line)) return 'number'
    // "何时能关单/解决" is an action workflow, not a request for a time
    // value. Preserve the existing intent expansion for ticket operations.
    if (/多久|多长时间|多少分钟|多少小时|多少天|多少周|多少个月|多少年|什么时候|何时|几点|几分钟|几小时|几天|几周|几个月|几年|日期|时长|有效期|到期|失效时间/.test(line) &&
        !/(?:关单|结单|关闭|解决|标记解决|fixed|fix)/i.test(line)) return 'time'
    if (asksLocation.test(line) || /哪一层|哪一级|哪个目录|哪个位置/.test(line)) return 'location'
    if (/谁(?:来|负责|处理|审批)|负责人|经办人|归谁|由谁/.test(line)) return 'owner'
    if (/哪些|哪几|哪种|哪款|哪个|哪一款|什么类型|什么牌子|哪个品牌|哪个型号|支持哪些|包括哪些|哪家|厂商|供应商|品牌|牌子|型号|规格/.test(line)) return 'category'
    if (/算不算|是否|能否|可不可以|可以|能不能|会不会|有没有|吗$/.test(line)) return 'boolean'
    if (/(?:安卓|android|ios|iphone|鸿蒙|移动端|手机端?|桌面端|电脑端|pc端|windows|linux|macos)/i.test(line)) return 'platform'
    if (/生产环境|线上环境|预发|staging|开发环境|测试环境|压测环境/i.test(line)) return 'environment'
    return undefined
}

export function memoryEvidence(query: string, note: string, actionEvidence = true): MemoryEvidenceBundle {
    const facet = memoryFacet(query)
    const valueKind: MemoryValueKind | undefined = facet === 'number' ? 'number' : facet === 'time' ? 'time'
        : facet === 'category' ? 'category' : facet
    const objectText = answerObject(query, facet)
    const normalizedNote = normalized(note)
    const wantedRelation = relationSignature(query)
    const hasStructuralRelation = Object.values(wantedRelation).some(Boolean)
    const structuralFacet = facet === 'category' && relationScore(query, note) >= 0.75
    // When the question contains a structural operation (for example,
    // exclusion or partitioning), a generic list marker such as "和" is not
    // enough category evidence. The answer must share that operation.
    const facetOk = !facet || (facet === 'category' && hasStructuralRelation
        ? structuralFacet
        : facetEvidence[facet].test(note.normalize('NFKC')) || structuralFacet)
    const numericRelation = /总共|一共|合计/.test(query) ? /总共|一共|合计|[×x*]|换算|相加/.test(note)
        : /每消费|获得多少|每[一二三四五六七八九十百千万两\d]+元/.test(query) ? /每.{0,12}(?:获得|积分|换|积)/.test(note)
            : true
    const aggregate = /总共|一共|合计/.test(query)
    const requestedUnit = facet === 'number'
        ? query.match(/(?:多少|几)\s*(积分|元|块|个|条|张|份|人|次|分|像素|px|kb|mb|gb|百分比|%)/i)?.[1]
        : undefined
    const unitEvidence = !requestedUnit || normalizedNote.includes(requestedUnit.toLowerCase())
    const quantityEvidence = requestedUnit && /积分|元|块|像素|px|kb|mb|gb|百分比|%/i.test(requestedUnit)
        ? new RegExp(`(?:\\d+(?:\\.\\d+)?|[一二三四五六七八九十百千万两零]+)\\s*${requestedUnit}`, 'i').test(note.normalize('NFKC'))
        : facetEvidence.number.test(note.normalize('NFKC'))
    const valueEvidence = !valueKind || valueKind === 'category' ? facetOk
        : valueKind === 'boolean' ? booleanEvidence.test(note)
            : facetOk && ((valueKind !== 'number' && valueKind !== 'time') || !aggregate || numericRelation)
                && (valueKind !== 'number' || (unitEvidence && quantityEvidence))
    const constraintsSatisfied = supportsInjection(query, note) && !mismatchedAttribute(query, note)
    const relation = relationScore(query, note)
    const relationSubject = relation >= 0.75 && (wantedRelation.selection || wantedRelation.partition || wantedRelation.deduplication)
    const subjectEvidence = memoryTerms(query)
        .filter(term => !['多少', '多久', '什么', '哪些', '哪里'].includes(term))
        .filter(term => !generic.has(term)
            && !/分组|分流|分配|对照|实验|编号|标识|单位|顺序|先后|次序|序号|剔除|排除|过滤|退订|黑名单|屏蔽/.test(term))
        .some(term => normalizedNote.includes(term)) || relationSubject
    const objectEvidence = !objectText || normalizedNote.includes(normalized(objectText)) ||
        relationScore(query, note) >= 0.75 ||
        (facet === 'category' && subjectEvidence && facetOk)
    const objectTerms = objectText ? memoryTerms(objectText) : []
    return { facet, objectTerms, valueKind, facetEvidence: facetOk, objectEvidence, valueEvidence,
        subjectEvidence, actionEvidence, constraintsSatisfied,
        answerable: facetOk && valueEvidence && actionEvidence && constraintsSatisfied }
}

function requiredEvidence(query: string) {
    return attributes.filter(([ask]) => ask.test(query)).map(([, evidence]) => evidence)
}

export function mismatchedAttribute(query: string, note: string) {
    if (requiredEvidence(query).some(pattern => !pattern.test(note))) return true
    // Explicit finite values are constraints, not merely topic overlap. Keep
    // this generic value check separate from facet evidence so a black-color
    // note cannot answer a white-color code question.
    const colors: [RegExp, RegExp][] = [
        [/(?:纯)?白(?:色)?|#(?:fff|ffffff)\b/i, /(?:纯)?黑(?:色)?|#(?:000|000000)\b/i],
        [/(?:纯)?黑(?:色)?|#(?:000|000000)\b/i, /(?:纯)?白(?:色)?|#(?:fff|ffffff)\b/i],
        [/(?:纯)?红(?:色)?|#(?:f00|ff0000)\b/i, /(?:纯)?绿(?:色)?|#(?:0f0|00ff00)\b/i],
        [/(?:纯)?绿(?:色)?|#(?:0f0|00ff00)\b/i, /(?:纯)?红(?:色)?|#(?:f00|ff0000)\b/i]
    ]
    return colors.some(([wanted, opposite]) => wanted.test(query) && opposite.test(note))
}

function concepts(line: string) {
    return vocabulary.filter(entry => entry.pattern.test(line))
}

export function memoryQueryTerms(query: string) {
    const anchors = matchingIntents(query).flatMap(i => i.anchors).slice(0, 16)
    const line = normalized(query)
    const words = tokenize(line)
    const extra = concepts(line).flatMap(entry => entry.anchors)
    return [...new Set([...anchors, ...words.slice(0, 16), ...extra, ...words])].slice(0, 40)
}

// A stored procedure isn't a live count or the date of the next release.
export function needsLiveData(text: string) {
    if (/怎么查|如何查|在哪(?:里)?看|如何统计|如何查看|怎么查看|上限|最多|至少/.test(text)) return false
    return /(?:当前|现在|实时|今天|今日|昨天|昨日|本周|上周|最近).{0,32}(?:多少|几[个条件次台人单]|总数|数量)/.test(text)
        || /(?:排期|下(?:一)?次(?:上线|发布|发版)|预计发版).{0,12}(?:哪天|哪一天|几号|何时|什么时候|日期)/.test(text)
}

export function proximity(item: GrowthPreview) {
    switch (item.scope) {
        case 'session': return 6
        case 'directory': return 4 + (item.depth ?? item.binding?.length ?? 0) / 1024
        case 'repository': return 2
        case 'global': return 1
        default: return 3
    }
}

const generic = new Set(['测试', '开发', '生产', '线上', '业务', '记录', '系统', '数据', '据库', '新消', '消息', '移动', '动端', '会话', '服务', '界面', '新建', '改动', '配置'])
const minimumConfidence = memoryRules.confidence.minimum
// A UI action or a platform alone doesn't identify what the user is asking about.
const incidental = new Set('点击 按钮 展开 提示 信息 新增 支持 页面 功能 默认 操作 调整 添加 当前 详情 规则 可以'.split(' '))

// Structural relation features are deliberately small and model-free. They
// describe the role of a phrase (selection, partitioning, deduplication and
// basis), not a growing list of product-specific synonyms. A candidate that
// shares the subject but answers a different relation must not outrank the
// note that fills the requested slot.
type RelationSignature = {
    selection: boolean
    partition: boolean
    deduplication: boolean
    basis: boolean
    basisKind?: 'order' | 'group' | 'unit' | 'suffix'
}

function relationSignature(value: string): RelationSignature {
    const line = normalized(value)
    const basisKind = /后缀|前缀|结尾|开头|后面.{0,3}加|后面紧跟/.test(line) ? 'suffix' as const
        : /顺序|先后|次序|序号|上方|下方|左侧|右侧|前面|后面|先于|位于/.test(line) ? 'order' as const
        : /分组|分流|分配|对照|实验/.test(line) ? 'group' as const
            : /编号|标识|单位|依据|按.{0,12}(?:归类|作为)/.test(line) ? 'unit' as const
                : undefined
    return {
        selection: /剔除|排除|过滤|退订|黑名单|屏蔽|去掉/.test(line),
        partition: /分组|分流|分配|对照|实验|新旧版本|不同版本/.test(line),
        deduplication: /重复|去重|唯一|幂等/.test(line),
        // This captures the grammar of an answer slot, including both
        // "以 X 为单位" and the common note form "使用 X 编号".
        basis: /以.{0,12}为.{0,8}(?:单位|依据|标准)|按.{0,12}(?:顺序|先后|次序|分组|分配|归类|作为)|依据.{0,12}(?:编号|标识|单位)|使用.{0,12}(?:编号|标识|单位)|编号|标识|登记单位|顺序|先后|次序|上方|下方|左侧|右侧|前面|后面|先于|位于|后缀|前缀|结尾|开头|后面.{0,3}加|后面紧跟/.test(line),
        basisKind
    }
}

function relationScore(query: string, note: string) {
    const wanted = relationSignature(query)
    const offered = relationSignature(note)
    if (wanted.basisKind && offered.basisKind && wanted.basisKind !== offered.basisKind) return 0
    if (wanted.basisKind && !offered.basisKind) return 0
    const keys = (Object.keys(wanted) as (keyof RelationSignature)[])
        .filter(key => key !== 'basisKind' && wanted[key])
    if (!keys.length) return 0
    const overlap = keys.filter(key => offered[key]).length
    // Partition answers need both the operation and its basis. This avoids
    // treating an unrelated unit/identifier note as a grouping policy.
    if (wanted.partition && wanted.basis && (!offered.partition || !offered.basis)) return 0
    return overlap / keys.length
}

export function memoryRelationScore(query: string, note: string) {
    return relationScore(query, note)
}
function platform(line: string) {
    const mobile = line.includes('移动端')
    const desktop = /桌面端|电脑端|pc端|\b(?:pc|desktop)\b/.test(line)
    return mobile === desktop ? 0 : mobile ? 1 : -1
}

export function isMemoryAcknowledgement(text: string) {
    return /^(?:好[的呀吧]?|行|嗯+|是的|可以[了的]?|确认|同意|收到|明白了?|谢谢|下一步|继续(?:吧|执行|操作)?|开始吧?|执行吧?|操作吧|试试|就这样|按(?:这个|此)方案(?:执行|处理|实施)|ok(?:ay)?|yes|thanks|continue|go ahead)[.!?。！？\s]*$/i.test(text.trim())
}

export function rankMemories<T extends GrowthPreview>(items: T[], query: string, semantic = new Map<string, number>(), now = Date.now(),
    trace?: { rejected?: 'weak' | 'mismatch' }, keywords?: { required: boolean; match: (text: string) => number; review?: boolean }) {
    if (needsLiveData(query)) return []
    const goals = matchingIntents(query)
    const normalizedQuery = normalized(query)
    const terms = tokenize(normalizedQuery)
    const target = platform(normalizedQuery)
    const groups = concepts(normalizedQuery)
    const frequencies = new Map<string, number>()
    const exact = query.toLowerCase().normalize('NFKC').trim().split(/[\s,，。！？?!]+/).filter(Boolean)
    const deployment = normalizedQuery.includes('部署')
    const after = /部署(?:之?后|完)|健康|检查|验证|日志|回滚/.test(normalizedQuery)
    const when = /多久|几天|多长时间|什么时候|何时|哪天|几分钟/.test(query)
    const required = requiredEvidence(query)
    const workflow = normalizedQuery.match(/混合部署|公开发布|灰度部署|全量部署/)?.[0]
    const ranked = []
    for (const item of items) {
        // Candidates are quarantined: an explicit review may inspect them,
        // but automatic injection must wait for a real use signal.
        if (item.state !== 'active' || (item.expiresAt && item.expiresAt <= now) || item.useful === false ||
            (item.candidate && !keywords?.review)) continue
        const profile = item.profile
        if (excludedByProfile(query, profile)) {
            if (trace) trace.rejected = 'mismatch'
            continue
        }
        const applies = profile?.category !== 'fact' && phraseMatch(normalizedQuery, profile?.applies)
        const alias = profile?.aliases?.some(value => phraseMatch(normalizedQuery, value)) ?? false
        const text = item.text.normalize('NFKC').toLowerCase()
        const keyword = keywords?.match(text) ?? 0
        const relation = relationScore(normalizedQuery, text)
        if (keywords?.required && !keyword) continue
        if (required.some(pattern => !pattern.test(text))) {
            if (trace && (semantic.has(item.id) || terms.some(term => text.includes(term)))) trace.rejected ??= 'mismatch'
            continue
        }
        const literal = !!exact.length && exact.every(word => text.includes(word))
        const line = normalized(profileTerms(text, profile))
        const words = new Set(tokenize(line))
        const aligned = goals.some(i => i.subject.test(text) && i.action.test(text))
        const shared = terms.filter(term => words.has(term))
        const related = groups.filter(group => group.pattern.test(line))
        const synonyms = related.filter(group => !group.anchors.some(term => shared.includes(term))).length
        const compound = synonyms > 0 && (related.length >= 2 || shared.some(word =>
            !generic.has(word) && !related.some(group => group.anchors.includes(word))))
        // A time question requires some evidence of timing, not just the subject.
        const timing = when
            && /[一二三四五六七八九十百半两0-9个]+(?:工作)?(?:分钟|小时|天|周|月|年)|每[日周月年]|时间|长期|永久|有效期|到期/.test(line)
        const paired = (timing && related.length > 0) || (compound && related.length >= 2)
        // A generic action (e.g. "deploy") does not answer a named workflow.
        if (workflow && !line.includes(workflow)) {
            if (trace && (shared.length || semantic.has(item.id))) trace.rejected ??= 'mismatch'
            continue
        }
        const hits = shared.length
        const cosine = semantic.get(item.id) ?? 0
        const coverage = hits / Math.max(1, terms.length)
        const broad = shared.every(term => generic.has(term))
        const postDeploy = /部署(?:之?后|完)/.test(line)
        const intent = deployment && words.has('部署') && after === postDeploy
        const focused = shared.some(term => /^(字号|预写|日报|指纹|只读|[a-z]{3,})$/.test(term))
        const mobileStyle = shared.includes('移动') && /布局|样式|界面/.test(query)
        const strong = applies || alias || paired || aligned || compound || literal || intent || relation >= 0.75 || (focused && (hits > 1 || coverage >= 0.3))
            || (hits >= 2 && coverage >= 0.15 && (!broad || coverage >= 0.5 || mobileStyle))
        if (!keyword && !strong && cosine < (broad ? 0.64 : 0.54)) {
            if (trace && (hits || cosine > 0)) trace.rejected = 'weak'
            continue
        }
        const age = Math.max(0, now - (item.approvedAt ?? item.lastSeen)) / 86_400_000
        for (const term of shared) frequencies.set(term, (frequencies.get(term) ?? 0) + 1)
        const score = (applies ? 0.55 : alias ? 0.35 : 0) + (paired ? 0.38 : 0) + relation * 0.72 + Math.min(3, synonyms) * 0.18 + (aligned ? 0.85 : 0) + (intent ? 0.55 : 0) + (literal ? 1 : 0) + Math.min(5, hits) * 0.13 + coverage * 0.25
            + Math.max(0, cosine - 0.45) * 2 + proximity(item) * 0.045
            + Math.min(item.seen, 5) * 0.005 + 0.04 / (1 + age / 30)
            // Deliberate feedback is a bounded tie-breaker only. It cannot
            // make an unrelated memory pass the relevance gates above.
            + Math.min(0.12, (item.adopted ?? 0) * 0.025)
            - Math.min(0.12, (item.irrelevant ?? 0) * 0.03)
        // Evidence, not a probability. Popularity, recency and scope can
        // break ties but must never turn a weak lead into a recommendation.
        const lexical = strong ? Math.min(0.95, 0.39 + 0.13 * Math.min(4, hits) + coverage * 0.5) : 0
        const confidence = Math.max(applies && hits >= 3 ? 0.83 : 0, paired ? 0.86 : 0, relation >= 0.75 ? 0.84 : 0, literal ? 1 : 0, aligned ? 0.9 : 0, compound ? 0.82 : 0, intent ? 0.8 : 0, lexical, Math.min(1, cosine))
        // Keep possible leads searchable. Automatic references require a subject
        // or a very close paraphrase, even when there is only one stored note.
        const compatible = !target || platform(line) !== -target
        const relevant = compatible && supportsInjection(query, item.text) && (paired || aligned || compound || intent || relation >= 0.75 || mobileStyle
            || shared.some(term => !generic.has(term) && !incidental.has(term))
            || cosine >= 0.82)
        ranked.push({ item, score, confidence, shared, literal, coverage, aligned: aligned || paired, relevant,
            keyword: keyword && compatible && compatibleDimensions(query, item.text, keywords?.review) ? keyword : 0, hint: applies || alias || intent })
    }

    // Rare matches break ties. A product name repeated in every candidate
    // carries less information than the action or the identifier being asked for.
    // Do not let weaker bindings win a same-topic conflict on recency or popularity.
    const scopes = new Map<string, number>()
    for (const { item } of ranked) {
        if (!item.topic) continue
        const key = normalized(item.topic)
        scopes.set(key, Math.max(scopes.get(key) ?? 0, proximity(item)))
    }
    const results = ranked.filter(({ item }) => !item.topic || scopes.get(normalized(item.topic)) === proximity(item)).map(({ item, score, confidence, shared, literal, coverage, aligned, relevant, keyword, hint }) => {
        let evidence = 0
        for (const term of shared) {
            if (!generic.has(term)) evidence += 1 / frequencies.get(term)!
        }
        const threshold = !literal && ranked.length > 1 && evidence < 1 ? memoryRules.confidence.ambiguous : minimumConfidence
        const decisive = literal || aligned
        const direct = decisive || (confidence >= threshold && shared.length >= 3
            && (coverage >= 0.38 || (coverage >= 0.20 && evidence >= 3)))
        // Learn only from deliberate feedback and repeated human quotes. Do not
        // reinforce our own recall counter, probe matches or wording overlap.
        const confident = relevant && confidence >= threshold
        const trust = confident ? Math.min(0.12, (item.useful ? 0.08 : 0) +
            Math.log2(1 + item.quotes) * 0.02 + Math.min(0.04, (item.adopted ?? 0) * 0.01)) : 0
        const adjusted = (score + Math.min(evidence, 4) * 0.05) * (1 + trust)
        return { item, score: adjusted, confidence, confident, relevant, direct, decisive, coverage, keyword, hint }
    })
    return results.sort((a, b) => b.score - a.score || b.item.lastSeen - a.item.lastSeen)
}
