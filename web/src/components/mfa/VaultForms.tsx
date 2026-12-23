import { useRef, useState, type FormEvent } from 'react'
import { ImagePlus, Trash2 } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'
import { MfaEntrySchema, parseTotp, type MfaEntry } from '@/lib/mfa/totp'
import { readQr } from '@/lib/mfa/readQr'
import { Spinner } from '@/components/Spinner'

const field = 'w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-3 text-base outline-none focus:border-[var(--app-link)]'
export const primary = 'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--app-button)] px-4 text-[15px] font-semibold text-[var(--app-button-text)] disabled:opacity-50 active:opacity-80'

type FormProps = {
    busy: boolean
    error: string
    setError: (message: string) => void
}
function ErrorLine({ error }: { error: string }) {
    const { t } = useTranslation()
    return error ? <p className="text-sm text-red-500" role="alert">{t(error)}</p> : null
}

export function PasswordForm({ mode, busy, error, setError, onSave, canTrust }: FormProps & {
    mode: 'create' | 'unlock' | 'change'
    canTrust?: boolean
    onSave: (password: string, current?: string, trust?: boolean) => void
}) {
    const { t } = useTranslation()
    const creating = mode !== 'unlock'
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const password = String(data.get('password'))
        if (creating && Array.from(password.normalize('NFC').trim()).length < 12) return setError('mfa.tooShort')
        if (creating && password !== data.get('confirm')) return setError('mfa.mismatch')
        onSave(password, mode === 'change' ? String(data.get('current')) : undefined, data.has('trust'))
    }
    const label = mode === 'change' ? 'mfa.newPassword' : 'mfa.password'
    return <form onSubmit={submit} className="space-y-3 text-left">
        {mode === 'change' && <input type="password" required maxLength={512} autoComplete="current-password" name="current"
            aria-label={t('mfa.current')} placeholder={t('mfa.current')} className={field} />}
        <input type="password" required maxLength={512} autoComplete={creating ? 'new-password' : 'current-password'} name="password"
            aria-label={t(label)} placeholder={t(label)} className={field} />
        {creating && <input type="password" required maxLength={512} autoComplete="new-password" name="confirm"
            aria-label={t('mfa.confirm')} placeholder={t('mfa.confirm')} className={field} />}
        {creating && <p className="px-0.5 text-[13px] leading-5 text-[var(--app-hint)]">{t('mfa.warning')}</p>}
        {canTrust && <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" name="trust" disabled={busy} className="size-[18px] accent-[var(--app-link)]" />
            {t('mfa.trust')}
        </label>}
        <ErrorLine error={error} />
        <button className={primary} disabled={busy} type="submit">
            {busy && <Spinner size="sm" label={null} />}
            {t('mfa.' + mode)}
        </button>
    </form>
}

export function AccountForm({ entry, busy, error, setError, onSave }: FormProps & {
    entry?: MfaEntry
    onSave: (item: MfaEntry | null) => void
}) {
    const { t } = useTranslation()
    const [name, setName] = useState(entry?.name ?? '')
    const [account, setAccount] = useState(entry?.account ?? '')
    const [raw, setRaw] = useState('')
    const [reading, setReading] = useState(false)
    const [deleting, setDeleting] = useState(false)
    const file = useRef<HTMLInputElement>(null)
    const disabled = busy || reading

    function update(value: string) {
        setError('')
        setRaw(value)
        if (/^otpauth:/i.test(value.trim())) {
            try {
                const parsed = parseTotp(value)
                setName(parsed.name)
                setAccount(parsed.account)
            } catch { setError('mfa.invalid') }
        }
    }
    async function read(file: File) {
        setReading(true)
        update('')
        try { update(await readQr(file)) }
        catch { setError('mfa.badQr') }
        finally { setReading(false) }
    }
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        if (disabled || deleting) return
        try {
            const parsed = entry ?? parseTotp(raw)
            const item = MfaEntrySchema.parse({ ...parsed, name, account, id: entry?.id ?? crypto.randomUUID() })
            onSave(item)
        } catch { setError('mfa.invalid') }
    }

    if (deleting && entry) return <div className="space-y-4">
        <p className="break-words text-sm leading-6">{t('mfa.deleteWarning', { name: [entry.name, entry.account].filter(Boolean).join(' · ') })}</p>
        <ErrorLine error={error} />
        <div className="flex gap-3">
            <button type="button" className="min-h-11 flex-1 rounded-xl bg-[var(--app-subtle-bg)]" disabled={busy} onClick={() => setDeleting(false)}>{t('button.cancel')}</button>
            <button type="button" className="min-h-11 flex-1 rounded-xl bg-red-600 font-medium text-white" disabled={busy} onClick={() => onSave(null)}>{t('mfa.delete')}</button>
        </div>
    </div>

    return <form className="space-y-3" onSubmit={submit} autoComplete="off">
        {!entry && <>
            <input type="file" ref={file} hidden accept="image/png,image/jpeg,image/gif,image/webp,image/heic,image/heif"
                onChange={event => {
                    const selected = event.currentTarget.files?.[0]
                    event.currentTarget.value = ''
                    if (selected) void read(selected)
                }} />
            <button type="button" onClick={() => file.current?.click()} disabled={disabled}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] text-sm font-medium text-[var(--app-link)]">
                {reading ? <Spinner size="sm" label={null} /> : <ImagePlus className="size-4" aria-hidden />}
                {t('mfa.import')}
            </button>
            <input type="password" value={raw} required disabled={disabled} maxLength={4096} autoComplete="off" spellCheck={false}
                className={field} aria-label={t('mfa.secret')} placeholder={t('mfa.secret')} onChange={e => update(e.target.value)} />
        </>}
        <input className={field} required maxLength={96} value={name} onChange={e => setName(e.target.value)}
            aria-label={t('mfa.name')} placeholder={t('mfa.name')} />
        <input className={field} maxLength={160} value={account} onChange={e => setAccount(e.target.value)}
            aria-label={t('mfa.account')} placeholder={t('mfa.account')} autoCapitalize="off" spellCheck={false} />
        <ErrorLine error={error} />
        <div className="flex items-center gap-3">
            {entry && <button type="button" disabled={busy} className="grid size-12 shrink-0 place-items-center rounded-xl bg-[var(--app-subtle-bg)] text-red-500"
                aria-label={t('mfa.delete')} onClick={() => setDeleting(true)}><Trash2 className="size-5" aria-hidden /></button>}
            <button type="submit" className={primary} disabled={disabled}>{busy && <Spinner size="sm" label={null} />}{t('button.save')}</button>
        </div>
    </form>
}
