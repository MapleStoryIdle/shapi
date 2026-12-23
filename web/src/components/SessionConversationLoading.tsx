import { SESSION_DETAIL_HEADER_HEIGHT_PX } from '@/components/SessionDetailHeader'
import { SessionDetailBottomDock, SessionDetailBottomDockComposer } from '@/components/SessionDetailBottomDock'

const MESSAGE_ROWS = [
    { align: 'end', width: 'w-3/5', height: 'h-10' },
    { align: 'start', width: 'w-5/6', height: 'h-14' },
    { align: 'end', width: 'w-1/2', height: 'h-9' },
    { align: 'start', width: 'w-3/4', height: 'h-12' },
    { align: 'end', width: 'w-2/3', height: 'h-14' },
    { align: 'start', width: 'w-3/5', height: 'h-9' },
    { align: 'end', width: 'w-4/5', height: 'h-11' },
    { align: 'start', width: 'w-2/3', height: 'h-12' }
] as const

/** Shared first-paint conversation skeleton without the full session providers. */
export function SessionConversationLoading(props: {
    label: string
    testId?: string
    composerTestId?: string
}) {
    return <>
        <div className="app-scroll-y min-h-0 flex-1 overflow-x-hidden">
            <div className="session-thread-content mx-auto min-h-full w-full max-w-content bg-[var(--app-chat-canvas)] p-3"
                style={{ paddingTop: `calc(max(var(--app-safe-area-top), 0.75rem) + ${SESSION_DETAIL_HEADER_HEIGHT_PX}px)`, paddingBottom: 'calc(var(--app-safe-area-bottom) + 6rem)' }}>
                <div className="mx-auto flex min-h-full w-full max-w-content flex-col justify-between gap-4 py-1"
                    data-testid={props.testId} role="status" aria-live="polite" aria-label={props.label} aria-busy="true"
                    data-session-loading-animation="refresh-loop">
                    {MESSAGE_ROWS.map((row, index) => <div key={`${row.align}-${index}`} className={row.align === 'end' ? 'flex justify-end' : 'flex justify-start'}
                        data-testid="session-entry-message-skeleton" aria-hidden="true">
                        <div className={`${row.height} ${row.width} session-message-skeleton-refresh rounded-2xl`} style={{ animationDelay: `${index * 140}ms` }} />
                    </div>)}
                </div>
            </div>
        </div>
        <SessionDetailBottomDock bottom={0}>
            <SessionDetailBottomDockComposer testId={props.composerTestId}>
                <div className="px-3 pb-[calc(var(--app-safe-area-bottom)+0.75rem)] pt-2" aria-hidden="true">
                    <div className="mx-auto flex w-full max-w-content items-center gap-2">
                        <div className="h-11 flex-1 rounded-[22px] session-message-skeleton-refresh" style={{ animationDelay: '560ms' }} />
                        <div className="h-11 w-11 shrink-0 rounded-full session-message-skeleton-refresh" style={{ animationDelay: '700ms' }} />
                    </div>
                </div>
            </SessionDetailBottomDockComposer>
        </SessionDetailBottomDock>
    </>
}
