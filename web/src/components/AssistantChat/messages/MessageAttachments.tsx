import { useEffect, useMemo, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import type { AttachmentMetadata } from '@/types/api'
import { FileIcon } from '@/components/FileIcon'
import { isPreviewableImageMimeType } from '@/lib/fileAttachments'
import { ImagePreview, type ImagePreviewGalleryItem } from '@/components/ImagePreview'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { useTranslation } from '@/lib/use-translation'
import { queueSessionImageLoad } from '@/lib/session-image-load-queue'
import type { ImageDownloadProgress } from '@/lib/image-download-progress'
import { ImageLoadPlaceholder } from './ImageLoadPlaceholder'

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type ImageAttachmentState = {
    status: 'queued' | 'loading' | 'ready' | 'error'
    src?: string
    progress?: ImageDownloadProgress
    error?: string
}

function attachmentErrorMessage(error: unknown): string {
    if (error && typeof error === 'object') {
        const status = (error as { status?: unknown }).status
        if (typeof status === 'number') return `HTTP ${status}`
    }
    if (error instanceof Error && error.name === 'AbortError') return 'Request timed out'
    return 'Unable to load image'
}

function shouldRetryAttachment(error: unknown): boolean {
    const status = error && typeof error === 'object'
        ? (error as { status?: unknown }).status
        : undefined
    if (typeof status === 'number') return status === 408 || status === 409 || status === 429 || status >= 500
    return error instanceof Error && (error.name === 'AbortError' || /timeout/i.test(error.message))
}

function ImageAttachmentGallery(props: { attachments: AttachmentMetadata[]; blockId?: string }) {
    const { attachments } = props
    const ctx = useHappyChatContext()
    const { t } = useTranslation()
    const nativeTarget = ctx.fileLinkTarget?.type === 'native-codex' ? ctx.fileLinkTarget : undefined
    const { sessionImage } = ctx
    const managed = sessionImage !== undefined
    const apiRef = useRef(ctx.api)
    apiRef.current = ctx.api
    const [openOnLoad, setOpenOnLoad] = useState<string | null>(null)
    const [imageStates, setImageStates] = useState<Partial<Record<string, ImageAttachmentState>>>({})
    const loadRef = useRef<((attachment: AttachmentMetadata) => void) | null>(null)
    const attachmentSignature = attachments.map((attachment) => [
        attachment.id,
        attachment.path,
        attachment.filename,
        attachment.mimeType
    ].join(':')).join('|')

    useEffect(() => {
        let disposed = false
        const objectUrls = new Set<string>()
        const retryTimers = new Set<ReturnType<typeof setTimeout>>()
        setImageStates(managed ? {} : Object.fromEntries(attachments.map((attachment) => [
            attachment.id,
            { status: 'queued' }
        ])))

        const sessionKey = nativeTarget
            ? `native:${nativeTarget.machineId}:${nativeTarget.sessionId}`
            : `session:${ctx.sessionId}`
        const load = (attachment: AttachmentMetadata, retryCount = 0) => {
            setImageStates((current) => ({ ...current, [attachment.id]: { status: 'queued' } }))
            void queueSessionImageLoad(sessionKey, () => {
                if (disposed) return Promise.resolve(null)
                setImageStates((current) => ({ ...current, [attachment.id]: { status: 'loading' } }))
                const onProgress = (progress: ImageDownloadProgress) => {
                    if (!disposed) setImageStates((current) => ({
                        ...current,
                        [attachment.id]: { status: 'loading', progress }
                    }))
                }
                return attachment.path.startsWith('native-codex:')
                    ? nativeTarget
                        ? apiRef.current.getNativeCodexAttachmentBlob(nativeTarget.sessionId, nativeTarget.machineId, attachment.id, 0, undefined, onProgress)
                        : Promise.reject(new Error('Native attachment target unavailable'))
                    : apiRef.current.getUploadedFileBlob(ctx.sessionId, attachment.path, 0, undefined, onProgress)
            })
                .then((blob) => {
                    if (disposed || !blob) return
                    if (!isPreviewableImageMimeType(blob.type)) {
                        throw new Error('Unsupported image type')
                    }
                    const src = URL.createObjectURL(blob)
                    objectUrls.add(src)
                    setImageStates((current) => ({
                        ...current,
                        [attachment.id]: { status: 'ready', src }
                    }))
                })
                .catch((error) => {
                    if (disposed) return
                    if (retryCount === 0 && shouldRetryAttachment(error)) {
                        const timer = setTimeout(() => {
                            retryTimers.delete(timer)
                            if (!disposed) load(attachment, 1)
                        }, 250)
                        retryTimers.add(timer)
                        return
                    }
                    setImageStates((current) => ({
                        ...current,
                        [attachment.id]: { status: 'error', error: attachmentErrorMessage(error) }
                    }))
                })
        }
        loadRef.current = load
        if (!managed) for (const attachment of attachments) load(attachment)

        return () => {
            disposed = true
            if (loadRef.current === load) loadRef.current = null
            for (const timer of retryTimers) clearTimeout(timer)
            retryTimers.clear()
            for (const objectUrl of objectUrls) {
                URL.revokeObjectURL(objectUrl)
            }
        }
    }, [attachmentSignature, managed, ctx.sessionId, nativeTarget?.sessionId, nativeTarget?.machineId])

    useEffect(() => {
        if (!sessionImage || sessionImage.blockId !== props.blockId || imageStates[sessionImage.imageId]) return
        const attachment = attachments.find(item => item.id === sessionImage.imageId)
        if (attachment && sessionImage.claim()) loadRef.current?.(attachment)
    }, [attachments, imageStates, props.blockId, sessionImage])

    const gallery = useMemo<ImagePreviewGalleryItem[]>(() => (
        attachments.flatMap((attachment) => {
            const image = imageStates[attachment.id]
            if (image?.status !== 'ready' || !image.src) return []
            return [{
                src: image.src,
                fileName: attachment.filename,
                label: attachment.filename
            }]
        })
    ), [attachments, imageStates])

    return (
        <div className="flex flex-wrap gap-2">
            {attachments.map((attachment) => {
                const image = imageStates[attachment.id]
                if (image?.status === 'ready' && image.src) {
                    return (
                        <ImagePreview
                            key={attachment.id}
                            src={image.src}
                            fileName={attachment.filename}
                            label={attachment.filename}
                            openOnMount={openOnLoad === attachment.id}
                            gallery={gallery}
                            buttonClassName="relative overflow-hidden rounded-lg text-left cursor-zoom-in"
                            imageClassName="max-h-48 max-w-full object-contain"
                            onImageError={() => setImageStates((current) => ({
                                ...current,
                                [attachment.id]: { status: 'error' }
                            }))}
                            caption={(
                                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-2 py-1.5">
                                    <span className="text-xs text-white/90 line-clamp-1">
                                        {attachment.filename}
                                    </span>
                                </div>
                            )}
                        />
                    )
                }

                if (image?.status === 'error' || (managed && !image)) {
                    return (
                        <button
                            key={attachment.id}
                            type="button"
                            onClick={() => {
                                if (managed) setOpenOnLoad(attachment.id)
                                loadRef.current?.(attachment)
                            }}
                            title={image?.error}
                            className="flex max-w-full items-center gap-2 rounded-lg border border-[var(--app-border)] px-3 py-2 text-left text-sm"
                        >
                            <FileIcon fileName={attachment.filename} size={20} />
                            <span className="min-w-0 truncate">{attachment.filename}</span>
                            <span className="shrink-0 text-[var(--app-link)]">{t(image ? 'imagePreview.retry' : 'imagePreview.load')}</span>
                        </button>
                    )
                }

                return <ImageLoadPlaceholder key={attachment.id}
                    status={image?.status === 'loading' ? 'loading' : 'queued'}
                    label={attachment.filename}
                    progress={image?.progress}
                    totalHintBytes={attachment.size}
                    className="h-32 w-40 max-w-full rounded-lg" />
            })}
        </div>
    )
}

function FileAttachment(props: { attachment: AttachmentMetadata }) {
    const { attachment } = props
    const ctx = useHappyChatContext()
    const { t } = useTranslation()
    const nativeTarget = ctx.fileLinkTarget?.type === 'native-codex' ? ctx.fileLinkTarget : undefined
    const [loading, setLoading] = useState(false)
    const [failed, setFailed] = useState(false)

    const openAttachment = async () => {
        if (loading) return
        setLoading(true)
        setFailed(false)
        const previewWindow = typeof window !== 'undefined'
            ? window.open('about:blank', '_blank', 'noopener,noreferrer')
            : null
        try {
            const blob = attachment.path.startsWith('native-codex:')
                ? nativeTarget
                    ? await ctx.api.getNativeCodexAttachmentBlob(nativeTarget.sessionId, nativeTarget.machineId, attachment.id)
                    : null
                : await ctx.api.getUploadedFileBlob(ctx.sessionId, attachment.path)
            if (!blob) throw new Error('Attachment target unavailable')
            const url = URL.createObjectURL(blob)
            if (previewWindow) {
                previewWindow.location.href = url
                window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
            } else {
                const link = document.createElement('a')
                link.href = url
                link.download = attachment.filename
                document.body.appendChild(link)
                link.click()
                link.remove()
                URL.revokeObjectURL(url)
            }
        } catch {
            previewWindow?.close()
            setFailed(true)
        } finally {
            setLoading(false)
        }
    }

    return (
        <button
            type="button"
            onClick={(event) => {
                event.stopPropagation()
                void openAttachment()
            }}
            disabled={loading}
            className="flex w-full items-center gap-2 rounded-lg bg-[var(--app-bg)] px-3 py-2 text-left disabled:opacity-70"
            title={t('file.page.download')}
            aria-label={`${t('file.page.download')}: ${attachment.filename}`}
        >
            <FileIcon fileName={attachment.filename} size={24} />
            <div className="min-w-0 flex-1">
                <div className="truncate text-base font-medium text-[var(--app-fg)]">
                    {attachment.filename}
                </div>
                <div className="text-xs text-[var(--app-hint)]">
                    {formatFileSize(attachment.size)}
                </div>
            </div>
            <span className="shrink-0 text-[var(--app-link)]" aria-hidden="true">
                {failed ? <span className="text-xs">{t('imagePreview.retry')}</span> : <Download size={16} />}
            </span>
        </button>
    )
}

export function MessageAttachments(props: { attachments: AttachmentMetadata[]; blockId?: string }) {
    const { attachments } = props
    const ctx = useHappyChatContext()
    if (!attachments || attachments.length === 0) return null
    const canPreview = (attachment: AttachmentMetadata) => isPreviewableImageMimeType(attachment.mimeType)
        && (!attachment.path.startsWith('native-codex:') || ctx.fileLinkTarget?.type === 'native-codex')
    const images = attachments.filter(canPreview)
    const files = attachments.filter(a => !canPreview(a))

    return (
        <div className="mt-2 flex flex-col gap-2">
            {images.length > 0 && (
                <ImageAttachmentGallery attachments={images} blockId={props.blockId} />
            )}
            {files.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    {files.map(attachment => (
                        <FileAttachment key={attachment.id} attachment={attachment} />
                    ))}
                </div>
            )}
        </div>
    )
}
