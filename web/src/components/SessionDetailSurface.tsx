import { WorkspaceSearchProvider } from './WorkspaceSearch/Entry'
import { ViewerProvider } from './CodeViewer/Entry'
import { ChatPreviewProvider, type WorkspaceProject } from '@/components/ChatPreviewContext'
import type { ApiClient } from '@/api/client'
import type { ReactNode } from 'react'
import { useState } from 'react'
import { SessionInspectorPanelHost } from '@/components/session-details/SessionInspectorPanel'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

/**
 * The two detail routes have different data and command transports, but they
 * should feel like the same screen. This component is the shared visual
 * frame; source-specific components stay inside it and keep their own
 * capabilities.
 */
export type SessionDetailSource = 'hapi' | 'codex'

function SessionLoadingProgress() {
    const { t } = useTranslation()

    return (
        <div
            className="pointer-events-none absolute inset-x-0 top-[var(--app-safe-area-top)] z-40 h-0.5 overflow-hidden text-[var(--app-link)]"
            role="progressbar"
            aria-label={t('loading.session')}
        >
            <div className="session-loading-progress-segment h-full w-1/3 rounded-full bg-current" />
        </div>
    )
}

export function SessionDetailSurface(props: {
    source: SessionDetailSource
    children: ReactNode
    initialLoading?: boolean
    testId?: string
    className?: string
    previewCacheKey?: string
    previewApi?: ApiClient
    workspaceProject?: WorkspaceProject
}) {
    const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null)
    return (
        <ChatPreviewProvider key={props.previewCacheKey} cacheKey={props.previewCacheKey} api={props.previewApi}>
            <div className="chat-drawer-stage relative flex h-full min-h-0 overflow-hidden">
                <div
                    className={cn(
                        'relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--app-chat-canvas)]',
                        props.className
                    )}
                    data-session-detail-source={props.source}
                    data-chat-drawer-background
                    data-testid={props.testId}
                >
                    <SessionInspectorPanelHost.Provider value={panelHost}>
                        <WorkspaceSearchProvider project={props.workspaceProject}>
                            <ViewerProvider project={props.workspaceProject}>{props.children}</ViewerProvider>
                        </WorkspaceSearchProvider>
                    </SessionInspectorPanelHost.Provider>
                    {props.initialLoading ? <SessionLoadingProgress /> : null}
                </div>
                <div ref={setPanelHost} className="hidden w-[320px] shrink-0 [&:not(:empty)]:flex" />
            </div>
        </ChatPreviewProvider>
    )
}

/** Shared flex column that owns the detail page's scroll/content region. */
export function SessionDetailContent(props: {
    children: ReactNode
    ariaLabel?: string
    className?: string
}) {
    return (
        <main
            className={cn('flex min-h-0 flex-1 flex-col', props.className)}
            aria-label={props.ariaLabel}
            data-testid="session-detail-content"
        >
            {props.children}
        </main>
    )
}
