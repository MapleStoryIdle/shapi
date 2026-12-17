import { useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useReview } from '@/components/CodeViewer/review'
import { ArrowRightToLine, Check, ChevronDown, ChevronLeft, ChevronRight, FileDiff, WrapText } from 'lucide-react'
import { FileIcon } from '@/components/FileIcon'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { ChangeLineCounts } from '@/components/ToolCard/ChangeLineCounts'
import { FilePatch } from '@/components/session-details/FilePatch'
import type { TurnChanges } from '@/components/session-details/turnChanges'
import { useTranslation } from '@/lib/use-translation'
import { basename, resolveFullPath } from '@/utils/path'

const row = 'flex min-h-11 w-full items-center gap-2 px-3 text-left text-[13px] transition-colors hover:bg-[var(--app-subtle-bg)] active:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--app-link)]'
const navigateFile = 'grid size-11 shrink-0 place-items-center rounded-full text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:pointer-events-none disabled:opacity-30'

export function TurnChangesCard({ changes, workspacePath, turn }: { turn?: string; changes: TurnChanges; workspacePath?: string }) {
    const { t } = useTranslation()
    const [expanded, setExpanded] = useState(false)
    const [selected, setSelected] = useState<string>()
    const [open, setOpen] = useState(false)
    const [wrap, setWrap] = useState(true)
    const bodyRef = useRef<HTMLDivElement>(null)
    const index = selected ? changes.files.findIndex(file => file.path === selected) : -1
    const active = changes.files[index]
    const fullPath = active ? resolveFullPath(active.path, workspacePath) : ''
    const displayPath = active && /[\\/]/.test(active.path) ? active.path : fullPath
    const count = changes.files.length
    const review = useReview(changes.files, turn)
    const next = review.next(index)
    const progress = t('message.reviewProgress', { done: review.count, count })
    const reviewButton = (i: number, label?: string) => <button type="button" role="checkbox"
        aria-label={t('message.reviewFile', { path: changes.files[i].path })} aria-checked={review.checked(i)}
        className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 text-[var(--app-hint)] aria-checked:text-[var(--app-link)] ${label ? 'pr-2' : 'w-11'}`}
        onClick={() => review.toggle(i)}>
        <span className={`grid size-4 place-items-center rounded border ${review.checked(i)
            ? 'border-[var(--app-link)] bg-[var(--app-link)] text-[var(--app-bg)]' : 'border-current'}`}>
            {review.checked(i) && <Check size={13} strokeWidth={3} aria-hidden />}
        </span>
        {label}
    </button>
    useLayoutEffect(() => {
        const body = bodyRef.current?.closest<HTMLElement>('[data-chat-drawer-body]')
        if (body && open) body.scrollTop = 0
    }, [selected, open])
    const move = (step: number) => {
        const next = changes.files[index + step]
        if (next) setSelected(next.path)
    }
    return (
        <div data-message-details-ignore="" className="mt-3 min-w-0 max-w-full overflow-hidden rounded-xl border border-[var(--app-divider)] text-[var(--app-fg)]">
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
                className={row + ' group bg-[var(--app-subtle-bg)] hover:bg-[var(--app-divider)]'}>
                <FileDiff className="size-4 shrink-0 text-[var(--app-link)]" aria-hidden />
                <span className="font-semibold">{t('message.turnChanges')}</span>
                <span className="mr-auto text-xs tabular-nums text-[var(--app-hint)]">{review.count || expanded ? progress : t(count === 1 ? 'inspector.oneFile' : 'inspector.fileCount', { n: count })}</span>
                {changes.lines && <ChangeLineCounts {...changes.lines} />}
                <ChevronDown className="size-4 shrink-0 text-[var(--app-hint)] group-aria-expanded:rotate-180 motion-safe:transition-transform" aria-hidden />
            </button>
            {expanded && <div className="max-h-[min(40dvh,22rem)] divide-y divide-[var(--app-divider)] overflow-y-auto overscroll-contain border-t border-[var(--app-divider)]">
                {changes.files.map((file, i) => {
                    const name = basename(file.path)
                    return (
                        <div className="flex min-w-0 items-center" key={file.path}>
                            {reviewButton(i)}
                            <button type="button" onClick={() => { setSelected(file.path); setOpen(true) }}
                                aria-haspopup="dialog" aria-description={file.path} className={row + ' min-w-0 flex-1'}>
                                <span aria-hidden className="shrink-0"><FileIcon fileName={name} size={16} /></span>
                                <bdi className="min-w-0 flex-1 truncate">{name}</bdi>
                                {file.lines && <ChangeLineCounts {...file.lines} />}
                                <ChevronRight className="size-4 shrink-0 text-[var(--app-hint)]" aria-hidden />
                            </button>
                        </div>
                    )
                })}
            </div>}
            {active && <ChatDetailDialog open={open} title={basename(active.path)} onOpenChange={setOpen}
                header={<div className="flex min-w-0 items-center gap-2 [[data-question-drawer-handle]_&]:-mt-2 [[data-desktop-dialog=true]_&]:pr-11" onKeyDown={event => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    event.preventDefault()
                    event.stopPropagation()
                    move(event.key === 'ArrowLeft' ? -1 : 1)
                }}>
                    <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-2">
                            <Dialog.Title className="truncate font-semibold" aria-live="polite">{basename(active.path)}</Dialog.Title>
                            {active.lines && count === 1 && <ChangeLineCounts {...active.lines} />}
                        </div>
                        <div dir="rtl" className="mt-0.5 truncate text-left font-mono text-xs text-[var(--app-hint)]" title={fullPath}>
                            <bdi dir="ltr">{displayPath}</bdi>
                        </div>
                    </div>
                    {count > 1 && <div className="flex shrink-0 items-center">
                        <button type="button" className={navigateFile} aria-label={t('message.previousFile')}
                            disabled={index === 0} onClick={() => move(-1)}><ChevronLeft className="size-4" /></button>
                        <span className="text-xs tabular-nums text-[var(--app-hint)]">{index + 1}/{count}</span>
                        <button type="button" className={navigateFile} aria-label={t('message.nextFile')}
                            disabled={index === count - 1} onClick={() => move(1)}><ChevronRight className="size-4" /></button>
                    </div>}
                </div>}
                accessory={<div className="mb-2 flex shrink-0 items-center border-y border-[var(--app-divider)] text-[13px] tabular-nums [[data-chat-detail-drawer]_&]:pl-4 [[data-chat-detail-drawer]_&]:pr-1">
                    {reviewButton(index, count === 1 ? t('message.reviewed') : progress)}
                    {next && <button type="button" className="grid min-h-11 min-w-11 place-items-center px-1 text-[var(--app-link)]"
                        aria-label={t('message.nextUnreviewed')} title={t('message.nextUnreviewed')} onClick={() => setSelected(next.path)}>
                        <ArrowRightToLine size={17} className="min-[390px]:hidden" aria-hidden />
                        <span className="hidden min-[390px]:inline">{t('message.nextUnreviewed')}</span>
                    </button>}
                    <div className="ml-auto flex shrink-0 items-center">
                        {active.changes.some(change => change.diffs.length > 0) && <button type="button"
                            className="grid size-11 place-items-center rounded-lg text-[var(--app-hint)] aria-pressed:text-[var(--app-link)]"
                            aria-pressed={wrap} aria-label={t('terminal.execution.wrapLines')} title={t('terminal.execution.wrapLines')}
                            onClick={() => setWrap(value => !value)}>
                            <span className={wrap ? 'rounded-lg bg-[var(--chat-sheet-selected)] p-1.5' : ''}><WrapText size={18} aria-hidden /></span>
                        </button>}
                        <DetailCopyButton iconOnly value={fullPath} label={t('file.page.copyPath')} />
                    </div>
                </div>}
                desktopClassName="max-w-3xl">
                <div ref={bodyRef} className="min-w-0 space-y-3">
                    {active.changes.map((change, changeIndex) => (
                        <div key={active.path + ':' + changeIndex} data-message-details-ignore="" className="min-w-0 space-y-2">
                            {change.from && <p className="break-all font-mono text-xs">{change.from} → {active.path}</p>}
                            {change.diffs.length ? change.diffs.map((diff, i) => <FilePatch key={i} diff={diff} wrap={wrap} />)
                                : <p className="text-sm text-[var(--app-hint)]">{t('detailEvents.noDiff')}</p>}
                        </div>
                    ))}
                </div>
            </ChatDetailDialog>}
        </div>
    )
}
