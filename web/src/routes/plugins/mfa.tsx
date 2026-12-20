import { PluginHeader, pluginContent, pluginSurface } from '@/components/PluginLayout'
import { useCallback, useState } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { Fingerprint, KeyRound, Lock, Plus, ShieldCheck } from 'lucide-react'
import type { ApiClient } from '@/api/client'
import { Spinner } from '@/components/Spinner'
import { CodeList } from '@/components/mfa/CodeList'
import { AccountForm, PasswordForm, primary } from '@/components/mfa/VaultForms'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useMfaAutoLock, useMfaVault } from '@/hooks/useMfaVault'
import { useAppContext } from '@/lib/app-context'
import { deviceScope } from '@/lib/mfa/deviceTrust'
import type { MfaEntry } from '@/lib/mfa/totp'
import { useTranslation } from '@/lib/use-translation'

type Editor = { kind: 'change' | 'add' } | { kind: 'edit'; entry: MfaEntry }
const iconButton = 'grid size-11 place-items-center rounded-full text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]'

function VaultSession({ api, workspaceId, lock, back, message, scope }: {
    api: Pick<ApiClient, 'getMfaVault' | 'putMfaVault'>
    workspaceId: string
    lock: (message?: string) => void
    back: () => void
    message: string
    scope: string
}) {
    const { t } = useTranslation()
    const [editor, setEditor] = useState<Editor | null>(null)
    const [passwordMode, setPasswordMode] = useState(false)
    const { exists, vault, busy, error, setError, offline, submit, trusted, canTrust, revoke, notice }
        = useMfaVault(api, workspaceId, lock, !!editor, scope)
    const quick = exists && trusted && canTrust && !passwordMode
    const hidden = useMfaAutoLock(lock, !!vault)
    const form = { busy, error, setError }

    const showEditor = (next: Editor | null) => {
        setEditor(next)
        setError('')
    }

    async function save(item: MfaEntry | null) {
        if (!vault || !editor) return
        const entries = vault.entries
        if (item && entries.some(other => other.id !== item.id && other.secret === item.secret)) return setError('mfa.duplicate')
        if (editor.kind === 'add' && entries.length >= 200) return setError('mfa.full')
        const next = editor.kind === 'edit'
            ? entries.flatMap(other => other.id === editor.entry.id ? item ?? [] : other)
            : item ? [...entries, item] : entries
        if (await submit(next)) showEditor(null)
    }

    return <>
        <PluginHeader title={t('mfa.title')} onBack={back} actions={vault && <>
            <button type="button" className={iconButton} aria-label={t('mfa.lock')} title={t('mfa.lock')} onClick={() => lock()}><Lock className="size-[18px]" /></button>
            <button type="button" className={iconButton} aria-label={t('mfa.add')} title={t('mfa.add')} onClick={() => showEditor({ kind: 'add' })}><Plus className="size-[22px]" /></button>
        </>} />
        <main className="app-scroll-y min-h-0 flex-1">
            <div className={pluginContent}>
                {!vault ? <section className="mx-auto mt-[6vh] max-w-[380px] rounded-3xl bg-[var(--app-bg)] p-5 text-center sm:p-6">
                    <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--app-link)_10%,transparent)] text-[var(--app-link)]"><ShieldCheck className="size-7" /></div>
                    {exists === null ? error ? <>
                        <p role="alert" className="mb-3 text-sm">{t(error)}</p>
                        <button className={primary} onClick={() => lock()}>{t('mfa.retry')}</button>
                    </> : <Spinner size="sm" label={t('loading')} /> : <>
                        <h2 className="text-lg font-semibold">{t(exists ? 'mfa.locked' : 'mfa.create')}</h2>
                        {quick ? <>
                            {(error || message) && <p role="alert" className="mt-2 text-sm text-[var(--app-hint)]">{t(error || message)}</p>}
                            <button type="button" className={primary + ' mt-5'} disabled={busy} onClick={() => void submit([], { useDevice: true })}>
                                {busy ? <Spinner size="sm" label={null} /> : <Fingerprint className="size-5" />}
                                {t('mfa.deviceUnlock')}
                            </button>
                            <button type="button" className="mt-2 min-h-11 text-sm text-[var(--app-link)]" disabled={busy}
                                onClick={() => { setPasswordMode(true); setError('') }}>{t('mfa.usePassword')}</button>
                        </> : <>
                            <p className="mb-5 mt-1 text-sm text-[var(--app-hint)]">{t(message || (exists ? 'mfa.shared' : 'mfa.local'))}</p>
                            <PasswordForm {...form} mode={exists ? 'unlock' : 'create'} canTrust={canTrust && !trusted}
                                onSave={(password, _, trust) => void submit([], { password, trust })} />
                        </>}
                    </>}
                </section> : <>
                    {notice && <p role="status" className="mb-3 text-center text-sm text-[var(--app-hint)]">{t(notice)}</p>}
                    {offline && <p role="status" className="mb-3 text-center text-sm text-amber-600">{t('mfa.offline')}</p>}
                    {vault.entries.length
                        ? !hidden && <CodeList entries={vault.entries} edit={entry => showEditor({ kind: 'edit', entry })} />
                        : <div className="mx-auto mt-[8vh] max-w-[340px] rounded-3xl bg-[var(--app-bg)] p-5 text-center">
                            <ShieldCheck className="mx-auto mb-4 size-10 text-[var(--app-link)]" />
                            <button className={primary} onClick={() => showEditor({ kind: 'add' })}><Plus className="size-5" />{t('mfa.first')}</button>
                        </div>}
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-x-5 text-sm text-[var(--app-hint)]">
                        {trusted && <button type="button" className="flex min-h-11 items-center gap-1.5" disabled={busy} onClick={revoke}>
                            <Fingerprint className="size-4" />{t('mfa.forget')}
                        </button>}
                        <button type="button" className="flex min-h-11 items-center gap-1.5" onClick={() => showEditor({ kind: 'change' })}>
                            <KeyRound className="size-4" />{t('mfa.change')}
                        </button>
                    </div>
                    {editor && <BottomDrawer open inputDialog desktopClassName="max-w-md" busy={busy}
                        onOpenChange={open => { if (!open && !busy) showEditor(null) }} title={t('mfa.' + editor.kind)}>
                        {editor.kind === 'change'
                            ? <PasswordForm {...form} mode="change" onSave={async (password, current) => {
                                if (await submit(vault.entries, { password, currentPassword: current })) showEditor(null)
                            }} />
                            : <AccountForm {...form} entry={editor.kind === 'edit' ? editor.entry : undefined} onSave={item => void save(item)} />}
                    </BottomDrawer>}
                </>}
            </div>
        </main>
    </>
}

export default function MfaPluginPage() {
    const { t } = useTranslation()
    const { api, user, baseUrl } = useAppContext()
    const navigate = useNavigate()
    const router = useRouter()
    const back = () => router.history.canGoBack() ? router.history.back() : void navigate({ to: '/features' })
    const [session, setSession] = useState({ generation: 0, message: '' })
    const lock = useCallback((message = '') => setSession(s => ({ generation: s.generation + 1, message })), [])
    const workspaceId = user?.workspaceId
    const unsupported = !globalThis.crypto?.subtle || !window.isSecureContext
    return <div className={pluginSurface}>
        {unsupported || !workspaceId ? <>
            <PluginHeader title={t('mfa.title')} onBack={back} />
            <p role="alert" className="p-6 text-center text-sm">{t(unsupported ? 'mfa.https' : 'mfa.access')}</p>
        </> : <VaultSession key={JSON.stringify([baseUrl, workspaceId, user.id, session.generation])} workspaceId={workspaceId}
            scope={deviceScope(baseUrl, workspaceId, user.id)} api={api} back={back} lock={lock} message={session.message} />}
    </div>
}
