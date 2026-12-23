import { CopyIcon } from '@/components/icons'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useOptionalToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'

export function LocalServiceOriginalAddress({ url }: { url: string }) {
    const { t } = useTranslation()
    const { copy } = useCopyToClipboard()
    const toast = useOptionalToast()

    const copyAddress = async () => {
        const succeeded = await copy(url)
        toast?.addToast({
            title: t(succeeded ? 'terminal.execution.copied' : 'terminal.execution.copyFailed'),
            kind: succeeded ? 'success' : 'error'
        })
    }

    return <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="shrink-0 text-[var(--app-hint)]">{t('localService.originalAddress')}</span>
        <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
            className="min-w-0 flex-1 truncate text-[var(--app-link)] underline-offset-2 hover:underline focus-visible:underline"
            title={url}>{url}</a>
        <button type="button" onClick={() => { void copyAddress() }}
            aria-label={t('localService.copyOriginalAddress')} title={t('localService.copyOriginalAddress')}
            className="flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-link)]">
            <CopyIcon className="size-4" />
        </button>
    </div>
}
