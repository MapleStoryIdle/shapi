import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import {
    TextApiSettingsSchema, type TextApiSettings as Settings, type TextApiSettingsRequest, type TextApiSettingsResult
} from '@hapi/protocol/schemas'
import { sealTextApiKey } from '@hapi/protocol/textApiKey'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useMachines } from '@/hooks/queries/useMachines'
import { useRecentPaths } from '@/hooks/useRecentPaths'
import { useTranslation } from '@/lib/use-translation'
import type { Machine } from '@/types/api'

type Profile = Extract<TextApiSettingsResult, { settings: Settings }>
type Custom = Extract<Settings, { provider: 'openai-compatible' }>
const tasks = ['optimize', 'predict', 'daily', 'summary', 'handoff', 'plan'] as const
const field = 'ios-form-control h-11 w-full min-w-0 px-3 text-base font-normal text-[var(--app-fg)]'
const label = 'block space-y-1 text-sm font-medium'
const machineName = (machine: Machine) => machine.metadata?.displayName || machine.metadata?.host || machine.id

export function TextApiSettings({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    return <>
        <button type="button" onClick={() => setOpen(true)}
            className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--app-subtle-bg)]">
            {t('textApi.title')} <span aria-hidden="true" className="text-[var(--app-hint)]">›</span>
        </button>
        {open ? <MachinePicker api={api} close={() => setOpen(false)} /> : null}
    </>
}

function MachinePicker({ api, close }: { api: ApiClient; close: () => void }) {
    const { t } = useTranslation()
    const { machines, isLoading, refetch } = useMachines(api, true)
    const { getLastUsedMachineId } = useRecentPaths()
    const [selected, select] = useState<string>()
    useEffect(() => {
        if (selected) return
        const last = getLastUsedMachineId()
        const online = machines.filter(machine => machine.active)
        select((online.find(machine => machine.id === last) ?? online[0])?.id)
    }, [selected, machines, getLastUsedMachineId])
    const machine = machines.find(item => item.id === selected)
    if (!machine) return <BottomDrawer open title={t('textApi.title')} onOpenChange={close} desktopClassName="max-w-md" inputDialog>
        {isLoading || (!selected && machines.some(item => item.active)) ? t('loading') : <div className="space-y-3">
            {selected && machines.some(item => item.active) ? <Button variant="outline" onClick={() => select(undefined)}>{t('textApi.switchMachine')}</Button> : null}
            <p>{t('textApi.runner_offline')}</p>
            <Button variant="secondary" onClick={() => void refetch()}>{t('textApi.retry')}</Button>
        </div>}
    </BottomDrawer>
    return <Editor key={machine.id} api={api} machine={machine} machines={machines} select={select} close={close} />
}

function Editor({ api, machine, machines, select, close }: {
    api: ApiClient; machine: Machine; machines: Machine[]; select: (id: string) => void; close: () => void
}) {
    const { t } = useTranslation()
    const [saved, setSaved] = useState<Profile>()
    const [draft, setDraft] = useState<Settings>()
    const [noKey, setNoKey] = useState(false)
    const [busy, setBusy] = useState<TextApiSettingsRequest['action'] | null>('get')
    const [error, setError] = useState('')
    const [message, setMessage] = useState('')
    const [reload, setReload] = useState(0)
    const keyField = useRef<HTMLInputElement>(null)
    const controller = useRef<AbortController | null>(null)

    function populate(profile: Profile) {
        setSaved(profile)
        setDraft(profile.settings)
        setNoKey(profile.settings.provider !== 'magpie' && !profile.hasKey)
        if (keyField.current) keyField.current.value = ''
    }

    useEffect(() => {
        const request = new AbortController()
        controller.current = request
        setBusy('get')
        setError('')
        setMessage('')
        setDraft(undefined)
        void api.textApiSettings(machine.id, { action: 'get' }, request.signal).then(result => {
            if (request.signal.aborted) return
            if ('settings' in result) populate(result)
            else setError('code' in result ? result.code : 'failed')
        }).catch(() => {
            if (!request.signal.aborted) setError('failed')
        }).finally(() => {
            if (!request.signal.aborted) setBusy(null)
        })
        return () => request.abort()
    }, [api, machine.id, reload])

    function change(settings: Settings) {
        setDraft(settings)
        setMessage('')
        setError('')
    }

    function switchProvider(provider: Settings['provider']) {
        if (provider === draft?.provider || !saved) return
        setNoKey(provider === saved.settings.provider && !saved.hasKey)
        change(provider === saved.settings.provider ? saved.settings : provider === 'magpie'
            ? TextApiSettingsSchema.parse({ provider })
            : { provider, baseUrl: '', protocol: 'chat-completions', model: '', stream: true })
    }

    const canKeep = Boolean(saved?.hasKey && saved.settings.provider === 'openai-compatible'
        && draft?.provider === 'openai-compatible' && saved.settings.baseUrl === draft.baseUrl.trim()
        && saved.settings.protocol === draft.protocol)

    async function submit(action: 'test' | 'save') {
        const signal = controller.current?.signal
        if (!saved || !draft || busy || !signal || !machine.active) return
        setError('')
        setMessage('')
        const parsed = TextApiSettingsSchema.safeParse(draft)
        if (!parsed.success) {
            const first = parsed.error.issues[0]?.path[0]
            setError(first === 'baseUrl' ? 'badUrl' : first === 'models' ? 'badOverride' : 'badModel')
            return
        }
        const settings = parsed.data
        setBusy(action)
        try {
            let credential: Exclude<TextApiSettingsRequest, { action: 'get' }>['credential'] = 'none'
            if (settings.provider === 'openai-compatible' && !noKey) {
                const key = keyField.current?.value.trim()
                if (key) {
                    if (!globalThis.crypto?.subtle) return setError('secure')
                    if (!/^[\x20-\x7e]+$/.test(key)) return setError('badKey')
                    credential = await sealTextApiKey(key, saved.publicKey, settings, saved.revision)
                } else if (canKeep) credential = 'keep'
                else return setError('missingKey')
            }
            if (signal.aborted) return
            const result = await api.textApiSettings(machine.id, { action, settings, credential, revision: saved.revision }, signal)
            if (signal.aborted) return
            if ('code' in result) setError(result.code)
            else if ('elapsedMs' in result) setMessage(t('textApi.connected', { ms: result.elapsedMs }))
            else {
                populate(result)
                setMessage(t('textApi.saved', { machine: machineName(machine) }))
            }
        } catch {
            if (!signal.aborted) setError('failed')
        } finally {
            if (!signal.aborted) setBusy(null)
        }
    }

    const retry = error && (!draft || error === 'settings_changed')
    const status = !machine.active ? t('textApi.runner_offline')
        : error ? t((error.startsWith('text_api_') ? 'promptAssist.' : 'textApi.') + error) : message
    return <BottomDrawer open title={t('textApi.title')} inputDialog desktopClassName="max-w-md"
        subtitle={machines.length === 1 ? machineName(machine) : undefined}
        busy={busy === 'save'} onOpenChange={open => { if (!open) close() }}
        footer={draft || error ? <div className="space-y-3">
            {status ? <div role={error ? 'alert' : 'status'} className={error || !machine.active ? 'text-sm text-red-500' : 'text-sm text-emerald-600 dark:text-emerald-400'}>{status}</div> : null}
            {retry ? <Button className="h-11 w-full" onClick={() => setReload(n => n + 1)}>{t('textApi.retry')}</Button>
                : <div className="grid grid-cols-2 gap-3">
                    <Button className="h-11" variant="secondary" disabled={!!busy || !machine.active} onClick={() => void submit('test')}>
                        {t(busy === 'test' ? 'textApi.testing' : 'textApi.test')}
                    </Button>
                    <Button className="h-11" disabled={!!busy || !machine.active} onClick={() => void submit('save')}>
                        {t(busy === 'save' ? 'textApi.saving' : 'button.save')}
                    </Button>
                </div>}
        </div> : null}>
        <fieldset disabled={!!busy} className="min-w-0 space-y-4 pb-1">
            {machines.length > 1 ? <label className={label}><span>{t('textApi.machine')}</span>
                <select className={field} value={machine.id} onChange={event => select(event.target.value)}>
                    {machines.map(item => <option key={item.id} value={item.id} disabled={!item.active}>
                        {machineName(item)}{item.active ? '' : ' · ' + t('misc.offline')}
                    </option>)}
                </select>
            </label> : null}
            {busy === 'get' ? <p className="text-sm text-[var(--app-hint)]">{t('loading')}</p> : null}
            {draft ? <>
                <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--app-secondary-bg)] p-1">
                    {(['magpie', 'openai-compatible'] as const).map(provider =>
                        <button key={provider} type="button" aria-pressed={draft.provider === provider}
                            onClick={() => switchProvider(provider)}
                            className="h-10 rounded-lg text-sm font-medium text-[var(--app-hint)] aria-pressed:bg-[var(--app-bg)] aria-pressed:text-[var(--app-fg)] aria-pressed:shadow-sm">
                            {t(provider === 'magpie' ? 'textApi.magpie' : 'textApi.custom')}
                        </button>)}
                </div>
                {draft.provider === 'magpie' && saved?.settings.provider === 'openai-compatible'
                    ? <p className="text-sm text-[var(--app-hint)]">{t('textApi.replaceCustom')}</p> : null}
                {draft.provider === 'openai-compatible' ? <>
                    <label className={label}><span>{t('textApi.baseUrl')}</span>
                        <input type="url" autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={2048}
                            className={field} placeholder="https://api.example.com/v1" value={draft.baseUrl}
                            onChange={event => change({ ...draft, baseUrl: event.target.value })} />
                    </label>
                    <label className={label}><span>{t('textApi.protocol')}</span>
                        <select className={field} value={draft.protocol}
                            onChange={event => change({ ...draft, protocol: event.target.value as Custom['protocol'] })}>
                            <option value="chat-completions">Chat Completions</option>
                            <option value="responses">Responses</option>
                        </select>
                    </label>
                    <div className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                            <label className="font-medium" htmlFor="text-api-key">API Key</label>
                            <label className="flex min-h-8 items-center gap-2">
                                <input type="checkbox" className="size-4" checked={noKey}
                                    onChange={event => { setNoKey(event.target.checked); change(draft) }} />
                                {t('textApi.noKey')}
                            </label>
                        </div>
                        {!noKey ? <input key={draft.protocol + ':' + draft.baseUrl} ref={keyField} id="text-api-key"
                            type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false}
                            className={field} maxLength={16384} placeholder={t(canKeep ? 'textApi.keep' : 'textApi.enter')}
                            onChange={() => change(draft)} /> : null}
                    </div>
                </> : null}
                <label className={label}><span>{t('textApi.model')}</span>
                    <input className={field} value={draft.model} maxLength={128} autoComplete="off" autoCapitalize="none"
                        spellCheck={false} placeholder={t('textApi.modelHint')} onChange={event => change({ ...draft, model: event.target.value })} />
                </label>
                <details className="group border-t border-[var(--app-divider)]">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between text-sm font-medium">
                        {t('textApi.advanced')}<ChevronDown className="size-4 text-[var(--app-hint)] group-open:rotate-180" />
                    </summary>
                    <div className="space-y-3">
                        <label className="flex min-h-10 items-center justify-between text-sm">{t('textApi.stream')}
                            <input className="size-5" type="checkbox" checked={draft.stream}
                                onChange={event => change({ ...draft, stream: event.target.checked })} />
                        </label>
                        <label className={label}><span>{t('textApi.effort')}</span>
                            <select className={field} value={draft.effort ?? ''}
                                onChange={event => change({ ...draft, effort: event.target.value as Settings['effort'] || undefined })}>
                                <option value="">{t('textApi.auto')}</option>
                                {['low', 'medium', 'high', 'xhigh'].map(level => <option key={level} value={level}>{t('textApi.' + level)}</option>)}
                            </select>
                        </label>
                        {tasks.map(kind => <label key={kind} className="flex items-center gap-3 text-sm">
                            <span className="w-24 shrink-0">{t('textApi.' + kind)}</span>
                            <input className={field} maxLength={128} autoComplete="off" spellCheck={false} autoCapitalize="none"
                                placeholder={kind === 'plan' && draft.provider === 'magpie' ? t('textApi.planner') : draft.model || t('textApi.model')}
                                value={draft.models?.[kind] ?? ''} onChange={event => {
                                    const models = { ...draft.models, [kind]: event.target.value }
                                    if (!event.target.value) delete models[kind]
                                    change({ ...draft, models: Object.keys(models).length ? models : undefined })
                                }} />
                        </label>)}
                    </div>
                </details>
            </> : null}
        </fieldset>
    </BottomDrawer>
}
