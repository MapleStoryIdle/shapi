import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const tones = {
    default: 'text-[var(--app-fg)]',
    muted: 'text-[var(--app-hint)]',
    active: 'text-[var(--app-link)]',
    success: 'text-[var(--app-badge-success-text)]',
    warning: 'text-[var(--app-badge-warning-text)]',
    error: 'text-[var(--app-badge-error-text)]'
}

export function StatusLabel({ tone = 'default', className, children }: {
    tone?: keyof typeof tones
    className?: string
    children: ReactNode
}) {
    return <span className={cn('inline-flex min-w-0 shrink-0 items-center gap-1.5 text-xs font-medium leading-5 [overflow-wrap:anywhere]', tones[tone], className)}>
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
        {children}
    </span>
}
