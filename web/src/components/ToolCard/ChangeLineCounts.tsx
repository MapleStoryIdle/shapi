import { cn } from '@/lib/utils'

export function ChangeLineCounts({ additions, deletions, inheritText }: {
    additions: number; deletions: number; inheritText?: boolean
}) {
    return (
        <span className={cn('inline-flex shrink-0 items-center gap-2 tabular-nums', !inheritText && 'font-mono text-[11px]')}>
            <span className="text-[var(--app-badge-success-text)]">+{additions}</span>
            <span className="text-[var(--app-badge-error-text)]">−{deletions}</span>
        </span>
    )
}
