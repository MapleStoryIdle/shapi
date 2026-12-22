import { EmptyState, ErrorNotice, ListSkeleton } from '@/components/ui/Feedback'
import { StatusLabel } from '@/components/ui/StatusLabel'
import { primary } from '@/components/ui/FormControls'
import { RunnerSelect } from '@/components/RunnerSelect'
import { useState } from 'react'
import { CredentialEditor } from '@/components/CredentialEditor'
import { ChevronDown, Database, FolderOpen, Plus, RefreshCw } from 'lucide-react'
import { DatabaseQuery, field, button, muted, type Label } from '@/components/database/DatabaseQuery'
import { DatabaseProjectForm } from '@/components/database/DatabaseProjectForm'
import type { DatabaseProject } from '@hapi/protocol/schemas'
import { DirectoryPickerDrawer } from '@/components/DirectoryPickerDrawer'
import { projectError, useDatabaseProjects, type DatabaseConnection } from '@/components/database/useDatabaseProjects'
import type { Machine } from '@/types/api'
import { PluginPage, pluginPanel, usePluginPane } from '@/components/PluginLayout'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

function Projects({ entry, machine, l, save, busy }: {
    entry: DatabaseConnection; machine: Machine; l: Label; save: (projects: DatabaseProject[]) => Promise<void>; busy: boolean
}) {
    const { api } = useAppContext()
    const [remove, setRemove] = useState<DatabaseProject>()
    const [editor, edit] = useState<DatabaseProject | 'new'>()
    const [root, setRoot] = useState('')
    const [picker, showPicker] = useState(false)
    const [selected, select] = useState('')
    const current = editor === 'new' ? undefined : editor
    const { projects } = entry
    usePluginPane(editor || selected ? () => { if (!busy) { edit(undefined); select('') } } : undefined, true)

    return <div className="divide-y divide-[var(--app-divider)] border-t border-[var(--app-divider)] px-3 text-sm">
        {projects.map(project => {
            const expired = project.expiresAt !== null && project.expiresAt <= Date.now()
            return <div key={project.root} className="space-y-1 pt-3 pb-1">
                <p className="select-text break-all font-mono text-[13px]">{project.root}</p>
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-[var(--app-hint)]">
                    {project.alias !== entry.alias && <span className="break-all">{project.alias}</span>}
                    {project.isDefault && <span className="text-[var(--app-link)]">{l('默认', 'Default')}</span>}
                    {expired ? <StatusLabel tone="error">{l('已过期', 'Expired')}</StatusLabel>
                        : <span>{project.expiresAt ? new Date(project.expiresAt).toLocaleDateString() + l(' 到期', ' expiry') : l('永久有效', 'Until unlinked')}</span>}
                </div>
                <div className="flex items-center justify-end">
                    <button type="button" className={button + ' mr-auto !px-1 !text-red-500'}
                        onClick={() => setRemove(project)}>{l('取消关联', 'Unlink')}</button>
                    <button type="button" className={button} onClick={() => { edit(project); select('') }}>{l('编辑', 'Edit')}</button>
                    <button type="button" className={button + ' !pr-1'} disabled={expired} aria-expanded={selected === project.root}
                        onClick={() => { select(selected === project.root ? '' : project.root); edit(undefined) }}>
                        {selected === project.root ? l('收起查询', 'Close query') : l('打开查询', 'Open query')}</button>
                </div>
                {selected === project.root && <div className="space-y-2 pb-2">
                    <DatabaseQuery api={api} entry={{ ...entry, ...project }} machineId={machine.id} l={l} />
                </div>}
            </div>
        })}
        {!editor ? <button type="button" disabled={projects.length >= 24} className={button + ' w-full'}
            onClick={() => { setRoot(''); edit('new'); select('') }}><Plus size={15} />{l('关联项目', 'Link project')}</button>
        : <DatabaseProjectForm key={current?.root ?? 'new'} entry={entry} root={root} current={current} l={l}
            save={save} cancel={() => edit(undefined)} submitLabel={l('保存', 'Save')}>
            {current ? <p className="break-all font-mono text-xs">{current.root}</p> : <div className="flex items-center">
                <input className={field} required value={root} maxLength={1024} autoCapitalize="none" autoComplete="off"
                    placeholder={l('项目目录', 'Project folder')} aria-label={l('项目目录', 'Project folder')} onChange={e => setRoot(e.target.value)} />
                <button type="button" className={button} aria-label={l('选择目录', 'Choose folder')} onClick={() => showPicker(true)}><FolderOpen size={18} /></button>
                {picker && <DirectoryPickerDrawer open onOpenChange={showPicker} api={api} machines={[machine]} machinesLoading={false}
                    initialMachineId={machine.id} onSelect={(id, directory) => { if (id === machine.id) setRoot(directory) }} />}
            </div>}
        </DatabaseProjectForm>}
        {remove && <ConfirmDialog isOpen destructive title={l('仅取消此项目的关联？', 'Unlink this project only?')}
            description={entry.alias + ' · ' + entry.env + ' · ' + remove.root}
            confirmLabel={l('确认取消关联', 'Confirm unlink')} confirmingLabel="…" isPending={busy}
            onClose={() => setRemove(undefined)} onConfirm={() => save(projects.filter(p => p !== remove))} />}
    </div>
}

function Picker({ machine, l }: { machine: Machine; l: Label }) {
    const { api } = useAppContext()
    const { entries, revision, id, select, failed, busy, save, saveConnection, refresh } = useDatabaseProjects(api, machine.id)
    const [editor, edit] = useState<DatabaseConnection | 'new'>()
    const [search, setSearch] = useState('')
    const term = search.trim().toLowerCase()
    const visible = !term ? entries : entries?.filter(e =>
        [e.alias, e.env, e.driver, ...e.projects.flatMap(p => [p.alias, p.root])].some(value => value.toLowerCase().includes(term)))
    const secure = !!globalThis.crypto?.subtle
    const close = () => { edit(undefined); select(id) }
    usePluginPane(editor ? () => { if (!busy) close() } : undefined)
    return <fieldset disabled={busy} className="min-w-0 space-y-2">
        <div className="flex items-center justify-between text-sm font-medium">
            <span>{l('数据库', 'Databases')}{entries && ' · ' + entries.length}</span>
            <button type="button" className={button + ' ml-auto'} aria-label={l('刷新', 'Refresh')}
                onClick={() => { edit(undefined); refresh() }}><RefreshCw size={16} /></button>
            {entries && !editor && <button type="button" className={primary} disabled={!secure}
                onClick={() => { select(''); edit('new') }}><Plus size={16} />{l('新增连接', 'Add connection')}</button>}
        </div>
        {failed === 'load' && <ErrorNotice>{projectError(failed, l)}</ErrorNotice>}
        {!entries && busy && <ListSkeleton label={l('加载中', 'Loading')} />}
        {!editor && entries && (entries.length > 3 || search) && <input type="search" className={field}
            value={search} onChange={e => setSearch(e.target.value)} aria-label={l('搜索连接', 'Search connections')}
            placeholder={l('别名、环境或项目目录', 'Alias, environment or project')} />}
        {!editor && !busy && visible?.length === 0 && <EmptyState>{term ? l('没有匹配的连接', 'No matching connections') : l('暂无数据库连接', 'No connections yet')}</EmptyState>}
        {!secure && <p className={muted}>{l('配置连接需要 HTTPS。', 'Use HTTPS to configure connections.')}</p>}
        {editor && <>
            <CredentialEditor machine={machine} target="database" l={l} entry={editor === 'new' ? undefined : editor}
                close={close} save={async input => {
                    if ((input.kind === 'database' || input.kind === 'rotate') && await saveConnection(input)) {
                        if (editor === 'new') setSearch('')
                        edit(undefined)
                    }
                }} />
            {failed && <p role="alert" className="text-sm text-red-500">{projectError(failed, l)}</p>}
        </>}
        {!editor && visible?.map(entry => {
            const open = entry.id === id
            return <section key={entry.id} className={pluginPanel + ' min-w-0 overflow-hidden'}>
                <button type="button" aria-expanded={open} className="flex w-full items-center gap-3 p-3 text-left"
                    onClick={() => select(open ? '' : entry.id)}>
                    <span className="rounded-xl bg-[var(--app-secondary-bg)] p-2.5 text-[var(--app-link)]"><Database size={18} /></span>
                    <span className="min-w-0 flex-1">
                        <strong className={'block text-sm font-medium ' + (open ? 'break-all' : 'truncate')} title={entry.alias}>{entry.alias}</strong>
                        <span className="block pt-1 text-xs text-[var(--app-hint)]">{entry.driver === 'mysql' ? 'MySQL' : 'PostgreSQL'} · {l('关联 ' + entry.projects.length + ' 个项目', entry.projects.length + (entry.projects.length === 1 ? ' linked project' : ' linked projects'))}</span>
                    </span>
                    <StatusLabel tone={entry.production ? 'warning' : 'muted'} className="max-w-[38%]">
                        <span className="truncate">{entry.production && l('生产 · ', 'Production · ')}{entry.env}</span>
                    </StatusLabel>
                    <ChevronDown size={16} className={'text-[var(--app-hint)] ' + (open ? 'rotate-180' : '')} />
                </button>
                {open && <>
                    <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
                        <StatusLabel tone="active">{l('只读查询', 'Read-only queries')}</StatusLabel>
                        {!entry.projects.length && <span className="text-xs text-[var(--app-hint)]">{l('先关联项目再测试连接', 'Link a project to test this connection')}</span>}
                    </div>
                    <Projects key={revision} entry={entry} machine={machine} l={l} busy={busy} save={save} />
                    <button type="button" className={button + ' w-full'} disabled={!secure}
                        onClick={() => { select(entry.id); edit(entry) }}>{l('修改密码', 'Change password')}</button>
                </>}
                {open && failed && <p className="p-3 text-sm text-red-500" role="alert">
                    {projectError(failed, l)}</p>}
            </section>
        })}
    </fieldset>
}

export default function DatabasePage() {
    const { api, baseUrl, user } = useAppContext()
    const { locale, t } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const { machines, isLoading } = useMachines(api, true)
    const [selected, setSelected] = useState('')
    const online = machines.filter(m => m.active)
    const machine = selected ? online.find(m => m.id === selected) : online.length === 1 ? online[0] : undefined
    return <PluginPage title={t('plugins.database')}>
        <RunnerSelect machines={online} value={machine?.id ?? ''} onChange={setSelected} loading={isLoading} />
        {machine && <Picker key={JSON.stringify([baseUrl, user?.workspaceId, user?.id, machine.id])} machine={machine} l={l} />}
    </PluginPage>
}
