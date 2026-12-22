import { useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, CircleCheck, Clock3, FileDiff, UsersRound, X } from 'lucide-react'
import type { ToolCallBlock } from '@/chat/types'
import { getPendingChildTools } from '@/chat/subagentTool'
import { buildSubagentChanges, type TurnChanges } from '@/components/session-details/turnChanges'
import { useSharedNow } from '@/hooks/useSharedNow'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { ChangeLineCounts } from './ChangeLineCounts'
import { formatExecutionDuration, formatExecutionLine } from './executionSummary'
import {
    CODEX_SUBAGENT_CARD_COLORS,
    getCodexSubagentCardColor,
    getCodexSubagentCardIdentity,
    getCodexSubagentCardState,
    getSubagentActivity,
    getSubagentKey,
    getSubagentOutcome,
    getSubagentTaskName
} from './subagentPresentation'

type State = ToolCallBlock['tool']['state']
type Stats = { count: number; lines: TurnChanges['lines'] }

function Avatar({ color, state }: { color: string; state: State }) {
    const variant = CODEX_SUBAGENT_CARD_COLORS.findIndex(value => value === color)
    const Badge = state === 'completed' ? Check : state === 'pending' ? Clock3 : X
    return (
        <span aria-hidden="true" data-subagent-avatar className="relative grid size-8 shrink-0 place-items-center rounded-full"
            style={{ color, background: 'color-mix(in srgb, currentColor 12%, transparent)' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                {variant % 3 === 0 ? <>
                    <path d="M12 4v4" stroke="currentColor" strokeWidth="1.6" />
                    <circle cx="12" cy="3.5" r="1.7" />
                </> : variant % 3 === 1 ? <path d="M5 10V5l5 3h4l5-3v5Z" /> :
                    <path d="M8 9 6 5m10 4 2-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
                <rect x="3" y="7" width="18" height="13" rx={variant % 2 ? 4 : 6.5} />
                <rect x="5.5" y="10" width="13" height="7" rx="3.5" fill="#16223b" fillOpacity=".78" />
                <path d={variant % 2 ? 'M8.5 14l1-1 1 1m3 0 1-1 1 1' : 'M9.5 12.6v1.8m5-1.8v1.8'}
                    fill="none" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {state === 'running'
                ? <span className="absolute -inset-0.5 rounded-full border-[1.5px] border-current border-r-transparent motion-safe:animate-spin [animation-duration:2.4s]" />
                : <span className={cn('absolute -bottom-0.5 -right-0.5 grid size-3.5 place-items-center rounded-full bg-[var(--app-bg)]',
                    state === 'error' && 'text-[var(--app-badge-error-text)]',
                    state === 'completed' && 'text-[var(--app-badge-success-text)]')}>
                    <Badge size={12} strokeWidth={3} />
                </span>}
        </span>
    )
}

function startTime({ tool }: ToolCallBlock) {
    return tool.startedAt ?? tool.createdAt
}

function endTime(block: ToolCallBlock) {
    const { completedAt, durationMs } = block.tool
    return completedAt ?? (durationMs == null ? null : startTime(block) + durationMs)
}

// Only this small label subscribes to the shared clock, never the trace or diff parser.
function Elapsed({ start, end, running }: { start: number; end: number | null; running: boolean }) {
    const { t } = useTranslation()
    const now = useSharedNow(running)
    const stop = running ? now : end
    if (stop === null || stop < start) return null
    const text = formatExecutionDuration(stop - start, t) || t('execution.duration.s', { s: 0 })
    return <span className="shrink-0 text-xs tabular-nums text-[var(--app-hint)]">{text}</span>
}

function FileStats({ count, lines }: Stats) {
    const { t } = useTranslation()
    if (!count) return null
    const title = t(count === 1 ? 'execution.subagents.file' : 'execution.subagents.files', { n: count })
    return (
        <span className="inline-flex shrink-0 items-center gap-2 text-xs tabular-nums text-[var(--app-hint)]">
            <span className="inline-flex items-center gap-1" title={title}>
                <FileDiff size={13} aria-hidden="true" /><span aria-hidden="true">{count}</span><span className="sr-only">{title}</span>
            </span>
            {lines && (lines.additions > 0 || lines.deletions > 0) && <ChangeLineCounts {...lines} inheritText />}
        </span>
    )
}

type RowProps = { block: ToolCallBlock; onClick: () => void }

export function SubagentSummaryRow({ block, root, onClick }: RowProps & { root?: string }) {
    const changes = useMemo(() => buildSubagentChanges(block, root), [block, root])
    return <AgentRow block={block} changes={changes} standalone onClick={onClick} />
}

function AgentRow({ block, color, changes, standalone, onClick }: RowProps & {
    color?: string; changes: TurnChanges; standalone?: boolean
}) {
    const { t } = useTranslation()
    const identity = getCodexSubagentCardIdentity(block)
    const task = getSubagentTaskName(block)
    const name = task || identity
    const state = getCodexSubagentCardState(block.tool.state)
    const status = t('subagents.state.' + state)
    const activity = getSubagentOutcome(block) ?? getSubagentActivity(block, t)
    const accent = color ?? getCodexSubagentCardColor(getSubagentKey(block))
    const detail = activity && activity !== name ? formatExecutionLine(activity) : status
    const compact = standalone && state === 'completed'
    return (
        <button type="button" aria-haspopup="dialog" onClick={onClick}
            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]"
            data-codex-subagent-card data-codex-subagent-color={accent} data-codex-subagent-status={state} data-tool-id={block.id}
        >
            <Avatar color={accent} state={state} />
            <span className="ml-1 min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-[var(--app-fg)]" title={name}>{name}</span>
                    {name !== identity && <span className="max-w-[40%] shrink-0 truncate text-xs text-[var(--app-hint)]" title={identity}>{identity}</span>}
                </span>
                {!compact && <span className={cn('block truncate text-xs leading-[18px] text-[var(--app-hint)]',
                    state === 'error' && 'text-[var(--app-badge-error-text)]')} title={detail}>{detail}</span>}
            </span>
            <span className="flex shrink-0 flex-col items-end gap-0.5">
                {state !== 'pending' && <Elapsed start={startTime(block)} end={endTime(block)} running={state === 'running'} />}
                <FileStats count={changes.files.length} lines={changes.lines} />
            </span>
            <span className="sr-only" role="status" aria-label={status} aria-live="polite" aria-atomic="true">{status}</span>
            <ChevronRight size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
        </button>
    )
}

function teamStats(changes: TurnChanges[]): Stats {
    const paths = new Set<string>()
    const lines = { additions: 0, deletions: 0 }
    let verified = true
    for (const { files } of changes) {
        for (const file of files) {
            // Two agents editing the same path do not provide a verified net diff.
            if (paths.has(file.path) || !file.lines) verified = false
            else {
                lines.additions += file.lines.additions
                lines.deletions += file.lines.deletions
            }
            paths.add(file.path)
        }
    }
    return { count: paths.size, lines: verified ? lines : null }
}

type PanelProps = { tools: readonly ToolCallBlock[]; root?: string; onSelect: (tool: ToolCallBlock) => void }

export function SubagentPanel({ tools, root, onSelect }: PanelProps) {
    const { t } = useTranslation()
    const assignedColors = useRef(new Map<string, string>())
    const [expanded, setExpanded] = useState(false)
    const changes = useMemo(() => tools.length > 1 ? tools.map(tool => buildSubagentChanges(tool, root)) : [], [tools, root])
    const stats = useMemo(() => teamStats(changes), [changes])
    if (!tools.length) return null

    if (tools.length === 1) {
        const [tool] = tools
        if (tool.tool.permission?.status === 'pending') return null
        return <div data-codex-subagent-cards>
            <SubagentSummaryRow block={tool} root={root} onClick={() => onSelect(tool)} />
        </div>
    }

    const completed = tools.filter(tool => tool.tool.state === 'completed').length
    const failed = tools.filter(tool => tool.tool.state === 'error').length
    const running = tools.some(tool => tool.tool.state === 'running')
    const awaitingApproval = tools.some(tool => tool.tool.permission?.status === 'pending' || getPendingChildTools(tool).length > 0)
    const done = completed === tools.length && !awaitingApproval
    if (!done && expanded) setExpanded(false)
    const start = Math.min(...tools.map(startTime))
    const ends = tools.map(endTime)
    const end = ends.every(time => time !== null) ? Math.max(...ends) : null
    const Icon = done ? CircleCheck : UsersRound
    const summary = <>
        <Icon size={15} aria-hidden="true" className={cn('shrink-0', done ? 'text-[var(--app-badge-success-text)]' : 'text-[var(--app-link)]')} />
        <span className="shrink-0 text-[13px] font-medium text-[var(--app-fg)]">{t('execution.subagents.team')}</span>
        <span className="min-w-0 flex-1 truncate text-xs tabular-nums">
            {failed > 0 ? <span className="text-[var(--app-badge-error-text)]">{t('execution.subagents.failed', { n: failed })}</span>
                : awaitingApproval ? t('execution.approval') : <>
                    <span className="@max-[21rem]:sr-only">{t('execution.subagents.done', { done: completed, n: tools.length })}</span>
                    <span className="@[21rem]:hidden" aria-hidden="true">{completed}/{tools.length}</span>
                </>}
        </span>
        <FileStats {...stats} />
        <span className="inline-flex shrink-0 items-center @max-[16rem]:hidden"><Elapsed start={start} end={end} running={running} /></span>
    </>
    const header = 'flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-[var(--app-hint)] @max-[21rem]:gap-1.5'
    return (
        <div className="@container flex min-w-0 flex-col gap-0.5" data-codex-subagent-cards>
            {done ? (
                <button type="button" className={cn(header, 'min-h-11 hover:bg-[var(--app-subtle-bg)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]')}
                    aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
                    {summary}
                    <ChevronRight size={14} aria-hidden="true" className={cn('shrink-0', expanded && 'rotate-90')} />
                </button>
            ) : <div className={header}>{summary}</div>}
            {(!done || expanded) && tools.map((tool, index) => {
                if (tool.tool.permission?.status === 'pending') return null
                const id = getSubagentKey(tool)
                const colors = assignedColors.current
                if (!colors.has(id)) {
                    const preferred = getCodexSubagentCardColor(id)
                    const used = new Set(colors.values())
                    colors.set(id, !used.has(preferred) ? preferred : CODEX_SUBAGENT_CARD_COLORS.find(color => !used.has(color)) ?? preferred)
                }
                return <AgentRow key={id} block={tool} color={colors.get(id)} changes={changes[index]} onClick={() => onSelect(tool)} />
            })}
        </div>
    )
}
