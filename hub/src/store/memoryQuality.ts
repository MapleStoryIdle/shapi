import type { Database } from 'bun:sqlite'
import type { ReplySignal, MemoryAudit, MemoryFigures, MemoryGap, MemoryMissReason, MemoryOutcome, MemoryQuality, MemoryWriteMetric } from '@hapi/protocol/schemas'
import { memoryMetricKeys, memoryRules, type MemoryMetrics, type MemoryRuntime, GrowthTextSchema, type MemoryResolution } from '@hapi/protocol/schemas'
import { digest, type MemoryIndex, type StoredItem } from './memoryIndex'
import { learningDay } from './predictionLearning'

export const ruleRevision = digest(memoryRules).slice(0, 10)
export function emptyMetrics(): MemoryMetrics {
    return Object.fromEntries(memoryMetricKeys.map(key => [key, 0])) as MemoryMetrics
}

// Fixed keys only; keep older versions out of current denominators and legacy outcomes.
function pipeline(mode: 'mcp' | 'auto') {
    const key = 'pipe_' + mode + '_' + ruleRevision
    const pairs = memoryMetricKeys.map(name => `'${name}', coalesce(json_extract(counts, '$.${key}.${name}'),0)+?`)
    return { key, sql: `, '$.${key}', json_object(${pairs.join(',')})` }
}
const pipelines = { mcp: pipeline('mcp'), auto: pipeline('auto') }

const dayMs = 86_400_000
// Fixed categories only. Do not persist input, partial terms, ids or session paths.
function category(text: string): MemoryGap | undefined {
    if (/权限|授权|有效期|访问|审批|账号|登录|access/i.test(text)) return 'access'
    if (/数据库|数据源|查库|查数|查询|报表|sql/i.test(text)) return 'data'
    if (/部署|发布|构建|升级|上线|回滚|deploy|release/i.test(text)) return 'delivery'
    if (/手机|页面|界面|小屏|移动端|交互|布局|样式|按钮|mobile/i.test(text)) return 'interface'
    if (/流程|任务|自动|步骤|优先|习惯|默认|规则|策略/.test(text)) return 'workflow'
    return undefined
}

type Audit = MemoryAudit & { batch: string }
type Daily = Pick<MemoryQuality, 'mcp' | 'auto' | 'fallback'> & { day: number; counts: string; gaps: string; signals: string; audit: string | null }

// Deterministic local smoke tests, not a substitute for labelled user judgements.
export function probe(item: StoredItem) {
    const clause = item.text.split(/[，,。；;：:]/).find(part => part.trim().length >= 6)?.trim() ?? item.text
    const alt = clause.replace(/移动端|手机端|部署|数据库|通知|界面|日志|分支|合并|审批|回滚|每周|会议|报销/g, word => {
        const forms: Record<string, string> = {
            移动端: '手机端', 手机端: '移动端', 部署: '上线', 数据库: '查库', 通知: '提醒', 界面: '页面',
            日志: 'log', 分支: 'branch', 合并: '合入', 审批: '审核', 回滚: '回退', 每周: '每星期', 会议: '开会', 报销: '费用申请'
        }
        return forms[word] ?? word
    })
    return '请问' + (alt === item.text && alt.length > 8 ? alt.slice(0, Math.ceil(alt.length * .7)) : alt) + '有什么要求？'
}

export class MemoryQualityStore {
    constructor(private db: Database, private index: MemoryIndex) {
        db.exec(`CREATE TABLE IF NOT EXISTS memory_quality (
            owner TEXT NOT NULL, day INTEGER NOT NULL, mcp INTEGER NOT NULL, auto INTEGER NOT NULL,
            fallback INTEGER NOT NULL, counts TEXT NOT NULL, gaps TEXT NOT NULL, audit TEXT, signals TEXT NOT NULL,
            PRIMARY KEY (owner, day)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS quality_queue ON memory_quality(day) WHERE audit IS NULL;
            CREATE INDEX IF NOT EXISTS quality_expiry ON memory_quality(day)`)
    }

    count(owner: string, mode: 'mcp' | 'auto', outcome: MemoryOutcome, gapText?: string, fallback = false, now = Date.now(),
        reason?: MemoryMissReason, offered = 0, metrics?: MemoryMetrics) {
        const gap = outcome === 'miss' && gapText ? category(gapText) : undefined
        try {
            // One atomic counter update, not one log row per request.
            const bucket = reason ?? (outcome === 'hit' || outcome === 'lead' ? outcome : outcome === 'miss' ? 'empty'
                : outcome === 'budget' || outcome === 'skipped' || outcome === 'duplicate' ? outcome : 'error')
            const channel = 'channel_' + mode + '_' + bucket
            const pipe = pipelines[mode]
            const counts = { ...(metrics && { [pipe.key]: metrics }), [channel]: 1, [outcome]: 1, ...(offered && { decision_candidates: offered }), ...(reason && { ['reason_' + reason]: 1 }) }
            const path = '$.reason_' + reason
            this.db.query(`INSERT INTO memory_quality VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '{}')
                ON CONFLICT(owner,day) DO UPDATE SET mcp=mcp+excluded.mcp, auto=auto+excluded.auto,
                fallback=fallback+excluded.fallback,
                counts=json_set(counts, ?, coalesce(json_extract(counts, ?),0)+1,
                    ?, coalesce(json_extract(counts, ?),0)+1
                    ${reason ? ', ?, coalesce(json_extract(counts, ?),0)+1' : ''}
                    ${offered ? ", '$.decision_candidates', coalesce(json_extract(counts, '$.decision_candidates'),0)+?" : ''}
                    ${metrics ? pipe.sql : ''}),
                gaps=CASE WHEN ? IS NULL THEN gaps ELSE json_set(gaps, ?, coalesce(json_extract(gaps, ?),0)+1) END`)
                .run(owner, learningDay(now), Number(mode === 'mcp'), Number(mode === 'auto'), Number(fallback),
                    JSON.stringify(counts), gap ? JSON.stringify({ [gap]: 1 }) : '{}', '$.' + outcome, '$.' + outcome, '$.' + channel, '$.' + channel,
                    ...(reason ? [path, path] : []), ...(offered ? [offered] : []),
                    ...(metrics ? memoryMetricKeys.map(key => metrics[key]) : []), gap ?? null, '$.' + gap, '$.' + gap)
        } catch { console.warn('[Growth] Could not meter recall') }
    }

    // Same owner/day row and transaction as the submission. Never add write events to search denominators.
    write(owner: string, reason: MemoryWriteMetric, now: number, count = 1) {
        this.increment(owner, 'write_' + reason, now, count)
    }

    decision(owner: string, value: 'used' | 'irrelevant' | 'skipped' | 'corrected', now: number, count = 1) {
        this.increment(owner, 'decision_' + value, now, count)
    }

    // Once per submitted ticket, not once per candidate. Silence isn't a negative.
    feedback(owner: string, value: MemoryResolution | undefined, now: number) {
        this.increment(owner, 'feedback_' + (value ?? 'unknown'), now, 1)
    }

    private increment(owner: string, key: string, now: number, count: number) {
        const path = '$.' + key
        try {
            this.db.query(`INSERT INTO memory_quality VALUES (?, ?, 0, 0, 0, json_object(?,?), '{}', NULL, '{}')
                ON CONFLICT(owner,day) DO UPDATE SET
                counts=json_set(counts, ?, coalesce(json_extract(counts, ?),0)+?)`)
                .run(owner, learningDay(now), key, count, path, path, count)
        } catch { console.warn('[Growth] Could not meter write') }
    }

    // A browser overlap signal is neither proof of usefulness nor a ranking input.
    // Only sample confirmed deliveries; never trust a quoted marker on its own.
    sample(owner: string, session: string, replies: ReplySignal[], since: number, now: number) {
        for (const { localId, overlap } of replies) {
            const delivery = this.db.query<{ at: number }, [string, string, string]>(
                'SELECT at FROM memory_injections WHERE owner=? AND channel=? AND mid=? AND turn>0 AND notes>0'
            ).get(owner, 's:' + session, localId)
            if (!delivery || delivery.at < since || learningDay(delivery.at) < learningDay(now) - 6) continue
            const path = '$.s' + digest(owner, session, localId).slice(0, 24)
            this.db.query(`UPDATE memory_quality SET signals=json_set(signals,?,?)
                WHERE owner=? AND day=? AND json_extract(signals,?) IS NULL
                AND (SELECT count(*) FROM json_each(signals)) < 24`)
                .run(path, Number(overlap), owner, learningDay(delivery.at), path)
        }
    }

    read(owner: string, now: number, writesOnly = false, runtime?: Pick<MemoryRuntime, 'metrics' | 'delivery'>): MemoryQuality | undefined {
        const today = learningDay(now)
        const start = today - 6
        const rows = this.db.query<Daily, [string, number, number]>(`SELECT day,mcp,auto,fallback,counts,gaps,audit,signals
            FROM memory_quality WHERE owner=? AND day BETWEEN ? AND ? ORDER BY day DESC`).all(owner, start, today)
        if (!rows.length && !runtime) return
        const deliveries = writesOnly ? [] : this.db.query<{ day: number; n: number } & MemoryRuntime['delivery'], [string, number, number]>(
            `SELECT day,sum(messages) n ${runtime ? ',sum(auto) auto,sum(manual) manual,sum(duplicate) duplicate,sum(blocked) blocked,sum(mcp) mcp,sum(automatic) automatic,sum(quoted) quoted' : ''}
            FROM memory_injection_daily WHERE owner=? AND day BETWEEN ? AND ? GROUP BY day`
        ).all(owner, start, today)
        if (!rows.length && !deliveries.length) return
        const empty = (): MemoryFigures => ({
            mcp: 0, auto: 0, fallback: 0, delivered: 0, replies: 0, overlap: 0, outcomes: {}, gaps: {}
        })
        // Use the Hub's calendar, including empty dates. Never average daily percentages.
        const daily = Array.from({ length: 7 }, (_, i) => ({
            ...empty(), date: new Date((start + i) * dayMs).toISOString().slice(0, 10)
        }))
        const totals: MemoryQuality = { ...empty(), daily }
        for (const { day, n, ...costs } of deliveries) {
            if (runtime) for (const k of ['auto', 'manual', 'duplicate', 'blocked', 'mcp', 'automatic', 'quoted'] as const) runtime.delivery[k] += costs[k]
            daily[day - start].delivered = n
            totals.delivered += n
        }
        const add = (target: Record<string, number>, values: Record<string, number>) => {
            for (const [key, n] of Object.entries(values)) target[key] = (target[key] ?? 0) + n
        }
        for (const row of rows) {
            const entry = daily[row.day - start]
            const raw = JSON.parse(row.counts) as Record<string, number | MemoryMetrics>
            if (runtime && !writesOnly) {
                for (const mode of ['mcp', 'auto'] as const) {
                    const values = raw[pipelines[mode].key]
                    if (values && typeof values === 'object') {
                        for (const key of memoryMetricKeys) runtime.metrics[mode][key] += values[key] ?? 0
                    }
                }
            }
            // Private per-project and versioned counters share this WAL page.
            const counts: Record<string, number> = {}
            for (const [key, count] of Object.entries(raw)) {
                if (typeof count !== 'number' || key.startsWith('pipe_')) continue
                if (key.startsWith('channel_')) {
                    if (!writesOnly) {
                        const mode = key.startsWith('channel_mcp_') ? 'mcp' : 'auto'
                        const value = { [key.slice(('channel_' + mode + '_').length)]: count }
                        add((entry.channels ??= {})[mode] ??= {}, value)
                        add((totals.channels ??= {})[mode] ??= {}, value)
                    }
                } else if (key.startsWith('write_')) add(entry.writes ??= {}, { [key.slice(6)]: count })
                else if (!writesOnly && key.startsWith('decision_')) add(entry.decisions ??= {}, { [key.slice(9)]: count })
                else if (!writesOnly && key.startsWith('feedback_')) add(entry.feedback ??= {}, { [key.slice(9)]: count })
                else if (!writesOnly && key.startsWith('reason_')) add(entry.reasons ??= {}, { [key.slice(7)]: count })
                else counts[key] = count
            }
            if (entry.writes) add(totals.writes ??= {}, entry.writes)
            if (writesOnly) continue
            const signals = Object.values(JSON.parse(row.signals) as Record<string, number>)
            entry.mcp = row.mcp
            entry.auto = row.auto
            entry.fallback = row.fallback
            entry.replies = signals.length
            entry.overlap = signals.filter(Boolean).length
            entry.outcomes = counts
            if (entry.decisions) add(totals.decisions ??= {}, entry.decisions)
            if (entry.feedback) add(totals.feedback ??= {}, entry.feedback)
            if (entry.reasons) add(totals.reasons ??= {}, entry.reasons)
            entry.gaps = JSON.parse(row.gaps) as MemoryFigures['gaps']
            totals.mcp += entry.mcp
            totals.auto += entry.auto
            totals.fallback += entry.fallback
            totals.replies += entry.replies
            totals.overlap += entry.overlap
            add(totals.outcomes, entry.outcomes)
            add(totals.gaps, entry.gaps)
            if (!totals.audit && row.audit) {
                const audit = JSON.parse(row.audit) as Audit | null
                if (audit) {
                    const { batch: _, ...summary } = audit
                    totals.audit = summary
                }
            }
        }
        return writesOnly && !totals.writes ? undefined : totals
    }

    // Called by the existing 03:00 (UTC+8) sweep. One active viewer per tick,
    // eight probes at most; no model, network, session scan or recall side effects.
    sweep(now: number, enabled: (owner: string) => boolean, first: (owner: string, item: StoredItem, query: string) => string | undefined) {
        const today = learningDay(now)
        const pending = this.db.query<{ owner: string; day: number }, [number, number]>(
            'SELECT owner,day FROM memory_quality WHERE audit IS NULL AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1'
        ).get(today - 6, today - 1)
        if (!pending) return
        const { owner, day } = pending
        const previous = this.db.query<{ audit: string }, [string, number]>(
            "SELECT audit FROM memory_quality WHERE owner=? AND day<? AND audit IS NOT NULL AND audit!='null' ORDER BY day DESC LIMIT 1"
        ).get(owner, day)
        const last = previous && JSON.parse(previous.audit) as Audit
        let audit: Audit | null = null
        if (enabled(owner) && (!last || last.day < today)) {
            const sample = this.index.read(owner, "state='active'", [], 24)
                .filter(n => n.useful !== false && (!n.expiresAt || n.expiresAt > now) && GrowthTextSchema.safeParse(n.text).success)
            const batch = digest(sample.map(i => [i.id, i.revision, probe(i)]))
            audit = { day: today, batch, tested: 0, passed: 0, stale: 0, expiring: 0, conflicts: 0 }
            for (const item of sample) {
                if (!item.recalls && !item.quotes && now - (item.approvedAt ?? item.lastSeen) > 30 * dayMs) audit.stale++
                if (item.expiresAt && item.expiresAt <= now + 7 * dayMs) audit.expiring++
                const other = this.index.conflict(owner, item)
                if (other && other.id < item.id && other.useful !== false && (!other.expiresAt || other.expiresAt > now)) audit.conflicts++
                if (audit.tested >= 8) continue
                const query = probe(item)
                if (!GrowthTextSchema.safeParse(query).success) continue
                audit.tested++
                if (first(owner, item, query) === item.id) audit.passed++
            }
            if (last?.batch === batch && last.tested === audit.tested) audit.previous = last.passed
        }
        this.db.query('UPDATE memory_quality SET audit=? WHERE owner=? AND day=? AND audit IS NULL')
            .run(JSON.stringify(audit), owner, day)
    }

    clear(owner: string) {
        this.db.query('DELETE FROM memory_quality WHERE owner=?').run(owner)
    }

    purge(now: number) {
        this.db.query(`DELETE FROM memory_quality WHERE (owner,day) IN
            (SELECT owner,day FROM memory_quality WHERE day<? LIMIT 128)`).run(learningDay(now) - 6)
    }
}
