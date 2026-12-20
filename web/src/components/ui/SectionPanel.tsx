import type { ReactNode } from 'react'

export const panelClass = 'min-w-0 rounded-[var(--app-radius-panel)] border border-[var(--app-border)] bg-[var(--app-bg)]'
export const fieldClass = 'min-h-11 w-full min-w-0 rounded-[var(--app-radius-control)] border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)] disabled:opacity-60'
export const hintClass = 'text-sm text-[var(--app-hint)]'
export const panelLinkClass = 'font-medium text-[var(--app-link)] underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:decoration-current'

export function SectionPanel({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
    return (
        <section className={panelClass}>
            <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-[var(--app-border)] px-4 py-2.5">
                <h2 className="text-sm font-semibold sm:text-base">{title}</h2>
                {action}
            </div>
            {children}
        </section>
    )
}
