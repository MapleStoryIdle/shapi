import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, Search, FileText } from 'lucide-react'
import type { ChatBlock, ToolCallBlock } from '@/chat/types'
import { basename } from '@/utils/path'
import { useTranslation } from '@/lib/use-translation'
import { summarizeCompletedToolFiles } from './completedToolSummary'
import { executionHistory, type HistoryRow } from './executionHistory'
import type { ExecutionStep } from './executionSummary'

const PAGE_SIZE = 10
const MAX_VISIBLE = 3 * PAGE_SIZE
type RenderItem = (item: ChatBlock, step?: ExecutionStep) => ReactNode

const pageButton = 'min-h-8 self-start pl-[15px] text-xs text-[var(--app-link)] hover:underline pointer-coarse:min-h-11'

// The live tail follows new activity until someone browses backwards. Pin
// the last visible identity, not an offset that moves on append or prepend.
function HistoryPage<T>({ items, identity, render }: {
    items: readonly T[]
    identity: (item: T) => string
    render: (item: T, pin: () => void) => ReactNode
}) {
    const { t } = useTranslation()
    const [page, setPage] = useState<{ tail: string; limit: number; shifted: boolean } | null>(null)
    const anchor = page ? items.findLastIndex(item => identity(item) === page.tail) : -1
    const end = anchor < 0 ? items.length : anchor + 1
    const limit = anchor < 0 ? PAGE_SIZE : page!.limit
    const start = Math.max(0, end - limit)
    const pin = (offset = 0, size = limit) => setPage({
        tail: identity(items[end - 1 + offset]!),
        limit: size,
        shifted: offset !== 0 || Boolean(page?.shifted)
    })
    const earlier = () => {
        if (limit < MAX_VISIBLE) pin(0, limit + PAGE_SIZE)
        else pin(-Math.min(start, PAGE_SIZE))
    }
    return (
        <>
            {start > 0 && (
                <button type="button" onClick={earlier} className={pageButton}>
                    {t('execution.older', { n: Math.min(PAGE_SIZE, start) })}
                </button>
            )}
            {items.slice(start, end).map(item => render(item, pin))}
            {end < items.length && page?.shifted && (
                <button type="button" onClick={() => pin(Math.min(PAGE_SIZE, items.length - end))} className={pageButton}>
                    {t('execution.newer', { n: Math.min(PAGE_SIZE, items.length - end) })}
                </button>
            )}
            {end < items.length && (
                <button type="button" onClick={() => setPage(null)} className={pageButton}>
                    {page?.shifted ? t('execution.toLatest') : t('execution.latest', { n: items.length - end })}
                </button>
            )}
        </>
    )
}

function Batch({ row, root, render, pin }: {
    row: HistoryRow
    root?: string
    render: (item: ChatBlock) => ReactNode
    pin: () => void
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const kind = row.edits ? 'file' : row.last?.batch
    const files = useMemo(() => {
        if (kind !== 'read') return 0
        const tools = row.items.filter((item): item is ToolCallBlock => item.kind === 'tool-call'
            && /^(?:read|readfile|read_file|notebookread)$/i.test(item.tool.name))
        return tools.length === row.count ? summarizeCompletedToolFiles(tools, root).read : 0
    }, [kind, root, row])
    const label = row.file && row.edits ? t(row.edits === row.count ? 'execution.fileEdits' : 'execution.fileOps', {
        file: basename(row.file), edit: row.edits, read: row.count - row.edits
    }) : files ? t(files === 1 ? 'toolGroup.compact.readOne' : 'toolGroup.compact.readMany', { n: files })
        : !kind ? t('execution.repeated', { action: row.last!.action, n: row.count })
        : t(`execution.batch.${kind}`, { n: row.count })
    const status = row.phases && row.phases.length > 1
        ? row.phases.map(phase => t(`execution.pipeline.${phase}`)).join(' → ')
        : kind === 'poll' ? row.last?.outcome : null
    const Icon = kind === 'read' || kind === 'file' ? FileText : kind === 'search' ? Search : CircleCheck
    const Chevron = open ? ChevronDown : ChevronRight
    return (
        <>
            <button type="button" className="-ml-[7px] flex min-h-8 min-w-0 items-center gap-2 rounded-md pr-2 text-left text-[13px] hover:bg-[var(--app-subtle-bg)] pointer-coarse:min-h-11"
                aria-expanded={open} onClick={() => {
                    if (!open) pin()
                    setOpen(value => !value)
                }}>
                <Icon size={14} aria-hidden className="shrink-0 bg-[var(--app-bg)] text-[var(--app-hint)]" />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {status && <span className={row.last?.pipeline?.status === 'failed' ? 'text-[var(--app-badge-error-text)]' : undefined}>{status} · </span>}
                    {label}
                </span>
                <Chevron size={14} aria-hidden className="shrink-0 text-[var(--app-hint)]" />
            </button>
            {open && (
                <div className="ml-4 flex min-w-0 flex-col gap-0.5">
                    <HistoryPage items={row.items} identity={item => item.id} render={render} />
                </div>
            )}
        </>
    )
}

export function CompactHistory({ blocks, steps, root, renderItem }: {
    blocks: readonly ChatBlock[]
    steps: readonly ExecutionStep[]
    root?: string
    renderItem: RenderItem
}) {
    const completed = useMemo(() => new Map(steps.filter(step => step.stage === 'completed' || step.recovered)
        .map(step => [step.id, step])), [steps])
    const rows = useMemo(() => executionHistory(blocks, completed, root), [blocks, completed, root])
    if (!rows.length) return null
    const render = (block: ChatBlock) => renderItem(block, completed.get(block.id))
    return (
        <div className="relative ml-[7px] flex flex-col gap-0.5">
            <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-px bg-[var(--app-divider)]" data-tool-group-timeline />
            <HistoryPage items={rows} identity={row => row.items[0]!.id}
                render={(row, pin) => row.count === 1 ? render(row.items[0]!)
                    : <Batch key={'batch:' + row.items[0]!.id} row={row} root={root} render={render} pin={pin} />} />
        </div>
    )
}
