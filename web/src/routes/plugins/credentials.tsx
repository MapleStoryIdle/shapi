import { StatusLabel } from '@/components/ui/StatusLabel'
import { field } from '@/components/ui/FormControls'
import { EmptyState, ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { RunnerSelect } from '@/components/RunnerSelect'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import {
    type CredentialAction, type CredentialEntry,
    type CredentialErrorCode, type CredentialResponse
} from '@hapi/protocol/schemas'
import { CredentialEditor, button, primary, caption } from '@/components/CredentialEditor'
import { PluginGroup, PluginPage, pluginPanel } from '@/components/PluginLayout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { sealCredential } from '@/lib/sealCredential'
import { useTranslation } from '@/lib/use-translation'
import type { Machine } from '@/types/api'

type Label = (zh: string, en: string) => string
type Snapshot = Extract<CredentialResponse, { ok: true }>
const badge = 'rounded-md bg-[var(--app-secondary-bg)] px-1.5 py-0.5 text-xs text-[var(--app-hint)]'

function useVault(machine: Machine, l: Label) {
    const { api } = useAppContext()
    const [data, setData] = useState<Snapshot>()
    const [problem, setProblem] = useState<CredentialErrorCode>()
    const [busy, setBusy] = useState(false)
    const active = useRef(false)
    const send = useCallback(async (action: CredentialAction | Promise<CredentialAction>) => {
        setBusy(true)
        setProblem(undefined)
        try {
            const sealed = await action
            if (!active.current) return false
            const result = await api.credentialAction(machine.id, sealed)
            if (!active.current) return false
            if (result.ok) {
                setData(result)
                return true
            }
            setProblem(result.error)
            return false
        } catch {
            setProblem('credential_unavailable')
            return false
        } finally {
            setBusy(false)
        }
    }, [api, machine.id])
    useEffect(() => {
        active.current = true
        if (globalThis.crypto?.subtle) void send({ action: 'status' })
        return () => { active.current = false }
    }, [send])
    const errors: Record<CredentialErrorCode, string> = {
        credential_denied: l('授权不存在，请刷新。', 'Grant not found. Refresh.'),
        credential_ambiguous: l('有多个目标，请指定环境和别名。', 'Choose an environment and alias.'),
        credential_expired: l('授权已过期。', 'Grant expired.'),
        credential_production: l('生产库必须使用 TLS，不能设为默认。', 'Production requires TLS and cannot be the default.'),
        credential_conflict: l('授权已变化、重名或已有默认项，请刷新检查。', 'Grant changed, duplicate name or default. Refresh to check.'),
        credential_invalid: l('请检查项目目录是否存在及授权内容。', 'Check the project path and grant.'),
        credential_unavailable: l('凭据库不可用，请检查 Runner。', 'Vault unavailable. Check the Runner.')
    }
    return { data, busy, send, error: problem && errors[problem], clearError: () => setProblem(undefined) }
}

export function McpDatabaseEditor({ machine, l, project, close, saved }: {
    machine: Machine; l: Label; project: string; close: () => void; saved: (root: string, alias: string) => void
}) {
    const { data, busy, send, error } = useVault(machine, l)
    const secure = !!globalThis.crypto?.subtle
    return <fieldset className="min-w-0 space-y-2" disabled={busy}>
        {!secure && <ErrorNotice>{l('请使用 HTTPS。', 'HTTPS required.')}</ErrorNotice>}
        {error && <div className="flex items-center justify-between text-sm" role="alert">{error}
            <button type="button" className={button} onClick={() => void send({ action: 'status' })}>{l('刷新', 'Refresh')}</button>
        </div>}
        {secure && data ? <CredentialEditor machine={machine} l={l} mcpProject={project} close={close} save={async input => {
            if (input.kind !== 'database' || input.production || input.projects.length !== 1 || busy) return
            if (await send(sealCredential(data.publicKey, data.revision, input))) saved(input.projects[0]!.root, input.alias)
        }} /> : <button type="button" className={button} onClick={close}>{l('取消', 'Cancel')}</button>}
    </fieldset>
}

function Expiry({ at, l }: { at: number | null; l: Label }) {
    if (!at) return <StatusLabel tone="muted">{l('直到撤销', 'Until revoked')}</StatusLabel>
    const left = at - Date.now()
    const date = new Date(at).toLocaleDateString()
    return <StatusLabel tone={left <= 0 ? 'error' : left <= 7 * 86_400_000 ? 'warning' : 'muted'}>
        {left <= 0 ? l('已过期', 'Expired') : date + l(' 到期', ' expiry')}
    </StatusLabel>
}

function GrantScope({ entry, l }: { entry: CredentialEntry; l: Label }) {
    if (entry.kind !== 'database') return <>
        <div className="flex flex-wrap items-center justify-between gap-x-2">
            <span className={caption}>{entry.scope === 'machine' ? l('Runner 共享', 'Runner-wide') : l('仅项目', 'Project only')}</span>
            <Expiry at={entry.expiresAt} l={l} />
        </div>
        {entry.scope !== 'machine' && <p className="break-all font-mono text-xs">{entry.root}</p>}
    </>
    if (!entry.projects.length) return <span className={caption}>{l('未关联项目', 'No linked projects')}</span>
    return <details>
        <summary className="cursor-pointer py-2">{entry.projects.length + l(' 个关联项目', ' linked projects')}</summary>
        <ul className="space-y-2 rounded-xl bg-[var(--app-subtle-bg)] p-3 text-xs">
            {entry.projects.map(project => <li key={project.root + ':' + project.alias}>
                <div className="flex flex-wrap justify-between gap-x-2">
                    <span>{project.alias}{project.isDefault && ' · ' + l('默认', 'Default')}</span>
                    <Expiry at={project.expiresAt} l={l} />
                </div>
                <p className="break-all font-mono">{project.root}</p>
            </li>)}
        </ul>
    </details>
}

function Vault({ machine, l }: { machine: Machine; l: Label }) {
    const { data, busy, send, error, clearError } = useVault(machine, l)
    const [editor, edit] = useState<CredentialEntry | 'new'>()
    const [remove, revoke] = useState<CredentialEntry>()
    const [keyword, setKeyword] = useState('')
    const term = keyword.trim().toLowerCase()
    const groups = new Map<string, CredentialEntry[]>()
    const byId = new Map(data?.entries.map(e => [e.id, e]))
    for (const e of byId.values()) {
        if (term && ![e.alias, e.plugin, e.env, ...(e.kind === 'database'
            ? e.projects.flatMap(p => [p.alias, p.root]) : [e.root])].some(value => value.toLowerCase().includes(term))) continue
        const group = groups.get(e.plugin) ?? []
        group.push(e)
        groups.set(e.plugin, group)
    }
    const label = (e: CredentialEntry) => e.alias + ' · ' + e.env
    return <fieldset disabled={busy} className="min-w-0 space-y-3">
        <div className="flex items-center gap-1">
            <span className="mr-auto text-sm font-medium">{l('授权', 'Grants')}{data && ' · ' + data.entries.length}</span>
            <button type="button" className={button} aria-label={l('刷新', 'Refresh')} onClick={async () => { if (await send({ action: 'status' })) edit(undefined) }}>
                <RefreshCw size={17} className={busy ? 'animate-spin' : ''} />
            </button>
            {data && !editor && <button type="button" className={primary} onClick={() => edit('new')}><Plus size={16} />{l('添加', 'Add')}</button>}
        </div>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        {busy && !data && <ListSkeleton label={l('加载中…', 'Loading…')} />}
        {data && (editor ? <CredentialEditor machine={machine} l={l} entry={editor === 'new' ? undefined : editor} close={() => { edit(undefined); clearError() }}
            save={async input => { if (await send(sealCredential(data.publicKey, data.revision, input))) edit(undefined) }} /> : <>
            {!data.entries.length && <EmptyState>{l('暂无授权', 'No grants yet')}</EmptyState>}
            {(data.entries.length > 3 || keyword) && <input type="search" className={field} value={keyword}
                aria-label={l('搜索授权', 'Search grants')} placeholder={l('插件、别名、环境或项目', 'Plugin, alias, environment or project')}
                onChange={e => setKeyword(e.target.value)} />}
            {!!data.entries.length && !groups.size && <EmptyState>{l('没有匹配的授权', 'No matching grants')}</EmptyState>}
            {Array.from(groups, ([plugin, entries]) => <PluginGroup key={plugin} title={plugin + ' · ' + entries.length}>
                <ul className="divide-y divide-[var(--app-divider)]">
                    {entries.map(e => <li key={e.id} className="min-w-0 space-y-1 px-4 py-3 text-sm [overflow-wrap:anywhere]">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="font-semibold">{label(e)}</strong>
                            <span className={badge}>{e.kind === 'database' ? e.driver : e.kind === 'token' ? 'Token' : l('账号', 'Login')}</span>
                            {e.production && <StatusLabel tone="warning">{l('生产', 'Production')}</StatusLabel>}
                            {e.kind !== 'database' && e.isDefault && <span className={badge}>{l('默认', 'Default')}</span>}
                        </div>
                        <GrantScope entry={e} l={l} />
                        <div className="flex justify-end gap-2">
                            <button type="button" className={button} onClick={() => edit(e)}>{l('轮换', 'Rotate')}</button>
                            <button type="button" className={button + ' !text-[var(--app-badge-error-text)]'} onClick={() => revoke(e)}>{l('撤销', 'Revoke')}</button>
                        </div>
                    </li>)}
                </ul>
            </PluginGroup>)}
            {!!data.audit.length && <details className={pluginPanel + ' px-4 py-3 text-sm'}>
                <summary className="cursor-pointer">{l('最近访问', 'Recent activity')}</summary>
                <ol className="mt-2 divide-y divide-[var(--app-divider)]">{data.audit.map((a, i) => {
                    const entry = a.id ? byId.get(a.id) : undefined
                    const action = { projects: l('关联变更', 'Links'), save: l('添加', 'Add'), list: l('列出', 'List'), rotate: l('轮换', 'Rotate'), revoke: l('撤销', 'Revoke'), use: l('调用', 'Use') }[a.action]
                    return <li key={i} className="flex items-center gap-2 py-2 text-xs">
                        <span className="shrink-0">{action}</span><span className="min-w-0 flex-1 truncate">{entry ? label(entry) : a.id?.slice(0, 8)}</span>
                        {!a.ok && <span className="text-red-500">{l('失败', 'Failed')}</span>}
                        <time className={caption}>{new Date(a.at).toLocaleString()}</time>
                    </li>
                })}</ol>
            </details>}
        </>)}
        {remove && data && <ConfirmDialog isOpen destructive title={l('撤销授权？', 'Revoke access?')}
            description={label(remove) + ' · ' + (remove.kind === 'database' ? l('同时移除全部关联：', 'Remove all links: ') + remove.projects.length : remove.scope === 'machine' ? l('本机', 'This Runner') : remove.root)} confirmLabel={l('撤销', 'Revoke')} confirmingLabel="…"
            onClose={() => revoke(undefined)} isPending={busy} onConfirm={async () => { await send({ action: 'revoke', id: remove.id, revision: data.revision }) }} />}
    </fieldset>
}

export default function CredentialsPage() {
    const goBack = useAppGoBack('/settings')
    const { locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { api, baseUrl, user } = useAppContext()
    const { machines, isLoading, refetch } = useMachines(api, true)
    const [chosen, setChosen] = useState('')
    const online = machines.filter(m => m.active)
    const machine = chosen ? online.find(m => m.id === chosen) : online.length === 1 ? online[0] : undefined
    return <PluginPage title={l('凭据中心', 'Credentials')} onBack={goBack}>
        {!globalThis.crypto?.subtle ? <ErrorNotice>{l('请使用 HTTPS。', 'HTTPS required.')}</ErrorNotice> : isLoading ? <ListSkeleton label={l('加载中…', 'Loading…')} /> : <>
            <div className="flex items-center gap-2">
                <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={setChosen} loading={isLoading} />
                {!machine && <button type="button" className={button} aria-label={l('刷新', 'Refresh')} onClick={() => void refetch()}><RefreshCw size={17} /></button>}
            </div>
            {machine && <Vault key={JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine.id])} machine={machine} l={l} />}
        </>}
    </PluginPage>
}
