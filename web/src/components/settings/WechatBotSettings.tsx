import { useEffect, useState } from 'react'
import type { WechatStatus } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'

export function WechatBotSettings({ api }: { api: ApiClient }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    return <>
        <button type="button" onClick={() => setOpen(true)}
            className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-[var(--app-subtle-bg)]">
            {t('settings.wechat.title')} <span aria-hidden="true" className="text-[var(--app-hint)]">›</span>
        </button>
        {open ? <WechatSetupDrawer api={api} close={() => setOpen(false)} /> : null}
    </>
}

export function WechatSetupDrawer({ api, close, sessionId }: { api: ApiClient; close: () => void; sessionId?: string }) {
    const { t } = useTranslation()
    const [state, setState] = useState<WechatStatus | null>(null)
    const [sessions, setSessions] = useState<{ id: string; name: string }[]>([])
    const [target, setTarget] = useState(sessionId ?? '')
    const [pin, setPin] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<'auth' | 'failed' | null>(null)
    const [destructive, setDestructive] = useState<'unlink' | 'disconnect' | null>(null)
    const [copied, setCopied] = useState(false)
    const loginState = state?.login?.state
    const hasPairing = Boolean(state?.pairing && !state.pairing.claimed)
    const needsSession = state?.connection === 'connected' && !state.binding && !state.pairing

    useEffect(() => {
        let live = true
        void api.getWechatStatus().then(next => { if (live) setState(next) }).catch(() => { if (live) setError('auth') })
        return () => { live = false }
    }, [api])

    useEffect(() => {
        if (!needsSession) return
        let live = true
        void api.getWechatSessions().then(({ sessions: choices }) => {
            if (!live) return
            setSessions(choices)
            if (!sessionId) setTarget(current => choices.some(choice => choice.id === current) ? current : choices[0]?.id ?? '')
        }).catch(() => { if (live) setError('failed') })
        return () => { live = false }
    }, [api, needsSession, sessionId])

    useEffect(() => {
        if (loginState !== 'waiting' && loginState !== 'scanned') return
        const controller = new AbortController()
        let timeout: ReturnType<typeof setTimeout>
        const poll = async () => {
            try {
                const next = await api.changeWechat('login/poll', {}, controller.signal)
                if (controller.signal.aborted) return
                setState(next)
                setError(null)
                if (next.login?.state === loginState) timeout = setTimeout(poll, 650)
            } catch {
                if (!controller.signal.aborted) {
                    setError('failed')
                    timeout = setTimeout(poll, 3000)
                }
            }
        }
        timeout = setTimeout(poll, 0)
        return () => { controller.abort(); clearTimeout(timeout) }
    }, [api, loginState])

    const statusPolling = hasPairing || state?.connection === 'connecting' || state?.connection === 'error'
    useEffect(() => {
        if (!statusPolling || busy) return
        let live = true
        let ticking = false
        const timer = setInterval(() => {
            if (ticking) return
            ticking = true
            void api.getWechatStatus().then(next => { if (live) setState(next) }).catch(() => {})
                .finally(() => { ticking = false })
        }, 1500)
        return () => { live = false; clearInterval(timer) }
    }, [api, statusPolling, busy])

    const apply = async (action: () => Promise<WechatStatus>) => {
        if (busy) return
        setBusy(true)
        setError(null)
        try { setState(await action()) } catch { setError('failed') } finally { setBusy(false) }
    }
    const command = state?.pairing ? `/shapi-bind ${state.pairing.code}` : ''
    const eligibleTarget = sessions.some(item => item.id === target)
    const pendingLogin = loginState === 'waiting' || loginState === 'scanned' || loginState === 'pin'
    const label = state?.connection === 'connected' ? t(state.binding ? 'settings.wechat.bound' : 'settings.wechat.connected')
        : state?.connection === 'connecting' ? t('settings.wechat.connecting')
        : state?.connection === 'expired' ? t('settings.wechat.expired')
        : state?.connection === 'error' ? t('settings.wechat.failed') : null
    return <BottomDrawer open title={t('settings.wechat.title')} desktopClassName="max-w-md" inputDialog={loginState === 'pin'}
        busy={busy} onOpenChange={open => { if (!open && !busy) close() }}>
        <div className="space-y-4 text-sm">
            {error ? <p role="alert" className="text-[var(--app-danger)]">{t(error === 'auth' ? 'settings.wechat.auth' : 'settings.wechat.failed')}</p> : null}
            {!state && !error ? <p>{t('settings.wechat.connecting')}</p> : null}
            {state?.connection === 'disconnected' ? <>
                {pendingLogin && state.login?.image ? <div className="space-y-2 text-center">
                    <img className="mx-auto h-52 w-52 rounded-lg bg-white" src={state.login.image} alt={t('settings.wechat.qr')} />
                    <p aria-live="polite">{t(loginState === 'waiting' ? 'settings.wechat.scan' : 'settings.wechat.scanned')}</p>
                </div> : null}
                {loginState === 'pin' ? <form className="flex gap-2" onSubmit={event => {
                    event.preventDefault()
                    if (/^\d{4,8}$/.test(pin)) void apply(() => api.changeWechat('login/poll', { pin })).finally(() => setPin(''))
                }}>
                    <input className="ios-form-control min-w-0 flex-1 px-3 text-base" inputMode="numeric" maxLength={8} autoComplete="off"
                        aria-label={t('settings.wechat.pin')} placeholder={t('settings.wechat.pin')} value={pin}
                        onChange={event => setPin(event.target.value.replace(/\D/g, ''))} />
                    <Button type="submit" disabled={busy || pin.length < 4}>{t('settings.wechat.confirm')}</Button>
                </form> : null}
                {!pendingLogin ? <>
                    {loginState === 'already-linked' || loginState === 'failed' || loginState === 'expired' ? <p role="status">{t(loginState === 'already-linked' ? 'settings.wechat.alreadyLinked'
                        : loginState === 'expired' ? 'settings.wechat.qrExpired' : 'settings.wechat.failed')}</p> : null}
                    <p>{t('settings.wechat.existingWarning')}</p>
                    <Button type="button" disabled={busy} onClick={() => void apply(() => api.changeWechat('login'))}>{t('settings.wechat.connect')}</Button>
                </> : null}
            </> : null}
            {label ? <p role="status">{label}</p> : null}
            {state?.binding ? <div className="flex items-center justify-between gap-2">
                <span className="truncate" title={state.binding.name}>{state.binding.name}</span>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setDestructive('unlink')}>{t('settings.wechat.unbind')}</Button>
            </div> : null}
            {needsSession ? <div className="space-y-2">
                {eligibleTarget && sessionId ? <p className="truncate">{sessions.find(item => item.id === target)?.name}</p> : null}
                {sessions.length && !sessionId ? <select className="ios-form-control h-11 w-full px-3 text-base" aria-label={t('settings.wechat.chooseSession')}
                    value={target} onChange={event => setTarget(event.target.value)}>
                    {sessions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select> : null}
                {!eligibleTarget ? <p>{t('settings.wechat.noSession')}</p> : null}
                <Button type="button" disabled={!eligibleTarget || busy} onClick={() => void apply(() => api.changeWechat('pairing', { sessionId: target }))}>
                    {t('settings.wechat.newCode')}
                </Button>
            </div> : null}
            {state?.pairing ? <div className="space-y-2">
                <p>{state.pairing.sessionName}</p>
                {state.pairing.claimed ? <>
                    <p>{t('settings.wechat.claimed')}</p>
                    <Button type="button" disabled={busy} onClick={() => {
                        const pairingId = state.pairing?.id
                        if (pairingId) void apply(() => api.changeWechat('pairing/confirm', { pairingId }))
                    }}>{t('settings.wechat.confirm')}</Button>
                </> : <>
                    <p>{t('settings.wechat.sendCode')}</p>
                    <code className="block break-all rounded p-2" style={{ background: 'var(--app-subtle-bg)' }}>{command}</code>
                    <Button type="button" variant="outline" onClick={() => {
                        void navigator.clipboard.writeText(command).then(() => setCopied(true)).catch(() => {})
                    }}>{t(copied ? 'settings.wechat.copied' : 'settings.wechat.copy')}</Button>
                </>}
            </div> : null}
            {state && state.connection !== 'disconnected' && !destructive ? <Button type="button" variant="outline" disabled={busy}
                onClick={() => setDestructive('disconnect')}>{t('settings.wechat.disconnect')}</Button> : null}
            {destructive ? <div className="space-y-2">
                <p>{t(destructive === 'unlink' ? 'settings.wechat.unbindConfirm' : 'settings.wechat.disconnectConfirm')}</p>
                <div className="flex gap-2">
                    <Button type="button" disabled={busy} onClick={() => void apply(() => api.removeWechat(destructive === 'unlink')).finally(() => setDestructive(null))}>
                        {t('settings.wechat.confirm')}
                    </Button>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => setDestructive(null)}>{t('settings.wechat.cancel')}</Button>
                </div>
            </div> : null}
        </div>
    </BottomDrawer>
}
