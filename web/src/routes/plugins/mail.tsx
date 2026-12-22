import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, ChevronRight, Inbox, Mail, MailOpen, Plus, RefreshCw, Search, Settings2, ShieldCheck, X } from 'lucide-react'
import { mailCallback, MailProviderSchema, mailHosts, mailContext, MailRegistrationSchema, type MailAccount, type MailRequest, type MailResult, type MailHeader } from '@hapi/protocol/schemas'
import { beginMailOAuth, claimMailOAuth, pendingMailOAuth } from '@/lib/mail-oauth'
import { sealWithContext, sealCredential } from '@hapi/protocol/sealCredential'
import { PluginPage, usePluginPane } from '@/components/PluginLayout'
import { RunnerSelect } from '@/components/RunnerSelect'
import { useMachines } from '@/hooks/queries/useMachines'
import { ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import './mail.css'

type Label = (zh: string, en: string) => string
type Call = (request: MailRequest, signal?: AbortSignal) => Promise<MailResult>
type Panel = Extract<MailResult, { kind: 'accounts' }>
type Letter = MailHeader & { account: MailAccount }
type Page = Extract<MailResult, { kind: 'list' }> & { account: MailAccount }
type Start = { account: MailAccount; cursor?: string }
type Screen = 'add' | 'settings' | MailAccount | Letter
const privateQuery = { gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false }

function problem(l: Label, code?: string) {
    switch (code) {
        case 'cloud': return l('邮箱服务暂不可用，请检查连接和授权。', 'Check mailbox connectivity and authorization.')
        case 'oauth': return l('授权未完成，请检查回调地址、应用凭据和邮箱权限。', 'Check the redirect URI, app credentials and consent.')
        case 'reauthorize': return l('授权已失效，请重新连接邮箱。', 'Authorization expired. Reconnect this mailbox.')
        case 'conflict': return l('账号重复或配置已变动，请刷新后检查。', 'Duplicate account or changed settings. Refresh and check.')
        case 'credential': return l('凭据不可用，请检查别名或重新连接。', 'Credential unavailable. Check the alias or reconnect.')
        case 'project': return l('请输入 Runner 上已有的项目绝对路径。', 'Enter an existing absolute project path on the Runner.')
        case 'connect': return l('连接失败，请检查 IMAP 服务、服务器和授权码。', 'Check IMAP access, server and app password.')
        case 'busy': return l('邮箱正在同步，请稍后重试。', 'Mailbox busy. Retry shortly.')
        case 'stale': return l('邮件已变动，请刷新收件箱。', 'Mail changed. Refresh the inbox.')
        default: return l('无法读取邮箱，请检查 Runner 连接和版本。', 'Check Runner connection and version.')
    }
}

function Avatar({ name }: { name: string }) {
    const index = Array.from(name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 6
    return <span aria-hidden className={'mail-avatar hue-' + index}>{Array.from(name)[0]?.toUpperCase() || <Mail size={18} />}</span>
}

export default function MailPage() {
    const { locale, t } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { api, baseUrl, user } = useAppContext()
    const { machines, isLoading } = useMachines(api, true)
    const [selected, choose] = useState(() => pendingMailOAuth()?.machine ?? '')
    const online = machines.filter(m => m.active)
    const machine = selected ? online.find(m => m.id === selected) : online.length === 1 ? online[0] : undefined
    const identity = JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine?.id])
    return <PluginPage title={t('plugins.mail')} shell="mail-shell">
        {(!machine || online.length > 1) && <div className="mx-auto max-w-md p-3">
            <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={choose} loading={isLoading} />
        </div>}
        {machine && <Mailbox key={identity} identity={identity} machine={machine.id} l={l} />}
    </PluginPage>
}

export function Mailbox({ identity, machine, l }: { identity: string; machine: string; l: Label }) {
    const { api } = useAppContext()
    const cache = useQueryClient()
    const [screen, open] = useState<Screen>()
    const [selected, select] = useState('')
    const [filter, setFilter] = useState('')
    const [draft, setDraft] = useState('')
    const [unread, toggle] = useState(false)
    const [epoch, refresh] = useState(0)
    const call: Call = async (request, signal) => {
        const result = await api.mcpSettings(machine, { action: 'mail', request }, signal)
        if (!result.mail) throw Error()
        return result.mail
    }
    const [authorizing, setAuthorizing] = useState(() => pendingMailOAuth()?.identity === identity)
    const [notice, setNotice] = useState('')
    const key = ['mail', identity]
    useEffect(() => {
        const event = claimMailOAuth(identity)
        if (!event) return
        if (!event.request) {
            setNotice(l('已取消授权', 'Authorization cancelled'))
            setAuthorizing(false)
            return
        }
        // One-use code: do not re-submit on a Strict Mode remount or network retry.
        void call(event.request).then(result => {
            if (result.kind === 'accounts') {
                cache.setQueryData(key, result)
                select(result.accounts.at(-1)?.id ?? '')
            } else setNotice(problem(l, result.kind === 'error' ? result.code : 'oauth'))
        }).catch(() => setNotice(problem(l, 'oauth'))).finally(() => setAuthorizing(false))
    }, [identity])
    const panel = useQuery({ ...privateQuery, queryKey: key, enabled: !authorizing, queryFn: async ({ signal }) => {
        const r = await call({ op: 'accounts' }, signal)
        if (r.kind !== 'accounts') throw Error()
        return r
    } })
    const accounts = panel.data?.accounts ?? []
    const chosen = accounts.find(a => a.id === selected)
    const targets = chosen ? [chosen] : accounts
    const list = useInfiniteQuery({
        ...privateQuery, queryKey: [...key, panel.data?.revision, selected, filter, unread, epoch],
        enabled: targets.length > 0 && !screen,
        maxPages: 6,
        initialPageParam: targets.map(account => ({ account })) as Start[],
        queryFn: async ({ pageParam, signal }) => {
            const pending = [...pageParam]
            const pages: Page[] = []
            const failures: string[] = []
            async function worker() {
                while (!signal.aborted) {
                    const next = pending.shift()
                    if (!next) return
                    const { account, cursor } = next
                    try {
                        const result = await call({ op: 'list', id: account.id, cursor, query: filter, unread,
                            limit: targets.length === 1 ? 30 : 12 }, signal)
                        if (result.kind === 'list') pages.push({ ...result, account })
                        else failures.push(account.alias + ' · ' + problem(l, result.kind === 'error' ? result.code : undefined))
                    } catch { failures.push(account.alias + ' · ' + problem(l)) }
                }
            }
            await Promise.all([worker(), worker()])
            return { pages, failures, older: pageParam.some(p => p.cursor) }
        },
        getNextPageParam: last => {
            const next = last.pages.filter(p => p.cursor).map(({ account, cursor }) => ({ account, cursor }))
            return next.length ? next : undefined
        }
    })
    const pages = list.data?.pages ?? []
    const errors = pages.flatMap(p => p.failures)
    const items = useMemo(() => (list.data?.pages ?? []).flatMap(p => p.pages.flatMap(({ account, items }) =>
        items.map(m => ({ ...m, account })))).sort((a, b) => b.time - a.time), [list.data])
    const inbox = l('全部收件箱', 'All inboxes')
    const settings = l('管理账号', 'Manage accounts')
    const add = l('添加邮箱', 'Add account')
    const reload = l('刷新', 'Refresh')
    const go = (id: string) => { select(id); open(undefined) }
    const reset = () => { setDraft(''); setFilter('') }
    const format = new Intl.DateTimeFormat(l('zh-CN', 'en'), { month: 'short', day: 'numeric' })
    const clock = new Intl.DateTimeFormat(l('zh-CN', 'en'), { hour: '2-digit', minute: '2-digit' })
    const today = new Date().toDateString()
    const retry = <button className="mail-icon" aria-label={reload} title={reload} disabled={list.isFetching || panel.isFetching}
        onClick={() => { void panel.refetch(); refresh(n => n + 1) }}><RefreshCw size={18} /></button>
    if (authorizing) return <div className="mail-app mail-empty" role="status">{l('正在验证邮箱…', 'Verifying mailbox…')}</div>
    if (!panel.data) return <div className="mx-auto max-w-2xl p-4">{panel.isError
        ? <ErrorNotice>{problem(l)}{retry}</ErrorNotice>
        : <ListSkeleton label={l('正在连接…', 'Connecting…')} />}</div>
    const empty = accounts.length === 0
    const back = () => open(undefined)
    const isLetter = typeof screen === 'object' && 'message' in screen
    return <div className="mail-app">
        {!empty && <aside>
            <button className="mail-add" onClick={() => open('add')} disabled={accounts.length >= 8}><Plus size={22} />{add}</button>
            <button className="mail-nav" aria-pressed={!chosen && !screen} onClick={() => go('')}><Inbox size={19} />{inbox}</button>
            <h2>{l('邮箱账号', 'Accounts')}</h2>
            {accounts.map(a => <button key={a.id} className="mail-nav" aria-pressed={a.id === selected && !screen}
                onClick={() => go(a.id)} title={a.address}><Avatar name={a.alias} /><span>{a.alias}<small>{a.address}</small></span></button>)}
            <button className="mail-nav mail-settings" aria-pressed={!!screen && !isLetter} onClick={() => open('settings')}>
                <Settings2 size={19} />{settings}</button>
        </aside>}
        <div className="mail-main">
            {notice && <p role="alert">{notice}<button className="mail-icon" aria-label={l('关闭', 'Dismiss')} onClick={() => setNotice('')}><X size={16} /></button></p>}
            {screen ? isLetter ? <Reader identity={identity} letter={screen} call={call} l={l} back={back} /> :
                <AccountSettings key={typeof screen === 'string' ? screen : screen.id} l={l} screen={screen}
                    data={panel.data} identity={identity} machine={machine} call={call} open={open} saved={(data, id) => {
                        cache.setQueryData(key, data)
                        reset(); toggle(false); go(id)
                    }} /> :
                empty ? <div className="mail-card mail-empty">
                    <span className="mail-emblem"><MailOpen size={36} /></span>
                    <h2>{l('连接你的收件箱', 'Connect your inbox')}</h2>
                    <p>QQ · {l('网易', 'NetEase')} · Gmail · Outlook · IMAP</p>
                    <button className="mail-primary" onClick={() => open('add')}><Plus size={19} />{add}</button>
                </div> : <>
                    <div className="mail-top">
                        <form role="search" className="mail-search" onSubmit={e => { e.preventDefault(); setFilter(draft.trim()) }}>
                            <button aria-label={l('搜索', 'Search')} className="mail-icon"><Search size={21} /></button>
                            <input type="search" aria-label={l('搜索邮件', 'Search mail')} maxLength={100}
                                placeholder={l('搜索发件人或主题', 'Search sender or subject')} value={draft}
                                onChange={e => { setDraft(e.target.value); if (!e.target.value) setFilter('') }} />
                            {(draft || filter) && <button type="button" className="mail-icon" aria-label={l('清空', 'Clear')} onClick={reset}><X size={18} /></button>}
                        </form>
                        <button className="mail-icon mail-mobile" aria-label={settings} onClick={() => open('settings')}><Settings2 size={21} /></button>
                    </div>
                    <section className="mail-card" aria-label={inbox}>
                        <div className="mail-tools">
                            <Inbox size={19} />
                            <h2>{chosen?.alias ?? inbox}</h2>
                            <select className="mail-mobile" value={selected} aria-label={l('切换邮箱', 'Switch inbox')} onChange={e => go(e.target.value)}>
                                <option value="">{inbox}</option>
                                {accounts.map(a => <option key={a.id} value={a.id}>{a.alias}</option>)}
                            </select>
                            <button className="mail-filter" aria-pressed={unread} onClick={() => toggle(!unread)}>
                                {unread && <Check size={15} />}{l('未读', 'Unread')}</button>
                            {retry}
                        </div>
                        {!!items.length && (filter || unread) && <div className="flex min-w-0 items-center gap-3 border-b border-[var(--line)] px-4 py-2 text-xs text-[var(--quiet)]">
                            <span className="min-w-0 flex-1 truncate">{filter}</span>
                            <span className="shrink-0">{l('已加载', 'Loaded')} {items.length}</span>
                        </div>}
                        {(panel.isError || list.isError) && <ErrorNotice>{problem(l)}</ErrorNotice>}
                        {errors.map((s, i) => <p role="alert" key={i}>{s}</p>)}
                        {pages[0]?.older && <button className="mail-more" onClick={() => refresh(n => n + 1)}>
                            {l('返回最新邮件', 'Back to newest')}</button>}
                        {items.map(m => {
                            const date = new Date(m.time)
                            return <button className="mail-row" key={m.message} data-unread={m.unread} onClick={() => open(m)}>
                                <Avatar name={m.from || m.email} />
                                <span className="mail-sender">{m.unread && <i aria-label={l('未读', 'Unread')} />}{m.from || m.email || '—'}</span>
                                <span className="mail-subject">{m.subject || l('（无主题）', '(No subject)')}</span>
                                <span className="mail-tag">{m.account.alias}</span>
                                <time title={date.toLocaleString()}>{m.time ? date.toDateString() === today ? clock.format(date) : format.format(date) : '—'}</time>
                            </button>
                        })}
                        {list.isFetching ? <p className="mail-status" role="status">{l('正在收取邮件…', 'Fetching mail…')}</p> :
                            !list.isError && !items.length && !errors.length && <div className="mail-empty" role="status"><Inbox size={34} />
                                {list.hasNextPage ? l('这批邮件没有匹配项', 'No matches in this batch') : filter ? l('未找到匹配的邮件', 'No matching mail')
                                    : unread ? l('没有未读邮件', 'No unread mail') : l('收件箱是空的', 'Your inbox is empty')}</div>}
                        {list.hasNextPage && !list.isFetching && <button className="mail-more" onClick={() => void list.fetchNextPage()}>
                            {l('查看更早邮件', 'Load older mail')}</button>}
                    </section>
                </>}
        </div>
    </div>
}

function Pane({ title, back, children, l }: { title: string; back: () => void; children: ReactNode; l: Label }) {
    const hasHeader = usePluginPane(back)
    return <section className="mail-card mail-pane">
        <div className="mail-tools">
            {!hasHeader && <button className="mail-icon" aria-label={l('返回', 'Back')} onClick={back}><ArrowLeft size={20} /></button>}
            <strong>{title}</strong>
        </div>
        {children}
    </section>
}

function Reader({ identity, letter: m, call, l, back }: { identity: string; letter: Letter; call: Call; l: Label; back: () => void }) {
    const body = useQuery({ ...privateQuery, queryKey: ['mail-body', identity, m.account.id, m.message],
        queryFn: ({ signal }) => call({ op: 'read', id: m.account.id, message: m.message }, signal) })
    const data = body.data
    return <Pane back={back} l={l} title={m.account.address}>
        <article>
            <h2>{m.subject || l('（无主题）', '(No subject)')}</h2>
            <div className="mail-by"><Avatar name={m.from || m.email} />
                <div><strong>{m.from}</strong> {m.email}<small>{m.time ? new Date(m.time).toLocaleString(l('zh-CN', 'en')) : '—'}</small></div>
            </div>
            {data?.kind === 'read' ? <>
                <div className="mail-text" dir="auto">{data.text || l('没有可显示的正文', 'No text to display')}</div>
                {data.truncated && <StatusLabel tone="warning">{l('仅显示部分内容', 'Partial message')}</StatusLabel>}
            </> : body.isPending ? <p role="status">{l('正在读取…', 'Loading…')}</p> :
                <p role="alert">{problem(l, data?.kind === 'error' ? data.code : undefined)}
                    <button className="mail-more" onClick={() => void body.refetch()}>{l('重试', 'Retry')}</button></p>}
        </article>
    </Pane>
}

function AccountSettings({ l, screen, data, call, machine, identity, open, saved }: {
    l: Label; screen: 'settings' | 'add' | MailAccount; data: Panel; identity: string; machine: string; call: Call
    open: (screen?: Screen) => void; saved: (panel: Panel, id: string) => void
}) {
    const { api } = useAppContext()
    const [provider, choose] = useState('qq')
    const cloud = MailProviderSchema.safeParse(provider).data
    const configured = cloud && data.configured?.includes(cloud)
    const brand = cloud === 'google' ? 'Google' : 'Microsoft'
    const [copied, setCopied] = useState(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [removing, remove] = useState(false)
    const { accounts, revision } = data
    const account = typeof screen === 'object' ? screen : null
    const title = screen === 'add' ? l('添加邮箱', 'Add account') : account?.alias ?? l('管理账号', 'Manage accounts')
    const back = () => { if (!busy) open(account ? 'settings' : undefined) }
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault()
        if (busy) return
        const form = new FormData(e.currentTarget)
        const value = (name: string) => String(form.get(name) ?? '').trim()
        setBusy(true)
        setError('')
        try {
            let request: MailRequest
            if (account) {
                request = removing ? { op: 'remove', revision, id: account.id }
                    : { op: 'grant', revision, id: account.id, project: value('project') || null }
            } else if (cloud) {
                const alias = MailRegistrationSchema.shape.alias.safeParse(value('alias'))
                if (!alias.success || accounts.some(a => a.alias.toLowerCase() === alias.data.toLowerCase())) {
                    setError(l('请使用未占用的别名，只用文字、数字、点、减号或下划线。', 'Choose a unique alias without spaces.'))
                    return
                }
                if (location.protocol !== 'https:' && location.hostname !== 'localhost') {
                    setError(l('请通过 HTTPS 打开 SHAPI。', 'Open SHAPI over HTTPS.'))
                    return
                }
                if (!configured) {
                    const status = await api.credentialAction(machine, { action: 'status' })
                    if (!status.ok) throw Error()
                    const envelope = await sealCredential(status.publicKey, status.revision, {
                        kind: 'login', scope: 'machine', plugin: 'mail', env: 'oauth', alias: cloud, root: '',
                        username: value('client'), password: value('secret'), expiresAt: null, production: false, isDefault: false
                    })
                    const created = await api.credentialAction(machine, envelope)
                    if (!created.ok) { setError(problem(l, 'credential')); return }
                }
                const result = await call({ op: 'oauthStart', provider: cloud, origin: location.origin, alias: alias.data, revision })
                if (result.kind !== 'authorize') { setError(problem(l, result.kind === 'error' ? result.code : 'oauth')); return }
                beginMailOAuth(cloud, result, identity, machine)
                return
            } else {
                const address = value('address').toLowerCase()
                const validated = MailRegistrationSchema.safeParse({ alias: value('alias'), address, provider,
                    host: provider === 'imap' ? value('host') : mailHosts[address.split('@')[1]!],
                    port: provider === 'imap' ? Number(value('port')) : 993 })
                if (!validated.success) {
                    setError(l('请检查邮箱类型、地址和别名。别名只用文字、数字、点、减号或下划线。', 'Check provider, address and alias. Use letters, numbers, dot, dash or underscore.'))
                    return
                }
                const registration = validated.data
                const vault = await api.credentialAction(machine, { action: 'status' })
                if (!vault.ok) throw Error()
                const envelope = await sealWithContext(vault.publicKey, vault.revision, {
                    kind: 'login', plugin: 'mail', alias: registration.alias, scope: 'machine', root: '', env: 'imap',
                    isDefault: false, production: false, expiresAt: null, username: address, password: String(form.get('password'))
                }, mailContext(registration, vault.revision))
                if (envelope.action !== 'save') throw Error()
                request = { op: 'add', registration, revision, envelope }
            }
            const next = await call(request)
            if (next.kind === 'accounts') saved(next, removing ? '' : account?.id ?? next.accounts.at(-1)!.id)
            else setError(problem(l, next.kind === 'error' ? next.code : undefined))
        } catch { setError(problem(l)) } finally { setBusy(false) }
    }
    return <Pane title={title} l={l} back={back}>
        {screen === 'settings' ? <div className="mail-form">
            {accounts.map(a => <button key={a.id} className="mail-choice" onClick={() => open(a)}>
                <Avatar name={a.alias} /><span>{a.alias}<small>{a.address}</small></span>
                {a.project && <ShieldCheck className="shrink-0 text-[var(--app-badge-success-text)]" aria-label={l('已授权', 'Authorized')} size={18} />}<ChevronRight size={18} />
            </button>)}
            {accounts.length < 8 && <button className="mail-primary" onClick={() => open('add')}><Plus size={18} />{l('添加邮箱', 'Add account')}</button>}
        </div> : <form onSubmit={submit}>
            <fieldset className="mail-form" disabled={busy}>
                {account ? <>
                    <div>{account.address}<small>{'host' in account ? account.host + ':' + account.port + ' · TLS' :
                        account.provider === 'google' ? 'Gmail · OAuth' : 'Microsoft · OAuth'}</small></div>
                    {removing ? <p>{l('确认移除此账号、凭据和 Agent 授权？原邮箱中的邮件不会删除。', 'Remove account, credential and Agent access? Mail stays on the server.')}</p> : <>
                        <label>{l('授权 Agent 的项目目录', 'Authorized Agent project')}
                            <input name="project" defaultValue={account.project ?? ''} placeholder={l('留空关闭访问', 'Blank disables access')} maxLength={1024} />
                        </label>
                        <small>{l('仅此目录的会话可搜索和阅读此账号。清空后保存即可撤销。', 'Only sessions in this exact directory can search and read this inbox. Clear to revoke.')}</small>
                    </>}
                </> : <>
                    <label>{l('邮箱类型', 'Provider')}
                        <select value={provider} onChange={e => { choose(e.target.value); setCopied(false); setError('') }}>
                            <option value="qq">{l('QQ 邮箱', 'QQ Mail')}</option>
                            <option value="netease">{l('网易邮箱', 'NetEase')} · 163 / 126 / yeah.net</option>
                            <option value="google">Gmail</option>
                            <option value="microsoft">Outlook / Hotmail</option>
                            <option value="imap">{l('其他邮箱', 'Other')} · IMAP</option>
                        </select>
                    </label>
                    <label>{l('别名', 'Alias')}<input name="alias" required maxLength={50} placeholder={l('例如：工作', 'e.g. Work')} /></label>
                    {cloud ? <div key={cloud} className="mail-oauth">
                        {!configured && <>
                            <a target="_blank" rel="noreferrer" href={cloud === 'google' ? 'https://console.cloud.google.com/auth/clients' : 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'}>
                                {l('在 ' + brand + ' 注册 Web 应用 ↗', 'Register a ' + brand + ' web app ↗')}
                            </a>
                            <small>{cloud === 'google' ? l('启用 Gmail API，添加 gmail.readonly 范围。', 'Enable Gmail API and add gmail.readonly.') :
                                l('选择支持个人账户的 Web 应用，添加 Mail.Read 与 User.Read 委托权限。', 'Allow personal accounts and delegated Mail.Read and User.Read.')}</small>
                        </>}
                        <div className="mail-callback"><span>{location.origin + mailCallback(cloud)}</span>
                                <button type="button" onClick={() => void navigator.clipboard?.writeText(location.origin + mailCallback(cloud))
                                    .then(() => setCopied(true)).catch(() => setCopied(false))}>
                                    {copied ? l('已复制', 'Copied') : l('复制回调地址', 'Copy redirect URI')}</button></div>
                        {!configured && <>
                            <label>{l('应用 ID', 'Application ID')}<input name="client" autoComplete="off" required maxLength={256} placeholder="Client ID" /></label>
                            <label>{l('应用密钥', 'App secret')}<input name="secret" type="password" autoComplete="new-password" required maxLength={1024} placeholder="Client Secret" /></label>
                        </>}
                        <small>{l('应用配置由此 Runner 复用。登录后只读邮件，默认不授权 Agent。', 'This Runner reuses the app. Read-only inbox. Agent access is off by default.')}</small>
                    </div> : <>
                    <label>{l('邮箱地址', 'Email address')}<input name="address" type="email" autoComplete="off" required maxLength={254} placeholder={provider === 'imap' ? 'you@example.com' : provider === 'qq' ? 'you@qq.com' : 'you@163.com'} /></label>
                    {provider === 'imap' && <div className="mail-host">
                        <label>{l('服务器', 'Server')}<input name="host" required placeholder="imap.example.com" maxLength={253} /></label>
                        <label>{l('端口', 'Port')}<input name="port" type="number" min={1} max={65535} defaultValue={993} required /></label>
                    </div>}
                    <label>{l('授权码', 'App password')}<input name="password" type="password" autoComplete="new-password" required maxLength={512} /></label>
                    <small>{l('请先开启 IMAP。仅支持 TLS 只读连接，默认不授权 Agent。', 'Enable IMAP first. Read-only over TLS. Agent access is off by default.')}</small>
                    </>}
                </>}
                {error && <p role="alert">{error}</p>}
                <button className={removing ? 'mail-danger' : 'mail-primary'} type="submit">{busy ? l('处理中…', 'Working…') : removing ?
                    l('确认移除', 'Confirm removal') : account ? l('保存授权', 'Save access') :
                    cloud ? l('使用 ' + brand + ' 登录', 'Continue with ' + brand) : l('验证并添加', 'Verify and add')}</button>
                {account && <button type="button" className="mail-more" onClick={() => remove(!removing)}>
                    {removing ? l('取消', 'Cancel') : l('移除账号', 'Remove account')}</button>}
            </fieldset>
        </form>}
    </Pane>
}
