import { useState, useEffect, type ReactNode } from 'react'
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription
} from '@/components/ui/dialog'
import { LoaderCircle } from 'lucide-react'
import { Button } from './button'
import { ErrorNotice } from './Feedback'
import { useTranslation } from '@/lib/use-translation'

type ConfirmDialogProps = {
    isOpen: boolean
    onClose: () => void
    title: string
    description: ReactNode
    confirmLabel: string
    confirmingLabel: string
    onConfirm: () => Promise<void>
    isPending: boolean
    destructive?: boolean
    /** Scoped escape hatch for content-heavy confirmations, such as repair review. */
    contentClassName?: string
}

export function ConfirmDialog(props: ConfirmDialogProps) {
    const { t } = useTranslation()
    const {
        isOpen,
        onClose,
        title,
        description,
        confirmLabel,
        confirmingLabel,
        onConfirm,
        isPending,
        destructive = false,
        contentClassName
    } = props

    const [error, setError] = useState<string | null>(null)
    const [submitting, setSubmitting] = useState(false)
    const busy = submitting || isPending

    useEffect(() => {
        if (isOpen) {
            setError(null)
        }
    }, [isOpen])

    const handleConfirm = async () => {
        if (busy) return
        setSubmitting(true)
        setError(null)
        try {
            await onConfirm()
            onClose()
        } catch (err) {
            const message =
                err instanceof Error && err.message
                    ? err.message
                    : t('dialog.error.default')
            setError(message)
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent
                hideClose={busy}
                aria-busy={busy}
                className={`max-w-sm p-5 [overflow-wrap:anywhere] ${contentClassName ?? ''}`}
                overlayStyle={{ zIndex: 200 }}
                style={{ zIndex: 201 }}
            >
                <DialogHeader className="pr-0 text-left">
                    <DialogTitle className="pr-9 text-[17px] leading-6">{title}</DialogTitle>
                    {typeof description === 'string'
                        ? <DialogDescription className="mt-2 whitespace-pre-line leading-6">{description}</DialogDescription>
                        : <DialogDescription asChild><div className="mt-2 leading-6">{description}</div></DialogDescription>}
                </DialogHeader>

                {error && <div className="mt-3"><ErrorNotice>{error}</ErrorNotice></div>}

                <div className="mt-5 flex flex-wrap justify-end gap-2">
                    <Button
                        type="button"
                        variant="secondary"
                        onClick={onClose}
                        className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal sm:flex-none"
                        disabled={busy}
                    >
                        {t('button.cancel')}
                    </Button>
                    <Button
                        type="button"
                        variant={destructive ? 'destructive' : 'default'}
                        onClick={handleConfirm}
                        className="h-auto min-h-11 min-w-0 flex-1 whitespace-normal sm:flex-none"
                        disabled={busy}
                    >
                        {busy && <LoaderCircle size={16} aria-hidden className="mr-1.5 shrink-0 motion-safe:animate-spin" />}
                        {busy ? confirmingLabel : confirmLabel}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
