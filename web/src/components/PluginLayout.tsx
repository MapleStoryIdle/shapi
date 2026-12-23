import { StatusLabel } from './ui/StatusLabel'
import { createContext, useContext, useLayoutEffect, useState, useCallback, type ComponentProps, type ReactNode } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { PluginSwitch } from './PluginSwitch'
import { SessionDetailHeader } from './SessionDetailHeader'

export const pluginSurface = 'flex h-full min-h-0 flex-col bg-[var(--app-secondary-bg)] text-[var(--app-fg)]'
export const pluginContent = 'mx-auto w-full max-w-[720px] space-y-4 px-3 pb-[max(var(--app-safe-area-bottom),1rem)] pt-4 sm:px-5'
export const pluginPanel = 'rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'

export function PluginHeader(props: ComponentProps<typeof SessionDetailHeader>) {
    return <SessionDetailHeader {...props} className="[&>div]:max-w-[720px]" />
}

type Pane = { main: HTMLElement | null; top: number; close?: () => void }
const PaneContext = createContext<Pane | null>(null)

// For in-page editors: the header closes the detail, not the entire plugin.
// Keep only the list offset, never the contents of a form or response.
export function usePluginPane(back?: () => void, inline = false) {
    const pane = useContext(PaneContext)
    const active = !!back
    useLayoutEffect(() => {
        if (!pane || !active) return
        const main = pane.main
        if (main && !inline) main.scrollTop = 0
        return () => {
            pane.close = undefined
            if (!main || inline) return
            // React can still be replacing the short detail with the long list.
            queueMicrotask(() => {
                if (main.isConnected && !pane.close) main.scrollTop = pane.top
            })
        }
    }, [active, inline, pane])
    useLayoutEffect(() => {
        if (pane && back) pane.close = back
    })
    return !!pane
}

export function PluginPage({ title, onBack, children, shell }: {
    title: string
    onBack?: () => void
    children: ReactNode
    shell?: string
}) {
    const goBack = useAppGoBack('/plugins')
    const [pane] = useState<Pane>(() => ({ main: null, top: 0 }))
    const attach = useCallback((el: HTMLElement | null) => { pane.main = el }, [pane])
    return <div className={pluginSurface}>
        <PluginHeader title={title} onBack={() => (pane.close ?? onBack ?? goBack)()} />
        <main className={'app-scroll-y min-h-0 flex-1 ' + (shell ?? '')}
            ref={attach} onScroll={event => { if (!pane.close) pane.top = event.currentTarget.scrollTop }}>
            <PaneContext.Provider value={pane}>
                {shell ? children : <div className={pluginContent}>{children}</div>}
            </PaneContext.Provider>
        </main>
    </div>
}

export function PluginGroup({ title, children }: { title: string; children: ReactNode }) {
    return <section aria-label={title}>
        <h2 className="mb-1.5 px-3 text-[13px] font-medium text-[var(--app-hint)]">{title}</h2>
        <div className={pluginPanel + ' overflow-hidden'}>{children}</div>
    </section>
}

export type PluginRowProps = {
    color?: string
    icon: LucideIcon
    title: string
    status?: string
    enabled?: boolean
    onOpen?: () => void
    toggle?: ComponentProps<typeof PluginSwitch>
}

export function PluginRow({ icon: Icon, color = 'text-[var(--app-link)]', title, status, enabled, onOpen, toggle }: PluginRowProps) {
    const { t } = useTranslation()
    const content = <>
        <span className={`grid size-9 shrink-0 place-items-center rounded-xl bg-current/10 ${color}`}>
            <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-medium leading-5 [overflow-wrap:anywhere]">{title}</span>
        </span>
        {(status || enabled !== undefined) && <StatusLabel className="max-w-[43%]" tone={status ? 'warning' : enabled ? 'success' : 'muted'}>
            {status ?? t(enabled ? 'plugins.filter.enabled' : 'plugins.disabled')}
        </StatusLabel>}
    </>
    const row = 'flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left'
    return <div className="relative flex items-center before:absolute before:inset-x-0 before:top-0 before:ml-[60px] before:h-px before:bg-[var(--app-divider)] first:before:hidden">
        {onOpen ? <button type="button" onClick={onOpen}
            className={row + ' touch-manipulation hover:bg-[var(--app-subtle-bg)] active:bg-[var(--app-secondary-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]'}>
            {content}
            <ChevronRight className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden />
        </button> : <div className={row}>{content}</div>}
        {toggle && <div className="relative shrink-0 px-3 before:absolute before:inset-y-2 before:left-0 before:w-px before:bg-[var(--app-divider)]">
            <PluginSwitch {...toggle} />
        </div>}
    </div>
}
