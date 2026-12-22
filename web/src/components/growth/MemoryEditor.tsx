import { RunnerSelect } from '@/components/RunnerSelect'
import { useState } from 'react'
import { MemoryLifetimeSchema, type MemoryLifetime, GrowthTextSchema, MemoryPathSchema, MemoryScopeSchema, MemoryLevelSchema, type GrowthAction, type GrowthProject, type MemoryScope } from '@hapi/protocol/schemas'
import { useMachines } from '@/hooks/queries/useMachines'
import { useSessions } from '@/hooks/queries/useSessions'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { fieldClass, hintClass } from '@/components/ui/SectionPanel'
import { Button } from '@/components/ui/button'

export function ScopePicker({ value, change, globalOnly, session = true }: {
    value: MemoryScope; change: (value: MemoryScope) => void; globalOnly?: boolean; session?: boolean
}) {
    const { t } = useTranslation()
    return <select className={fieldClass + ' truncate'} aria-label={t('growth.scope')} disabled={globalOnly}
        value={value} onChange={event => change(MemoryScopeSchema.parse(event.target.value))}>
        {value === 'repository' && <option value="repository">{t('growth.scope.repository')}</option>}
        {MemoryLevelSchema.options.filter(level => session || level !== 'session').map(item => <option key={item} value={item}>{t('growth.scope.' + item)}</option>)}
    </select>
}

export function LifetimePicker({ value, change, topic, setTopic }: {
    value: MemoryLifetime; change: (value: MemoryLifetime) => void; topic: string; setTopic: (value: string) => void
}) {
    const { t } = useTranslation()
    return <div className="flex min-w-0 gap-2">
        <select aria-label={t('growth.lifetime')} value={value} className={fieldClass + ' max-w-[42%]'}
            onChange={event => change(MemoryLifetimeSchema.parse(event.target.value))}>
            {MemoryLifetimeSchema.options.map(v => <option key={v} value={v}>{t('growth.life.' + v)}</option>)}
        </select>
        <input className={fieldClass + ' min-w-0 flex-1'} maxLength={40} value={topic}
            aria-label={t('growth.topic')} placeholder={t('growth.topic')} onChange={event => setTopic(event.target.value)} />
    </div>
}

export function MemoryEditor({ project, busy, save, close }: {
    project?: GrowthProject; busy: boolean; save: (input: GrowthAction) => void; close: () => void
}) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const [scope, setScope] = useState<MemoryScope>('project')
    const global = scope === 'global'
    const { machines } = useMachines(api, !global)
    const { sessions } = useSessions(global ? null : api, { live: false })
    const online = machines.filter(machine => machine.active)
    const [selected, setSelected] = useState(project?.machineId ?? '')
    const [sessionId, selectSession] = useState('')
    const [path, setPath] = useState(project?.path ?? '')
    const [lifetime, setLifetime] = useState<MemoryLifetime>('permanent')
    const [topic, setTopic] = useState('')
    const [text, change] = useState('')
    const machineId = selected || (online.length === 1 ? online[0].id : '')
    const valid = GrowthTextSchema.safeParse(text).success
    const selectedSession = sessions.find(s => s.id === sessionId && s.metadata?.machineId === machineId)
    const session = scope === 'session'
    const targetPath = session ? selectedSession?.metadata?.path ?? '' : path.trim()
    const ready = global || (online.some(machine => machine.id === machineId) && MemoryPathSchema.safeParse(targetPath).success)
    const paths = [...new Set(sessions.flatMap(({ metadata }) =>
        metadata?.machineId === machineId && metadata.path ? [metadata.path] : []))]
    return <form className="grid min-w-0 gap-2 border-b border-[var(--app-divider)] p-3" onSubmit={event => {
        event.preventDefault()
        if (valid && ready && !busy) save({ action: 'remember', scope, text: text.trim(),
            ...(lifetime !== 'permanent' && { lifetime }), ...(topic.trim() && { topic: topic.trim() }),
            ...(session && { sessionId }), ...(!global ? { project: { machineId, path: targetPath } } : {}) })
    }}>
        <div className="flex min-w-0 gap-2">
            <ScopePicker value={scope} change={setScope} />
            {!global && <RunnerSelect machines={online} label={t('openViking.machine')} value={machineId}
                empty={t(online.length ? 'openViking.machine' : 'skills.noOnlineRunners')}
                onChange={id => { setSelected(id); setPath(''); selectSession('') }} />}
        </div>
        {session && <select className={fieldClass} value={selectedSession?.id ?? ''} aria-label={t('growth.scope.session')}
            onChange={e => selectSession(e.target.value)}>
            <option value="">{t('growth.chooseSession')}</option>
            {sessions.filter(s => s.metadata?.machineId === machineId && s.metadata.path).map(s =>
                <option key={s.id} value={s.id}>{s.metadata?.name || s.metadata?.path} · {s.id.slice(0, 8)}</option>)}
        </select>}
        {!global && !session && <>
            <input list="growth-recent-paths" className={fieldClass} value={path} maxLength={512} autoComplete="off"
                placeholder={t('growth.path')} aria-label={t('growth.path')} onChange={event => setPath(event.target.value)} />
            <datalist id="growth-recent-paths">{paths.slice(0, 50).map(path => <option key={path} value={path} />)}</datalist>
        </>}
        <LifetimePicker value={lifetime} change={setLifetime} topic={topic} setTopic={setTopic} />
        <textarea className={fieldClass} value={text} maxLength={200} rows={3} aria-label={t('growth.add')}
            placeholder={t('growth.invalid')} onChange={event => change(event.target.value)} />
        {!!text && !valid && <p role="alert" className={hintClass}>{t('growth.invalid')}</p>}
        <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>{t('button.cancel')}</Button>
            <Button disabled={!ready || !valid || busy}>{t('growth.approve')}</Button>
        </div>
    </form>
}
