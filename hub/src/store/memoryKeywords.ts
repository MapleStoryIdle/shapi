import { memoryQueryTerms, memoryTerms } from '@hapi/protocol/memoryRank'
import { conversationalRequest, memoryQuestion, missingProperty } from './memoryQuestion'
import { requestedAction } from './memoryAction'

// Only reject a *contradiction*: an unspecified target, a shared rule or a
// comparison between targets is still useful. Match the original text, not
// profile hints or expanded synonyms (which can erase the platform).
const qualifiers = [
    [/生产环境|正式环境|线上环境|线上库|生产库|\bprod(?:uction)?\b/i, /预发环境|预发布环境|\bstaging\b/i,
        /开发环境/, /测试环境/, /压测环境/],
    [/安卓|\bandroid\b/i, /苹果手机|\b(?:ios|iphone|ipados)\b/i, /鸿蒙|\bharmonyos\b/i],
    [/手机|\biphone\b/i, /平板|\bipad\b/i],
    [/移动端|手机端?|移动版|\bmobile\b/i, /桌面端|电脑端|pc端|\b(?:pc|desktop)\b/i],
    [/\b(?:x86[_-]64|amd64)\b/i, /\b(?:arm64|aarch64)\b/i],
    [/\bwindows\b/i, /\blinux\b/i, /\bmacos\b/i],
    [/稳定版|正式版/, /测试版|\bbeta\b/i, /开发版|开发构建/],
    [/免费版|免费团队/, /专业版/, /企业版/, /试用版/],
    [/蜂窝网络|移动数据|手机流量/, /无线局域网|\bwi-?fi\b/i, /有线网络|以太网/],
    [/一对一聊天|私聊/, /群聊/],
    [/导入/, /导出/],
    [/成功/, /失败/],
    [/标题/, /正文/],
    [/邮件|电子邮箱/, /短信/, /站内信/],
    [/华东/, /华南/, /华北/, /华中/, /华西/],
    [/小时备份|整点(?:快照|副本|备份)/, /日备份|每日(?:例行)?(?:备份|快照|副本)/,
        /周备份|每周(?:备份|快照|副本)/, /月备份|月度(?:备份|快照|副本)/]
]

// A negated target doesn't tell us which of the other targets applies.
const exception = /非|不是|不含|不包括|不属于|排除|除去|除了|以外|之外|\b(?:non|not|except|excluding)\b/i

export function conflictingTarget(query: string) {
    if (exception.test(query)) return () => false
    // A version number can also be part of an identifier. Only a separate
    // version token is a constraint; v2 is compatible with v2.1, not v20.
    const versions = /(?<![\w./-])v\d+(?:\.\d+)*(?![\w/-]|\.\w)/gi
    const requested = query.toLowerCase().match(versions)
    const version = requested?.length === 1 ? requested[0] : undefined
    const constraints = qualifiers.flatMap(group => {
        const targets = group.filter(t => t.test(query))
        return targets.length === 1 ? [{ group, target: targets[0] }] : []
    })
    return (text: string) => {
        if (exception.test(text)) return false
        if (version) {
            const stated = text.toLowerCase().match(versions)
            if (stated && !stated.some(v => v === version || v.startsWith(version + '.') || version.startsWith(v + '.'))) return true
        }
        return constraints.some(({ group, target }) => !target.test(text) && group.some(other => other.test(text)))
    }
}

// Compare the original spellings, not the synonym-expanded FTS terms. Treat
// identifiers as units: "orders" isn't "orders_archive", nor "api" "shapi".
function contains(text: string, word: string) {
    const left = /^[a-z0-9_-]/.test(word)
    const right = /[a-z0-9_-]$/.test(word)
    for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
        if (left && /[a-z0-9_-]/.test(text[at - 1] ?? '')) continue
        if (right && /[a-z0-9_-]/.test(text[at + word.length] ?? '')) continue
        if (word.includes('/') && text[at + word.length] === '/') continue
        return true
    }
    return false
}

// Compile once per query, then check only scope-approved, bounded FTS results.
// Quotes and named technical identifiers are constraints, not suggestions.
export type MemoryKeywordHints = { identifiers?: readonly string[]; terms?: readonly string[] }
export function memoryKeywords(query: string, mode: 'auto' | 'strict' | 'review' = 'strict', hybrid = false,
    hints: MemoryKeywordHints = {}) {
    const raw = query.normalize('NFKC').trim().replace(/[!?。.,]+$/, '')
    const literal = raw.toLowerCase()
    const quotes = [...literal.matchAll(/["“「『]([^"”」』]{2,})["”」』]/g)].map(m => m[1].trim()).filter(s => s.length >= 2)
    const names = raw.match(/\/?[a-z0-9_]+(?:[./-][a-z0-9_]+)*/gi) ?? []
    const mixed = names.length === 1 && /[\u3400-\u9fff]/.test(raw)
    // Explicit names are literal. In free text a plain label is a
    // scoring term, not a required identifier, for reviewing Agents only.
    const contextual = hybrid && mode === 'review' && mixed && !quotes.length
    const identifiers = names.filter(name => name.length >= 2 && /[a-z]/i.test(name)
        && (name === raw || /[/_.-]|[a-z][A-Z]|\d/.test(name) || (mixed && !contextual && name.length >= 4)))
    // Priority labels are the only identifier class eligible for a narrowly
    // gated MCP semantic fallback. Quotes always keep the label literal.
    const softPriorityIdentifier = !quotes.length && names.length === 1 &&
        /^p[0-3]$/i.test(names[0])
    const required = quotes.length ? quotes : identifiers.map(s => s.toLowerCase())
    const command = literal.match(/(?<![\w./-])git\s+commit(?![\w./-])/)?.[0]
    if (!quotes.length && command) required.push(command)
    // Normalize only retrieval evidence. A command, quoted name or path
    // stays literal; commit as an action remains explicit-search only.
    const lookup = mode !== 'auto'
    const commitAction = lookup && mixed && !quotes.length && required[0] === 'commit' &&
        /(?:自动|直接|应该|需要|是否|要不要|先|再)\s*commit(?:\s*代码)?[吗呢吧]?$/.test(literal)
    const line = required.length ? literal : literal
        .replace(/线上库|生产库/g, '生产环境数据库')
        .replace(/(?:字体|字)太[大小]/g, '字号')
    const question = commitAction ? line.replace(/commit(?:\s*代码)?/, '提交代码') : line === literal ? query : line
    // A name late in a long question must not fall outside the FTS term cap.
    const hintedIdentifiers = [...new Set((hints.identifiers ?? []).map(value => value.toLowerCase()).filter(value => value.length >= 2))]
    const hintedTerms = hints.terms?.length ? memoryTerms(hints.terms.join(' ')) : []
    const terms = commitAction ? ['commit', '提交']
        : required.length ? memoryTerms(required.join(' ')).slice(0, 40)
        : [...new Set([...memoryQueryTerms(line), ...hintedTerms, ...memoryTerms(hintedIdentifiers.join(' '))])].slice(0, 40)
    // Chinese has no word spaces. Require contiguous evidence rather than
    // summing disconnected bigrams. Questions and filler aren't keywords.
    const chunks = line.split(/如何|怎么|哪里|哪个|什么|是否|可以|需要|应该|哪些|帮我|一下|请问|有关|关于|我们|这个|当前|之前|最近|[^\u3400-\u9fff]/)
        .filter(part => part.length >= 4)
    let supports: ReturnType<typeof memoryQuestion> | undefined
    let conflict: ReturnType<typeof conflictingTarget> | undefined
    const incompatible = (note: string) => (conflict ??= conflictingTarget(query))(note)
    let unsupported: ReturnType<typeof missingProperty> | undefined
    return {
        review: mode === 'review',
        subject: contextual && !required.length ? literal.replace(names[0].toLowerCase(), '').trim() : undefined,
        rankQuery: !lookup && line !== literal ? line : query,
        action: requestedAction(literal),
        fts: { terms, required: required.length > 0 && !commitAction },
        terms,
        identifiers: hintedIdentifiers,
        softPriorityIdentifier,
        required: required.length > 0 || terms.length === 0,
        incompatible,
        conflicts(note: string) {
            unsupported ??= missingProperty(literal)
            return incompatible(note) || unsupported(note)
        },
        answers(note: string, matched?: number) {
            supports ??= memoryQuestion(question, lookup)
            if (commitAction) note = note.replace(/\bcommit\b(?:代码)?/i, '提交代码')
            return supports(note, (matched ?? this.match(note.normalize('NFKC').toLowerCase())) > 0)
        },
        corroborates(note: string, spans: 1 | 2) {
            if (!lookup && spans === 2 && !conversationalRequest(query)) return false
            supports ??= memoryQuestion(question, lookup)
            return supports(note, false, spans)
        },
        match(text: string) {
            if (commitAction) return contains(text, 'commit') || text.includes('提交代码') ? 1 : 0
            if (required.length) return required.every(word => contains(text, word)) ? 1 : 0
            const identifierHits = hintedIdentifiers.filter(identifier => contains(text, identifier)).length
            if (identifierHits) return 20 + identifierHits
            if (literal.length >= 2 && contains(text, literal)) return literal.length
            if (line !== literal && contains(text, line)) return line.length
            let best = 0
            for (const part of chunks) {
                for (let i = 0; i + Math.max(4, best + 1) <= part.length; i++) {
                    const head = part.slice(i, i + 4)
                    if (/^[的了吗呢]|[的了吗呢]$/.test(head) || !text.includes(head)) continue
                    let size = 4
                    while (size < 16 && i + size < part.length && text.includes(part.slice(i, i + size + 1))) size++
                    best = Math.max(best, size)
                    if (best === 16) return best
                }
            }
            return best
        }
    }
}
