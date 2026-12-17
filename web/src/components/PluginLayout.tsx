import type { ComponentProps, ReactNode } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { PluginSwitch } from './PluginSwitch'
import { SessionDetailHeader } from './SessionDetailHeader'

export const pluginSurface = 'flex h-full min-h-0 flex-col bg-[var(--app-secondary-bg)] text-[var(--app-fg)]'
export const pluginContent = 'mx-auto w-full max-w-[720px] space-y-4 px-3 pb-[max(var(--app-safe-area-bottom),1rem)] pt-4 sm:px-5'
export const pluginPanel = 'rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'

export function PluginHeader(props: ComponentProps<typeof SessionDetailHeader>) {
    return <SessionDetailHeader {...props} className="[&>div]:max-w-[720px]" />
}

export function PluginPage({ title, onBack, children }: {
    title: string
    onBack?: () => void
    children: ReactNode
}) {
    const navigate = useNavigate()
    return <div className={pluginSurface}>
        <PluginHeader title={title} onBack={onBack ?? (() => void navigate({ to: '/plugins' }))} />
        <main className="app-scroll-y min-h-0 flex-1">
            <div className={pluginContent}>{children}</div>
        </main>
    </div>
}

export function PluginGroup({ title, children }: { title: string; children: ReactNode }) {
    return <section aria-label={title}>
        <h2 className="mb-1.5 px-3 text-[13px] font-medium text-[var(--app-hint)]">{title}</h2>
        <div className={pluginPanel + ' overflow-hidden'}>{children}</div>
    </section>
}

export function PluginRow({ icon: Icon, title, status, onOpen, toggle }: {
    icon: LucideIcon
    title: string
    status?: string
    onOpen?: () => void
    toggle?: ComponentProps<typeof PluginSwitch>
}) {
    const content = <>
        <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-[color-mix(in_srgb,var(--app-link)_10%,transparent)] text-[var(--app-link)]">
            <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-medium leading-5">{title}</span>
            {status && <span className="block text-xs leading-4 text-[var(--app-hint)]">{status}</span>}
        </span>
    </>
    const row = 'flex min-h-14 w-full items-center gap-3 py-2 pl-3 text-left ' + (toggle ? 'pr-[104px]' : 'pr-10')
    return <div className="relative flex items-center before:absolute before:inset-x-0 before:top-0 before:ml-14 before:h-px before:bg-[var(--app-divider)] first:before:hidden">
        {onOpen ? <button type="button" onClick={onOpen}
            className={row + ' touch-manipulation hover:bg-[var(--app-subtle-bg)] active:bg-[var(--app-secondary-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]'}>
            {content}
            <ChevronRight className="absolute right-3 size-4 text-[var(--app-hint)]" aria-hidden="true" />
        </button> : <div className={row}>{content}</div>}
        {toggle && <div className="absolute right-10"><PluginSwitch {...toggle} /></div>}
    </div>
}
