import { MetricBar } from '@/components/ui/MetricCharts'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { button, secondary } from '@/components/CliPluginCard'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

export function ToolAuditDrawer({ machineId, close }: { machineId: string; close: () => void }) {
    const { api, baseUrl, user } = useAppContext()
    const { locale } = useTranslation()
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    const [daysAgo, setDaysAgo] = useState(0)
    const query = useQuery({
        queryKey: ['tool-audit', baseUrl, user?.workspaceId, user?.id, machineId, daysAgo],
        retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
        queryFn: async ({ signal }) => {
            const reply = await api.mcpSettings(machineId, { action: 'toolAudit', daysAgo }, signal)
            if (!reply.toolAudit) throw Error('Unavailable')
            return reply.toolAudit
        }
    })
    const data = query.isError ? undefined : query.data
    const peak = data?.rows.reduce((max, row) => Math.max(max, row.count), 0) ?? 0
    const groups = [
        ['direct', l('直接调用 CLI', 'Direct CLI')],
        ['shapi', 'SHAPI'],
        ['mcp', l('外部 MCP', 'External MCP')],
        ['help', l('帮助与发现', 'Help & discovery')],
        ['system', l('Codex 与通用工具', 'Codex & utilities')]
    ] as const
    const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
    return <BottomDrawer open onOpenChange={v => { if (!v) close() }} title={l('工具使用审计', 'Tool usage audit')}
        subtitle={l('当前 Runner · 原生与托管 Codex', 'This Runner · Native and managed Codex')} desktopClassName="max-w-lg">
        <div className="flex items-center gap-2 text-sm">
            <select value={daysAgo} disabled={query.isFetching} aria-label={l('审计日期', 'Audit date')}
                onChange={e => setDaysAgo(Number(e.target.value))}
                className="h-10 rounded-xl bg-[var(--app-subtle-bg)] px-2">
                {Array.from({ length: 7 }, (_, i) => <option key={i} value={i}>
                    {i === 0 ? l('今天', 'Today') : i === 1 ? l('昨天', 'Yesterday') : l(i + ' 天前', i + ' days ago')}
                </option>)}
            </select>
            <span className={cn(secondary, 'flex-1 text-xs tabular-nums')}>{data?.day}</span>
            <button type="button" className={button} aria-label={l('刷新审计', 'Refresh audit')}
                disabled={query.isFetching} onClick={() => void query.refetch()}>
                <RefreshCw size={16} className={query.isFetching ? 'motion-safe:animate-spin' : ''} />
            </button>
        </div>
        {query.isError && <p role="alert" className="py-4 text-sm">{l('读取失败，请检查 Runner 是否在线并支持审计。', 'Check that the Runner is online and supports audits.')}</p>}
        {query.isPending && <p role="status" className={cn(secondary, 'py-5 text-sm')}>{l('正在统计…', 'Reading usage…')}</p>}
        {data && <>
            <div className="mt-3 flex items-baseline gap-2 tabular-nums">
                <strong className="text-xl">{data.calls.toLocaleString(locale)}</strong>
                <span className={cn(secondary, 'text-sm')}>{l('条调用记录 · ' + data.sessions + ' 个会话', 'calls · ' + data.sessions + ' sessions')}</span>
            </div>
            {data.partial && <div role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {l('部分记录超限或无法读取，仅展示已分析部分。', 'Some records exceeded limits or were unavailable. Partial totals.')}
            </div>}
            <p className={cn(secondary, 'mt-1 text-xs')}>{l('按工具调用记录识别，同一记录内同项只计一次。可能漏掉动态命令，不代表执行成功。', 'Each known label counts once per call. Dynamic commands may be missed. Attempts, not successes.')}</p>
            {!data.rows.length && <p className={cn(secondary, 'py-6 text-center text-sm')}>{l('没有识别到工具调用', 'No tools identified')}</p>}
            {groups.map(([route, title]) => {
                const rows = data.rows.filter(row => row.route === route)
                if (!rows.length) return null
                return <section key={route} className="mt-5">
                    <h3 className={cn('mb-1 text-sm font-semibold', route === 'direct' && 'text-amber-700 dark:text-amber-300')}>{title}</h3>
                    {rows.map(row => <div key={row.name} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 py-2 text-sm">
                        <span className="min-w-0 break-all font-mono text-xs">{row.name}</span>
                        <span className={cn(secondary, 'text-xs tabular-nums')}>{row.sessions}{l(' 会话', ' sessions')} · {clock.format(row.last)}</span>
                        <strong className="min-w-9 text-right tabular-nums">{row.count}</strong>
                        <span className="col-span-full">
                            <MetricBar value={row.count} max={peak} color={route === 'direct' ? 'bg-amber-500' : 'bg-teal-500'} />
                        </span>
                    </div>)}
                </section>
            })}
        </>}
    </BottomDrawer>
}
