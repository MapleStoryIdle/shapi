import { useEffect, useState } from 'react'
import { MemoryAuditRequestSchema, type MemoryAuditRequest, type MemorySearchAudit, type MemoryStage } from '@hapi/protocol/schemas'
import { fieldClass, hintClass } from '@/components/ui/SectionPanel'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { growthOwnerKey } from './useGrowth'
import { memoryReasons } from './memoryReasons'

const stages: Record<MemoryStage, [string, string]> = {
    absent: ['范围内无此原文', 'Exact text absent in scope'], unknown: ['样本不全', 'Incomplete sample'],
    pending: ['等待学习证据', 'Awaiting evidence'], reviewable: ['待审核', 'Awaiting approval'],
    expired: ['已过期', 'Expired'], ignored: ['已忽略', 'Ignored'], filtered: ['不可用', 'Unavailable'],
    active: ['生效，未进入候选', 'Active, not retrieved'], candidate: ['候选，未进入本地排名', 'Candidate, not locally ranked'],
    ranked: ['已排名，未返回', 'Ranked, not returned'], returned: ['已返回，未反馈', 'Returned, no feedback'],
    used: ['已采用', 'Used'], irrelevant: ['不相关', 'Irrelevant'], skipped: ['未采用', 'Skipped']
}

export function SearchAudit() {
    const app = useAppContext()
    return <WindowPanel key={growthOwnerKey(app)} />
}

function WindowPanel() {
    const { api } = useAppContext()
    const { locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const [data, setData] = useState<MemorySearchAudit>()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(false)
    const [query, setQuery] = useState('')
    const [expected, setExpected] = useState('')
    useEffect(() => {
        if (!data?.until) return
        const timer = window.setTimeout(() => setData(undefined), Math.min(1800000, Math.max(0, data.until - Date.now())))
        return () => window.clearTimeout(timer)
    }, [data?.until])
    async function run(action: MemoryAuditRequest['action']) {
        if (busy) return
        const input = MemoryAuditRequestSchema.safeParse(action === 'read'
            ? { action, query: query.trim() || undefined, expected: expected.trim() || undefined } : { action })
        if (!input.success) { setError(true); return }
        setBusy(true)
        try {
            setData(await api.memorySearchAudit(input.data))
            if (action === 'clear') { setQuery(''); setExpected('') }
            setError(false)
        } catch { setError(true) } finally { setBusy(false) }
    }
    const totals = new Map<string, number>()
    for (const row of data?.samples ?? []) totals.set(row.group, (totals.get(row.group) ?? 0) + 1)
    const button = 'min-h-11 text-[var(--app-link)] disabled:opacity-50'
    return <details className="border-t border-[var(--app-divider)]" onToggle={event => {
        if (event.currentTarget.open && !busy) void run('read')
    }}>
        <summary className="cursor-pointer py-3">{zh ? '主动搜索诊断' : 'Agent search diagnostics'}</summary>
        <p className={hintClass}>{zh ? '仅本人工作区，30 分钟内保留最近 64 次。仅存临时指纹和计数，重启清空。'
            : 'Your workspace only. Last 64 searches for 30 minutes. Temporary fingerprints and counts only; cleared on restart.'}</p>
        {data?.until ? <>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <input className={fieldClass} maxLength={200} value={query} disabled={busy}
                    placeholder={zh ? '检索原词（可选）' : 'Exact query (optional)'} onChange={e => setQuery(e.target.value)} />
                <input className={fieldClass} maxLength={200} value={expected} disabled={busy}
                    placeholder={zh ? '预期记忆原文（可选）' : 'Exact expected note (optional)'} onChange={e => setExpected(e.target.value)} />
            </div>
            <div className="flex justify-between">
                <button type="button" className={button} disabled={busy} onClick={() => void run('read')}>{zh ? '核对样本' : 'Check samples'}</button>
                <button type="button" className={button} disabled={busy} onClick={() => void run('clear')}>{zh ? '停止并清空' : 'Stop and clear'}</button>
            </div>
            {!data.samples.length && <p className={hintClass + ' pb-2'}>{zh ? '暂无匹配的样本' : 'No matching samples'}</p>}
            <ol className="max-h-80 divide-y divide-[var(--app-divider)] overflow-y-auto tabular-nums">
                {data.samples.map((s, i) => <li key={i} className="py-2">
                    <div>{new Date(s.at).toLocaleTimeString(locale)} · #{s.group.slice(0, 6)} ×{totals.get(s.group)} · {
                        s.reason ? memoryReasons(locale)[s.reason] : s.lead ? (zh ? '仅供复核' : 'Review only')
                            : (zh ? '返回 ' : 'Returned ') + s.returned}</div>
                    <p className={hintClass}>{zh ? '生效' : 'Active'} {s.pool}{s.partial && '+'} · {zh ? '待审核' : 'Reviewable'} {s.reviewable}{s.partial && '+'}
                        {' · '}{zh ? '待证据' : 'Awaiting evidence'} {s.pending - s.reviewable}{s.partial && '+'}
                        {s.cached ? (zh ? ' · 缓存' : ' · Cached') : s.reason !== 'skipped' && (zh
                            ? ' · 本地 ' + s.local + ' · 向量 ' + s.semantic + ' · 本地排名 ' + s.ranked
                            : ' · Local ' + s.local + ' · Vector ' + s.semantic + ' · Locally ranked ' + s.ranked)}</p>
                    {s.expected && <p>{s.expected === 'active' && (s.cached || s.reason === 'skipped')
                        ? (zh ? '生效，未重新检索' : 'Active, not searched again') : stages[s.expected][zh ? 0 : 1]}</p>}
                    {s.used != null && <p>{zh ? '采用 ' + s.used + ' · 不相关 ' + s.irrelevant : 'Used ' + s.used + ' · Irrelevant ' + s.irrelevant}
                        {s.resolution && ' · ' + (zh ? { resolved: '已解决', partial: '部分解决', unresolved: '未解决' }[s.resolution] : s.resolution)}</p>}
                </li>)}
            </ol>
        </> : <button type="button" className={button} disabled={busy} onClick={() => void run('start')}>
            {zh ? '开始诊断' : 'Start diagnostics'}</button>}
        {error && <p role="alert">{zh ? '未能核对，请检查权限和输入。' : 'Check access and input.'}</p>}
    </details>
}
