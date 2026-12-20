import { Distribution } from '@/components/ui/MetricCharts'
import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, LoaderCircle, Moon, RefreshCw, ShieldCheck, Timer } from 'lucide-react'
import { RunnerResourceRequestSchema, type RunnerResourceRequest } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import type { SessionSummary } from '@/types/api'
import { getSessionDisplayTitle } from '@/lib/session-title'

type Props = { api: ApiClient; machineId: string; sessions: SessionSummary[]; standalone?: boolean }
const mib = (bytes: number) => Math.round(bytes / 1048576)
const button = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg font-medium text-[var(--app-link)] disabled:opacity-45'
const statusColor = { 工作中: 'bg-teal-500', 空闲: 'bg-sky-500', 已休眠: 'bg-indigo-400', 深度休眠: 'bg-slate-400' }

export function RunnerResources(props: Props) {
    const [open, setOpen] = useState(false)
    if (props.standalone) return <section className="rounded-2xl bg-[var(--app-bg)] p-3 text-xs">
        <ResourcePanel {...props} />
    </section>
    return (
        <section className="mt-3 rounded-2xl border border-[var(--app-border)] px-3 text-xs">
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
                className="flex min-h-11 w-full items-center justify-between font-semibold">
                会话资源<ChevronDown size={16} className={open ? 'rotate-180' : ''} />
            </button>
            {open && <ResourcePanel {...props} />}
        </section>
    )
}

function ResourcePanel({ api, machineId, sessions }: Props) {
    const [expanded, expand] = useState<string>()
    const [batch, setBatch] = useState<Set<string>>()
    const controls = useRef<HTMLDivElement>(null)
    const cache = useQueryClient()
    const key = ['runner-resources', machineId] as const
    const query = useQuery({
        queryKey: key, queryFn: () => api.runnerResources(machineId, { action: 'status' }),
        retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false
    })
    const update = useMutation({
        mutationFn: (request: RunnerResourceRequest) => api.runnerResources(machineId, request),
        onSuccess: value => cache.setQueryData(key, value),
        retry: false, gcTime: 0
    })
    const busy = query.isFetching || update.isPending
    const data = query.data
    useEffect(() => {
        controls.current?.scrollIntoView?.({ block: 'nearest' })
    }, [expanded])
    if (!data) return <div className="pb-3">{query.isError
        ? <button type="button" className={button} onClick={() => void query.refetch()}>暂不可用，重试</button>
        : '读取中…'}</div>
    const { policy } = data
    const usage = new Map(data.sessions.map(row => [row.sessionId, row]))
    const managed = sessions.filter(s => (s.active || s.metadata?.codexHibernated) && s.metadata?.lifecycleState !== 'archived'
        && s.metadata?.machineId === machineId && s.metadata.flavor === 'codex'
        && s.metadata.startedFromRunner && s.metadata.managedCodexRuntime && s.metadata.controlOwner !== 'external')
    const states = { 工作中: 0, 空闲: 0, 已休眠: 0, 深度休眠: 0 }
    const rows = managed.map(s => {
        const resource = usage.get(s.id)
        const state = !s.active && s.metadata?.codexHibernated ? '深度休眠'
            : s.thinking || s.backgroundTaskCount || s.pendingRequestsCount || s.futureScheduledMessageCount
            ? '工作中' : resource?.sleeping ? '已休眠' : '空闲'
        states[state]++
        return { s, state, resource } as const
    }).sort((a, b) => (b.resource?.memoryBytes ?? 0) - (a.resource?.memoryBytes ?? 0))
    const totals = data.sessions.reduce((sum, { breakdown }) => {
        if (breakdown) {
            sum.shapi += breakdown.shapiBytes
            sum.codex += breakdown.codexBytes
            sum.other += breakdown.otherBytes
        }
        return sum
    }, { shapi: data.runnerBytes ?? 0, codex: 0, other: 0 })
    const protectedIds = new Set(policy.protectedIds)
    const eligible = (row: typeof rows[number]) => row.state === '空闲' && !protectedIds.has(row.s.id)
    const idle = rows.filter(eligible)
    const confirmBatch = batch && batch.size === idle.length && idle.every(({ s }) => batch.has(s.id))
    // Runner stores only one request. Don't overwrite it while a target is still waiting.
    const release = policy.release
    const expires = release && release.at + 90_000
    const requested = (row: typeof rows[number]) => eligible(row) && (!release?.sessionId || row.s.id === release.sessionId)
    const pending = expires !== undefined && expires > Date.now() && idle.some(requested)
    const saving = update.isPending ? update.variables : undefined
    const submit = (request: RunnerResourceRequest) => {
        if (busy) return
        setBatch(undefined)
        update.mutate(request)
    }
    const refresh = () => {
        setBatch(undefined)
        update.reset()
        void query.refetch()
    }
    return (
        <div className="space-y-3 pb-2">
            <div>
                <div className="flex flex-wrap items-center justify-between gap-x-1">
                    <label className="flex min-h-11 flex-1 items-center justify-between gap-1 text-[13px] font-medium">
                        全局自动休眠
                        <select className="min-h-10 rounded-lg bg-[var(--app-subtle-bg)] px-1 text-[var(--app-link)]"
                            disabled={busy} value={saving?.action === 'timeout' ? saving.minutes : policy.minutes}
                            onChange={event => submit(RunnerResourceRequestSchema.parse({
                                action: 'timeout', minutes: Number(event.target.value)
                            }))}>
                            <option value={0}>关闭</option>
                            {[15, 30, 60, 120].map(m => <option key={m} value={m}>空闲 {m} 分钟</option>)}
                        </select>
                    </label>
                    <button type="button" className={button + ' size-10'} aria-label="刷新资源" disabled={busy}
                        onClick={refresh}>
                        <RefreshCw size={15} className={query.isFetching ? 'motion-safe:animate-spin' : ''} />
                    </button>
                </div>
                <p className="mt-1 leading-5 text-[var(--app-hint)]">
                    {policy.minutes > 0 && '空闲 ' + Math.max(60, policy.minutes + 15) + ' 分钟后深度休眠 · '}发消息自动唤醒
                </p>
            </div>
            {data.runnerBytes !== undefined && <div className="grid gap-2 rounded-xl bg-[var(--app-subtle-bg)] p-3">
                <strong className="tabular-nums">已统计 {mib(totals.shapi + totals.codex + totals.other)} MiB RSS</strong>
                <Distribution label="内存分布" format={mib} rows={[
                    ['SHAPI', totals.shapi, 'bg-sky-500'],
                    ['Codex', totals.codex, 'bg-teal-500'],
                    ['其他', totals.other, 'bg-slate-400']
                ]} />
            </div>}
            <Distribution label="会话状态" rows={[
                ['工作中', states.工作中, statusColor.工作中],
                ['空闲', states.空闲, statusColor.空闲],
                ['已休眠', states.已休眠, statusColor.已休眠],
                ['深度休眠', states.深度休眠, statusColor.深度休眠]
            ]} />
            <div className="border-t border-[var(--app-divider)]">
                <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-1">
                    <strong className="text-[13px]">会话列表 · {rows.length}</strong>
                    {pending ? <SleepPending expires={expires} busy={busy} refetch={query.refetch} />
                        : confirmBatch ? <div className="flex items-center gap-3">
                            <button type="button" className={button} onClick={() => setBatch(undefined)}>取消</button>
                            <button type="button" className={button + ' bg-[var(--app-subtle-bg)] px-2'} disabled={busy}
                                onClick={() => submit({ action: 'sleep' })}>确认休眠 {idle.length} 个</button>
                        </div> : idle.length > 0 && <button type="button" className={button} disabled={busy}
                            onClick={() => { expand(undefined); setBatch(new Set(idle.map(({ s }) => s.id))) }}>
                            <Moon size={14} aria-hidden />休眠空闲会话 ({idle.length})
                        </button>}
                </div>
                {update.isError || query.isError ? <p role="alert" className="py-1 text-red-600 dark:text-red-400">操作失败，请刷新重试</p>
                    : saving && <p role="status" className="py-1 text-[var(--app-hint)]">
                        {saving.action === 'sleep' ? '正在请求休眠…' : '正在保存设置…'}
                    </p>}
                <div className="max-h-96 divide-y divide-[var(--app-divider)] overflow-y-auto">
                    {rows.map(row => {
                        const { s, resource, state } = row
                        const title = getSessionDisplayTitle(s)
                        const protectedId = protectedIds.has(s.id)
                        const open = expanded === s.id
                        const changing = saving?.action === 'protect' && saving.sessionId === s.id
                        return <div key={s.id} ref={open ? controls : undefined}>
                            <button type="button" aria-expanded={open}
                                className="flex min-h-14 w-full items-center gap-2 rounded-lg py-2 text-left hover:bg-[var(--app-subtle-bg)]"
                                onClick={() => { setBatch(undefined); expand(open ? undefined : s.id) }}>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-medium">{title}</span>
                                    <span className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[var(--app-hint)] tabular-nums">
                                        <span className={'size-1.5 rounded-full ' + statusColor[state]} />
                                        {pending && requested(row) ? '等待休眠' : state}
                                        {resource && resource.memoryBytes > 0 && <>
                                            <span>{mib(resource.memoryBytes)} MiB</span>
                                            <span>CPU {resource.cpuPercent}%</span>
                                        </>}
                                    </span>
                                </span>
                                <span className={'inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-2 ' +
                                    (protectedId ? 'bg-teal-500/10 text-teal-700 dark:text-teal-300' : 'bg-[var(--app-subtle-bg)]')}>
                                    {changing ? <LoaderCircle size={14} className="motion-safe:animate-spin" />
                                        : protectedId && <ShieldCheck size={14} aria-hidden />}
                                    {protectedId ? '禁止休眠' : '跟随全局'}
                                    <ChevronDown size={13} aria-hidden className={open ? 'rotate-180' : ''} />
                                </span>
                            </button>
                            {open && <div className="mb-2 space-y-1 rounded-xl bg-[var(--app-subtle-bg)] p-1.5">
                                <SleepOptions title={title} protectedId={protectedId} busy={busy}
                                    onChange={enabled => submit({ action: 'protect', sessionId: s.id, enabled })} />
                                {eligible(row) && !pending && <button type="button" className={button + ' w-full'} disabled={busy}
                                    onClick={() => submit({ action: 'sleep', sessionId: s.id })}>
                                    <Moon size={14} aria-hidden />休眠一次
                                </button>}
                                {(state === '已休眠' || state === '深度休眠') &&
                                    <p className="py-2 text-center text-[var(--app-hint)]">更改设置不会唤醒会话，发消息即可唤醒</p>}
                            </div>}
                        </div>
                    })}
                </div>
            </div>
        </div>
    )
}

function SleepOptions({ title, protectedId, busy, onChange }: {
    title: string
    protectedId: boolean
    busy: boolean
    onChange: (enabled: boolean) => void
}) {
    return (
        <div role="group" aria-label={title + ' · 休眠策略'} className="grid grid-cols-2 gap-1">
            {[false, true].map(protect => {
                const Icon = protect ? ShieldCheck : Timer
                const selected = protectedId === protect
                return <button key={String(protect)} type="button" aria-pressed={selected} disabled={busy}
                    className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-link)] aria-pressed:shadow-sm"
                    onClick={() => !selected && onChange(protect)}>
                    <Icon size={14} aria-hidden />{protect ? '禁止休眠' : '跟随全局'}
                    {selected && <Check size={13} aria-hidden />}
                </button>
            })}
        </div>
    )
}

function SleepPending({ expires, busy, refetch }: { expires: number; busy: boolean; refetch: () => void }) {
    // One status read per request, not one poll per session. Defer it while hidden.
    useEffect(() => {
        if (busy) return
        const check = () => {
            if (document.hidden) return
            document.removeEventListener('visibilitychange', check)
            refetch()
        }
        const timer = setTimeout(() => {
            if (document.hidden) document.addEventListener('visibilitychange', check)
            else check()
        }, Math.max(0, expires - Date.now()))
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', check)
        }
    }, [expires, busy, refetch])

    return <span role="status" className="text-[var(--app-hint)]">已请求休眠，等待执行…</span>
}
