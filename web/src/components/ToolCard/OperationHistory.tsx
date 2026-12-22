import { useMemo, useState, type ReactNode } from 'react'
import type { OperationKind } from '@hapi/protocol/operation'
import type { ToolCallBlock } from '@/chat/types'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { useTranslation } from '@/lib/use-translation'

export type Filter = 'all' | 'errors' | 'running'
const pageSize = 20

export function OperationHistory({ blocks, kind, initialFilter, state, title, subtitle, children, close, grouped }: {
    blocks: ToolCallBlock[]
    kind: OperationKind
    initialFilter: Filter
    state: (block: ToolCallBlock) => string
    title: string
    subtitle?: (visible: ToolCallBlock[]) => ReactNode
    grouped?: boolean
    children: (visible: ToolCallBlock[], filter: Filter) => ReactNode
    close: () => void
}) {
    const { t } = useTranslation()
    const [filter, setFilter] = useState(initialFilter)
    const [limit, setLimit] = useState(pageSize)
    const lists = useMemo(() => {
        // Transcript delivery can be out of order; newest insertion wins ties.
        const all = blocks.slice().reverse().sort((a, b) =>
            (b.tool.startedAt ?? b.createdAt) - (a.tool.startedAt ?? a.createdAt))
        const errors: ToolCallBlock[] = [], running: ToolCallBlock[] = []
        for (const block of all) {
            const value = state(block)
            if (value === 'failed') errors.push(block)
            else if (value === 'running' || value === 'pending') running.push(block)
        }
        return { all, errors, running }
    }, [blocks, state])
    const items = lists[filter]
    // Grouped histories paginate inside each server, not across the whole timeline.
    const visible = grouped ? items : items.slice(0, limit)
    return <ChatDetailDialog open onOpenChange={open => { if (!open) close() }}
        title={title} testId={kind + '-history'} subtitle={subtitle?.(visible)}
        fixedHeight bodyClassName="px-3">
        <div className="sticky top-0 z-10 flex gap-1 bg-[var(--app-dialog-bg)] pb-2">
            {(['all', 'errors', 'running'] as const).map(key => (
                <button key={key} type="button" aria-pressed={filter === key}
                    className="min-h-9 rounded-full px-2.5 text-xs text-[var(--app-hint)]"
                    style={filter === key ? {
                        color: kind === 'computer' ? 'var(--operation-computer)' : 'var(--app-link)',
                        backgroundColor: 'color-mix(in srgb, currentColor 10%, transparent)'
                    } : undefined}
                    onClick={event => {
                        setFilter(key)
                        setLimit(pageSize)
                        event.currentTarget.closest('[data-chat-drawer-body]')?.scrollTo?.(0, 0)
                    }}>{t('remote.' + key)} {lists[key].length}</button>
            ))}
        </div>

        {children(visible, filter)}
        {!grouped && items.length > limit && <button type="button" className="min-h-11 w-full text-sm text-[var(--app-link)]"
            onClick={() => setLimit(value => value + pageSize)}>{t('remote.more')}</button>}
    </ChatDetailDialog>
}
