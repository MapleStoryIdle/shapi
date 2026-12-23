import { rememberFile } from './WorkspaceSearch/history'
import { ViewerButton } from './CodeViewer/Entry'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, ExternalLink, PanelsTopLeft, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { basename, resolveFullPath } from '@/utils/path'
import type { OpenLocalServiceResponse } from '@hapi/protocol/localServices'
import { ApiError, type ApiClient } from '@/api/client'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useOptionalAppContext } from '@/lib/app-context'
import { useQuery } from '@tanstack/react-query'
import { previewableWebUrl, type ChatFilePreview, type ChatPreview, type ChatUrlPreview } from './ChatPreviewContext'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { CodeBlock } from '@/components/CodeBlock'
import { DiffDisplay } from '@/components/DiffDisplay'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { queryKeys } from '@/lib/query-keys'
import { decodeBase64 } from '@/lib/utils'
import { useTranslation } from '@/lib/use-translation'
import { localServiceErrorKey } from '@/lib/open-local-service'
import { GlobeIcon } from '@/components/ToolCard/icons'
import { FilePreviewState } from '@/components/FilePreviewState'
import { classifyFilePreviewError, FilePreviewError } from '@/lib/file-preview-error'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useOptionalToast } from '@/lib/toast-context'
import { LocalServiceOriginalAddress } from '@/components/LocalServiceOriginalAddress'

const FRAME_LOAD_TIMEOUT_MS = 15_000
const LOCAL_FRAME_LOAD_TIMEOUT_MS = 60_000
const MAX_NATIVE_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_MIME_TYPES: Record<string, string> = {
    apng: 'image/apng', avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif',
    ico: 'image/x-icon', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    svg: 'image/svg+xml', webp: 'image/webp'
}
type PageMetadata = { title: string; icon: string | null; readonly?: boolean }

type DrawerProps = {
    preview: ChatPreview
    api?: ApiClient
    open: boolean
    onOpenChange: (open: boolean) => void
    onSearchBack?: () => void
    onViewSource?: () => void
    onWebMetadata?: (preview: ChatUrlPreview, icon: string | null) => void
}

export default function ChatPreviewDrawer(props: DrawerProps) {
    const app = useOptionalAppContext()
    const api = props.api ?? app?.api
    const { preview } = props
    return preview.type === 'url' && !preview.localService && api
        ? <PublicUrlPreview key={preview.url} {...props} preview={preview} api={api} />
        : <PreviewDialog {...props} />
}

function PublicUrlPreview(props: DrawerProps & { preview: ChatUrlPreview; api: ApiClient }) {
    const { preview, api } = props
    const page = useQuery({
        queryKey: ['web-reader', preview.url],
        queryFn: () => api.readWebPage(preview.url),
        enabled: props.open,
        retry: false,
        staleTime: 60_000,
        gcTime: 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false
    })
    const reader = page.isPending || page.isFetching ? 'pending' : page.isError || page.data.mode !== 'embed' ? 'blocked' : 'embed'
    return <PreviewDialog {...props} reader={reader} />
}

function ExternalWebLink({ preview, href, onOpenChange }: { preview: ChatUrlPreview; href: string; onOpenChange: (open: boolean) => void }) {
    const { t } = useTranslation()
    const attempted = useRef<ChatUrlPreview | null>(null)
    const [blocked, setBlocked] = useState(false)
    useEffect(() => {
        if (attempted.current === preview) return
        attempted.current = preview
        // A delayed check can lose user activation. Detect a blocked popup without
        // exposing the opener or sending the chat URL to the destination.
        let tab: Window | null = null
        try {
            tab = window.open('about:blank', '_blank')
            if (tab && !tab.closed) {
                tab.opener = null
                const link = tab.document.createElement('a')
                link.href = href
                link.rel = 'noopener noreferrer'
                tab.document.body.append(link)
                link.click()
                onOpenChange(false)
                return
            }
        } catch {
            tab?.close()
        }
        setBlocked(true)
    }, [preview, href, onOpenChange])
    if (!blocked) return null
    return createPortal(<div className="fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-1 rounded-xl bg-[var(--app-bg)] p-1 shadow-lg">
        <a className="chat-sheet-action chat-sheet-action-primary" href={href} target="_blank" rel="noopener noreferrer" onClick={() => onOpenChange(false)}>
            <ExternalLink size={17} aria-hidden="true" />{t('chatPreview.openNewTab')}
        </a>
        <button type="button" className="grid size-10 place-items-center" aria-label={t('button.close')} onClick={() => onOpenChange(false)}><X size={18} /></button>
    </div>, document.body)
}

function WebPreviewUnavailable({ url }: { url: string }) {
    const { t } = useTranslation()
    const href = previewableWebUrl(url)
    return <div className="flex h-full min-h-0 flex-col items-center overflow-y-auto px-5 py-6 text-center">
        <div className="my-auto flex flex-col items-center gap-3">
            <span className="flex size-14 items-center justify-center rounded-2xl bg-[var(--chat-sheet-selected)] text-[var(--chat-sheet-accent-text)]" aria-hidden="true">
                <PanelsTopLeft size={28} strokeWidth={1.5} />
            </span>
            <p role="status" className="text-base font-medium text-[var(--app-fg)]">{t('chatPreview.blocked')}</p>
            {href && <a href={href} target="_blank" rel="noopener noreferrer" className="chat-sheet-action chat-sheet-action-primary mt-1">
                <ExternalLink size={17} aria-hidden="true" />
                {t('chatPreview.openNewTab')}
            </a>}
        </div>
    </div>
}

function ErrorMessage({ message, retry }: { message: string; retry: () => void }) {
    const { t } = useTranslation()
    return <div role="alert" className="chat-sheet-feedback space-y-3">
        <p>{message}</p>
        <button type="button" className="chat-sheet-action chat-sheet-action-secondary" onClick={retry}>{t('localService.retry')}</button>
    </div>
}

export function FilePreview({ preview }: { preview: ChatFilePreview }) {
    const { t } = useTranslation()
    const markdown = /\.(?:mdx?|markdown)$/i.test(preview.path)
    const [mode, setMode] = useState<'source' | 'preview' | 'diff'>(preview.diff ? 'diff' : !preview.line && markdown ? 'preview' : 'source')
    const source = preview.source
    const native = source.type === 'native-codex'
    const extension = preview.path.split('.').pop()?.toLowerCase() ?? ''
    const imageType = Object.hasOwn(IMAGE_MIME_TYPES, extension) ? IMAGE_MIME_TYPES[extension] : undefined
    const image = Boolean(imageType)
    const file = useQuery({
        queryKey: native ? queryKeys.codexSessionFile(source.machineId, source.sessionId, preview.path) : queryKeys.sessionFile(source.sessionId, preview.path),
        queryFn: () => native ? preview.api.readCodexSessionFile(source.sessionId, source.machineId, preview.path) : preview.api.readSessionFile(source.sessionId, preview.path),
        enabled: !image && mode !== 'diff',
    })
    const diff = useQuery({
        queryKey: native ? ['native-file-diff', source.machineId, source.sessionId, preview.path, preview.staged] : queryKeys.gitFileDiff(source.sessionId, preview.path, preview.staged),
        queryFn: () => native
            ? preview.api.browseCodexSessionFiles(source.sessionId, source.machineId, { action: 'diff', path: preview.path, staged: preview.staged })
            : preview.api.getGitDiffFile(source.sessionId, preview.path, preview.staged),
        enabled: mode === 'diff' && !image,
    })
    const blob = useQuery({
        queryKey: native
            ? [...queryKeys.codexSessionFile(source.machineId, source.sessionId, preview.path), 'image']
            : queryKeys.sessionFileBlob(source.sessionId, preview.path),
        queryFn: async () => {
            if (!native) return preview.api.getSessionFileBlob(source.sessionId, preview.path)
            const result = await preview.api.readCodexSessionFile(source.sessionId, source.machineId, preview.path)
            if (!result.success) throw new Error(result.error || t('chatPreview.failed'))
            if (!result.content) throw new FilePreviewError('empty')
            // Bound browser decoding/allocation; the existing authenticated read API is unchanged.
            if (result.content.length > Math.ceil(MAX_NATIVE_IMAGE_BYTES / 3) * 4) {
                throw new FilePreviewError('tooLarge')
            }
            let binary: string
            try { binary = atob(result.content) } catch { throw new FilePreviewError('invalid') }
            if (binary.length > MAX_NATIVE_IMAGE_BYTES) throw new FilePreviewError('tooLarge')
            return new Blob([Uint8Array.from(binary, (char) => char.charCodeAt(0))], { type: imageType })
        },
        enabled: image,
        gcTime: 0,
    })
    const [imageUrl, setImageUrl] = useState<string>()
    const [imageFailed, setImageFailed] = useState(false)
    useEffect(() => {
        if (!blob.data) return
        const url = URL.createObjectURL(blob.data)
        setImageFailed(false)
        setImageUrl(url)
        return () => URL.revokeObjectURL(url)
    }, [blob.data])
    useEffect(() => {
        if (file.data?.success || imageUrl) rememberFile(preview, preview.path)
    }, [preview, file.data, imageUrl])
    const decoded = decodeBase64(file.data?.content ?? '')
    const query = image ? blob : mode === 'diff' ? diff : file
    if (query.isPending) return <p role="status" className="chat-sheet-feedback">{t('loading')}</p>
    if (query.error) return <FilePreviewState issue={classifyFilePreviewError(query.error)} busy={query.isFetching} retry={() => { void query.refetch() }} />
    if (imageFailed) return <FilePreviewState issue="invalid" busy={blob.isFetching} retry={() => { setImageFailed(false); void blob.refetch() }} />
    if (image && blob.data?.size === 0) return <FilePreviewState issue="empty" />
    if (image) return imageUrl ? <img src={imageUrl} alt={preview.path} onError={() => setImageFailed(true)} className="chat-sheet-group mx-auto max-h-[50dvh] max-w-full object-contain p-3" /> : null
    const data = mode === 'diff' ? diff.data : file.data
    const failed = data && !data.success
    const modes: Array<'source' | 'preview' | 'diff'> = ['source', ...(markdown ? ['preview'] as const : []), ...(!native || preview.diff ? ['diff'] as const : [])]
    return <div className="space-y-3">
        {modes.length > 1 ? <div className="chat-segmented chat-detail-tabs" role="group" aria-label={t('chatPreview.view')}
            style={{ '--chat-tab-count': modes.length, '--chat-tab-index': modes.indexOf(mode) } as CSSProperties}>
            {modes.map((value) =>
                <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)} className="chat-segment">{t(`chatPreview.${value}`)}</button>)}
        </div> : null}
        {failed ? <FilePreviewState issue={classifyFilePreviewError(data.error)} busy={query.isFetching} retry={() => { void query.refetch() }} />
            : mode === 'diff' ? diff.data?.stdout ? <DiffDisplay diffContent={diff.data.stdout} />
                : <p className="chat-sheet-feedback">{t('chatPreview.noDiff')}</p>
                : !decoded.ok ? <FilePreviewState issue="invalid" retry={() => { void file.refetch() }} />
                    : decoded.text.includes('\0') ? <FilePreviewState issue="unsupported" />
                    : decoded.text.length === 0 ? <FilePreviewState issue="empty" />
                    : mode === 'preview' ? <MarkdownRenderer content={decoded.text} standalone documentPreview document={preview} />
                        : <CodeBlock
                            code={decoded.text}
                            language={extension}
                            highlightLine={preview.line}
                            searchMatch={preview.searchMatch}
                        />}
    </div>
}

function UrlPreview({ preview, onMetadata, fullScreen, onUnavailable }: { preview: ChatUrlPreview; onMetadata: (metadata: PageMetadata | null) => void; fullScreen: boolean; onUnavailable: (preview: ChatUrlPreview) => void }) {
    const { t } = useTranslation()
    const [localUrl, setLocalUrl] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [attempt, setAttempt] = useState(0)
    const [frameAttempt, setFrameAttempt] = useState(0)
    const [frameState, setFrameState] = useState<'loading' | 'ready' | 'failed'>('loading')
    const pending = useRef<{ preview: ChatUrlPreview; attempt: number; promise: Promise<OpenLocalServiceResponse> } | null>(null)
    const frameRef = useRef<HTMLIFrameElement>(null)
    const syncSelection = () => {
        if (preview.localService) frameRef.current?.contentWindow?.postMessage({ type: 'shapi:preview-selection', disabled: fullScreen }, '*')
    }
    useEffect(() => {
        syncSelection()
    }, [fullScreen, localUrl, preview.localService])
    useEffect(() => {
        if (!preview.localService) return
        let cancelled = false
        setLocalUrl(null)
        setError(null)
        onMetadata(null)
        if (!pending.current || pending.current.preview !== preview || pending.current.attempt !== attempt) {
            pending.current = { preview, attempt, promise: preview.localService.api.openLocalService({
                ...preview.localService.request, presentation: 'embed'
            }) }
        }
        void pending.current.promise.then((result) => {
            const url = new URL(result.url)
            if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
                || !/^\/(?:preview\/[a-f0-9]{32}\/)?__shapi_local\/embed\/[a-f0-9]{64}\//.test(url.pathname)) {
                throw new Error(t('chatPreview.failed'))
            }
            if (!cancelled) {
                setFrameState('loading')
                setLocalUrl(url.href)
            }
        }).catch((reason: unknown) => {
            if (!cancelled) setError(t(localServiceErrorKey(reason instanceof ApiError ? reason.code : null)))
        })
        return () => { cancelled = true }
    }, [preview, attempt, t, onMetadata])
    useEffect(() => {
        if (!localUrl) return
        const expected = new URL(localUrl)
        const scope = expected.pathname.match(/^\/(?:preview\/[a-f0-9]{32}\/)?__shapi_local\/embed\/[a-f0-9]{64}(?=\/)/)?.[0]
        if (!scope) return
        const receive = (event: MessageEvent<unknown>) => {
            // Opaque frames serialize their origin as null. Origin alone is
            // never authentication: only this exact iframe can update its label.
            if (event.origin !== 'null' || !frameRef.current || event.source !== frameRef.current.contentWindow) return
            const data = event.data
            if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'shapi:preview-metadata'
                || !('title' in data) || typeof data.title !== 'string' || data.title.length > 200) return
            let icon: string | null = null
            if ('icon' in data && typeof data.icon === 'string' && data.icon.length < 8192) {
                try {
                    const url = new URL(data.icon)
                    if (url.origin === expected.origin && url.pathname.startsWith(scope + '/') && !url.username && !url.password) icon = url.href
                } catch { /* Keep the generic web icon. */ }
            }
            // The document is ready before a media-heavy page finishes loading.
            // Waiting for iframe.onload can wrongly report a healthy preview as offline.
            setFrameState('ready')
            onMetadata({ title: data.title.trim(), icon })
        }
        window.addEventListener('message', receive)
        return () => window.removeEventListener('message', receive)
    }, [localUrl, onMetadata])
    const url = preview.localService ? localUrl : preview.url
    const failFrame = useCallback(() => {
        if (preview.localService) setFrameState('failed')
        else onUnavailable(preview)
    }, [preview, onUnavailable])
    useEffect(() => {
        if (!url || frameState !== 'loading') return
        const timeout = window.setTimeout(failFrame, preview.localService ? LOCAL_FRAME_LOAD_TIMEOUT_MS : FRAME_LOAD_TIMEOUT_MS)
        return () => window.clearTimeout(timeout)
    }, [url, frameAttempt, frameState, preview.localService, failFrame])
    return <div className="flex h-full min-h-0 flex-1 flex-col">
        {preview.localService && (!fullScreen || error || frameState === 'failed') ?
            <div className="border-b border-[var(--app-border)] px-4"><LocalServiceOriginalAddress url={preview.localService.request.url} /></div> : null}
        {error || frameState === 'failed' ? <div className="p-4"><ErrorMessage message={error ?? t('localService.failed')} retry={() => {
            setFrameState('loading')
            setFrameAttempt((value) => value + 1)
            setLocalUrl(null)
            setAttempt((value) => value + 1)
        }} /></div> : url ? <div className="relative min-h-0 flex-1">
            {frameState === 'loading' ? <p role="status" className="chat-sheet-feedback absolute inset-0 z-[1] m-0 flex items-center justify-center">{t('loading')}</p> : null}
            <iframe ref={frameRef} key={`${url}:${frameAttempt}`} title={t('chatPreview.web')} src={url} referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-forms" onLoad={() => { setFrameState('ready'); syncSelection() }} onErrorCapture={failFrame}
                className="block h-full min-h-0 w-full border-0 bg-white" />
        </div> : <p role="status" className="chat-sheet-feedback">{t('localService.opening')}</p>}
    </div>
}

function PreviewDialog(props: DrawerProps & { reader?: 'pending' | 'blocked' | 'embed' }) {
    const { preview } = props
    const mobile = useMobileSheet()
    const [failedFrame, setFailedFrame] = useState<ChatUrlPreview | null>(null)
    const { t } = useTranslation()
    const { copy, copied } = useCopyToClipboard()
    const toast = useOptionalToast()
    const [page, setPage] = useState<{ preview: ChatPreview; metadata: PageMetadata } | null>(null)
    const [failedIcon, setFailedIcon] = useState<string | null>(null)
    const [fullScreen, setFullScreen] = useState(false)
    const metadata = page?.preview === preview ? page.metadata : null
    const onMetadata = useCallback((next: PageMetadata | null) => {
        setPage(next ? { preview, metadata: next } : null)
        if (preview.type === 'url') props.onWebMetadata?.(preview, next?.icon ?? null)
    }, [preview, props.onWebMetadata])
    const pageTitle = preview.type === 'url' ? metadata?.title || preview.localService?.request.url || preview.url : ''
    const pageIcon = metadata?.icon && metadata.icon !== failedIcon ? metadata.icon : null
    const copyPreviewLink = async () => {
        if (preview.type !== 'url') return
        // Copy the reconnectable launch route, never an expiring embed grant.
        const succeeded = await copy(new URL(preview.url, window.location.href).href)
        toast?.addToast({ title: t(succeeded ? 'terminal.execution.copied' : 'terminal.execution.copyFailed'), kind: succeeded ? 'success' : 'error' })
    }
    const unavailable = props.reader === 'blocked' || failedFrame === preview
    if (!mobile && props.open && preview.type === 'url' && !preview.localService) {
        if (props.reader === 'pending') return null
        const href = unavailable && previewableWebUrl(preview.url)
        if (href) return <ExternalWebLink preview={preview} href={href} onOpenChange={props.onOpenChange} />
    }
    return <ChatDetailDialog open={props.open} onOpenChange={props.onOpenChange}
        title={preview.type === 'file' ? basename(preview.path) : pageTitle}
        header={preview.type === 'file' ? (
            <div className="flex min-w-0 items-center gap-1 sm:pr-11">
                {props.onSearchBack && <button type="button" className="grid size-10 shrink-0 place-items-center" aria-label={t('session.action.searchBack')} onClick={props.onSearchBack}><ArrowLeft size={18} /></button>}
                <Dialog.Title className="min-w-0 [overflow-wrap:anywhere]">{basename(preview.path)}</Dialog.Title>
                {props.onViewSource && <ViewerButton path={preview.path} onOpen={props.onViewSource} />}
                <DetailCopyButton value={resolveFullPath(preview.path, preview.workspacePath)} label={t('file.page.copyPath')} iconOnly />
            </div>
        ) : (
            <div className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-[var(--app-hint)]">
                    {pageIcon ? <img src={pageIcon} alt="" width={20} height={20} referrerPolicy="no-referrer" className="size-5 object-contain" onError={() => { setFailedIcon(pageIcon); props.onWebMetadata?.(preview, null) }} /> : <GlobeIcon className="size-5" />}
                </span>
                <Dialog.Title className="min-w-0 truncate">
                    <button type="button" className="chat-preview-copy-title block min-h-11 max-w-full truncate text-left"
                        title={t('chatPreview.copyLink')} aria-description={t('chatPreview.copyLink')}
                        onClick={() => { void copyPreviewLink() }}>{pageTitle}</button>
                </Dialog.Title>
                {metadata?.readonly ? <span className="shrink-0 text-xs font-medium text-[var(--app-hint)]">readonly</span> : null}
                <span role="status" className="sr-only">{copied ? t('terminal.execution.copied') : ''}</span>
            </div>
        )}
        fixedHeight={preview.type === 'url'}
        fullScreenControl={preview.type === 'url'}
        onFullScreenChange={setFullScreen}
        bodyClassName={preview.type === 'url' ? 'chat-web-preview-body' : undefined}
        testId="chat-preview-drawer" desktopClassName="max-w-4xl">
        {preview.type === 'file'
            ? <FilePreview key={JSON.stringify([preview.source, preview.path, preview.line, preview.column, preview.anchor, preview.diff])} preview={preview} />
            : props.reader === 'pending' ? <p role="status" className="chat-sheet-feedback">{t('loading')}</p>
            : unavailable ? <WebPreviewUnavailable url={preview.url} />
            : <UrlPreview key={preview.url} preview={preview} onMetadata={onMetadata} fullScreen={fullScreen} onUnavailable={setFailedFrame} />}
    </ChatDetailDialog>
}
