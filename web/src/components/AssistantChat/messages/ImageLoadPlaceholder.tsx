import type { ImageDownloadProgress } from '@/lib/image-download-progress'
import { formatImageBytes } from '@/lib/image-download-progress'
import { useTranslation } from '@/lib/use-translation'

export function ImageLoadPlaceholder(props: {
    status: 'queued' | 'loading'
    label: string
    progress?: ImageDownloadProgress | null
    totalHintBytes?: number
    className: string
}) {
    const { t } = useTranslation()
    const total = props.progress?.totalBytes ?? (props.totalHintBytes && props.totalHintBytes > 0 ? props.totalHintBytes : null)
    const loaded = props.progress?.loadedBytes ?? 0
    const speed = props.progress?.bytesPerSecond ?? 0
    const stateLabel = t(props.status === 'queued' ? 'imagePreview.queued' : 'imagePreview.loading')

    return (
        <div role="status" aria-label={`${props.label}: ${stateLabel}`}
            className={`${props.className} flex flex-col items-center justify-center gap-1.5 bg-[var(--app-subtle-bg)] px-3 text-center text-xs text-[var(--app-hint)]`}>
            <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
            <span>{stateLabel}</span>
            {total !== null || loaded > 0 ? (
                <span aria-hidden="true" className="max-w-full truncate tabular-nums">
                    {total !== null
                        ? `${formatImageBytes(loaded)} / ${formatImageBytes(total)}`
                        : `${t('imagePreview.downloaded')} ${formatImageBytes(loaded)}`}
                </span>
            ) : null}
            {props.status === 'loading' && speed > 0 ? (
                <span aria-hidden="true" className="tabular-nums">{formatImageBytes(speed)}/s</span>
            ) : null}
        </div>
    )
}
