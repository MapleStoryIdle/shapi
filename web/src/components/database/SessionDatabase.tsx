import { useEffect, useState } from 'react'
import { Check, ChevronDown, Database, LoaderCircle, Plus, RefreshCw, ShieldAlert } from 'lucide-react'
import type { DatabaseReply } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { DialogTitle } from '@/components/ui/dialog'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useTranslation } from '@/lib/use-translation'
import { useOptionalToast } from '@/lib/toast-context'
import { useDatabaseProjects } from './useDatabaseProjects'
import { LinkSessionDatabase } from './LinkSessionDatabase'
import { button, DatabaseQuery, type Label } from './DatabaseQuery'

export type SessionDatabaseTarget = {
    api: Pick<ApiClient, 'databaseCall' | 'credentialAction'>
    machineId: string
    cwd: string
}
type Listed = Extract<DatabaseReply, { targets: unknown }>['targets'][number]
type Target = Listed & { binding: NonNullable<Listed['binding']> }
type Environment = { env: string; production: boolean; targets: Target[] }
type Inventory = { groups: Environment[]; selected?: Target }
type State = Inventory | 'loading' | 'error' | 'upgrade'

function inventory(targets: Listed[]): State {
    const groups = new Map<string, Environment>()
    let selected: Target | undefined
    for (const target of targets) {
        const { env, production, binding } = target
        if (!binding) return 'upgrade'
        const item = { ...target, binding }
        const key = JSON.stringify([env, production])
        const group: Environment = groups.get(key) ?? { env, production, targets: [] }
        group.targets.push(item)
        groups.set(key, group)
        if (binding.preferred && !production) selected = item
    }
    return { groups: [...groups.values()].sort((a, b) => Number(a.production) - Number(b.production)), selected }
}

function EnvironmentPicker({ groups, selected, l, choose }: {
    groups: Environment[]; selected?: Target; l: Label; choose: (target?: Target) => void
}) {
    const [group, setGroup] = useState(() => groups.find(g => selected && g.targets.includes(selected)) ?? groups[0])
    const [expanded, expand] = useState(false)
    const open = !selected || expanded
    const multiple = group.targets.length > 1
    const label = (g: Environment) => {
        if (g.production) return g.env === 'prod' ? l('生产', 'Production') : l('生产 · ', 'Production · ') + g.env
        if (g.env === 'dev') return l('开发', 'Dev')
        if (g.env === 'test') return l('测试', 'Test')
        return g.env
    }
    const chooseGroup = (next: Environment) => {
        if (group === next) return
        setGroup(next)
        expand(false)
        // Clicking an environment is explicit. Never choose a production target on load.
        choose(next.targets.length === 1 ? next.targets[0] : next.targets.find(t => t.binding.preferred && !t.production))
    }
    return <div className="space-y-2">
        <div className="flex gap-1 overflow-x-auto rounded-xl bg-[var(--app-secondary-bg)] p-1"
            role="group" aria-label={l('环境', 'Environment')}>
            {groups.map(g => <button type="button" key={JSON.stringify([g.env, g.production])}
                aria-pressed={group === g} title={g.env}
                onClick={e => { chooseGroup(g); e.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }) }}
                className={'flex min-h-10 min-w-max flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-medium transition-colors '
                    + (group === g ? 'bg-[var(--app-bg)] shadow-sm ' : '')
                    + (g.production ? 'text-orange-700 dark:text-orange-400' : group === g ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)]')}>
                {g.production && <ShieldAlert size={15} />}
                <span className="max-w-40 truncate">{label(g)}</span>
                <span className="text-xs tabular-nums opacity-75">{g.targets.length}</span>
            </button>)}
        </div>
        <div className="overflow-hidden rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]">
            {selected && <button type="button" disabled={!multiple} aria-expanded={multiple ? expanded : undefined}
                onClick={() => expand(!expanded)} className="flex min-h-12 w-full items-center gap-2.5 px-3 py-2 text-left text-sm">
                <Database size={17} className={'shrink-0 ' + (selected.production ? 'text-orange-600' : 'text-[var(--app-link)]')} />
                <span className="min-w-0 flex-1 break-all font-mono text-[13px]">{selected.alias}</span>
                {selected.isDefault && <span className="shrink-0 text-xs text-[var(--app-hint)]">{l('默认', 'Default')}</span>}
                {multiple && <ChevronDown size={16} className={'shrink-0 text-[var(--app-hint)] ' + (expanded ? 'rotate-180' : '')} />}
            </button>}
            {!selected && <p className="px-3 pt-3 pb-1 text-xs text-[var(--app-hint)]">{l('选择数据库', 'Choose a database')}</p>}
            {open && <div className="max-h-[32dvh] divide-y divide-[var(--app-divider)] overflow-y-auto overscroll-contain px-3">
                {group.targets.map(t => <button type="button" key={t.binding.id} aria-pressed={selected === t}
                    onClick={() => { choose(t); expand(false) }}
                    className={'flex min-h-11 w-full items-center gap-2 py-2.5 text-left font-mono text-[13px] '
                        + (selected === t ? 'text-[var(--app-link)]' : '')}>
                    <span className="min-w-0 flex-1 break-all">{t.alias}</span>
                    {selected === t && <Check size={16} />}
                </button>)}
            </div>}
        </div>
    </div>
}

export default function SessionDatabase({ api, machineId, cwd, close }: SessionDatabaseTarget & { close: () => void }) {
    const { t, locale } = useTranslation()
    const l: Label = (zh, en) => locale === 'zh-CN' ? zh : en
    const [state, setState] = useState<State>('loading')
    const [linking, setLinking] = useState(false)
    const toast = useOptionalToast()
    const [version, refresh] = useState(0)
    useEffect(() => {
        const controller = new AbortController()
        void api.databaseCall(machineId, cwd, { selector: {}, request: { action: 'list' } }, controller.signal)
            .then(reply => {
                if (!controller.signal.aborted) setState(reply.ok && 'targets' in reply ? inventory(reply.targets) : 'error')
            })
            .catch(() => { if (!controller.signal.aborted) setState('error') })
        return () => controller.abort()
    }, [api, machineId, cwd, version])

    const reload = () => {
        setLinking(false)
        setState('loading')
        refresh(v => v + 1)
    }
    const editor = useDatabaseProjects(api, linking ? machineId : undefined, () => {
        toast?.addToast({ kind: 'success', title: l('已关联到当前目录', 'Database linked to this folder') })
        reload()
    })
    const project = cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd
    const selected = typeof state === 'object' ? state.selected : undefined
    return <BottomDrawer open busy={editor.busy} onOpenChange={open => { if (!open) close() }} inputDialog density="compact"
        desktopClassName="p-3.5 sm:max-w-3xl sm:p-5" bodyClassName="min-w-0 !px-0 space-y-2.5"
        title={t('session.action.database')} header={
            <div className="flex min-h-8 min-w-0 items-center gap-2 pr-11">
                <DialogTitle className="shrink-0 text-base font-semibold">{linking ? l('关联数据库', 'Link database') : t('session.action.database')}</DialogTitle>
                {!linking && <span className="min-w-0 truncate border-l border-[var(--app-divider)] pl-2 text-sm text-[var(--app-hint)]" title={cwd}>{project}</span>}
                {!linking && typeof state === 'object' && <button type="button" className={button + ' ml-auto !px-1'}
                    onClick={() => setLinking(true)}>
                    <Plus size={15} />{l('关联数据库', 'Link database')}</button>}
            </div>
        }>
        {linking && <LinkSessionDatabase editor={editor} cwd={cwd} l={l}
            hasTargets={typeof state === 'object' && state.groups.length > 0}
            cancel={() => setLinking(false)} />}
        <div hidden={linking} className="space-y-2.5">
            {state === 'loading' ? <div role="status" className="flex min-h-36 items-center justify-center text-[var(--app-hint)]">
                <LoaderCircle className="animate-spin" size={20} aria-label={l('加载中', 'Loading')} />
            </div> : typeof state === 'string' || !state.groups.length ? (
                <div className="flex min-h-40 flex-col items-center justify-center gap-2 px-3 text-center text-sm">
                    <Database className="text-[var(--app-hint)]" size={24} />
                    <p role="status">{state === 'error' ? l('无法获取数据库，请检查 Runner 连接', 'Cannot load databases. Check the Runner.')
                        : state === 'upgrade' ? l('请先更新此项目的 Runner', 'Update the Runner for this project first.')
                        : l('当前目录没有可用的数据库', 'No databases available for this folder.')}</p>
                    <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-[var(--app-link)]"
                        onClick={reload}><RefreshCw size={15} />{l('刷新', 'Refresh')}</button>
                </div>
            ) : <>
                <EnvironmentPicker groups={state.groups} selected={selected} l={l} choose={target => setState({ ...state, selected: target })} />
                {selected && <DatabaseQuery key={selected.binding.id} api={api} machineId={machineId} l={l}
                    entry={{ ...selected.binding, alias: selected.alias, env: selected.env, production: selected.production, root: cwd }} />}
            </>}
        </div>
    </BottomDrawer>
}
