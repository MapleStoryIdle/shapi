import { lazy, Suspense, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { button, field, muted, type Label } from './DatabaseQuery'
import { DatabaseProjectForm } from './DatabaseProjectForm'
import { projectError, type useDatabaseProjects } from './useDatabaseProjects'

const Editor = lazy(() => import('@/components/CredentialEditor').then(m => ({ default: m.CredentialEditor })))

export function LinkSessionDatabase({ editor, cwd, l, hasTargets, cancel }: {
    editor: ReturnType<typeof useDatabaseProjects>
    cwd: string
    l: Label
    hasTargets: boolean
    cancel: () => void
}) {
    const { entries, id, select, failed, busy, save, saveConnection, refresh } = editor
    const [creating, setCreating] = useState(false)
    const counts = new Map<string, number>()
    const options = entries?.map(entry => {
        const name = [entry.alias, entry.env, entry.driver === 'mysql' ? 'MySQL' : 'PostgreSQL'].join(' · ')
        counts.set(name, (counts.get(name) ?? 0) + 1)
        const current = entry.projects.find(p => p.root === cwd)
        const expired = current?.expiresAt != null && current.expiresAt <= Date.now()
        const full = !current && entry.projects.length >= 24
        return { entry, name, current, expired, full, disabled: full || (!!current && !expired) }
    }) ?? []
    const choice = options.find(o => !o.disabled && o.entry.id === id)
    const inherited = hasTargets && !options.some(o => o.current)
    const allowDefault = !options.some(o => o.current?.isDefault && o !== choice)

    return <fieldset disabled={busy} className="min-w-0 space-y-2">
        <p className="break-all font-mono text-[13px]">{cwd}</p>
        {!entries && !failed && <p role="status" className={muted}>{l('加载中', 'Loading')}</p>}
        {entries && inherited && <p className="text-sm text-orange-600">{l('关联后，此目录不再继承上级目录的数据库。', 'Linking here stops inheritance from the parent folder.')}</p>}
        {entries && !creating && options.length > 0 && (
            <select className={field + ' truncate'} aria-label={l('已有数据库', 'Existing database')} value={id}
                onChange={e => select(e.target.value)}>
                <option disabled value="">{l('选择已有数据库', 'Choose an existing database')}</option>
                {options.map(({ entry, name, current, expired, full, disabled }) => <option key={entry.id} value={entry.id} disabled={disabled}>
                    {entry.production && l('生产 · ', 'Production · ')}{name}
                    {counts.get(name) !== 1 && ' · ' + [entry.projects[0]?.root, entry.id.slice(0, 8)].filter(Boolean).join(' · ')}
                    {current ? (expired ? l('（已过期）', ' (Expired)') : l('（已关联）', ' (Linked)')) : full ? l('（关联已满）', ' (Limit reached)') : ''}
                </option>)}
            </select>
        )}
        {creating && entries ? <Suspense fallback={<p role="status">{l('加载中…', 'Loading…')}</p>}>
            <Editor key={cwd} target="database" sessionRoot={cwd} l={l} close={() => { select(''); setCreating(false) }}
                save={input => {
                    if (input.kind === 'database' && input.projects.length === 1 && input.projects[0].root === cwd) {
                        void saveConnection(input)
                    }
                }} />
        </Suspense> : choice ? <DatabaseProjectForm key={id} entry={choice.entry} root={cwd} current={choice.current}
            l={l} allowDefault={allowDefault} save={save} cancel={cancel}
            submitLabel={busy ? l('保存中…', 'Saving…') : choice.entry.production ? l('确认关联生产库', 'Link production database')
                : choice.expired ? l('重新关联', 'Relink') : l('确认关联', 'Confirm link')} />
            : <div className="flex items-center justify-between">
                {entries && (globalThis.crypto?.subtle
                    ? <button type="button" className={button} onClick={() => setCreating(true)}><Plus size={15} />{l('新增连接', 'Add connection')}</button>
                    : <span className={muted}>{l('新增连接需要 HTTPS。', 'Use HTTPS to add a connection.')}</span>)}
                <button type="button" className={button} onClick={cancel}>{l('取消', 'Cancel')}</button>
            </div>}
        {failed && <div className="flex items-center gap-2">
            <p role="alert" className="flex-1 text-sm text-red-500">{projectError(failed, l)}</p>
            <button type="button" className={button} onClick={refresh}><RefreshCw size={15} />{l('刷新', 'Refresh')}</button>
        </div>}
    </fieldset>
}
