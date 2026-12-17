import {
    createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
    type HTMLAttributes, type KeyboardEvent, type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { useAssistantApi, useAssistantState } from '@assistant-ui/react'
import { ArrowRightLeft, Bookmark, BookmarkPlus, BookmarkX, Check, Copy, Ellipsis, GitFork, Info, Pin, PinOff, Reply, type LucideIcon } from 'lucide-react'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { PromptLibrary } from '@/components/AssistantChat/PromptLibrary'
import { useOptionalToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { getMessageMarksKey, isSameMarkedMessage, useMessageMarksByKey } from './message-marks'
import type { JumpTarget, SessionDetailSource } from './types'

export { useMessageMarks } from './message-marks'

type MessageActionsProviderProps = {
    source: SessionDetailSource
    canQuote?: boolean
    onBranch?: (target: JumpTarget) => void
    onHandoffTurn?: (replyId: string) => void
    children: ReactNode
}

type MessageActionContext = {
    key: string
    canQuote: boolean
    savePrompt: (text: string) => void
    withHistoryPosition: (target: JumpTarget) => JumpTarget
    getHandoffAction: (target: JumpTarget) => (() => void) | undefined
    getBranchAction: (target: JumpTarget) => (() => void) | undefined
}

const ActionsContext = createContext<MessageActionContext | null>(null)

export function MessageActionsProvider({ source, onBranch, onHandoffTurn, canQuote = true, children }: MessageActionsProviderProps) {
    const key = getMessageMarksKey(source)
    const [prompt, setPrompt] = useState<{ key: string; saveText: string } | null>(null)
    const current = useRef({ source, onBranch, onHandoffTurn })
    useLayoutEffect(() => {
        current.current = { source, onBranch, onHandoffTurn }
    }, [source, onBranch, onHandoffTurn])
    const value = useMemo<MessageActionContext>(() => {
        const findRow = (target: JumpTarget) => current.current.source.messages.find((item) => item.id === target.id)
        const withHistoryPosition = (target: JumpTarget) => {
            const row = findRow(target)
            return row && typeof row.seq === 'number'
                ? { ...target, historyPosition: { seq: row.seq, at: row.invokedAt ?? row.createdAt } }
                : target
        }
        const canUseRow = (target: JumpTarget) => {
            const row = findRow(target)
            return current.current.source.kind === 'managed'
                && row !== undefined && (row.status === undefined || row.status === 'sent')
        }
        return {
            key,
            canQuote,
            savePrompt: saveText => setPrompt({ key, saveText }),
            withHistoryPosition,
            getHandoffAction: target => target.role === 'assistant' && current.current.onHandoffTurn && canUseRow(target)
                ? () => current.current.onHandoffTurn?.(target.id)
                : undefined,
            getBranchAction: (target) => current.current.onBranch && canUseRow(target)
                ? () => {
                    if (canUseRow(target)) current.current.onBranch?.(withHistoryPosition(target))
                }
                : undefined
        }
    }, [key, canQuote])

    return <ActionsContext.Provider value={value}>
        {children}
        {prompt?.key === key && (
            <PromptLibrary api={source.api} projectPath={source.path} initial={prompt}
                onInsert={() => setPrompt(null)} onClose={() => setPrompt(null)} />
        )}
    </ActionsContext.Provider>
}

export function appendMessageQuote(draft: string, message: string): string {
    if (!message.trim()) return draft
    const quote = message.split(/\r?\n/).map((line) => line ? `> ${line}` : '>').join('\n')
    const separator = !draft ? '' : draft.endsWith('\n\n') ? '' : draft.endsWith('\n') ? '\n' : '\n\n'
    return `${draft}${separator}${quote}\n\n`
}

const HOLD_MS = 475
const HOLD_MOVE_PX = 9
const INTERACTIVE = 'button,a,input,textarea,select,summary,pre,video,audio,[contenteditable],[role="button"],[role="link"],[data-message-details-ignore]'
const MENU_ITEM = 'button[role="menuitem"]'

function isMessageActionGesture(target: EventTarget | null): boolean {
    return target instanceof Element && !target.closest(INTERACTIVE) && !window.getSelection()?.toString().trim()
}

type MenuAnchor = { x: number; y: number } | HTMLButtonElement
type OpenMenu = { anchor: MenuAnchor; key: string }

export function useMessageActions(target: JumpTarget | null) {
    const actions = useContext(ActionsContext)
    const id = useId()
    const triggerRef = useRef<HTMLElement | null>(null)
    const [open, setOpen] = useState<OpenMenu | null>(null)
    const press = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
    const suppressClick = useRef(false)

    const cancelHold = useCallback(() => {
        if (!press.current) return
        clearTimeout(press.current.timer)
        press.current = null
    }, [])
    const close = useCallback((restoreFocus = false) => {
        setOpen(null)
        if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    }, [])
    useEffect(() => cancelHold, [cancelHold, actions?.key])

    const active = actions && target && open?.key === actions.key
    const pointerProps: HTMLAttributes<HTMLElement> = actions && target ? {
        onPointerDown: (event) => {
            suppressClick.current = false
            cancelHold()
            if ((event.pointerType !== 'touch' && event.pointerType !== 'pen') || !event.isPrimary || !isMessageActionGesture(event.target)) return
            const { pointerId, clientX: x, clientY: y } = event
            const hit = event.target
            triggerRef.current = event.currentTarget
            const timer = setTimeout(() => {
                press.current = null
                if (!isMessageActionGesture(hit)) return
                suppressClick.current = true
                setOpen({ anchor: { x, y }, key: actions.key })
            }, HOLD_MS)
            press.current = { id: pointerId, x, y, timer }
        },
        onPointerMove: (event) => {
            const initial = press.current
            if (initial && initial.id === event.pointerId && Math.hypot(event.clientX - initial.x, event.clientY - initial.y) > HOLD_MOVE_PX) {
                cancelHold()
            }
        },
        onPointerUp: cancelHold,
        onPointerCancel: cancelHold,
        onPointerLeave: cancelHold,
        onContextMenu: (event) => {
            if (!isMessageActionGesture(event.target)) return
            event.preventDefault()
            event.stopPropagation()
            cancelHold()
            triggerRef.current = event.currentTarget
            setOpen({ anchor: { x: event.clientX, y: event.clientY }, key: actions.key })
        },
        onClickCapture: (event) => {
            // The compatibility click generated by the released touch is not a details toggle.
            if (!suppressClick.current || event.detail === 0 || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
            suppressClick.current = false
            event.preventDefault()
            event.stopPropagation()
        }
    } : {}

    return {
        pointerProps,
        action: Boolean(actions && target),
        menu: active && open ? (
            <MessageActionMenu id={id} actions={actions} target={target} anchor={open.anchor} close={close} />
        ) : null
    }
}

function useMessageCommands(actions: MessageActionContext, target: JumpTarget) {
    const { t } = useTranslation()
    const { saved, pinned, toggleSaved, togglePinned } = useMessageMarksByKey(actions.key)
    const toast = useOptionalToast()
    const api = useAssistantApi()
    const threadDisabled = useAssistantState(({ thread }) => thread.isDisabled)
    const isSaved = saved.some((item) => isSameMarkedMessage(item, target))
    const isPinned = pinned.some((item) => isSameMarkedMessage(item, target))
    const updateMark = (toggle: (item: JumpTarget) => boolean, title: string) => {
        if (toggle(actions.withHistoryPosition(target))) toast?.addToast({ kind: 'success', title })
        else toast?.addToast({ kind: 'error', title: t('messageActions.storageUnavailable') })
    }
    return {
        isSaved, isPinned,
        saveLabel: t(isSaved ? 'messageActions.unsave' : 'messageActions.save'),
        pinLabel: t(isPinned ? 'messageActions.unpin' : 'messageActions.pin'),
        save: () => updateMark(toggleSaved, t(isSaved ? 'messageActions.unsaved' : 'messageActions.saved')),
        pin: () => updateMark(togglePinned, t(isPinned ? 'messageActions.unpinned' : 'inspector.pinned')),
        handoff: actions.getHandoffAction(target),
        branch: actions.getBranchAction(target),
        quote: actions.canQuote && !threadDisabled ? (text: string) => {
            const composer = api.thread().composer
            composer.setText(appendMessageQuote(composer.getState().text, text))
        } : undefined
    }
}

const REPLY_ACTION_CLASS = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-[var(--app-hint)] transition-colors enabled:hover:bg-[var(--app-subtle-bg)] enabled:hover:text-[var(--app-fg)] aria-pressed:text-[var(--app-link)] aria-expanded:text-[var(--app-link)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)] disabled:opacity-40 touch-manipulation motion-reduce:transition-none pointer-fine:size-9'

type ReplyMoreProps = {
    visible: boolean
    detailsVisible: boolean
    onToggleDetails: () => void
}

function ReplyMoreButton({ visible, detailsVisible, onToggleDetails, pin, handoff }: ReplyMoreProps & { pin?: MenuOption; handoff?: () => void }) {
    const { t } = useTranslation()
    const id = useId()
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
    const close = useCallback((restoreFocus = false) => {
        setAnchor(null)
        if (restoreFocus) anchor?.focus({ preventScroll: true })
    }, [anchor])
    useEffect(() => {
        if (!visible) setAnchor(null)
    }, [visible])
    const label = t('messageActions.more')
    const details = {
        id: 'details', label: t(detailsVisible ? 'messageActions.hideDetails' : 'messageActions.details'),
        icon: Info, run: onToggleDetails
    }
    return (
        <>
            <button type="button" className={REPLY_ACTION_CLASS} title={label} aria-label={label}
                aria-haspopup="menu" aria-expanded={Boolean(anchor)} aria-controls={anchor ? id : undefined}
                onClick={event => {
                    if (anchor) return close()
                    setAnchor(event.currentTarget)
                }}>
                <Ellipsis size={17} aria-hidden="true" />
            </button>
            {visible && anchor ? (
                <MessageActionPopup compact id={id} label={label} anchor={anchor} close={close}
                    options={[...(handoff ? [{ id: 'handoff', label: t('handoff.turn'), icon: ArrowRightLeft, run: handoff }] : []),
                        ...(pin ? [pin] : []), details]} />
            ) : null}
        </>
    )
}

function ReplyCommands({ actions, target, text, ...more }: ReplyMoreProps & {
    actions: MessageActionContext
    target: JumpTarget
    text: string
}) {
    const { t } = useTranslation()
    const { quote, save, pin, branch, handoff, isSaved, isPinned, saveLabel, pinLabel } = useMessageCommands(actions, target)
    return (
        <>
            <button type="button" className={REPLY_ACTION_CLASS} title={t('messageActions.quote')} disabled={!quote} onClick={() => quote?.(text)}>
                <Reply size={17} aria-hidden="true" />
            </button>
            <button type="button" className={REPLY_ACTION_CLASS} title={saveLabel} aria-pressed={isSaved} onClick={save}>
                <Bookmark size={17} fill={isSaved ? 'currentColor' : 'none'} aria-hidden="true" />
            </button>
            <button type="button" className={REPLY_ACTION_CLASS} title={t('messageActions.branch')} disabled={!branch} onClick={branch}>
                <GitFork size={17} aria-hidden="true" />
            </button>
            <ReplyMoreButton {...more} handoff={handoff} pin={{ id: 'pin', label: pinLabel, icon: isPinned ? PinOff : Pin, run: pin }} />
        </>
    )
}

function MessageCopyButton({ text }: { text: string }) {
    const { t } = useTranslation()
    const { copied, copy } = useCopyToClipboard()
    return (
        <button type="button" className={REPLY_ACTION_CLASS} title={t('button.copy')} onClick={() => void copy(text)}>
            {copied ? <Check size={17} className="text-[var(--app-badge-success-text)]" aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
        </button>
    )
}

export function AssistantReplyActions({ text, target, ...controls }: ReplyMoreProps & {
    text: string
    target?: JumpTarget
}) {
    const { t } = useTranslation()
    const actions = useContext(ActionsContext)
    // Keep the controls mounted only for the exit transition. Historical rows
    // should not all subscribe to the saved/pinned store.
    const [present, setPresent] = useState(controls.visible)
    useEffect(() => {
        if (controls.visible || !window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
            setPresent(controls.visible)
            return
        }
        if (!present) return
        const timer = window.setTimeout(() => setPresent(false), 150)
        return () => window.clearTimeout(timer)
    }, [controls.visible, present])
    if (!controls.visible && !present) return null
    return (
        <div role="group" aria-label={t('messageActions.menu')} data-message-details-ignore
            inert={!controls.visible} aria-hidden={!controls.visible || undefined}
            className={cn('-mx-2 mt-1 flex flex-wrap items-center motion-safe:transition-opacity duration-150 starting:opacity-0',
                !controls.visible && 'opacity-0')}>
            <MessageCopyButton text={text} />
            {actions && target
                ? <ReplyCommands actions={actions} target={target} text={text} {...controls} />
                : <ReplyMoreButton {...controls} />}
        </div>
    )
}

function useMessageOptions(actions: MessageActionContext, target: JumpTarget): MenuOption[] {
    const { t } = useTranslation()
    const { quote, save, pin, branch, handoff, isSaved, isPinned, saveLabel, pinLabel } = useMessageCommands(actions, target)
    const quoteText = target.text
    const canQuote = quote !== undefined && Boolean(quoteText?.trim())
    return [
        { id: 'save', label: saveLabel, icon: isSaved ? BookmarkX : Bookmark, run: save, pressed: isSaved },
        { id: 'pin', label: pinLabel, icon: isPinned ? PinOff : Pin, run: pin, pressed: isPinned },
        ...(target.role === 'user' && quoteText?.trim() ? [{
            id: 'prompt', label: t('promptAssist.save'), icon: BookmarkPlus, run: () => actions.savePrompt(quoteText)
        }] : []),
        ...(canQuote && quoteText ? [{
            id: 'quote', label: t('messageActions.quote'), icon: Reply, run: () => quote(quoteText)
        }] : []),
        ...(handoff ? [{ id: 'handoff', label: t('handoff.turn'), icon: ArrowRightLeft, run: handoff }] : []),
        ...(branch ? [{ id: 'branch', label: t('messageActions.branch'), icon: GitFork, run: branch }] : [])
    ]
}

function UserCommands({ actions, target }: { actions: MessageActionContext; target: JumpTarget }) {
    const options = useMessageOptions(actions, target)
    return options.map(({ id, label, icon: Icon, run, pressed }) => (
        <button key={id} type="button" className={REPLY_ACTION_CLASS} title={label} aria-label={label}
            aria-pressed={pressed} onClick={run}>
            <Icon size={17} aria-hidden />
        </button>
    ))
}

export function UserMessageActions({ target, copyText }: { target: JumpTarget; copyText?: string }) {
    const { t } = useTranslation()
    const actions = useContext(ActionsContext)
    if (!actions && !copyText) return null
    return (
        <div role="group" aria-label={t('messageActions.menu')} data-message-details-ignore
            className="flex flex-wrap items-center justify-end">
            {copyText && <MessageCopyButton text={copyText} />}
            {actions && <UserCommands actions={actions} target={target} />}
        </div>
    )
}

function MessageActionMenu({ id, actions, anchor, target, close }: {
    id: string
    actions: MessageActionContext
    anchor: MenuAnchor
    target: JumpTarget
    close: (restoreFocus?: boolean) => void
}) {
    const { t } = useTranslation()
    const options = useMessageOptions(actions, target)
    return <MessageActionPopup id={id} label={t('messageActions.menu')} anchor={anchor} close={close} options={options} />
}

type MenuOption = { id: string; label: string; icon: LucideIcon; run: () => void; pressed?: boolean }

function MessageActionPopup({ id, label, anchor, close, options, compact }: {
    compact?: boolean
    id: string
    label: string
    anchor: MenuAnchor
    close: (restoreFocus?: boolean) => void
    options: MenuOption[]
}) {
    const menuRef = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const menu = menuRef.current
        if (!menu) return
        const viewport = window.visualViewport
        const position = () => {
            const width = viewport?.width ?? window.innerWidth
            const height = viewport?.height ?? window.innerHeight
            const left = viewport?.offsetLeft ?? 0
            const top = viewport?.offsetTop ?? 0
            const gap = 8
            const trigger = anchor instanceof HTMLButtonElement ? anchor.getBoundingClientRect() : null
            const point = anchor instanceof HTMLButtonElement
                ? { x: trigger?.right ?? left, y: trigger?.bottom ?? top }
                : anchor
            const safeLeft = 'var(--app-safe-area-left, 0px)'
            const safeRight = 'var(--app-safe-area-right, 0px)'
            const safeTop = 'var(--app-safe-area-top, 0px)'
            const safeBottom = 'var(--app-safe-area-bottom, 0px)'
            menu.style.maxWidth = `max(0px, calc(${width - gap * 2}px - ${safeLeft} - ${safeRight}))`
            menu.style.maxHeight = `max(0px, calc(${height - gap * 2}px - ${safeTop} - ${safeBottom}))`
            const above = (trigger?.top ?? point.y) - top
            const below = top + height - point.y
            const y = below < menu.offsetHeight + gap && above > below
                ? top + above - menu.offsetHeight - gap
                : point.y + gap
            const x = point.x - (trigger ? menu.offsetWidth : menu.offsetWidth / 2)
            menu.style.top = `clamp(calc(${top + gap}px + ${safeTop}), ${y}px, calc(${top + height - menu.offsetHeight - gap}px - ${safeBottom}))`
            menu.style.left = `clamp(calc(${left + gap}px + ${safeLeft}), ${x}px, calc(${left + width - menu.offsetWidth - gap}px - ${safeRight}))`
        }
        position()
        menu.querySelector<HTMLButtonElement>(MENU_ITEM)?.focus({ preventScroll: true })
        window.addEventListener('resize', position)
        viewport?.addEventListener('resize', position)
        viewport?.addEventListener('scroll', position)
        return () => {
            window.removeEventListener('resize', position)
            viewport?.removeEventListener('resize', position)
            viewport?.removeEventListener('scroll', position)
        }
    }, [anchor, options.length])

    useEffect(() => {
        const outside = (event: PointerEvent | Event) => {
            if (!(event.target instanceof Node) || menuRef.current?.contains(event.target)) return
            if (event.type === 'pointerdown' && event.target instanceof Element && event.target.closest('[aria-haspopup="menu"]') === anchor) return
            close()
        }
        document.addEventListener('pointerdown', outside, true)
        // The chat may auto-scroll when focus leaves the composer. Only a user
        // gesture outside the menu should dismiss it, not layout adjustments.
        document.addEventListener('wheel', outside, { capture: true, passive: true })
        return () => {
            document.removeEventListener('pointerdown', outside, true)
            document.removeEventListener('wheel', outside, true)
        }
    }, [anchor, close])

    function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') event.preventDefault()
            event.stopPropagation()
            close(true)
            return
        }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(MENU_ITEM))
        const current = items.findIndex((item) => item === event.target)
        const next = event.key === 'ArrowDown' ? (current + 1) % items.length
            : event.key === 'ArrowUp' ? (current - 1 + items.length) % items.length
            : event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1
            : -1
        if (next < 0) return
        event.preventDefault()
        items[next]?.focus()
    }

    return createPortal(
        <div
            id={id}
            ref={menuRef}
            role="menu"
            aria-label={label}
            onKeyDown={handleKeyDown}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            className={cn(
                'fixed z-50 overflow-y-auto overscroll-contain rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)] p-1.5 text-[var(--app-fg)] shadow-xl animate-menu-pop',
                compact ? 'w-max min-w-40' : 'w-56'
            )}
        >
            {options.map(({ id: option, label, icon: Icon, run }) => (
                <button
                    key={option}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]"
                    onClick={() => {
                        close(option !== 'branch' && option !== 'prompt' && option !== 'handoff')
                        run()
                    }}
                >
                    <Icon size={17} aria-hidden="true" className="shrink-0 text-[var(--app-hint)]" />
                    {label}
                </button>
            ))}
        </div>,
        document.body
    )
}
