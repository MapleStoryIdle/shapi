import { formatCompactTokenCount as tokens } from '@/lib/format-token-count'
import { Distribution, MetricBar } from '@/components/ui/MetricCharts'
import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, RefreshCw } from 'lucide-react'
import { SessionMcpStatsSchema, type SessionMcpStats } from '@hapi/protocol/schemas'
import { getConversationMessageAnchorId } from '@/chat/outline'
import type { VisibleChatBlock } from '@/chat/toolGroups'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { DialogTitle } from '@/components/ui/dialog'
import { useTranslation } from '@/lib/use-translation'
import { HistoryContext } from './HistorySearch'
import { findAnchors } from './inspectorData'
import type { JumpTarget, SessionDetailSource } from './types'

type Tool = SessionMcpStats['tools'][number]
type Sort = 'count' | 'inputTokens' | 'outputTokens' | 'total'
type Label = (zh: string, en: string) => string
const grid = 'grid w-full grid-cols-[minmax(0,1fr)_13%_21%_21%] items-center text-right tabular-nums'
const muted = 'text-[var(--app-hint)]'
const iconButton = 'inline-flex size-11 shrink-0 items-center justify-center text-[var(--app-link)] disabled:opacity-50'
const elapsed = (ms: number | null) => ms === null ? '—' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'

function score(tool: Tool, sort: Sort) {
    if (sort !== 'total') return tool[sort] ?? -1
    return tool.inputTokens === null && tool.outputTokens === null ? -1 : (tool.inputTokens ?? 0) + (tool.outputTokens ?? 0)
}

function Details({ tool, l, date, jump }: {
    tool: Tool; l: Label; date: Intl.DateTimeFormat; jump: (target: JumpTarget) => void
}) {
    const pending = tool.count - tool.errors - tool.success
    const caption = tool.server + ' · ' + tool.name
    return <div className="mb-2 rounded-xl bg-[var(--app-secondary-bg)] px-3 text-xs">
        <div className="grid gap-2 py-3">
            <Distribution label={caption} rows={[
                [l('成功', 'OK'), tool.success, 'bg-teal-500'],
                [l('失败', 'Failed'), tool.errors, 'bg-rose-500'],
                [l('未返回', 'No result'), pending, 'bg-slate-400']
            ]} />
            <span className={muted}>{l('平均', 'Avg')} {elapsed(tool.averageMs)}</span>
        </div>
        <div className={'flex items-center justify-between pb-1 ' + muted}>
            <span>{l('最近调用', 'Recent calls')}</span>
            <span>{l('输入 / 输出', 'In / Out')} · Token</span>
        </div>
        {tool.recent.map((call, i) => <button key={i} type="button"
            className="flex min-h-11 w-full flex-wrap items-center gap-x-2 border-t border-[var(--app-divider)] text-left tabular-nums"
            onClick={() => jump({ ...call.target, role: 'assistant', text: caption })}>
            <span className={'size-1.5 rounded-full ' + (call.status === 'success' ? 'bg-emerald-500'
                : call.status === 'error' ? 'bg-red-500' : 'bg-amber-500')}
                aria-label={call.status === 'success' ? l('成功', 'OK') : call.status === 'error' ? l('失败', 'Failed') : l('未返回', 'No result')} />
            <time dateTime={new Date(call.target.createdAt).toISOString()}>{date.format(call.target.createdAt)}</time>
            <span className={muted}>{elapsed(call.durationMs)}</span>
            <span className="ml-auto">{tokens(call.inputTokens)} / {tokens(call.outputTokens)}</span>
            <ChevronRight size={14} className={muted} />
        </button>)}
        {(tool.inputs < tool.count || tool.outputs < tool.count) && <p className={'pb-2 ' + muted}>
            {l('可估算次数：输入 ', 'Measured calls: input ')}{tool.inputs}/{tool.count}
            {l(' · 输出 ', ' · output ')}{tool.outputs}/{tool.count}
        </p>}
    </div>
}

function Report({ tools, jump, l, locale }: {
    tools: Tool[]; jump: (target: JumpTarget) => void; l: Label; locale: string
}) {
    const [sort, setSort] = useState<Sort>('count')
    const [expanded, expand] = useState<string>()
    const [limit, setLimit] = useState(40)
    const date = useMemo(() => new Intl.DateTimeFormat(locale, {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }), [locale])
    const sorted = useMemo(() => [...tools].sort((a, b) => score(b, sort) - score(a, sort) || b.count - a.count), [tools, sort])
    if (!tools.length) return <p className={'py-14 text-center text-sm ' + muted}>{l('当前会话暂无 MCP 调用', 'No MCP calls in this session')}</p>
    const count = tools.reduce((sum, tool) => sum + tool.count, 0)
    const sum = (key: 'inputTokens' | 'outputTokens') =>
        tools.some(tool => tool[key] !== null) ? tools.reduce((n, tool) => n + (tool[key] ?? 0), 0) : null
    const input = sum('inputTokens')
    const output = sum('outputTokens')
    const total = input === null && output === null ? null : (input ?? 0) + (output ?? 0)
    const peak = score(sorted[0], sort)
    const columns: [Sort, string, string][] = [
        ['total', l('总 Token', 'Total tokens'), tokens(total)],
        ['count', l('次数', 'Calls'), String(count)],
        ['inputTokens', l('输入', 'Input'), tokens(input)],
        ['outputTokens', l('输出', 'Output'), tokens(output)]
    ]
    return <>
        <div className={grid + ' rounded-xl bg-[var(--app-secondary-bg)] px-2 py-1'}>
            {columns.map(([key, label, value]) => <button key={key} type="button" aria-pressed={sort === key}
                aria-label={label} onClick={() => { setSort(key); setLimit(40); expand(undefined) }}
                className={'flex min-h-14 flex-col justify-center gap-0.5 ' + (key === 'total' ? 'items-start' : 'items-end')
                    + (key === sort ? ' text-[var(--app-link)]' : '')}>
                <span className={'flex items-center text-xs ' + (key === sort ? '' : muted)}>
                    {label}{sort === key && <ArrowDown size={12} />}</span>
                <strong className="text-sm font-semibold sm:text-base">{value}</strong>
            </button>)}
        </div>
        <div className="divide-y divide-[var(--app-divider)]">
            {sorted.slice(0, limit).map(tool => {
                const key = JSON.stringify([tool.server, tool.name])
                const open = expanded === key
                const value = score(tool, sort)
                return <div key={key}>
                    <button type="button" className={grid + ' min-h-14 px-2 py-2 text-[13px] hover:bg-[var(--app-secondary-bg)]'}
                        aria-expanded={open} onClick={() => expand(open ? undefined : key)}>
                        <span className="min-w-0 pr-1 text-left">
                            <span className={'flex items-center gap-1 text-xs ' + muted}>
                                <span className={open ? 'break-all' : 'truncate'}>{tool.server}</span>
                                {sort === 'total' && <span className="shrink-0">Σ {tokens(tool.inputs || tool.outputs ? score(tool, 'total') : null)}</span>}
                                <ChevronDown size={12} className={'shrink-0 ' + (open ? 'rotate-180' : '')} />
                            </span>
                            <span className={'block font-mono font-medium ' + (open ? 'break-all' : 'truncate')}>{tool.name}</span>
                        </span>
                        <span className="font-medium">{tool.count}</span>
                        <span>{tokens(tool.inputTokens)}</span>
                        <span>{tokens(tool.outputTokens)}</span>
                        {peak > 0 && value >= 0 && <span className="col-span-full mt-1.5">
                            <MetricBar value={value} max={peak} color="bg-teal-500" />
                        </span>}
                    </button>
                    {open && <Details tool={tool} jump={jump} l={l} date={date} />}
                </div>
            })}
        </div>
        {tools.length > limit && <button type="button" className="min-h-11 w-full text-sm text-[var(--app-link)]"
            onClick={() => setLimit(n => n + 40)}>{l('查看更多', 'Show more')}</button>}
        <p className={'px-2 pt-2 text-xs leading-5 ' + muted}>
            {l('≈ Token 按参数和返回文本估算，不是计费用量。— 表示缺失，合计仅含可估算部分。',
                '≈ Tokens estimated from arguments and results, not billing. Missing values (—) are excluded.')}
        </p>
    </>
}

export default function McpStatsDrawer({ source, visible, close }: {
    source: SessionDetailSource; visible: readonly VisibleChatBlock[]; close: () => void
}) {
    const { locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const [version, refresh] = useState(0)
    const [report, setReport] = useState<SessionMcpStats | 'error'>()
    const [target, setTarget] = useState<JumpTarget>()
    const { api, sessionId } = source
    useEffect(() => {
        let controller: AbortController | undefined
        let through = 0
        let done = false
        const update = async () => {
            if (document.hidden) {
                controller?.abort()
                controller = undefined
                return
            }
            if (controller || done) return
            const request = new AbortController()
            controller = request
            try {
                while (!request.signal.aborted) {
                    const data = await api.getSessionMcpStats(sessionId, request.signal, through > 0)
                    if (request.signal.aborted) return
                    const next = SessionMcpStatsSchema.parse(data)
                    if (next.indexing && next.indexing.through <= through) throw new Error('Index did not advance')
                    setReport(next)
                    if (!next.indexing) { done = true; return }
                    through = next.indexing.through
                }
            } catch {
                if (!request.signal.aborted) setReport('error')
            }
        }
        void update()
        document.addEventListener('visibilitychange', update)
        return () => {
            document.removeEventListener('visibilitychange', update)
            controller?.abort()
        }
    }, [api, sessionId, version])
    function jump(item: JumpTarget) {
        if (!source.messages.some(message => message.id === item.id)) return setTarget(item)
        const element = findAnchors(item, visible).map(id => document.getElementById(getConversationMessageAnchorId(id))).find(Boolean)
        if (!element) return setTarget(item)
        close()
        requestAnimationFrame(() => {
            if (!element.isConnected) return
            element.scrollIntoView({ block: 'center', behavior: 'instant' })
            if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                element.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--app-link) 18%, transparent)' },
                    { backgroundColor: 'transparent' }], { duration: 900 })
            }
        })
    }
    const title = target ? l('调用位置', 'Call context') : l('MCP 调用统计', 'MCP usage')
    return <BottomDrawer open onOpenChange={value => { if (!value) close() }} density="compact"
        desktopClassName="p-3.5 sm:max-w-xl sm:p-5" bodyClassName="min-w-0 !px-3 sm:!px-0" title={title} header={
            <div className="-mt-2 flex items-center gap-2 sm:mt-0 sm:pr-11">
                {target && <button type="button" aria-label={l('返回', 'Back')} className={iconButton} onClick={() => setTarget(undefined)}>
                    <ChevronLeft size={18} /></button>}
                <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
                {!target && <span className={'text-xs ' + muted}>{l('Token 估算', 'Est. tokens')}</span>}
                {!target && <button type="button" aria-label={l('刷新', 'Refresh')} className={iconButton + ' ml-auto'}
                    disabled={!report} onClick={() => refresh(v => v + 1)}><RefreshCw size={15} /></button>}
            </div>
        }>
        {target && <HistoryContext source={source} target={target} />}
        <div hidden={!!target}>
            {report && report !== 'error' && report.indexing && <div role="status" className={'flex items-center gap-1.5 py-2 text-xs ' + muted}>
                <LoaderCircle className="animate-spin" size={13} />
                {l('正在整理历史', 'Indexing history')} · {Math.floor(report.indexing.through / report.indexing.total * 100)}%
            </div>}
            {!report ? <div className="flex min-h-40 items-center justify-center" role="status">
                <LoaderCircle className="animate-spin" size={20} aria-label={l('加载中', 'Loading')} />
            </div> : report === 'error' ? <p role="alert" className={'py-12 text-center text-sm ' + muted}>
                {l('加载失败，请刷新重试', 'Unable to load. Refresh to retry.')}
            </p> : report.indexing && !report.tools.length ? null : <Report tools={report.tools} jump={jump} l={l} locale={locale} />}
        </div>
    </BottomDrawer>
}
