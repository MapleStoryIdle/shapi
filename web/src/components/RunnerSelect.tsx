import { ChevronsUpDown, Laptop } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

type Device = { id: string; active: boolean; metadata?: { displayName?: string; host?: string } | null }

export function RunnerGlyph({ active, compact }: { active?: boolean; compact?: boolean }) {
    return <span aria-hidden="true" className={cn('relative grid shrink-0 place-items-center text-[var(--app-link)]',
        compact ? 'size-5' : 'size-8 rounded-[10px] bg-[color-mix(in_srgb,var(--app-link)_10%,transparent)]')}>
        <Laptop size={compact ? 17 : 20} strokeWidth={1.8} />
        {active !== undefined && <span className={cn('absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-[var(--app-bg)]',
            compact ? 'size-2.5' : 'size-3', active ? 'bg-[var(--app-badge-success-text)]' : 'bg-[var(--app-hint)]')} />}
    </span>
}

type RunnerSelectProps<T extends Device> = {
    machines: readonly T[]
    value: string
    onChange: (id: string) => void
    label?: string
    loading?: boolean
    disabled?: boolean
    disableOffline?: boolean
    empty?: string
    missing?: string
    className?: string
    format?: (machine: T) => string
}

// Keep the platform picker, keyboard behavior and option labels. Selection policy belongs to the caller.
export function RunnerSelect<T extends Device>({ machines, value, onChange, label = 'Runner', loading, disabled,
    disableOffline, empty, missing, className, format }: RunnerSelectProps<T>) {
    const { t, locale } = useTranslation()
    const current = machines.find(m => m.id === value)
    const placeholder = loading ? t('loading') : machines.length
        ? locale === 'zh-CN' ? '选择 Runner' : 'Select Runner'
        : t('skills.noOnlineRunners')
    return <span className={cn('relative block w-full min-w-0 text-[var(--app-fg)]', className)}>
        <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}
            disabled={disabled || loading || (!machines.length && !empty)}
            className="block h-[3.25rem] min-h-[52px]! w-full min-w-0 cursor-pointer touch-manipulation appearance-none truncate rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] py-2 pl-[54px] pr-10 text-base font-medium shadow-xs transition-colors hover:border-[var(--app-link-muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-link)] disabled:cursor-not-allowed disabled:text-[var(--app-hint)] motion-reduce:transition-none">
            {(empty || !value) && <option value="" disabled={!empty}>{empty ?? placeholder}</option>}
            {value && !current && <option value={value} disabled>{missing ?? value}</option>}
            {machines.map(m => <option key={m.id} value={m.id} disabled={disableOffline && !m.active}>
                {format ? format(m) : m.metadata?.displayName || m.metadata?.host || m.id}
                {!m.active && ' · ' + t('misc.offline')}
            </option>)}
        </select>
        <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center">
            <RunnerGlyph active={current?.active} />
        </span>
        <ChevronsUpDown aria-hidden="true" size={17} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--app-hint)]" />
    </span>
}
