import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { ArrowRightIcon, CheckIcon, CloseIcon } from '@/components/icons'
import type { ToastKind } from '@/lib/toast-context'
import { cn } from '@/lib/utils'

const toastVariants = cva(
    'app-toast-enter pointer-events-auto relative mx-auto w-full max-w-[420px] overflow-hidden rounded-[22px] border border-[var(--app-border)] bg-[color-mix(in_srgb,var(--app-dialog-bg)_94%,transparent)] text-left text-[var(--app-fg)] shadow-[0_14px_40px_rgba(0,0,0,0.16)] backdrop-blur-xl backdrop-saturate-150',
    {
        variants: {
            kind: {
                success: '',
                info: '',
                warning: '',
                error: ''
            }
        },
        defaultVariants: {
            kind: 'info'
        }
    }
)

export type ToastProps = VariantProps<typeof toastVariants> & {
    kind: ToastKind
    title: string
    body: string
    className?: string
    onClose?: () => void
    onNavigate?: () => void
}

function ToastStatusIcon({ kind }: { kind: ToastKind }) {
    if (kind === 'success') {
        return <CheckIcon className="h-4 w-4" />
    }
    if (kind === 'warning') {
        return (
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 8v5" />
                <path d="M12 17h.01" />
                <path d="m10.3 4.8-7 12.1A2 2 0 0 0 5 20h14a2 2 0 0 0 1.7-3.1l-7-12.1a2 2 0 0 0-3.4 0Z" />
            </svg>
        )
    }
    if (kind === 'error') {
        return (
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 12h3l2-4 2 8 1.5-4H18" />
                <rect x="3" y="4" width="18" height="16" rx="5" />
            </svg>
        )
    }
    return (
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="8" />
            <path d="M12 10v5" />
            <path d="M12 7h.01" />
        </svg>
    )
}

export function Toast({ title, body, onClose, onNavigate, className, kind }: ToastProps) {
    const handleClose = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation()
        onClose?.()
    }

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!onNavigate || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        onNavigate()
    }

    const navigable = Boolean(onNavigate)

    return (
        <div
            className={cn(toastVariants({ kind }), navigable && 'cursor-pointer active:scale-[0.99]', className)}
            role={navigable ? 'button' : kind === 'error' ? 'alert' : 'status'}
            tabIndex={navigable ? 0 : undefined}
            onClick={onNavigate}
            onKeyDown={handleKeyDown}
            data-toast-kind={kind}
        >
            <div className="flex min-h-14 items-center gap-2.5 px-3.5 py-2.5">
                <span className="app-toast-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full" data-toast-icon={kind} aria-hidden="true">
                    <ToastStatusIcon kind={kind} />
                </span>
                <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold leading-5">{title}</div>
                    {body ? <div className="mt-0.5 text-[13px] leading-[1.45] text-[var(--app-hint)]">{body}</div> : null}
                </div>
                {navigable ? <ArrowRightIcon className="h-4 w-4 shrink-0 text-[var(--app-hint)]" aria-hidden="true" /> : null}
                {onClose ? (
                    <button
                        type="button"
                        className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                        onClick={handleClose}
                        aria-label="Dismiss"
                    >
                        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--app-subtle-bg)]"><CloseIcon className="h-3.5 w-3.5" /></span>
                    </button>
                ) : null}
            </div>
        </div>
    )
}
