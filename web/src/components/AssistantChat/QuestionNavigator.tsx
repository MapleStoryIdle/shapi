import { Fragment, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, ImageIcon, LoaderCircle, Paperclip } from 'lucide-react'
import { getConversationMessageAnchorId, isLocatableOutlineBlock, PROMPTS_PER_PAGE, promptPage, promptPreview } from '@/chat/outline'
import type { ChatBlock, UserTextBlock } from '@/chat/types'
import { useDrawerExitPresence } from '@/hooks/useDrawerExitPresence'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useTranslation } from '@/lib/use-translation'

type Item = UserTextBlock
type Direction = 'older' | 'newer'
type Viewport = RefObject<HTMLDivElement | null>

export type QuestionNavigation = {
    browse: () => void
    cancel: () => void
}

function findRow(viewport: HTMLElement, id: string) {
    const row = document.getElementById(getConversationMessageAnchorId('user-text:' + id))
    return row && viewport.contains(row) ? row : null
}

function readingLine(viewport: HTMLElement) {
    const padding = viewport.firstElementChild ? parseFloat(getComputedStyle(viewport.firstElementChild).paddingTop) : 0
    const bounds = viewport.getBoundingClientRect()
    return bounds.top + Math.max(padding || 0, viewport.clientHeight * 0.2) * (bounds.height / viewport.clientHeight)
}

function alignRow(viewport: HTMLElement, row: HTMLElement) {
    // The mobile drawer scales its background while open. Translate screen
    // coordinates back into the thread's unscaled scroll units.
    const scale = viewport.getBoundingClientRect().height / viewport.clientHeight
    const delta = (row.getBoundingClientRect().top - readingLine(viewport)) / (scale || 1)
    if (Math.abs(delta) >= 1) viewport.scrollTop += delta
}

// Keep an explicit selection even when the browser clamps the first/last jump.
function locate(viewport: HTMLElement, items: readonly Item[], selected: string | null) {
    const index = selected ? items.findIndex(item => item.id === selected) : -1
    if (index >= 0) return index
    const line = readingLine(viewport)
    let low = 0
    let high = items.length
    while (low < high) {
        const mid = (low + high) >>> 1
        const row = findRow(viewport, items[mid].id)
        if (row && row.getBoundingClientRect().top <= line + 2) low = mid + 1
        else high = mid
    }
    return low - 1
}

function promptDates(locale: string, yesterdayLabel: string) {
    const today = new Date()
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    function day(date: Date) {
        if (date.toDateString() === today.toDateString()) return ''
        if (date.toDateString() === yesterday.toDateString()) return yesterdayLabel
        return date.toLocaleDateString(locale, {
            year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
            month: 'short', day: 'numeric',
        })
    }
    return { time, day }
}

export function ConversationOutlinePanel(props: {
    title: string
    items: readonly Item[]
    currentId?: string
    hasMoreMessages: boolean
    hasNewerMessages?: boolean
    isLoadingMoreMessages: boolean
    onLoadMore: () => void
    onLoadNewer?: () => void
    onSelect: (item: Item) => void
}) {
    const { t, locale } = useTranslation()
    const list = useRef<HTMLDivElement>(null)
    const rows = useMemo(() => {
        const { time, day } = promptDates(locale, t('shares.timeline.yesterday'))
        return props.items.map(item => {
            const date = new Date(item.createdAt)
            return { item, time: time.format(date), day: day(date), ...promptPreview(item, t('session.questions.code')) }
        })
    }, [props.items, locale, t])
    useLayoutEffect(() => {
        const container = list.current
        if (!container) return
        container.scrollTop = 0
        const row = container.querySelector<HTMLElement>('[aria-current="true"]')
        if (row && container.scrollHeight > container.clientHeight) {
            container.scrollTop = row.getBoundingClientRect().top - container.getBoundingClientRect().top
                - (container.clientHeight - row.clientHeight) / 2
        }
    }, [rows])
    const pageButton = (older: boolean) => {
        const Icon = older ? ChevronLeft : ChevronRight
        const available = older ? props.hasMoreMessages : props.hasNewerMessages
        return <button type="button" disabled={props.isLoadingMoreMessages || !available}
            className={`flex min-h-11 flex-1 items-center justify-center gap-1 rounded-lg text-sm font-medium text-[var(--app-link)] enabled:hover:bg-[var(--app-subtle-bg)] disabled:text-[var(--app-hint)] disabled:opacity-50 ${older ? '' : 'flex-row-reverse'}`}
            onClick={older ? props.onLoadMore : props.onLoadNewer}>
            <Icon aria-hidden className="size-4" />
            {t(older ? 'session.questions.older' : 'session.questions.newer')}
        </button>
    }
    return <div className="flex min-h-0 flex-col" aria-label={props.title} aria-busy={props.isLoadingMoreMessages}>
        <div ref={list} className="app-scroll-y min-h-0 max-h-[min(54dvh,24rem)] overscroll-contain">
            {!rows.length && <p className="py-4 text-center text-sm text-[var(--app-hint)]">
                {t(props.isLoadingMoreMessages ? 'misc.loading' : 'session.questions.empty')}
            </p>}
            {rows.map(({ item, time, day, label, images, files }, index) =>
                <Fragment key={item.id}>
                    {day && day !== rows[index - 1]?.day && <div className="flex items-center gap-3 px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-hint)] [@media(max-height:640px)]:pt-1">
                        {day}<span className="h-px flex-1 bg-[var(--app-divider)]" />
                    </div>}
                    <button type="button" data-prompt={`outline:user-text:${item.id}`} aria-current={item.id === props.currentId}
                        className="group relative flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 py-3 text-left text-[15px] leading-[22px] hover:bg-[var(--app-subtle-bg)] aria-current:bg-[color-mix(in_srgb,var(--app-link)_8%,transparent)] aria-current:font-medium aria-current:text-[var(--app-link)] sm:text-sm [@media(max-height:640px)]:min-h-11 [@media(max-height:640px)]:py-2.5"
                        onClick={() => props.onSelect(item)}>
                        <span aria-hidden className="absolute left-0 h-4 w-[3px] rounded-full group-aria-current:bg-[var(--app-link)]" />
                        {(label || (!images && !files)) && <span className="min-w-0 flex-1 line-clamp-2 [overflow-wrap:anywhere] [@media(max-height:640px)]:line-clamp-1">
                            {label || t('session.questions.emptyMessage')}
                        </span>}
                        {images > 0 && <span role="img" className="inline-flex items-center gap-1 text-xs leading-[22px]" aria-label={t('session.questions.images', { count: images })}>
                            <ImageIcon className="size-4" aria-hidden />{images}
                        </span>}
                        {files > 0 && <span role="img" className="inline-flex items-center gap-1 text-xs leading-[22px]" aria-label={t('session.questions.files', { count: files })}>
                            <Paperclip className="size-4" aria-hidden />{files}
                        </span>}
                        <time className="ml-auto shrink-0 text-xs font-normal tabular-nums text-[var(--app-hint)] group-aria-current:text-inherit">{time}</time>
                    </button>
                </Fragment>
            )}
        </div>
        {(props.hasMoreMessages || props.hasNewerMessages) && <div className="mt-1 flex shrink-0 items-center border-t border-[var(--app-divider)]">
            {pageButton(true)}
            {props.isLoadingMoreMessages && <LoaderCircle aria-label={t('misc.loading')} className="size-4 animate-spin text-[var(--app-hint)] motion-reduce:animate-none" />}
            {pageButton(false)}
        </div>}
    </div>
}

export function QuestionNavigator(props: {
    control: Ref<QuestionNavigation>
    viewport: Viewport
    blocks: readonly ChatBlock[]
    hasOlder: boolean
    hasNewer: boolean
    canAutoFill: boolean
    loading: boolean
    load: (direction: Direction) => Promise<boolean>
    pending: () => Promise<boolean> | null
    beginReview: () => void
    open: boolean
    setOpen: (open: boolean) => void
    hidden?: boolean
}) {
    const { t } = useTranslation()
    const [visible, setVisible] = useState(false)
    const [fading, setFading] = useState(false)
    const [paging, setPaging] = useState(false)
    const [position, setPosition] = useState(-1)
    const selection = useRef<string | null>(null)
    const timer = useRef<number | undefined>(undefined)
    const frame = useRef(0)
    const drawerMounted = useDrawerExitPresence(props.open)
    const active = visible || drawerMounted
    // Do not parse prompts on every streamed token when the rail is hidden.
    const items = useMemo(() => active ? props.blocks.filter(isLocatableOutlineBlock) : [], [active, props.blocks])
    const latest = useRef({ ...props, items })
    useLayoutEffect(() => { latest.current = { ...props, items } })

    // A streaming update can regroup earlier replies or change their height
    // after the rail fades. Pin only explicit jumps, never a manual scroll.
    const realign = useCallback(() => {
        const viewport = latest.current.viewport.current
        if (!viewport || !selection.current || latest.current.pending()) return
        const row = findRow(viewport, selection.current)
        if (row) alignRow(viewport, row)
    }, [])
    useLayoutEffect(realign, [props.blocks, realign])
    useEffect(() => {
        const content = props.viewport.current?.firstElementChild
        if (!content || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(realign)
        observer.observe(content)
        return () => observer.disconnect()
    }, [props.viewport, realign])

    const reveal = useCallback(() => {
        window.clearTimeout(timer.current)
        setFading(false)
        setVisible(true)
        timer.current = window.setTimeout(() => {
            setFading(true)
            timer.current = window.setTimeout(() => setVisible(false), 150)
        }, 2000)
    }, [])
    const update = useCallback(() => {
        const viewport = latest.current.viewport.current
        if (!viewport) return
        setPosition(locate(viewport, items, selection.current))
    }, [items])
    useLayoutEffect(() => {
        if (!active) return
        update()
        const viewport = props.viewport.current
        const scroll = () => {
            if (latest.current.open) return
            reveal()
            cancelAnimationFrame(frame.current)
            frame.current = requestAnimationFrame(update)
        }
        viewport?.addEventListener('scroll', scroll, { passive: true })
        return () => {
            viewport?.removeEventListener('scroll', scroll)
            cancelAnimationFrame(frame.current)
        }
    }, [active, update, reveal, props.viewport])
    useEffect(() => () => window.clearTimeout(timer.current), [])
    useImperativeHandle(props.control, () => ({
        browse() {
            selection.current = null
            reveal()
            if (active) {
                cancelAnimationFrame(frame.current)
                frame.current = requestAnimationFrame(update)
            }
        },
        cancel() {
            selection.current = null
            setVisible(false)
            window.clearTimeout(timer.current)
        }
    }), [active, reveal, update])

    // Snapshot just the visible five. A stream update must not move a row
    // under the finger, and prepending a page changes every array offset.
    const listRequest = useRef(0)
    const [page, setPage] = useState<readonly Item[]>([])
    const [currentId, setCurrentId] = useState<string>()
    const showPage = useCallback(async (direction?: Direction, boundary?: string) => {
        const token = ++listRequest.current
        const initial = latest.current
        if (!direction) {
            const viewport = initial.viewport.current
            const index = viewport ? locate(viewport, initial.items, selection.current) : -1
            boundary = initial.items[index]?.id ?? initial.items[0]?.id
            setCurrentId(boundary)
        }
        const read = () => promptPage(latest.current.items, boundary, direction)
        let result = read()
        if (!direction) setPage(result)
        const more = direction ?? (initial.hasOlder ? 'older' : 'newer')
        const available = () => {
            // Just opening the list must not evict the message being read.
            if (!direction && !latest.current.canAutoFill) return false
            return more === 'older' ? latest.current.hasOlder : latest.current.hasNewer
        }
        if (result.length < PROMPTS_PER_PAGE && available()) {
            initial.beginReview()
            setPaging(true)
            const pending = initial.pending()
            if (pending) {
                await pending
                if (token !== listRequest.current) return
                result = read()
            }
            // Do not scan a long stretch of tool output just to open a menu.
            // If still short after three pages, allow another explicit tap.
            for (let count = 0; count < 3 && result.length < PROMPTS_PER_PAGE && available(); count++) {
                const loaded = await latest.current.load(more)
                if (token !== listRequest.current) return
                if (!loaded) break
                if (!direction && !boundary) {
                    boundary = (more === 'older' ? latest.current.items.at(-1) : latest.current.items[0])?.id
                    setCurrentId(boundary)
                }
                result = read()
            }
        }
        setPaging(false)
        if (result.length || !direction || !latest.current.items.length) setPage(result)
    }, [])

    const ready = props.blocks.length > 0 || props.hasOlder || props.hasNewer
    useLayoutEffect(() => {
        if (props.open && ready) void showPage()
        if (!drawerMounted) setPage(previous => previous.length ? [] : previous)
        return () => { listRequest.current++ }
    }, [props.open, ready, showPage, drawerMounted])

    function jump(item: Item) {
        const viewport = latest.current.viewport.current
        if (!viewport) return
        const row = findRow(viewport, item.id)
        if (!row) return
        latest.current.beginReview()
        selection.current = item.id
        alignRow(viewport, row)
        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            row.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--app-link) 15%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 900 })
        }
        const index = latest.current.items.findIndex(entry => entry.id === item.id)
        setPosition(index)
        latest.current.setOpen(false)
        reveal()
    }

    const current = items[position]
    const progress = items.length ? `${current ? position + 1 : '–'}/${items.length}${props.hasOlder || props.hasNewer ? '+' : ''}` : ''
    const listTitle = [t('session.questions.title'), progress].filter(Boolean).join(' · ')
    // The ticks describe the loaded window, not a percentage of the entire session.
    const tick = current && items.length > 1 ? Math.round(4 * position / (items.length - 1)) : 2
    if (!active) return null
    return <>
        {!props.hidden && !props.open && (items.length > 0 || props.hasOlder || props.hasNewer) &&
            <nav aria-label={t('session.questions.title')} data-testid="question-rail"
                className={`absolute right-[var(--app-safe-area-right)] top-1/2 z-10 -translate-y-1/2 transition-opacity animate-in fade-in duration-150 motion-reduce:animate-none motion-reduce:transition-none ${fading ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
                onPointerDown={reveal} onMouseDown={event => event.preventDefault()}>
                <button type="button" onClick={() => props.setOpen(true)}
                    className="group flex size-11 touch-manipulation items-center justify-end focus-visible:outline-2 focus-visible:outline-[var(--app-link)]"
                    title={listTitle} aria-haspopup="dialog"
                    aria-label={t('session.questions.list', { count: items.length })}>
                    <span aria-hidden className="flex flex-col items-end gap-[3px] opacity-60 motion-safe:transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                        {[0, 1, 2, 3, 4].map(index => (
                            <span key={index} className={`h-0.5 rounded-l-full motion-safe:transition-[width,background-color] motion-safe:duration-150 ${index === tick
                                ? 'w-3 bg-[var(--app-link)]'
                                : 'w-1.5 bg-[var(--app-hint)] opacity-60'}`} />
                        ))}
                    </span>
                </button>
            </nav>}
        {drawerMounted && <BottomDrawer open={props.open} onOpenChange={open => { props.setOpen(open); reveal() }}
            title={t('session.questions.title')} density="compact" desktopDialog desktopClassName="max-w-md" bodyClassName="flex flex-col">
            <ConversationOutlinePanel title={t('session.questions.title')} currentId={currentId} items={page}
                hasMoreMessages={props.hasOlder || items[0]?.id !== page.at(-1)?.id}
                hasNewerMessages={props.hasNewer || items.at(-1)?.id !== page[0]?.id}
                isLoadingMoreMessages={paging || props.loading}
                onLoadMore={() => void showPage('older', page.at(-1)?.id)}
                onLoadNewer={() => void showPage('newer', page[0]?.id)}
                onSelect={async item => {
                    const token = ++listRequest.current
                    const pending = props.pending()
                    if (pending) await pending
                    if (latest.current.open && token === listRequest.current) jump(item)
                }} />
        </BottomDrawer>}
    </>
}
