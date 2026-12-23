import { MAX_UPLOAD_BYTES } from '@hapi/protocol'
import { ArrowUp, LoaderCircle, Plus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ComposerImageThumbnail, removeImageClass } from '@/components/ChatInput/ComposerImageThumbnail'
import { useComposerEnterBehavior } from '@/hooks/useComposerEnterBehavior'
import { isImageMimeType } from '@/lib/fileAttachments'
import { getShareTransfer } from '@/lib/shareTransfer'
import { useTranslation } from '@/lib/use-translation'

export function FirstMessageComposer(props: {
    shareTransferId?: string
    busy: boolean
    canSend: boolean
    sendLabel: string
    onSend: (text: string, files: File[]) => void
    children: ReactNode
}) {
    const { t } = useTranslation()
    const { composerEnterBehavior } = useComposerEnterBehavior()
    const [text, setText] = useState('')
    const [files, setFiles] = useState<File[]>([])
    const [share, setShare] = useState<'loading' | 'ready' | 'error'>(props.shareTransferId ? 'loading' : 'ready')
    const input = useRef<HTMLTextAreaElement>(null)
    const picker = useRef<HTMLInputElement>(null)

    // A share is an editable draft. Do not upload or send it just by opening the page.
    useEffect(() => {
        if (!props.shareTransferId) return
        let disposed = false
        void getShareTransfer(props.shareTransferId).then(payload => {
            if (disposed) return
            if (!payload) return setShare('error')
            setText([payload.title, payload.text, payload.url].filter(Boolean).join('\n').trim())
            setFiles(payload.files.map(file => new File([file.blob], file.name, { type: file.type })))
            setShare('ready')
        }).catch(() => { if (!disposed) setShare('error') })
        return () => { disposed = true }
    }, [props.shareTransferId])

    useLayoutEffect(() => {
        if (!input.current) return
        input.current.style.height = 'auto'
        input.current.style.height = input.current.scrollHeight + 'px'
    }, [text])

    const oversized = files.some(file => file.size > MAX_UPLOAD_BYTES)
    const disabled = props.busy || share === 'loading'
    const canSend = Boolean(props.canSend && !props.busy && share !== 'loading' && !oversized && (text.trim() || files.length))
    function submit() {
        if (canSend) props.onSend(text, files)
    }

    return <>
        <div className="min-w-0 rounded-[26px] border border-[var(--app-border)] bg-[var(--app-bg)] p-2 shadow-[0_4px_18px_rgba(0,0,0,0.045)] transition-colors focus-within:border-[var(--app-hint)]/40"
            onDragOver={event => event.preventDefault()}
            onDrop={event => {
                event.preventDefault()
                if (!disabled) setFiles([...files, ...Array.from(event.dataTransfer.files)])
            }}>
            {files.length > 0 && <div className="flex gap-2 overflow-x-auto px-2 pt-1">
                {files.map((file, index) => {
                    const remove = {
                        'aria-label': t('newSession.removeFile', { name: file.name }),
                        disabled,
                        onClick: () => setFiles(files.filter((_, i) => index !== i))
                    }
                    if (isImageMimeType(file.type)) {
                        return <span key={index} className="relative shrink-0">
                            <ComposerImageThumbnail file={file} />
                            <button type="button" {...remove} className={removeImageClass}>
                                <X aria-hidden className="size-4" />
                            </button>
                        </span>
                    }
                    return <button key={index} type="button" {...remove} title={file.name}
                        className={'flex min-h-10 max-w-[80%] shrink-0 items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] px-3 text-xs ' + (file.size > MAX_UPLOAD_BYTES ? 'text-red-600' : '')}>
                        <span className="truncate">{file.name}</span><X aria-hidden className="size-4 shrink-0" />
                    </button>
                })}
            </div>}
            <textarea ref={input} rows={2} value={text} readOnly={disabled}
                placeholder={t('newSession.prompt')} aria-label={t('newSession.prompt')}
                className="block max-h-[min(32dvh,16rem,calc(var(--app-viewport-height,100dvh)*0.32))] min-h-[4.5rem] w-full resize-none bg-transparent px-3 py-2.5 text-base leading-6 text-[var(--app-fg)] outline-none placeholder:text-[var(--app-hint)]"
                onChange={event => setText(event.target.value)}
                onPaste={event => {
                    if (disabled || !event.clipboardData.files.length) return
                    event.preventDefault()
                    setFiles([...files, ...Array.from(event.clipboardData.files)])
                }}
                onKeyDown={event => {
                    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229) return
                    if ((composerEnterBehavior === 'newline') !== (event.ctrlKey || event.metaKey)) return
                    event.preventDefault()
                    if (!event.repeat) submit()
                }}
            />
            <div className="@container flex min-w-0 items-center gap-0.5 sm:gap-1">
                <input ref={picker} hidden type="file" multiple disabled={disabled} onChange={event => {
                    setFiles([...files, ...Array.from(event.target.files ?? [])])
                    event.target.value = ''
                }} />
                <button type="button" aria-label={t('composer.attach')} title={t('composer.attach')} disabled={disabled}
                    onClick={() => picker.current?.click()} onMouseDown={event => event.preventDefault()}
                    className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-[var(--app-subtle-bg)] disabled:opacity-50 @max-[22rem]:w-9">
                    <Plus aria-hidden className="size-5" />
                </button>
                {props.children}
                <button type="button" disabled={!canSend} onClick={submit} onMouseDown={event => event.preventDefault()}
                    aria-label={props.sendLabel} aria-busy={props.busy} title={props.sendLabel}
                    className="ml-auto grid size-11 shrink-0 place-items-center rounded-full transition-opacity disabled:opacity-40">
                    <span className="grid size-9 place-items-center rounded-full bg-[var(--app-fg)] text-[var(--app-bg)]">
                        {props.busy ? <LoaderCircle aria-hidden className="size-5 motion-safe:animate-spin" /> : <ArrowUp className="size-5" aria-hidden />}
                    </span>
                </button>
            </div>
        </div>
        {oversized && <p role="alert" className="text-center text-sm text-red-600">{t('newSession.largeFile', { size: MAX_UPLOAD_BYTES / 1024 / 1024 })}</p>}
        {share === 'error' && <p role="alert" className="text-center text-sm text-red-600">{t('newSession.shareFailed')}</p>}
    </>
}
