import { ErrorNotice } from '@/components/ui/Feedback'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { field, linkButton as button } from '@/components/ui/FormControls'
import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Play, X } from 'lucide-react'
import { DatabaseWebRequestSchema, type DatabaseReply, type DatabaseWebRequest, type DatabaseResult } from '@hapi/protocol/schemas'
import { pluginPanel } from '@/components/PluginLayout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { TableBrowser, firstPage, type BrowserState } from './TableBrowser'
import type { ApiClient } from '@/api/client'

export { field, button }
export const muted = 'text-sm text-[var(--app-hint)]'
export type Label = (zh: string, en: string) => string
type Result = Extract<DatabaseReply, { result: unknown }>
type Failure = Extract<DatabaseReply, { ok: false }>['error']

function errorText(code: Failure, l: Label) {
    switch (code) {
        case 'db_invalid_request': return l('检查 SQL 或搜索内容。', 'Check SQL or search input.')
        case 'db_readonly_only': return l('仅支持单条只读 SELECT，不能包含注释或未支持的函数。', 'Use one read-only SELECT without comments or unsupported functions.')
        case 'db_busy': return l('查询繁忙，请稍后再试。', 'Too many queries in progress.')
        case 'db_timeout': return l('查询超时，请缩小范围。', 'Query timed out. Narrow your search.')
        case 'db_result_too_large': return l('结果过大，请减少字段。', 'Result too large. Select fewer fields.')
        case 'db_query_failed': return l('查询失败，请检查字段、语法和读取权限。', 'Check columns, syntax and read access.')
        case 'db_unavailable': return l('连接失败，请检查 Runner、地址和 TLS。', 'Check the Runner, connection and TLS.')
        default: return l('授权不可用或已变化，请刷新后重新选择。', 'Grant expired or changed. Refresh and reselect.')
    }
}

function Results({ data, clear, l }: {
    data: Result; clear: () => void; l: Label
}) {
    const { columns, rows, truncated } = data.result
    const [expanded, setExpanded] = useState<string>()
    return <section className={pluginPanel + ' min-w-0 overflow-hidden text-sm'}>
        <div className="flex items-center gap-2 pl-3">
            <strong className="min-w-0 flex-1 truncate font-medium">{data.target.alias} · {data.target.env}</strong>
            <span className="text-xs tabular-nums text-[var(--app-hint)]">{rows.length}{truncated ? '+' : ''}{l(' 行', ' rows')} · {columns.length}{l(' 列', ' columns')}</span>
            <button type="button" className={button} onClick={clear} aria-label={l('清除结果', 'Clear results')}><X size={17} /></button>
        </div>
        {truncated && <div className="px-3 pb-2"><StatusLabel tone="warning">{l('仅展示部分结果', 'Partial results')}</StatusLabel></div>}
        {rows.length > 0 && <div className="max-h-[56dvh] overflow-auto overscroll-contain">
            <table className="w-full border-separate border-spacing-0 text-left font-mono text-xs">
                <thead className="sticky top-0 z-10 bg-[var(--app-secondary-bg)]"><tr>
                    <th scope="col" className="sticky left-0 bg-[var(--app-secondary-bg)] px-3 text-right text-[var(--app-hint)]">#</th>
                    {columns.map((col, i) => <th key={i} scope="col" className="max-w-64 truncate px-4 py-3 font-medium" title={col}>{col}</th>)}
                </tr></thead>
                <tbody>{rows.map((row, r) => <tr key={r} className="even:bg-[var(--app-subtle-bg)] hover:bg-[var(--app-secondary-bg)]">
                    <th scope="row" className="sticky left-0 border-t border-r border-[var(--app-divider)] bg-[var(--app-bg)] px-3 text-right font-normal text-[var(--app-hint)]">{r + 1}</th>
                    {row.map((value, c) => {
                        const key = r + '-' + c
                        const text = value === null ? 'NULL' : String(value)
                        return <td key={c} className="border-t border-[var(--app-divider)] px-3 py-2.5">
                            {text.length > 32 || text.includes('\n') ? <button type="button" aria-expanded={expanded === key}
                                className={expanded === key ? 'block w-60 whitespace-pre-wrap break-all text-left' : 'block max-w-52 truncate text-left'}
                                onClick={() => setExpanded(expanded === key ? undefined : key)}>{text}</button>
                            : <span className={'whitespace-nowrap' + (value === null ? ' opacity-50' : '')}>{text}</span>}
                        </td>
                    })}
                </tr>)}</tbody>
            </table>
        </div>}
    </section>
}

type Command = { probe?: boolean; request: DatabaseWebRequest; receive?: (result: DatabaseResult) => void }

type QueryTarget = {
    id: string; root: string; alias: string; env: string; production: boolean; expiresAt: number | null
}

export function DatabaseQuery({ entry, machineId, api, l }: {
    entry: QueryTarget; machineId: string; api: Pick<ApiClient, 'databaseCall'>; l: Label
}) {
    const [sql, setSql] = useState('')
    const [browser, setBrowser] = useState<BrowserState>()
    const [mode, setMode] = useState<'sql' | 'tables'>('sql')
    const [data, setData] = useState<Result>()
    const [failure, setFailure] = useState<Failure>()
    const [confirm, setConfirm] = useState<Command>()
    const [busy, setBusy] = useState(false)
    const [probe, setProbe] = useState<'pending' | 'ok'>()
    const controller = useRef<AbortController | null>(null)

    useEffect(() => {
        const expiry = entry.expiresAt
        let timer: ReturnType<typeof setTimeout> | undefined
        function expire() {
            if (!expiry) return
            const remaining = expiry - Date.now()
            if (remaining > 0) {
                timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
                return
            }
            controller.current?.abort()
            setProbe(undefined)
            setConfirm(undefined)
            setData(undefined)
            setBrowser(undefined)
            setFailure('credential_expired')
        }
        expire()
        return () => { clearTimeout(timer); controller.current?.abort() }
    }, [entry.expiresAt])

    async function run({ request, receive, probe }: Command) {
        if (controller.current) return
        if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) return setFailure('credential_expired')
        setFailure(undefined)
        setProbe(probe ? 'pending' : undefined)
        if (!probe) setData(undefined)
        const { alias, env, id, root } = entry
        const abort = new AbortController()
        controller.current = abort
        setBusy(true)
        try {
            const reply = await api.databaseCall(machineId, root, { selector: { alias, env }, request, entryId: id }, abort.signal)
            if (abort.signal.aborted) return
            if (!reply.ok) setFailure(reply.error)
            else if ('result' in reply && reply.target.alias === alias && reply.target.env === env) {
                if (probe) {
                    const value = reply.result.rows[0]?.[0]
                    if (value === 1 || value === '1') setProbe('ok')
                    else setFailure('db_unavailable')
                } else if (receive) receive(reply.result)
                else setData(reply)
            } else setFailure('db_unavailable')
        } catch {
            if (!abort.signal.aborted) setFailure('db_unavailable')
        } finally {
            if (probe) setProbe(state => state === 'pending' ? undefined : state)
            controller.current = null
            setBusy(false)
        }
    }
    function start(input: DatabaseWebRequest, receive?: Command['receive']) {
        const parsed = DatabaseWebRequestSchema.safeParse(input)
        if (!parsed.success) return setFailure('db_invalid_request')
        const command = { request: parsed.data, receive }
        if (entry.production) setConfirm(command)
        else void run(command)
    }
    function testConnection() {
        const command: Command = { probe: true, request: { action: 'query', sql: 'SELECT 1', maxRows: 1 } }
        if (entry.production) setConfirm(command)
        else void run(command)
    }
    return <>
        <section className={pluginPanel + ' min-w-0 space-y-2 p-2.5'}>
            <div className="flex items-center gap-1">
                {(['sql', 'tables'] as const).map(m => <button type="button" key={m} disabled={busy} aria-pressed={mode === m}
                    onClick={() => {
                        setMode(m)
                        setProbe(undefined)
                        setData(undefined)
                        setFailure(undefined)
                        if (m === 'tables' && !browser) {
                            start(firstPage, page => setBrowser({ page, request: firstPage, previous: [] }))
                        }
                    }}
                    className={button + (mode === m ? ' bg-[var(--app-secondary-bg)]' : ' !text-[var(--app-hint)]')}>
                    {m === 'sql' ? 'SQL' : l('表结构', 'Tables')}</button>)}
                {busy && mode === 'tables' && <LoaderCircle className="animate-spin" size={16} aria-label={l('加载中', 'Loading')} />}
                <span className={'ml-auto truncate pr-1 text-xs ' + (entry.production ? 'text-orange-600' : 'text-[var(--app-hint)]')}>
                    {entry.production && l('生产 · ', 'Production · ')}{l('只读', 'Read only')}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-[var(--app-divider)]">
                <button type="button" disabled={busy} onClick={testConnection} className={button}>
                    {probe === 'pending' ? l('测试中…', 'Testing…') : l('测试连接', 'Test connection')}
                </button>
                {probe === 'ok' && <span role="status"><StatusLabel tone="success">{l('连接正常', 'Connected')}</StatusLabel></span>}
            </div>
            <div hidden={mode !== 'tables'}>
                <TableBrowser state={browser} busy={busy} start={start} l={l}
                    update={state => { setBrowser(state); setFailure(undefined) }} />
            </div>
            {mode === 'sql' && <>
                <textarea autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={16384}
                    aria-label="SQL" placeholder="SELECT …" rows={4} className={field + ' block resize-y !bg-[var(--app-secondary-bg)] py-3 font-mono leading-relaxed sm:text-sm'}
                    value={sql} disabled={busy} onChange={e => setSql(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') e.stopPropagation()
                        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && sql.trim() && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            start({ action: 'query', sql })
                        }
                    }} />
                <div className="flex items-center justify-end gap-1">
                    <kbd className="mr-auto hidden pl-1 text-xs text-[var(--app-hint)] sm:inline">Ctrl / ⌘ ↵</kbd>
                    <button type="button" className={button} disabled={busy || !sql.trim()} onClick={() => start({ action: 'explain', sql })}>
                        {l('执行计划', 'Explain')}</button>
                    <button type="button" className={button + ' !text-white ' + (entry.production ? 'bg-orange-700' : 'bg-[var(--app-link)]')} disabled={busy || !sql.trim()}
                        onClick={() => start({ action: 'query', sql })}>
                        <Play size={14} />{busy && !probe ? l('查询中…', 'Running…') : l('查询', 'Run')}</button>
                </div>
            </>}
        </section>
        {failure && <ErrorNotice>{errorText(failure, l)}</ErrorNotice>}
        {data && <Results data={data} clear={() => setData(undefined)} l={l} />}
        <ConfirmDialog isOpen={!!confirm} onClose={() => setConfirm(undefined)} title={confirm?.probe ? l('测试生产库连接？', 'Test production connection?') : l('确认查询生产库？', 'Query production?')}
            description={entry.alias + ' · ' + entry.env + ' · ' + entry.root + (confirm?.probe ? ' · SELECT 1' : '')} confirmLabel={l('确认查询', 'Confirm')}
            confirmingLabel={l('查询中…', 'Running…')} isPending={busy} onConfirm={async () => { if (confirm) await run(confirm) }} />
    </>
}
