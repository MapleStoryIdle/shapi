import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import Lightbox, { type ControllerRef, type Slide } from 'yet-another-react-lightbox'
import Captions from 'yet-another-react-lightbox/plugins/captions'
import Download from 'yet-another-react-lightbox/plugins/download'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import 'yet-another-react-lightbox/styles.css'
import 'yet-another-react-lightbox/plugins/captions.css'
import { useReducedMotion } from 'motion/react'
import { useTranslation } from '@/lib/use-translation'
import { useImageGallery, type ImagePreviewGalleryItem } from '@/components/image-preview-gallery'

export type { ImagePreviewGalleryItem } from '@/components/image-preview-gallery'

function toSlide(item: ImagePreviewGalleryItem): Slide {
    return {
        src: item.src,
        alt: item.label,
        title: item.fileName,
        download: {
            url: item.src,
            filename: item.fileName
        }
    }
}

export function ImagePreview(props: {
    src: string
    fileName: string
    label: string
    buttonClassName?: string
    imageClassName?: string
    onImageError?: () => void
    caption?: ReactNode
    gallery?: readonly ImagePreviewGalleryItem[]
    openOnMount?: boolean
}) {
    const { t } = useTranslation()
    const reducedMotion = useReducedMotion()
    const buttonRef = useRef<HTMLButtonElement>(null)
    const controllerRef = useRef<ControllerRef>(null)
    const { store, turn } = useImageGallery()
    const [viewerOpen, setViewerOpen] = useState(props.openOnMount ?? false)
    const [showControls, setShowControls] = useState(false)
    const [turnGallery, setTurnGallery] = useState<ImagePreviewGalleryItem[]>([])
    const item = useMemo(() => ({ src: props.src, fileName: props.fileName, label: props.label }), [props.src, props.fileName, props.label])
    const explicitGallery = props.gallery?.length ? props.gallery : undefined
    const items = useMemo(() => explicitGallery ?? (turnGallery.some((entry) => entry.src === item.src) ? turnGallery : [item]),
        [explicitGallery, item, turnGallery])

    useEffect(() => {
        if (!store || !turn || explicitGallery || !buttonRef.current) return
        return store.register(turn, buttonRef.current, item)
    }, [explicitGallery, item, store, turn])

    useEffect(() => {
        if (!viewerOpen || !store || !turn || explicitGallery) return
        const update = () => setTurnGallery(store.read(turn))
        const unsubscribe = store.subscribe(turn, update)
        update()
        store.loadPending(turn)
        return unsubscribe
    }, [explicitGallery, store, turn, viewerOpen])
    const currentIndex = useMemo(() => {
        const index = items.findIndex((item) => item.src === props.src)
        return index >= 0 ? index : 0
    }, [items, props.src])
    const [activeSource, setActiveSource] = useState(props.src)
    const viewerIndex = useMemo(() => {
        const index = items.findIndex((item) => item.src === activeSource)
        return index >= 0 ? index : currentIndex
    }, [activeSource, currentIndex, items])
    const slides = useMemo(() => items.map(toSlide), [items])

    const stopEvent = useCallback((event: SyntheticEvent) => {
        event.stopPropagation()
    }, [])

    const toggleControls = useCallback(() => {
        setShowControls((visible) => !visible)
        controllerRef.current?.focus()
    }, [])
    const onViewerClick = useCallback((event: SyntheticEvent) => {
        event.stopPropagation()
        if (event.target instanceof Element
            && event.target.matches('.yarl__slide_current, .yarl__slide_current .yarl__slide_wrapper')) {
            toggleControls()
        }
    }, [toggleControls])

    const openViewer = useCallback((event: SyntheticEvent) => {
        event.preventDefault()
        event.stopPropagation()
        if (store && turn && !explicitGallery) setTurnGallery(store.read(turn))
        setActiveSource(props.src)
        setShowControls(false)
        setViewerOpen(true)
    }, [explicitGallery, props.src, store, turn])

    const closeViewer = useCallback(() => {
        setViewerOpen(false)
    }, [])

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onPointerDown={stopEvent}
                onMouseDown={stopEvent}
                onTouchStart={stopEvent}
                onClick={openViewer}
                className={props.buttonClassName ?? 'group flex min-h-[18rem] w-full items-center justify-center overflow-auto rounded-md border border-[var(--app-border)] bg-[var(--app-code-bg)] p-3 text-left'}
                title={t('imagePreview.open')}
            >
                <img
                    src={props.src}
                    alt={props.label}
                    onError={props.onImageError}
                    className={props.imageClassName ?? 'max-h-[calc(100vh-14rem)] max-w-full object-contain transition-transform group-hover:scale-[1.01]'}
                    draggable={false}
                />
                {props.caption}
                <span className="sr-only">{props.fileName}</span>
            </button>

            <span className="contents" onClick={onViewerClick}>
                <Lightbox
                    className={`chat-media-viewer${showControls ? ' chat-media-viewer--controls' : ''}`}
                    open={viewerOpen}
                    close={closeViewer}
                    index={viewerIndex}
                    slides={slides}
                    plugins={[Captions, Download, Zoom]}
                    animation={{ fade: reducedMotion ? 0 : 160, swipe: reducedMotion ? 0 : 220 }}
                    carousel={{
                        finite: true,
                        preload: items.length > 1 ? 1 : 0,
                        padding: 0
                    }}
                    controller={{
                        ref: controllerRef,
                        closeOnBackdropClick: false,
                        closeOnPullDown: true,
                        closeOnPullUp: false,
                        aria: true
                    }}
                    zoom={{
                        maxZoomPixelRatio: 4,
                        scrollToZoom: true
                    }}
                    captions={{
                        showToggle: false,
                        descriptionMaxLines: 1
                    }}
                    labels={{
                        Close: t('imagePreview.close'),
                        Previous: t('imagePreview.previous'),
                        Next: t('imagePreview.next'),
                        Download: t('imagePreview.download'),
                        'Zoom in': t('imagePreview.zoomIn'),
                        'Zoom out': t('imagePreview.zoomOut'),
                        Lightbox: t('imagePreview.gallery'),
                        'Photo gallery': t('imagePreview.gallery'),
                        '{index} of {total}': t('imagePreview.counter')
                    }}
                    on={{
                        view: ({ index }) => setActiveSource(items[index]?.src ?? props.src),
                        click: toggleControls
                    }}
                    render={{
                        controls: () => showControls ? null : (
                            <button
                                type="button"
                                className="chat-media-reveal-controls"
                                onClick={toggleControls}
                            >
                                {t('imagePreview.showControls')}
                            </button>
                        )
                    }}
                    styles={{
                        container: {
                            backgroundColor: 'var(--chat-media-bg)'
                        },
                        button: {
                            filter: 'none'
                        }
                    }}
                />
            </span>
        </>
    )
}
