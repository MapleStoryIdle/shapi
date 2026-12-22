import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { cn } from '@/lib/utils'
import { CloseIcon } from '@/components/icons'
import { useTranslation } from '@/lib/use-translation'

export const Dialog = DialogPrimitive.Root
export const DialogTrigger = DialogPrimitive.Trigger

export const DialogContent = React.forwardRef<
    HTMLDivElement,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
        fullScreenOnMobile?: boolean
        hideClose?: boolean
        overlayClassName?: string
        overlayStyle?: React.CSSProperties
    }
>(({ className, children, fullScreenOnMobile = false, hideClose = false, overlayClassName, overlayStyle, ...props }, ref) => {
    const { t } = useTranslation()
    return (
        <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className={cn("fixed inset-0 z-50 bg-slate-950/40", overlayClassName)} style={overlayStyle} />
            <DialogPrimitive.Content
                ref={ref}
                className={cn(
                    fullScreenOnMobile
                        ? 'fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col rounded-none bg-[var(--app-dialog-bg)] p-0 shadow-2xl sm:inset-auto sm:left-1/2 sm:top-1/2 sm:block sm:h-auto sm:w-[calc(100vw-24px)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:p-4'
                        : 'app-safe-dialog fixed left-1/2 z-50 w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 rounded-3xl bg-[var(--app-dialog-bg)] p-4 shadow-2xl',
                    className
                )}
                {...props}
            >
                {children}
                {hideClose ? null : (
                    <DialogPrimitive.Close
                        className="absolute right-1.5 top-1.5 flex size-11 items-center justify-center rounded-full text-[var(--app-hint)] before:absolute before:size-[30px] before:rounded-full before:bg-[var(--app-secondary-bg)] hover:before:bg-[var(--app-border)] hover:text-[var(--app-fg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                        aria-label={t('button.close')}
                    >
                        <CloseIcon className="relative size-4" />
                    </DialogPrimitive.Close>
                )}
            </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
    )
})
DialogContent.displayName = 'DialogContent'

export const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    // pr-12 reserves space for the absolutely-positioned close button (top-right)
    // so long/breaking titles don't wrap underneath the tap target.
    <div className={cn('flex flex-col space-y-1.5 pr-12 text-center sm:text-left', className)} {...props} />
)

export const DialogTitle = React.forwardRef<
    HTMLHeadingElement,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Title
        ref={ref}
        className={cn('text-base font-semibold leading-none tracking-tight', className)}
        {...props}
    />
))
DialogTitle.displayName = 'DialogTitle'

export const DialogDescription = React.forwardRef<
    HTMLParagraphElement,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Description
        ref={ref}
        className={cn('text-sm text-[var(--app-hint)]', className)}
        {...props}
    />
))
DialogDescription.displayName = 'DialogDescription'
