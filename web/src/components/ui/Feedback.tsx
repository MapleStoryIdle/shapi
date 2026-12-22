import type { ReactNode } from 'react'
import { CircleAlert, Inbox } from 'lucide-react'

export function ErrorNotice({ children }: { children: ReactNode }) {
    return <div role="alert" className="flex min-w-0 items-start gap-2 rounded-xl bg-[var(--app-badge-error-bg)] px-3 py-2.5 text-sm leading-5 text-[var(--app-badge-error-text)]">
        <CircleAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
        <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
}

export function EmptyState({ children }: { children: ReactNode }) {
    return <div role="status" className="flex flex-col items-center gap-2 px-4 py-8 text-center text-sm text-[var(--app-hint)]">
        <Inbox aria-hidden size={26} strokeWidth={1.5} />
        {children}
    </div>
}

export function ListSkeleton({ label }: { label: string }) {
    return <div role="status" className="divide-y divide-[var(--app-divider)] rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]">
        <span className="sr-only">{label}</span>
        {['w-1/2', 'w-2/3', 'w-1/3'].map(width => <div key={width} aria-hidden className="flex h-16 items-center gap-3 px-3 motion-safe:animate-pulse">
            <div className="size-10 rounded-xl bg-[var(--app-secondary-bg)]" />
            <div className="flex-1 space-y-2">
                <div className={width + ' h-3 rounded-full bg-[var(--app-secondary-bg)]'} />
                <div className="h-2.5 w-3/4 rounded-full bg-[var(--app-secondary-bg)]" />
            </div>
        </div>)}
    </div>
}
