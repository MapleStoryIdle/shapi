import {
    SESSION_DETAIL_HEADER_ROW_CLASS,
    SESSION_DETAIL_HEADER_SAFE_AREA_CLASS
} from '@/components/SessionDetailHeader'
import { SessionDetailContent, SessionDetailSurface } from '@/components/SessionDetailSurface'
import { SessionConversationLoading } from '@/components/SessionConversationLoading'
import { mobileLayoutHeaderShellStyle } from '@/lib/mobileLayoutContract'
import { useTranslation } from '@/lib/use-translation'

function LoadingBackIcon() {
    return (
        <svg
            className="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d="M15 18l-6-6 6-6" />
        </svg>
    )
}

function SessionEntryLoadingHeader(props: {
    onBack: () => void
    backLabel: string
    title?: string
}) {
    return (
        <div
            className={`pointer-events-none absolute inset-x-0 top-0 z-40 isolate ${SESSION_DETAIL_HEADER_SAFE_AREA_CLASS}`}
            style={mobileLayoutHeaderShellStyle}
            data-testid="session-entry-loading-header"
        >
            <div className={SESSION_DETAIL_HEADER_ROW_CLASS}>
                <button
                    type="button"
                    onClick={props.onBack}
                    data-testid="session-entry-loading-back"
                    aria-label={props.backLabel}
                    title={props.backLabel}
                    className="pointer-events-auto touch-manipulation flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--app-fg)_14%,var(--app-bg))] bg-[var(--app-bg)] text-[var(--app-hint)] shadow-[0_8px_24px_rgba(15,23,42,0.10)] transition-colors hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] dark:shadow-[0_8px_24px_rgba(0,0,0,0.30)]"
                >
                    <LoadingBackIcon />
                </button>
                {props.title ? (
                    <div className="min-w-0 truncate text-[15px] font-semibold leading-5 text-[var(--app-fg)]">
                        {props.title}
                    </div>
                ) : null}
            </div>
        </div>
    )
}


/**
 * Cold SHAPI session navigation used to show a blank page with a centered
 * spinner until the session record arrived. Keep the wait in the familiar
 * conversation frame instead, so the header remains usable and the first
 * real messages replace a shape that already looks like the destination.
 */
export function SessionEntryLoading(props: { onBack: () => void; title?: string }) {
    const { t } = useTranslation()

    return (
        <SessionDetailSurface source="hapi" testId="session-entry-loading" initialLoading>
            <SessionEntryLoadingHeader
                onBack={props.onBack}
                backLabel={t('session.back')}
                title={props.title}
            />
            <SessionDetailContent ariaLabel={t('loading.session')}>
                <SessionConversationLoading
                    label={t('misc.loadingMessages')}
                    testId="session-entry-messages-loading"
                    composerTestId="session-entry-composer-skeleton"
                />
            </SessionDetailContent>
        </SessionDetailSurface>
    )
}
