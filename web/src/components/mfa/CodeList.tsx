import { EmptyState } from '@/components/ui/Feedback'
import { useEffect, useState } from 'react'
import { Check, Ellipsis, Search } from 'lucide-react'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { totp, type MfaEntry } from '@/lib/mfa/totp'
import { useTranslation } from '@/lib/use-translation'

function CodeRow({ entry, now, edit }: { entry: MfaEntry; now: number; edit: () => void }) {
    const { t } = useTranslation()
    const [result, setResult] = useState<{ step: number; code: string }>()
    const [feedback, setFeedback] = useState('')
    const step = Math.floor(now / entry.period)
    const seconds = entry.period - now % entry.period
    const code = result?.step === step ? result.code : ''
    const label = [entry.name, entry.account].filter(Boolean).join(' · ')

    useEffect(() => {
        let active = true
        void totp(entry, step * entry.period).then(value => {
            if (active) setResult({ step, code: value })
        }).catch(() => { if (active) setFeedback('mfa.codeFailed') })
        return () => { active = false }
    }, [entry, step])
    useEffect(() => {
        if (!feedback || feedback === 'mfa.codeFailed') return
        const timer = window.setTimeout(() => setFeedback(''), 1400)
        return () => window.clearTimeout(timer)
    }, [feedback])

    async function copy() {
        try {
            const current = Math.floor(Date.now() / 1000)
            await safeCopyToClipboard(Math.floor(current / entry.period) === step && code ? code : await totp(entry, current))
            setFeedback('button.copied')
        } catch { setFeedback('mfa.copyFailed') }
    }

    return <li className="flex min-w-0 items-center py-1 pl-3 sm:pl-4">
        <button type="button" onClick={() => void copy()} aria-label={t('mfa.copy', { name: label })}
            className="flex min-h-[64px] min-w-0 flex-1 items-center gap-2 rounded-xl text-left active:opacity-60 sm:gap-4">
            <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{entry.name}</span>
                {(entry.account || feedback) && <span role="status" className="block truncate text-[13px] text-[var(--app-hint)]">
                    {feedback ? t(feedback) : entry.account}
                </span>}
            </span>
            <span className="shrink-0 whitespace-nowrap text-[20px] font-semibold tabular-nums tracking-wide text-[var(--app-link)] sm:text-2xl">
                {code ? code.slice(0, code.length / 2) + ' ' + code.slice(code.length / 2) : '··· ···'}
            </span>
            <span className={'relative grid size-7 shrink-0 place-items-center text-[11px] font-semibold tabular-nums ' + (seconds <= 5 ? 'text-amber-600' : 'text-[var(--app-link)]')}>
                {feedback === 'button.copied' ? <Check className="size-4" /> : <>
                    <svg aria-hidden viewBox="0 0 28 28" className="absolute inset-0 size-7 -rotate-90 fill-none stroke-current" strokeWidth={2}>
                        <circle cx="14" cy="14" r="12" opacity="0.13" />
                        <circle cx="14" cy="14" r="12" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - seconds / entry.period} strokeLinecap="round" />
                    </svg>
                    {seconds}
                </>}
            </span>
        </button>
        <button type="button" onClick={edit} aria-label={t('mfa.manage', { name: label })} className="grid size-11 shrink-0 place-items-center text-[var(--app-hint)]">
            <Ellipsis className="size-5" aria-hidden />
        </button>
    </li>
}

export function CodeList({ entries, edit }: { entries: MfaEntry[]; edit: (entry: MfaEntry) => void }) {
    const { t } = useTranslation()
    const [query, setQuery] = useState('')
    const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))
    useEffect(() => {
        let timer: number
        const tick = () => {
            setNow(Math.floor(Date.now() / 1000))
            timer = window.setTimeout(tick, 1000 - Date.now() % 1000)
        }
        tick()
        return () => window.clearTimeout(timer)
    }, [])
    const term = query.trim().toLowerCase()
    const visible = term ? entries.filter(item => (item.name + ' ' + item.account).toLowerCase().includes(term)) : entries
    return <div className="space-y-3">
        {(entries.length > 4 || query) && <label className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 focus-within:border-[var(--app-link)]">
            <Search className="size-4 text-[var(--app-hint)]" aria-hidden />
            <input type="search" autoComplete="off" spellCheck={false} placeholder={t('mfa.search')} aria-label={t('mfa.search')}
                className="min-w-0 flex-1 bg-transparent text-base outline-none" value={query} onChange={e => setQuery(e.target.value)} />
            {term && <span className="text-xs tabular-nums text-[var(--app-hint)]">{visible.length} / {entries.length}</span>}
        </label>}
        <ul className="divide-y divide-[var(--app-divider)] rounded-2xl bg-[var(--app-bg)]">
            {visible.map(item => <CodeRow key={item.id} entry={item} now={now} edit={() => edit(item)} />)}
        </ul>
        {!visible.length && <EmptyState>{t('mfa.noMatch')}</EmptyState>}
    </div>
}
