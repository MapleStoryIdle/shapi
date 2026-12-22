import type { Database } from 'bun:sqlite'
import { GrowthTextSchema } from '@hapi/protocol/schemas'
import { needsLiveData } from '@hapi/protocol/memoryRank'
import { digest, scopeKey, type MemoryIndex, type StoredItem } from './memoryIndex'
import { learningDay } from './predictionLearning'

// Only allowlisted phrases may reach a profile. No paths, free-form query
// fragments, user answers, embeddings, or user-specific rules in this dictionary.
// The last two columns are reserved paraphrases and same-subject controls.
type Topic = { words: string[]; reviewOnly?: string[]; evidence: RegExp; probe: string; control: string }
const topics: Topic[] = [
    { words: ['混合部署', '混合发布', '混合升级'], evidence: /混合部署|混合发布/,
        reviewOnly: ['混合部署范围', '混合部署时间'],
        probe: '混合升级的部署范围', control: '混合部署的耗时' },
    { words: ['完整建表语句', '表结构ddl', '导出表定义', '查看表结构', '数据库表结构', '导出建表语句'], evidence: /表结构|ddl|建表语句/i,
        reviewOnly: ['ddl', '表结构', '建表语句', '表结构变更'],
        probe: '导出完整表结构的要求', control: '表结构变更的审批人' },
    { words: ['数据库写操作', '数据库修改', '建表删表', '数据写入确认'], evidence: /写操作|数据.*(?:修改|写入)|删表/,
        reviewOnly: ['数据写入', '数据库变更', '执行sql'],
        probe: '数据库写入需要什么确认', control: '数据库写入的吞吐量' },
    { words: ['日志并发', '日志查询并发', '日志并行数', '查日志的并发'], evidence: /日志.*(?:并发|并行)/,
        probe: '日志并发数的上限', control: '日志查询入口在哪里' },
    { words: ['日志查询上限', '日志条数限制', '单次日志上限'], evidence: /日志.*(?:上限|条数|最多)/,
        reviewOnly: ['日志查询', '查日志'],
        probe: '一次能查多少条日志', control: '日志保存多久' },
    { words: ['流水线失败排查', '流水线报错', '构建报错', '构建失败排查'], evidence: /(?:流水线|构建).*(?:失败|报错)/,
        reviewOnly: ['流水线失败', '构建失败', '流水线挂了', '编译失败', '构建失败通知'],
        probe: '构建出错要怎样排查', control: '构建失败通知发给谁' },
    { words: ['推送重试', '消息补发', '推送失败重试', '消息重发'], evidence: /(?:推送|消息).*(?:重试|补发|重发)/,
        reviewOnly: ['消息推送失败', '钉钉消息推送失败', '微信消息推送失败', '推送重试间隔', '推送失败'],
        probe: '推送失败如何补发', control: '推送接收人是谁' },
    { words: ['外部cli接入', '导入命令行插件', '注册外部工具', '外部插件导入', '接入命令行工具'], evidence: /外部.*(?:插件|cli|工具)/i,
        reviewOnly: ['外部cli', '外部插件', '命令行工具', '外部cli版本'],
        probe: '外部命令行工具怎么注册', control: '外部插件的版本号' },
    { words: ['代码评审', '合并请求审查', '自动代码审查', '代码审阅', '审查代码'], evidence: /代码(?:评审|审查|审阅)|审查代码/,
        reviewOnly: ['代码审查', '审查风险'],
        probe: '代码评审的检查重点', control: '代码评审由谁负责' },
    { words: ['记忆误报', '记忆检索误报', '记忆误召回'], evidence: /记忆.*(?:误报|误召回)/,
        probe: '如何减少记忆的误报', control: '记忆库存有多少' }
]

// Store a stable vocabulary id even if the entire user query is a short alias.
const vocabulary = topics.flatMap(topic => [...topic.words, ...topic.reviewOnly ?? [], topic.control]
    .map(phrase => ({ phrase, topic, code: digest('developer-intent', phrase).slice(0, 16) })))
    .sort((a, b) => b.phrase.length - a.phrase.length)
const byCode = new Map(vocabulary.map(v => [v.code, v]))
const byPhrase = new Map(vocabulary.map(v => [v.phrase, v]))

export function benchmarkPhrase(text: string) {
    if (text.length > 100 || needsLiveData(text) ||
        /不要|并非|不是|取消|禁用|密码|凭证|令牌|密钥|地址|账号|今天|昨天|上次|实时|token|secret|[:/@]/i.test(text)) return
    const query = text.toLowerCase().replace(/\s/g, '')
    if (topics.some(t => query.includes(t.probe))) return
    const found = vocabulary.find(v => query.includes(v.phrase))
    if (!found) return
    const rest = query.replace(found.phrase, '')
    if (/^(?:请问|请|问下|项目|这次|的|要求|规则|策略|上限|限制|多少|是|什么|有|如何|怎么|做|需要|哪些|可以|数|吗|呢|开|先|看|查看|排查|检查|风险|包含|东西|之前|保留|内容|自动|[？?。])*$/u.test(rest)) return found.phrase
    return undefined
}

type Row = { phrase: string; positive: number; note: string; stamp: string; days: number; firstDay: number; lastDay: number }
export type BenchmarkCase = { item: StoredItem; positive: boolean; phrase: string; topic: Topic; train: boolean; firstDay: number; lastDay: number }
const stamp = (item: StoredItem) => digest(item.id, item.text, item.approvedAt)

export class MemoryBenchmark {
    constructor(private db: Database, private index: MemoryIndex) {
        db.exec(`CREATE TABLE IF NOT EXISTS memory_benchmark (
            owner TEXT NOT NULL, bucket TEXT NOT NULL, day INTEGER NOT NULL, phrase TEXT NOT NULL,
            positive INTEGER NOT NULL, note TEXT NOT NULL, stamp TEXT NOT NULL,
            PRIMARY KEY(owner,bucket,day,phrase,positive)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS memory_benchmark_expiry ON memory_benchmark(day)`)
    }

    // Called in the existing one-shot feedback transaction. Multiple different
    // labels for a phrase are ambiguous; never let the last writer win.
    record(owner: string, bucket: string, now: number, phrase: string, item: StoredItem, positive: boolean) {
        const code = byPhrase.get(phrase)?.code
        if (!code || !item.binding ||
            (item.scope !== 'project' && item.scope !== 'repository') || scopeKey(owner, item) !== bucket) return
        this.db.query(`INSERT INTO memory_benchmark(owner,bucket,day,phrase,positive,note,stamp) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT DO UPDATE SET note='',stamp=''
            WHERE note!='' AND stamp!=excluded.stamp`)
            .run(owner, bucket, learningDay(now), code, Number(positive), item.id, stamp(item))
    }

    sample(owner: string, bucket: string, day: number, now: number, limit = 8): BenchmarkCase[] {
        // Group within a bounded project window before joining back to approved
        // notes by primary key. A negative vetoes one note, not the whole query.
        const rows = this.db.query<Row, [string, string, number, number]>(`
            SELECT phrase,positive,min(note) note,min(stamp) stamp,count(*) days,min(day) firstDay,max(day) lastDay
            FROM memory_benchmark WHERE owner=? AND bucket=? AND day BETWEEN ? AND ?
            GROUP BY phrase,positive HAVING min(stamp)=max(stamp) AND min(stamp)!=''
            ORDER BY max(day) DESC,days DESC,positive,phrase`).all(owner, bucket, day - 29, day)
        const cases: BenchmarkCase[] = []
        for (const row of rows) {
            const feature = byCode.get(row.phrase)
            if (!feature || rows.some(r => r.phrase === row.phrase && r.positive !== row.positive && r.stamp === row.stamp)) continue
            const { phrase, topic } = feature
            const item = this.index.find(owner, row.note)
            if (!item || item.state !== 'active' || item.useful === false || stamp(item) !== row.stamp ||
                scopeKey(owner, item) !== bucket || (item.expiresAt && item.expiresAt <= now) ||
                !GrowthTextSchema.safeParse(item.text).success) continue
            const positive = !!row.positive
            const train = positive && topic.words.includes(phrase) && row.days >= 2 && !item.irrelevant && topic.evidence.test(item.text) &&
                !rows.some(r => r.positive && r.stamp !== row.stamp && byCode.get(r.phrase)?.topic === topic)
            cases.push({ item, positive, phrase, topic, train, firstDay: row.firstDay, lastDay: row.lastDay })
            if (cases.length >= limit) break
        }
        return cases
    }

    clear(owner: string) {
        this.db.query('DELETE FROM memory_benchmark WHERE owner=?').run(owner)
    }

    purge(now: number) {
        this.db.query(`DELETE FROM memory_benchmark WHERE (owner,bucket,day,phrase,positive) IN
            (SELECT owner,bucket,day,phrase,positive FROM memory_benchmark WHERE day<? LIMIT 128)`).run(learningDay(now) - 30)
    }
}
