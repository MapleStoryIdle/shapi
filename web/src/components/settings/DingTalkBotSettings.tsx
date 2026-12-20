import { useEffect, useState, type FormEvent } from 'react'
import type { DingTalkBotsResponse, DingTalkBotSummary, DingTalkLinkedSession } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'

type Draft = { id: string; name: string; secret: string; isNew: boolean }

export function DingTalkBotSettings({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [data, setData] = useState<DingTalkBotsResponse | null>(null)
    const [draft, setDraft] = useState<Draft | null>(null)
    const [removing, setRemoving] = useState<DingTalkBotSummary | null>(null)
    const [unbinding, setUnbinding] = useState<DingTalkLinkedSession | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<'generic' | 'conflict' | 'limit' | null>(null)

    useEffect(() => {
        if (!open) return
        let active = true
        setBusy(true)
        setError(null)
        void api.getDingTalkBots().then(result => { if (active) setData(result) })
            .catch(() => { if (active) setError('generic') }).finally(() => { if (active) setBusy(false) })
        return () => { active = false }
    }, [api, open])

    const apply = async (action: 'save' | 'delete' | 'check' | 'unbind') => {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
            let result: DingTalkBotsResponse
            if (action === 'save' && draft) {
                const name = draft.name.trim()
                const clientSecret = draft.secret.trim()
                result = draft.isNew
                    ? await api.addDingTalkBot({ clientId: draft.id.trim(), name, clientSecret })
                    : await api.updateDingTalkBot(draft.id, { name, ...(clientSecret ? { clientSecret } : {}) })
                setDraft(null)
            } else if (action === 'delete' && removing) {
                result = await api.deleteDingTalkBot(removing.id)
                setRemoving(null)
            } else if (action === 'unbind' && unbinding) {
                result = await api.unbindDingTalkFromSettings(unbinding.bindingId)
                setUnbinding(null)
            } else result = await api.getDingTalkBots()
            setData(result)
        } catch (cause) {
            const code = cause instanceof ApiError ? cause.code : undefined
            setError(code === 'dingtalk_bot_conflict' ? 'conflict' : code === 'dingtalk_bot_limit' ? 'limit' : 'generic')
        } finally {
            setBusy(false)
        }
    }
    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void apply('save')
    }

    const inputClass = 'ios-form-control h-11 w-full px-3 text-base'
    return <>
        <button type="button" onClick={() => { setData(null); setOpen(true) }}
            className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--app-subtle-bg)]">
            {t('settings.dingtalk.title')}
            <span aria-hidden="true" className="text-[var(--app-hint)]">›</span>
        </button>
        {open ? <BottomDrawer open title={t('settings.dingtalk.title')} desktopClassName="max-w-md" inputDialog={Boolean(draft)} busy={busy}
            onOpenChange={next => {
                if (!next && !busy) { setOpen(false); setDraft(null); setRemoving(null); setUnbinding(null) }
            }}>
            <div className="space-y-4 text-sm">
                {data && !data.canManage ? <p>{t('settings.dingtalk.workspaceRequired')}</p> : null}
                {data?.canManage ? <>
                    {data.bots.length ? <ul className="divide-y divide-[var(--app-divider)]">
                        {data.bots.map(bot => <li key={bot.id} className="flex items-center justify-between gap-2 py-2">
                            <span className="min-w-0 break-all">{bot.name} <span className="text-xs text-[var(--app-hint)]">
                                {t(bot.connected ? 'settings.dingtalk.connected' : 'settings.dingtalk.offline')}
                            </span></span>
                            <div className="flex shrink-0 gap-1">
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => {
                                    setRemoving(null); setUnbinding(null); setDraft({ id: bot.id, name: bot.name, secret: '', isNew: false })
                                }}>{t('settings.dingtalk.edit')}</Button>
                                <Button type="button" variant="secondary" disabled={busy} onClick={() => {
                                    setDraft(null); setUnbinding(null); setRemoving(bot)
                                }}>{t('settings.dingtalk.remove')}</Button>
                            </div>
                        </li>)}
                    </ul> : null}
                    {removing ? <div className="space-y-2">
                        <p>{removing.name} — {t('settings.dingtalk.removeNotice')}</p>
                        <div className="flex gap-2">
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => setRemoving(null)}>{t('button.cancel')}</Button>
                            <Button type="button" disabled={busy} onClick={() => void apply('delete')}>{t('settings.dingtalk.remove')}</Button>
                        </div>
                    </div> : null}
                    {draft ? <form onSubmit={submit} className="space-y-3">
                        <label className="block space-y-1"><span>{t('settings.dingtalk.name')}</span>
                            <input required maxLength={64} className={inputClass} value={draft.name} disabled={busy}
                                onChange={event => setDraft({ ...draft, name: event.target.value })} data-drawer-initial-focus />
                        </label>
                        <label className="block space-y-1"><span>Client ID</span>
                            <input required maxLength={128} className={inputClass} value={draft.id} disabled={busy || !draft.isNew}
                                autoComplete="off" spellCheck={false} onChange={event => setDraft({ ...draft, id: event.target.value })} />
                        </label>
                        <label className="block space-y-1"><span>Client Secret</span>
                            <input type="password" required={draft.isNew} maxLength={512} className={inputClass}
                                placeholder={draft.isNew ? undefined : t('settings.dingtalk.keepSecret')}
                                value={draft.secret} disabled={busy} autoComplete="new-password"
                                onChange={event => setDraft({ ...draft, secret: event.target.value })} />
                        </label>
                        <div className="flex gap-2">
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => setDraft(null)}>{t('button.cancel')}</Button>
                            <Button type="submit" disabled={busy}>{t('button.save')}</Button>
                        </div>
                    </form> : !removing ? <div className="flex flex-wrap gap-2">
                        <Button type="button" disabled={busy}
                            onClick={() => { setUnbinding(null); setDraft({ id: '', name: '', secret: '', isNew: true }) }}>{t('settings.dingtalk.add')}</Button>
                        <Button type="button" variant="secondary" disabled={busy}
                            onClick={() => void apply('check')}>{t('session.dingtalk.check')}</Button>
                    </div> : null}
                    <section className="border-t border-[var(--app-divider)] pt-3" aria-labelledby="dingtalk-linked-sessions">
                        <h3 id="dingtalk-linked-sessions" className="font-medium">{t('settings.dingtalk.bindings')}</h3>
                        {data.bindings.length ? <ul className="divide-y divide-[var(--app-divider)]">
                            {data.bindings.map(binding => {
                                const botName = data.bots.find(bot => bot.id === binding.botId)?.name
                                const description = [
                                    t(binding.mode === 'group' ? 'session.dingtalk.group' : 'session.dingtalk.direct'),
                                    binding.name, botName
                                ].filter(Boolean).join(' · ')
                                return <li key={binding.bindingId} className="space-y-2 py-2">
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <p className="break-words font-medium">
                                                {binding.sessionName} {binding.archived ? <span className="text-xs font-normal text-[var(--app-hint)]">
                                                    {t('settings.dingtalk.archived')}
                                                </span> : null}
                                            </p>
                                            <p className="break-words text-xs text-[var(--app-hint)]">{description}</p>
                                        </div>
                                        <Button type="button" variant="secondary" className="shrink-0" disabled={busy}
                                            onClick={() => { setDraft(null); setRemoving(null); setUnbinding(binding) }}>
                                            {t('session.dingtalk.unbind')}
                                        </Button>
                                    </div>
                                    {unbinding?.bindingId === binding.bindingId ? <div className="space-y-2">
                                        <p>{t('settings.dingtalk.unbindNotice')}</p>
                                        <div className="flex gap-2">
                                            <Button type="button" variant="secondary" disabled={busy} onClick={() => setUnbinding(null)}>{t('button.cancel')}</Button>
                                            <Button type="button" disabled={busy} onClick={() => void apply('unbind')}>{t('settings.dingtalk.confirmUnbind')}</Button>
                                        </div>
                                    </div> : null}
                                </li>
                            })}
                        </ul> : <p className="py-2 text-[var(--app-hint)]">{t('settings.dingtalk.noBindings')}</p>}
                    </section>
                </> : null}
                {error ? <p role="alert" className="text-[var(--app-danger)]">
                    {t(error === 'conflict' ? 'settings.dingtalk.conflict' : error === 'limit' ? 'settings.dingtalk.limit' : 'session.dingtalk.error')}
                </p> : null}
            </div>
        </BottomDrawer> : null}
    </>
}
