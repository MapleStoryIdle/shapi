import { readCodexTokenUsage } from '@hapi/protocol/codexUsage'
import type { WorkMessage } from '../store/workMetrics'
import { createHash } from 'node:crypto'
import { isWorkTaskDelivered, workTaskStatus, type BriefDay, type BriefItem, type DwsBriefResult } from '@hapi/protocol/schemas'
import type { Store } from '../store'
import type { BriefOwner } from '../store/briefs'
import type { SyncEngine } from '../sync/syncEngine'
import type { WorkMetrics } from './metrics'

export const DAY = 86_400_000
export const calendar = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24)
export type BriefEngine = Pick<SyncEngine, 'getSessionsByNamespace' | 'getMachineByNamespace' | 'generateText' | 'dailyDws'>
    & { predictions: Pick<SyncEngine['predictions'], 'forget'> }

export function clean(s: string, max = 120) {
    return s.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|<[^>]*>|https?:\/\/\S+|(?:sk-|Bearer\s+)\S+/gi, '…')
        .replace(/(?:密钥|密码|验证码|token|secret|api[_-]?key|password)\s*[:=：]?\s*\S+/gi, '…')
        .replace(/(?:\/Users\/|\/home\/|[a-z]:\\)[^\s]+|[\w-]{28,}|\d{6,}/gi, '…')
        .replace(/\s+/g, ' ').trim().slice(0, max)
}
function item(key: string, tag: string, s: string, session?: string, at?: number, seq?: number): BriefItem {
    return { id: hash(key), tag, text: clean(s, 170), session, at, seq }
}
const habits = { implement: '继续开发', review: '审查代码', test: '验证测试', design: '设计方案', explain: '解释原理',
    commitPush: '提交推送', push: '推送', merge: '合并', mergePush: '合并推送', deploy: '部署', testDeploy: '测试部署', hybridDeploy: '混合部署' }

function learningKey(machine: string, path: string) {
    return hash('habit:' + createHash('sha256').update(JSON.stringify([machine, path])).digest('hex'))
}

export function learn(store: Store, o: BriefOwner, now: number, data: BriefDay, names = new Map<string, string>()) {
    const ns = o.namespace
    const record = store.predictionLearning.usage(ns, o, now)?.find(d => d.date === calendar(now))
    const profiles = store.predictionLearning.briefProfiles(ns, o, now)
    const accepted = profiles.flatMap(p => p.yesterday?.accepted ?? [])
    data.learning = { rules: record?.samples ?? 0, calls: Number(!!record?.model), tokens: record?.usage?.total,
        missing: Number(!!record?.model && !record.usage),
        accepted: accepted.length ? accepted.reduce((n, v) => n + v, 0) : undefined }
    data.habits = profiles.flatMap(({ id, profile, yesterday }) => {
        if (!yesterday) return []
        const labels = [profile.habit, profile.closing].flatMap(k => k ? [habits[k]] : [])
        const key = hash('habit:' + id)
        const name = names.get(key) ?? data.habits.find(v => v.id === key)?.tag ?? '近 7 天'
        return labels.length ? [item('habit:' + id, name, labels.join(' → '))] : []
    })
    data.usage = data.usage.filter(u => u.name !== '夜间学习')
    if (record?.usage) data.usage.push({ name: '夜间学习', tokens: record.usage.total })
}

// A cumulative session total is never a daily total. Require a baseline or
// a last-turn receipt, and discard repeated snapshots from the same counter.
export function usageByModel(rows: WorkMessage[], from: number) {
    let last: number | undefined
    let model = 'Codex'
    const totals = new Map<string, number>()
    for (const row of rows) {
        if (row.role === 'user') model = row.configuredModel ? '配置 ' + clean(row.configuredModel, 48) : 'Codex'
        if (!row.usageInfo || row.role !== 'agent' || row.envelope !== 'codex') continue
        try {
            const usage = readCodexTokenUsage(JSON.parse(row.usageInfo), row.at)
            if (!usage || usage.scope !== 'session' || usage.total === null) continue
            const n = last === undefined || usage.total < last ? usage.lastTurn?.total : usage.total - last
            last = usage.total
            if (row.at >= from && n && n > 0) totals.set(model, n + (totals.get(model) ?? 0))
        } catch { /* Missing or truncated receipts are not zero usage. */ }
    }
    return totals
}

export function collect(store: Store, metrics: Pick<WorkMetrics, 'day'>, o: BriefOwner, day: string, now: number): BriefDay {
    const from = Date.parse(day + 'T00:00:00+08:00')
    const to = from + DAY
    const ns = o.namespace
    const last = new Map<string, { seq: number; at: number; messageId?: string }>()
    const prompts = new Map<string, number>()
    const bySession = new Map<string, Map<string, number>>()
    const topics = new Map<string, BriefItem[]>()
    const work = metrics.day(ns, from, to, (id, text, seq, at, messageId) => {
        last.set(id, { seq, at, messageId })
        const prompt = clean(text, 180)
        if (prompt.length >= 6 && !prompt.startsWith('/') && !text.startsWith('<')) {
            const list = topics.get(id) ?? []
            if (!list.some(p => p.text === prompt)) {
                const p = item('topic:' + id + seq, '提问', prompt, id, at, seq)
                p.messageId = messageId
                list.push(p)
                topics.set(id, list)
            }
        }
        if (prompt.length >= 4 && text.length <= 180 && !prompt.includes('…') && !prompt.startsWith('/')) {
            prompts.set(prompt, (prompts.get(prompt) ?? 0) + 1)
        }
    }, (id, rows) => bySession.set(id, usageByModel(rows, from)))
    const data: BriefDay = {
        day, generated: now, summary: '', sessions: work.sessions.length, limited: work.truncated,
        projects: [], pending: [], automation: [], prompts: [], habits: [], usage: [],
        learning: { rules: 0, calls: 0, missing: 0 }
    }
    const groups = new Map<string, BriefDay['projects'][number]>()
    const names = new Map<string, string>()
    const tokens = new Map<string, number>()
    for (const s of work.sessions) {
        const id = s.sessionId
        const anchor = last.get(id)
        const sample = work.samples.filter(v => v.sessionId === id).at(-1)
        const name = clean(s.path.split(/[\\/]/).filter(Boolean).at(-1) || '其他', 50)
        if (s.machineId && s.path) names.set(learningKey(s.machineId, s.path), name)
        for (const [model, n] of bySession.get(id) ?? []) {
            const label = name + ' · ' + model
            tokens.set(label, (tokens.get(label) ?? 0) + n)
        }
        const k = [s.machineId, s.path].join(':')
        const group = groups.get(k) ?? { name, count: 0, items: [] }
        groups.set(k, group)
        group.count++
        const reply = s.lastReply ?? ''
        const failed = sample?.outcome === 'failed' || sample?.outcome === 'aborted'
        const verified = /(?:测试|验证|检查).{0,8}(?:通过|成功)|tests? passed/i.test(reply)
        const released = /已(?:经)?(?:上线|部署|发布)|(?:部署|发布)(?:成功|完成)/.test(reply)
        const unconfirmed = /未|尚未|没有|失败|不确定|待确认|计划|准备|将要/.test(reply)
        const tag = failed ? '中断' : sample?.outcome !== 'completed' ? '进展'
            : !unconfirmed && released ? '报告已部署' : !unconfirmed && verified ? '报告已验证' : '已回复'
        const label = (s.files.length ? s.files.length + ' 个文件 · ' : '') + (s.lastRequest || s.title)
        const line = item('work:' + id + day, tag, label + (reply ? ' · ' + reply : ''), id, anchor?.at, anchor?.seq)
        line.messageId = anchor?.messageId
        group.items.push(line)
        const earlier = (topics.get(id) ?? []).filter(p => p.seq !== anchor?.seq).reverse()
        if (earlier.length > 5) data.limited = true
        group.items.push(...earlier.slice(0, 5))
        if (failed || (s.files.length && (!released || unconfirmed) && /部署|上线|发布/.test(s.lastRequest ?? ''))) {
            data.pending.push(item('check:' + id + anchor?.seq, failed ? '中断' : '待核实发布', label, id, anchor?.at, anchor?.seq))
        }
        for (const push of store.pipelines.listPushes(ns, id).slice(-6)) {
            for (const run of push.runs) {
                const at = run.finishedAt ?? run.startedAt ?? push.pushedAt
                if (at < from || at >= to) continue
                const line = item('run:' + run.provider + run.id, '流水线 · ' + run.status, run.name, id, at)
                if (!data.automation.some(v => v.id === line.id)) data.automation.push(line)
            }
        }
    }
    for (const [name, n] of tokens) data.usage.push({ name, tokens: n })
    data.projects = [...groups.values()].sort((a, b) => b.count - a.count)
    const existing = new Set(store.promptTemplates.list(ns).map(p => p.content.trim()))
    for (const [text, n] of [...prompts].sort((a,b) => b[1] - a[1])) {
        if (n < 2 || existing.has(text)) continue
        data.prompts.push(item('prompt:' + text, n + ' 次', text))
        if (data.prompts.length === 5) break
    }
    for (const task of store.workTasks.list(ns)) {
        if (task.updatedAt < from || task.updatedAt >= to || !isWorkTaskDelivered(task)) continue
        data.automation.push(item(task.id, '任务完成', task.batchTitle || task.prompt, task.sourceSessionId || task.sessionId, task.updatedAt))
    }
    for (const job of store.automations.list(ns)) {
        for (const r of store.automations.get(ns, job.id)?.runs ?? []) {
            if (r.at < from || r.at >= to) continue
            data.automation.push(item(r.id, '定时 · ' + r.status, job.config.name + (r.saved ? ' · 保存提示词 ' + r.saved : ''),
                job.config.sourceSessionId, r.at))
            if (r.tokens !== undefined) data.usage.push({ name: '定时 · ' + clean(job.config.name, 32), tokens: r.tokens, nanoUsd: r.nanoUsd })
        }
    }
    const prediction = store.predictionUsage.daily(ns, o, day)
    if (prediction?.reported) data.usage.push({ name: '智能预写' + (prediction.calls > prediction.reported ? '（部分）' : ''), tokens: prediction.tokens })
    learn(store, o, now, data, names)
    return data
}

export function attachDing(data: BriefDay, result: DwsBriefResult, now: number) {
    const counts: Record<string, number> = {}
    const items: BriefItem[] = []
    for (const r of result.items) {
        counts[r.kind] = (counts[r.kind] ?? 0) + 1
        const key = 'dws:' + r.kind + r.text
        if (r.kind === 'todo') {
            const due = r.due ? calendar(r.due).slice(5) + ' ' : ''
            data.pending.push(item(key, r.due && r.due < now ? '钉钉 · 逾期' : '钉钉 · 待办', due + r.text, undefined, r.at))
        } else if (r.kind === 'done' || r.kind === 'doc') {
            items.push(item(key, r.kind === 'doc' ? '相关文档' : '钉钉已完成', r.text, undefined, r.at))
        } else if (r.kind === 'sent' && /已完成|已上线|已处理|已合并|已发布|搞定|已修复|已提交/.test(r.text)
            && !/未|还没|是否|[?？]|计划|如果|失败/.test(r.text)) {
            items.push(item(key, '我报告完成', r.text, undefined, r.at))
        } else if ((r.kind === 'at' || r.kind === 'direct' || r.kind === 'sent') &&
            /请.{0,12}(?:确认|处理|跟进|看|回复)|麻烦|需要你|我来|我会|待办|别忘|明天.{0,8}(?:给|发|做|交)/.test(r.text)
            && !/已完成|已处理|不用|取消|不需要/.test(r.text)) {
            data.pending.push(item(key, '钉钉 · 待核实', r.text, undefined, r.at))
        }
    }
    data.ding = { state: result.state === 'ok' && items.length > 60 ? 'partial' : result.state,
        todoRestricted: result.todoRestricted, counts, items: items.slice(0, 60) }
}

export function live(store: Store, engine: Pick<BriefEngine, 'getSessionsByNamespace'>, o: BriefOwner, data: BriefDay, previous: BriefDay[], now: number) {
    const ns = o.namespace
    const sessions = new Map(engine.getSessionsByNamespace(ns).map(s => [s.id, s]))
    const pending: BriefItem[] = []
    for (const s of sessions.values()) {
        const request = Object.keys(s.agentState?.requests ?? {})[0]
        if (request && s.active) pending.push(item(s.id + request, '待回答', s.metadata?.name || '会话提问', s.id))
    }
    for (const t of store.workTasks.list(ns)) {
        const status = workTaskStatus(t)
        if (status === 'completed' || status === 'cancelled') continue
        if (status === 'approval' || status === 'awaiting-acceptance' || now - t.updatedAt < DAY * 7) {
            const tag = status === 'approval' ? '待批准'
                : status === 'awaiting-acceptance' ? '待验收'
                : status === 'rework-requested' ? '待返工'
                : ['running','dispatching','waiting'].includes(status) ? '进行中' : '需处理'
            pending.push(item(t.id, tag, t.batchTitle || t.prompt, t.sourceSessionId || t.sessionId, t.updatedAt))
        }
    }
    for (const d of [data, ...previous]) {
        for (const p of d.pending) {
            if (!p.session) {
                if (d === data) pending.push(p)
                continue
            }
            const s = sessions.get(p.session)
            if (s && !s.thinking && (s.lastMessageAt ?? 0) <= d.generated && !pending.some(v => v.session === p.session)) pending.push(p)
        }
    }
    for (const line of data.automation.filter(v => v.tag === '流水线 · failed' && v.session)) {
        const latest = store.pipelines.listPushes(ns, line.session!).at(-1)
        if (latest?.runs.some(r => r.status === 'failed' && hash('run:' + r.provider + r.id) === line.id)) pending.push(line)
    }
    data.pending = [...new Map(pending.map(p => [p.id, p])).values()].sort((a,b) => Number(b.tag.includes('逾期')) - Number(a.tag.includes('逾期')))
}
