import { useState, type FormEvent } from 'react'
import { FolderOpen, KeyRound, ShieldCheck } from 'lucide-react'
import { CredentialInputSchema, isProductionCredential, type CredentialEntry, type CredentialInput } from '@hapi/protocol/schemas'
import { DirectoryPickerDrawer } from '@/components/DirectoryPickerDrawer'
import { pluginPanel } from '@/components/PluginLayout'
import { useAppContext } from '@/lib/app-context'
import type { Machine } from '@/types/api'

type Label = (zh: string, en: string) => string
export const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium text-[var(--app-link)] disabled:opacity-40'
export const primary = button + ' bg-[var(--app-link)] !text-white'
const field = 'w-full min-w-0 min-h-11 rounded-xl border border-[var(--app-border)] bg-[var(--app-secondary-bg)] px-3 text-base text-[var(--app-fg)]'
export const caption = 'block min-w-0 space-y-1 text-xs text-[var(--app-hint)]'

function FolderPicker({ machine, close, select }: { machine: Machine; close: () => void; select: (root: string) => void }) {
    const { api } = useAppContext()
    return <DirectoryPickerDrawer open onOpenChange={open => { if (!open) close() }} api={api}
        machines={[machine]} machinesLoading={false} initialMachineId={machine.id}
        onSelect={(id, directory) => { if (id === machine.id) select(directory) }} />
}

export type PluginBinding = { kind: 'login' | 'token'; plugin: string; root?: string }

type EditorProps = {
    l: Label; save: (input: CredentialInput) => void; close: () => void
} & (
    | { machine: Machine; entry?: CredentialEntry; mcpProject?: string; target?: 'database' | PluginBinding; sessionRoot?: never }
    | { machine?: never; entry?: never; mcpProject?: never; target: 'database'; sessionRoot: string }
)

export function CredentialEditor({ machine, entry, l, save, close, mcpProject, target, sessionRoot }: EditorProps) {
    const mcp = mcpProject !== undefined
    const plugin = target && target !== 'database' ? target : undefined
    const fixed = mcp || !!target
    const [picker, showPicker] = useState(false)
    const [root, setRoot] = useState(sessionRoot ?? mcpProject ?? plugin?.root ?? '')
    const [kind, setKind] = useState<CredentialEntry['kind']>(entry?.kind ?? plugin?.kind ?? 'database')
    const [driver, setDriver] = useState<'mysql' | 'postgres'>('mysql')
    const [alias, setAlias] = useState('')
    const [env, setEnv] = useState('dev')
    const [host, setHost] = useState('')
    const [database, setDatabase] = useState('')
    const [production, setProduction] = useState(false)
    const [invalid, setInvalid] = useState(false)
    const db = kind === 'database'
    const [machineWide, setMachineWide] = useState(!plugin?.root)
    const local = !db && machineWide
    const detected = isProductionCredential(env, alias) || (db && isProductionCredential(host, database))
    const prod = production || detected
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if ((mcp && (prod || !db || !root.trim())) || (plugin && prod) || (!machine && !root.trim())) return
        const data = new FormData(event.currentTarget)
        const value = (name: string) => String(data.get(name) ?? '')
        const secret = value('secret')
        if (entry) return save({ kind: 'rotate', id: entry.id, secret })
        const days = Number(value('days'))
        const grant = {
            root: local ? '' : root, ...(local && { scope: 'machine' }), alias, env, kind, production: prod, plugin: db ? 'database' : plugin?.plugin ?? value('plugin'),
            isDefault: !prod && data.has('default'), expiresAt: days ? Date.now() + days * 86_400_000 : null
        }
        const input = CredentialInputSchema.safeParse({
            ...(db ? { kind, plugin: 'database', alias, env, production: prod, projects: root
                ? [{ root, alias, isDefault: grant.isDefault, expiresAt: grant.expiresAt }] : [] } : grant),
            ...(kind === 'token' ? { token: secret } : { username: value('username'), password: secret }),
            ...(db ? { host, driver, database, port: Number(value('port')), tls: prod || data.has('tls') } : {})
        })
        setInvalid(!input.success)
        if (input.success) save(input.data)
    }
    return <form autoComplete="off" className={pluginPanel + ' space-y-3 p-4 text-sm'} onSubmit={submit}>
        <div className="flex items-center gap-2 font-medium"><KeyRound size={17} />
            {plugin ? l('新建凭据', 'New credential') + ' · ' + plugin.plugin
                : target === 'database' && entry ? l('修改密码', 'Change password') + ' · ' + entry.alias + ' / ' + entry.env
                : mcp || target === 'database' ? l('新增数据库连接', 'New database connection')
                : entry ? l('轮换密钥', 'Rotate secret') + ' · ' + entry.alias + ' / ' + entry.env : l('新建授权', 'New grant')}
        </div>
        {!entry && <>
            {!plugin && <div className={fixed ? undefined : 'grid grid-cols-2 gap-2'}>
                {!fixed && <label className={caption}><span>{l('凭据类型', 'Type')}</span>
                    <select className={field + ' truncate'} value={kind} onChange={e => setKind(e.target.value as CredentialEntry['kind'])}>
                        <option value="database">{l('只读数据库', 'Read-only DB')}</option>
                        <option value="token">API Token</option>
                        <option value="login">{l('账号密码', 'Login')}</option>
                    </select>
                </label>}
                {db ? <label className={caption}><span>{l('驱动', 'Driver')}</span>
                    <select className={field + ' truncate'} value={driver} onChange={e => setDriver(e.target.value === 'mysql' ? 'mysql' : 'postgres')}>
                        <option value="mysql">MySQL</option><option value="postgres">PostgreSQL</option>
                    </select>
                </label> : <label className={caption}><span>{l('授权插件 ID', 'Plugin ID')}</span>
                    <input name="plugin" required className={field} pattern="[a-z][a-z0-9\-]{0,47}" maxLength={48} placeholder="example" />
                </label>}
            </div>}
            {!db && <label className={caption}>{l('凭证范围', 'Credential scope')}
                <select className={field} value={local ? 'machine' : 'project'} onChange={e => { setMachineWide(e.target.value === 'machine'); setProduction(false) }}>
                    <option value="project">{l('仅此项目', 'Project')}</option>
                    <option value="machine">{l('本机 · 仅限指定插件', 'This Runner · named plugin only')}</option>
                </select>
            </label>}
            {machine && (!local && plugin?.root ? <p className="break-all font-mono text-xs">{root}</p>
                : !local && <div className="flex items-end gap-1">
                <label className={caption + ' flex-1'}><span>{l('项目目录', 'Project folder')}</span>
                    <input className={field} required={!db || mcp} placeholder={db && !mcp ? l('可稍后关联', 'Link later') : undefined} autoCapitalize="none" value={root} onChange={e => setRoot(e.target.value)} maxLength={1024} />
                </label>
                <button type="button" aria-label={l('选择目录', 'Choose folder')} className={button} onClick={() => showPicker(true)}><FolderOpen size={19} /></button>
            </div>)}
            {picker && machine && <FolderPicker machine={machine} close={() => showPicker(false)} select={setRoot} />}
            <div className="grid grid-cols-2 gap-2">
                <label className={caption}><span>{l('别名', 'Alias')}</span><input required className={field} autoCapitalize="none" maxLength={80} value={alias} onChange={e => setAlias(e.target.value)} /></label>
                <label className={caption}><span>{l('环境', 'Environment')}</span><input required className={field} autoCapitalize="none" maxLength={80} value={env} onChange={e => setEnv(e.target.value)} /></label>
            </div>
            {db && <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
                <label className={caption}><span>{l('主机', 'Host')}</span><input className={field} required autoCapitalize="none" maxLength={253} value={host} onChange={e => setHost(e.target.value)} /></label>
                <label className={caption}><span>{l('端口', 'Port')}</span><input className={field} key={driver} name="port" required type="number" min={1} max={65535} defaultValue={driver === 'mysql' ? 3306 : 5432} /></label>
                <label className={caption + ' col-span-2'}><span>{l('数据库名', 'Database')}</span><input className={field} required autoCapitalize="none" maxLength={256} value={database} onChange={e => setDatabase(e.target.value)} /></label>
            </div>}
            {kind !== 'token' && <label className={caption}><span>{l('用户名', 'Username')}</span><input className={field} autoCapitalize="none" required name="username" maxLength={256} /></label>}
        </>}
        <label className={caption}><span>{kind === 'token' ? 'Token' : l('密码', 'Password')}</span>
            <input key={kind} className={field} type="password" required autoComplete="new-password" name="secret" maxLength={8192} />
        </label>
        {!entry && <>
            {(!db || root) && <label className={caption}><span>{l('授权有效期', 'Expires in')}</span>
                <select key={kind} name="days" className={field + ' truncate'} defaultValue="0">
                    {[1, 7, 30, 90].map(day => <option key={day} value={day}>{day + l(' 天', ' days')}</option>)}
                    <option value="0">{db ? l('永久有效', 'Until unlinked') : l('直到撤销', 'Until revoked')}</option>
                </select>
            </label>}
            <div className="flex flex-wrap gap-x-4">
                {!plugin && <label className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={prod} disabled={detected || local} onChange={e => setProduction(e.target.checked)} />{l('生产环境', 'Production')}</label>}
                {db && <label className="flex min-h-10 items-center gap-2"><input key={String(prod)} type="checkbox" name="tls" defaultChecked disabled={prod} />TLS</label>}
                {machine && !local && !prod && (!db || root) && <label className="flex min-h-10 items-center gap-2"><input type="checkbox" name="default" />{l('设为项目默认', 'Project default')}</label>}
            </div>
            {plugin && prod && <p role="alert">{l('此插件不支持生产凭据。', 'Production credentials are not supported here.')}</p>}
            {db && <p className={caption}>{mcp && prod ? l('MCP 不支持生产库。请在「数据库查询」中单独配置。', 'Production is not available to MCP. Use Database queries instead.')
                : prod ? l('仅限只读账号。生产库需指定环境和别名，MCP 不可使用。', 'Read-only account only. Production requires environment and alias. No MCP access.')
                : l('请使用只读账号。此 Runner 的其他项目也可通过 MCP 查询此库。', 'Use a read-only account. Other projects on this Runner can also query this database via MCP.')}</p>}
        </>}
        {invalid && <p role="alert">{l('检查主机、插件 ID、环境和别名。', 'Check host, plugin ID, environment and alias.')}</p>}
        <div className="flex justify-end gap-2">
            <button type="button" className={button} onClick={close}>{l('取消', 'Cancel')}</button>
            <button type="submit" className={primary} disabled={(mcp && (prod || !root.trim())) || (!!plugin && prod)}>
                <ShieldCheck size={16} />
                {sessionRoot && prod ? l('确认关联生产库', 'Link production database')
                    : mcp || sessionRoot ? l('加密保存并关联', 'Encrypt & link')
                    : target ? l('加密保存', 'Encrypt & save')
                    : entry ? l('更新密钥', 'Update secret') : l('加密并授权', 'Encrypt & grant')}
            </button>
        </div>
    </form>
}
