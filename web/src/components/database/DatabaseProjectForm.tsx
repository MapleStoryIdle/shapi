import type { ReactNode } from 'react'
import type { DatabaseProject } from '@hapi/protocol/schemas'
import { button, field, type Label } from './DatabaseQuery'
import type { DatabaseConnection } from './useDatabaseProjects'

export function DatabaseProjectForm({ entry, root, current, children, l, save, cancel, submitLabel, allowDefault = true }: {
    entry: DatabaseConnection
    root: string
    current?: DatabaseProject
    children?: ReactNode
    l: Label
    save: (projects: DatabaseProject[]) => Promise<void>
    cancel: () => void
    submitLabel: string
    allowDefault?: boolean
}) {
    const { projects } = entry
    const canKeep = current && (!current.expiresAt || current.expiresAt > Date.now())
    return <form className="space-y-2 py-3" onSubmit={e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const days = form.get('days')
        const link = {
            root: current?.root ?? root, alias: String(form.get('alias')), isDefault: !entry.production && allowDefault && form.has('default'),
            expiresAt: days === 'keep' ? current?.expiresAt ?? null : Number(days) ? Date.now() + Number(days) * 86400000 : null
        }
        void save(current ? projects.map(p => p === current ? link : p) : [...projects, link])
    }}>
        {children}
        <div className="grid grid-cols-2 gap-2">
            <label className="min-w-0 space-y-1 text-xs">{l('项目内别名', 'Project alias')}
                <input className={field} required name="alias" autoCapitalize="none" defaultValue={current?.alias ?? entry.alias} maxLength={80} /></label>
            <label className="min-w-0 space-y-1 text-xs">{l('有效期', 'Expires in')}
                <select className={field} name="days" defaultValue={canKeep ? 'keep' : '0'}>
                    {canKeep && <option value="keep">{l('保持不变', 'Unchanged')}</option>}
                    {[1, 7, 30, 90].map(day => <option key={day} value={day}>{day + l(' 天', ' days')}</option>)}
                    <option value="0">{l('永久有效', 'Until unlinked')}</option>
                </select></label>
        </div>
        <div className="flex flex-wrap items-center justify-end">
            {!entry.production && allowDefault && <label className="mr-auto flex min-h-11 items-center gap-2"><input name="default" type="checkbox"
                defaultChecked={current?.isDefault} />{l('项目默认', 'Project default')}</label>}
            <button type="button" className={button} onClick={cancel}>{l('取消', 'Cancel')}</button>
            <button type="submit" className={button + ' bg-[var(--app-link)] !text-white'}>{submitLabel}</button>
        </div>
    </form>
}
