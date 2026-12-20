import { useEffect, useState } from 'react'
import type { DingTalkBindingMode, DingTalkBindingStatus, DingTalkBotsResponse, DingTalkPairingView } from '@hapi/protocol/schemas'
import { ApiError, type ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'

export function DingTalkBindingDialog({ api, sessionId, close }: { api: ApiClient; sessionId: string; close: () => void }) {
    const { t, locale } = useTranslation()
    const [status, setStatus] = useState<DingTalkBindingStatus | null>(null)
    const [bots, setBots] = useState<DingTalkBotsResponse | null>(null)
    const [mode, setMode] = useState<DingTalkBindingMode>('group')
    const [botId, setBotId] = useState('')
    const [pairing, setPairing] = useState<DingTalkPairingView | null>(null)
    const [error, setError] = useState<'generic' | 'conflict' | 'locked' | 'expired' | null>(null)
    const [busy, setBusy] = useState(true)
    const [copied, setCopied] = useState(false)

    useEffect(() => {
        let active = true
        void Promise.all([api.getDingTalkBinding(sessionId), api.getDingTalkBots()]).then(async ([binding, available]) => {
            const pending = available.canManage ? await api.getDingTalkPairing(sessionId).catch(() => null) : null
            if (!active) return
            setStatus(binding)
            setBots(available)
            setPairing(pending?.pairing ?? null)
            setMode(pending?.pairing?.mode ?? binding.audience ?? 'group')
            setBotId(pending?.pairing?.botId ?? binding.binding?.botId ?? available.bots[0]?.id ?? '')
        }).catch(() => { if (active) setError('generic') }).finally(() => { if (active) setBusy(false) })
        return () => { active = false }
    }, [api, sessionId])

    const pendingId = pairing?.state === 'waiting' ? pairing.id : undefined
    useEffect(() => {
        if (!pendingId) return
        let active = true
        let checking = false
        const timer = setInterval(() => {
            if (checking) return
            checking = true
            void api.getDingTalkPairing(sessionId).then(({ pairing: next }) => {
                if (!active) return
                if (next?.id === pendingId) setPairing(next)
                else { setPairing(null); setError('expired') }
            }).catch(() => undefined).finally(() => { checking = false })
        }, 1500)
        return () => { active = false; clearInterval(timer) }
    }, [api, sessionId, pendingId])

    const delivery = status?.delivery
    const canPair = Boolean(bots?.canManage && bots.bots.length && status?.eligible)
    const selectedBot = bots?.bots.find(bot => bot.id === botId)
    const command = pairing?.state === 'waiting' ? `/shapi-bind ${pairing.code}` : ''

    const apply = async (action: 'start' | 'confirm' | 'unbind' | 'check') => {
        if (busy) return
        setBusy(true)
        setError(null)
        setCopied(false)
        try {
            if (action === 'start') {
                if (selectedBot && canPair) setPairing((await api.startDingTalkPairing(sessionId, { mode, botId })).pairing)
            } else if (action === 'confirm' && pairing?.state === 'claimed') {
                setStatus(await api.confirmDingTalkPairing(sessionId, pairing.id))
                setPairing(null)
            } else if (action === 'unbind') {
                setStatus(await api.unbindDingTalk(sessionId))
                setPairing(null)
            } else if (action === 'check') {
                const [binding, available] = await Promise.all([api.getDingTalkBinding(sessionId), api.getDingTalkBots()])
                setStatus(binding)
                setBots(available)
                if (!available.bots.some(bot => bot.id === botId)) setBotId(available.bots[0]?.id ?? '')
            }
        } catch (err) {
            if (err instanceof ApiError && err.code === 'dingtalk_target_in_use') setError('conflict')
            else if (err instanceof ApiError && err.code === 'dingtalk_audience_locked') setError('locked')
            else if (err instanceof ApiError && err.code === 'dingtalk_unavailable') { setError('expired'); setPairing(null) }
            else setError('generic')
        } finally {
            setBusy(false)
        }
    }

    return <BottomDrawer
        open title={t('session.dingtalk.title')} busy={busy} desktopClassName="max-w-md"
        onOpenChange={open => { if (!open && !busy) close() }}
        footer={<div className="flex flex-wrap justify-end gap-2">
            {status?.binding && bots?.canManage ? <Button type="button" variant="secondary" disabled={busy}
                onClick={() => void apply('unbind')}>{t('session.dingtalk.unbind')}</Button> : null}
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void apply('check')}>{t('session.dingtalk.check')}</Button>
            {canPair && pairing?.state === 'claimed' ? <Button type="button" disabled={busy}
                onClick={() => void apply('confirm')}>{t('session.dingtalk.confirmPairing')}</Button> : null}
            {canPair && pairing?.state !== 'claimed' ? <Button type="button" disabled={busy || !selectedBot}
                onClick={() => void apply('start')}>{t('session.dingtalk.generate')}</Button> : null}
        </div>}
    >
        <div className="space-y-4">
            {bots && !bots.canManage ? <p className="text-sm">{t('settings.dingtalk.workspaceRequired')}</p>
                : bots && !bots.bots.length ? <p className="text-sm">{t('session.dingtalk.unconfigured')}</p> : null}
            {bots?.canManage && bots.bots.length > 0 && status && !status.eligible
                ? <p className="text-sm">{t('session.dingtalk.ineligible')}</p> : null}
            {status?.binding ? <div className="space-y-1 text-sm">
                <p>{t('session.dingtalk.bound')}: {status.binding.name || t(status.binding.mode === 'group' ? 'session.dingtalk.group' : 'session.dingtalk.direct')}</p>
                {delivery && <div role="status" className="space-y-1 rounded-xl bg-[var(--app-subtle-bg)] px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-medium">{t('session.dingtalk.delivery.' + delivery.kind)} · {t('session.dingtalk.delivery.' + delivery.state)}</span>
                        <time className="text-xs tabular-nums text-[var(--app-hint)]" dateTime={new Date(delivery.at).toISOString()}>
                            {new Date(delivery.at).toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </time>
                    </div>
                    <p className="text-xs text-[var(--app-hint)]">
                        {[t('session.dingtalk.delivery.' + delivery.channel),
                            delivery.retries > 0 && t('session.dingtalk.delivery.retries', { count: delivery.retries }),
                            delivery.reason && t('session.dingtalk.delivery.' + delivery.reason),
                            delivery.code].filter(Boolean).join(' · ')}
                    </p>
                </div>}
                <p className="text-[var(--app-hint)]">{t(status.binding.mode === 'group' ? 'session.dingtalk.testHint' : 'session.dingtalk.directTestHint')}</p>
            </div> : null}
            {canPair ? <div className="grid grid-cols-2 gap-2">
                <select aria-label={t('session.dingtalk.bot')} value={botId} className="ios-form-control h-11 w-full px-3 text-base"
                    disabled={busy} onChange={event => { setBotId(event.target.value); setPairing(null); setError(null) }}>
                    {bots?.bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
                </select>
                <select aria-label={t('session.dingtalk.mode')} value={mode} className="ios-form-control h-11 w-full px-3 text-base"
                    disabled={busy} onChange={event => { setMode(event.target.value === 'direct' ? 'direct' : 'group'); setPairing(null); setError(null) }}>
                    <option value="group" disabled={status?.audience === 'direct'}>{t('session.dingtalk.group')}</option>
                    <option value="direct" disabled={status?.audience === 'group'}>{t('session.dingtalk.direct')}</option>
                </select>
            </div> : null}
            {selectedBot && !selectedBot.connected && canPair
                ? <p className="text-sm text-[var(--app-hint)]">{t('session.dingtalk.offline')}</p> : null}
            {pairing?.state === 'waiting' ? <div className="space-y-2 text-sm">
                <p>{t(pairing.mode === 'group' ? 'session.dingtalk.groupPairingHint' : 'session.dingtalk.directPairingHint')}</p>
                <div className="flex flex-wrap items-center gap-2">
                    <code className="select-all break-all rounded bg-[var(--app-subtle-bg)] px-2 py-1">{command}</code>
                    <Button type="button" variant="secondary" onClick={() => {
                        void navigator.clipboard?.writeText(command).then(() => setCopied(true)).catch(() => undefined)
                    }}>{t(copied ? 'session.dingtalk.copied' : 'session.dingtalk.copy')}</Button>
                </div>
            </div> : null}
            {pairing?.state === 'claimed' ? <div className="space-y-1 text-sm" role="status">
                <p className="font-medium">{pairing.name || t('session.dingtalk.unknownName')}</p>
                <p>{t(pairing.mode === 'group' ? 'session.dingtalk.confirm' : 'session.dingtalk.directConfirm')}</p>
            </div> : null}
            {error ? <p role="alert" className="text-sm text-[var(--app-danger)]">
                {t(error === 'conflict' ? 'session.dingtalk.conflict' : error === 'locked' ? 'session.dingtalk.audienceLocked'
                    : error === 'expired' ? 'session.dingtalk.expired' : 'session.dingtalk.error')}
            </p> : null}
        </div>
    </BottomDrawer>
}
