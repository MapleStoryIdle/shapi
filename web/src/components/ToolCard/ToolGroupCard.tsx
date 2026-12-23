import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { EarlierHistory } from './EarlierHistory'
import { CompactHistory } from './CompactHistory'
import { TurnOperationsCard } from './TurnOperationsCard'
import { ChevronRight, CircleHelp, FileDiff, ListChecks } from 'lucide-react'
import { getToolGroupActionKind, isOperationGroup, type ToolGroupBlock } from '@/chat/toolGroups'
import { getPendingChildTools } from '@/chat/subagentTool'
import type { ToolCallBlock } from '@/chat/types'
import type { SessionMetadataSummary } from '@/types/api'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { FILE_MUTATION_DIALOG_CLASS_NAME, ToolCard, ToolDetailDialogContent, ToolDetailDialogHeader, ToolStatusIcon, toolStatusColorClass } from '@/components/ToolCard/ToolCard'
import { getTerminalExecutionToolState, isTerminalExecutionTool } from '@/components/ToolCard/terminalExecution'
import { TerminalExecutionDrawer } from '@/components/ToolCard/TerminalExecutionDrawer'
import { getToolPresentation } from '@/components/ToolCard/knownTools'
import { getFileMutationDialogSummary } from '@/components/ToolCard/fileMutationDetail'
import { getCompletedFileRow, isBlockedTool, isFailedTool, summarizeCompletedToolFiles } from '@/components/ToolCard/completedToolSummary'
import { formatGroupedHeaderSubtitle, formatGroupedHeaderTitle } from '@/components/ToolCard/groupedPresentation'
import {
    getCodexSubagentCardIdentity,
    getDedupedSubagents,
    getSubagentKey
} from './subagentPresentation'
import { SubagentPanel } from './SubagentSummaryRow'
import { ChangeLineCounts } from './ChangeLineCounts'
export {
    CODEX_SUBAGENT_CARD_COLORS,
    assignCodexSubagentCardColors,
    getCodexSubagentCardColor,
    getCodexSubagentCardIdentity,
    getCodexSubagentCardState
} from './subagentPresentation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { CliOutputBlock } from '@/components/CliOutputBlock'
import { getEventPresentation } from '@/chat/presentation'
import { usePointerFocusRing } from '@/hooks/usePointerFocusRing'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/use-translation'
import { detectExplicitSkillName } from '@/chat/skillUsage'
import { useSharedNow } from '@/hooks/useSharedNow'
import { basename } from '@/utils/path'
import { useCommandWatchItems } from '@/components/CommandWatch'
import { reconcileExecutionSteps } from './executionSequence'
import {
    activeExecutionSteps,
    describeExecutionStep,
    formatExecutionDuration,
    formatExecutionLine,
    getCompletedExecutionHighlights,
    getCompletedVerificationLabel,
    getExecutionDuration,
    getExecutionStageText,
    getExecutionStatusLabel,
    isExecutionDiagnostic,
    isSubagentInvocation,
    type ExecutionStep
} from './executionSummary'
import {
    getDefaultToolGroupExpansionState,
    getPrimaryToolGroupExpansionStateKey,
    getToolGroupExpansionStateKeys,
    isToolGroupExpansionOpen,
    resolveToolGroupExpansionState
} from '@/components/ToolCard/toolGroupExpansion'

type ToolGroupCompactHeaderState = {
    headerRef?: RefObject<HTMLButtonElement | null>
    panelRef?: RefObject<HTMLDivElement | null>
    groupId: string
    open: boolean
    setOpen: Dispatch<SetStateAction<boolean>>
}

const ToolGroupCompactHeaderContext = createContext<ToolGroupCompactHeaderState | null>(null)

export const ToolGroupCompactHeaderProvider = ToolGroupCompactHeaderContext.Provider

function DetailsIcon(props: { open: boolean }) {
    return (
        <svg className={cn('h-4 w-4 motion-safe:transition-transform duration-150', props.open ? 'rotate-90' : null)} viewBox="0 0 16 16" fill="none" data-state={props.open ? 'open' : 'closed'}>
            <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    )
}

function getAnnouncedSkill(block: ToolGroupBlock): string | null {
    const details = block.detailBlocks ?? []
    for (let index = details.length - 1; index >= 0; index--) {
        const detail = details[index]!
        if (detail.kind === 'generated-image') return 'imagegen'
        if (detail.kind === 'agent-text') {
            const skill = detectExplicitSkillName(detail.text)
            if (skill) return skill
        }
    }

    return null
}

/** Turn a Codex reasoning/commentary snapshot into one calm activity label. */
export function formatLiveProcessText(value: string): string | null {
    const sections = value
        .split(/\n\s*\n/)
        .map((section) => section.trim())
        .filter(Boolean)
    const section = sections[sections.length - 1]
    if (!section) return null

    const emphasized = [...section.matchAll(/\*\*([^*]+)\*\*/g)]
    const source = emphasized[emphasized.length - 1]?.[1] ?? section.split(/\r?\n/).find(Boolean) ?? section
    const normalized = source
        .replace(/^\s*(?:#{1,6}|[-*+>])\s*/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*|__|`/g, '')
        .replace(/\s+/g, ' ')
        .trim()

    if (!normalized) return null
    return formatExecutionLine(normalized)
}

// The message header and its panel can live in separate React branches.
// Share the immutable projection only for the exact same snapshot and locale.
const snapshots = new WeakMap<ReturnType<typeof useCommandWatchItems>, WeakMap<readonly ToolCallBlock[], {
    t: ReturnType<typeof useTranslation>['t']
    steps: ExecutionStep[]
}>>()

function useExecutionSteps(tools: readonly ToolCallBlock[]) {
    const { t } = useTranslation()
    const watches = useCommandWatchItems()
    return useMemo(() => {
        let groups = snapshots.get(watches)
        if (!groups) {
            groups = new WeakMap()
            snapshots.set(watches, groups)
        }
        const cached = groups.get(tools)
        if (cached?.t === t) return cached.steps
        const watchesById = new Map(watches.map((watch) => [watch.callId, watch]))
        const unique = new Map(tools.map((tool) => [tool.id, tool]))
        const steps = reconcileExecutionSteps([...unique.values()]
            .filter((tool) => !isSubagentInvocation(tool))
            .map((tool) => describeExecutionStep(tool, t, watchesById.get(tool.tool.id) ?? watchesById.get(tool.id))))
        groups.set(tools, { t, steps })
        return steps
    }, [t, tools, watches])
}

// One deadline for the compact header, never a timer per row. Repeated
// snapshots do not reset the delay; completion and diagnostics bypass it.
const ACTIVITY_DELAY_MS = 300
const ARRIVAL_WINDOW_MS = 200

// Nearby starts share one reveal time. Bound the window from the first
// start, so a stream of new tasks cannot continually postpone the header.
function activityDeadlines(active: ExecutionStep[]) {
    const deadlines = new Array<number>(active.length)
    let first = 0
    while (first < active.length) {
        const start = active[first]!.startedAt
        let latest = start
        let end = first + 1
        while (end < active.length) {
            const next = active[end]!.startedAt
            if (next < start || next > start + ARRIVAL_WINDOW_MS) break
            latest = Math.max(latest, next)
            end++
        }
        deadlines.fill(latest + ACTIVITY_DELAY_MS, first, end)
        first = end
    }
    return deadlines
}

function useSettledActivity(active: ExecutionStep[], steps: ExecutionStep[], recentEnd?: number | null) {
    const [, refresh] = useState(0)
    const now = Date.now()
    const bridge = recentEnd != null && recentEnd <= now && recentEnd + ACTIVITY_DELAY_MS > now
    let deadline = bridge ? recentEnd + ACTIVITY_DELAY_MS : Infinity
    const deadlines = useMemo(() => activityDeadlines(active), [active])
    const visible = active.filter((step, index) => {
        const ready = deadlines[index]!
        if (ready <= now || step.startedAt > now + ACTIVITY_DELAY_MS) return true
        deadline = Math.min(deadline, ready)
        return false
    })
    // A parallel task just finished. Drop its count immediately, but keep
    // the phase stable while its replacement is settling. No per-job timers.
    const latestEnd = useMemo(() => {
        if (!active.length || active[0]?.supporting) return 0
        let latest = 0
        for (const step of steps) {
            if (step.stage === 'completed' && !step.supporting && step.endedAt != null
                && step.endedAt - step.startedAt >= ACTIVITY_DELAY_MS) latest = Math.max(latest, step.endedAt)
        }
        return latest
    }, [active, steps])
    let settling = false
    if (latestEnd && latestEnd <= now && visible.some(step => step.startedAt < latestEnd)) {
        const until = latestEnd + ACTIVITY_DELAY_MS
        // Don't flash a single job between a departing job and a new arrival.
        const replacing = active.some((step, i) => step.startedAt <= until && deadlines[i]! > now)
        settling = replacing || now < until
        if (!replacing && settling) deadline = until
    }
    // The shared elapsed clock publishes on visibility changes. If a card
    // mounted in the background, schedule the remaining delay on return.
    const hidden = Number.isFinite(deadline) && typeof document !== 'undefined' && document.visibilityState === 'hidden'
    useEffect(() => {
        if (!Number.isFinite(deadline) || hidden) return
        const timer = setTimeout(() => {
            if (document.visibilityState !== 'hidden') refresh(value => value + 1)
        }, Math.max(0, deadline - Date.now()))
        return () => clearTimeout(timer)
    }, [deadline, hidden])
    return { active: visible.length === active.length ? active : visible, bridge, settling }
}

// Keep the 14px icon column centered on the 7px history rail in every row.
const COMPACT_TOOL_ICON_SLOT = 'flex size-[14px] shrink-0 items-center justify-center'
const COMPACT_TOOL_ROW = 'flex items-center gap-2 pointer-coarse:min-h-11'
const COMPACT_TOOL_ROW_INSETS = 'pl-0 pr-2'
const COMPACT_TOOL_HISTORY_ROW = '-ml-[7px]'

function ExecutionStatusIcon(props: { stage: ExecutionStep['stage'] }) {
    const { stage } = props
    if (stage === 'missing' || stage === 'stopped' || stage === 'unconfirmed') {
        return <CircleHelp size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
    }
    const toolState = stage === 'failed' || stage === 'blocked' ? 'error' : stage === 'approval' ? 'pending' : stage
    return (
        <span className={cn(COMPACT_TOOL_ICON_SLOT, stage === 'running'
            ? 'text-[var(--app-link)]' : toolStatusColorClass(toolState))} aria-hidden="true">
            <ToolStatusIcon state={toolState} />
        </span>
    )
}

const COMPACT_TOOL_GROUP_TRIGGER_CLASS = `${COMPACT_TOOL_ROW} ${COMPACT_TOOL_ROW_INSETS} min-h-10 w-full rounded-lg py-1 text-left text-[13px] font-medium leading-5 text-[var(--app-fg)] transition-colors hover:bg-[var(--app-subtle-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]`
export const COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS = `${COMPACT_TOOL_ROW} ${COMPACT_TOOL_ROW_INSETS} min-h-8 text-[13px] font-medium text-[var(--app-hint)]`

export function hasExpandableToolGroupContent(block: ToolGroupBlock): boolean {
    return !!block.operationGroup || block.needsOlderHistory || block.tools.some((tool) => !isSubagentInvocation(tool))
        || (block.detailBlocks ?? []).some((detail) =>
            detail.kind !== 'tool-call' && detail.kind !== 'generated-image' && detail.kind !== 'codex-review')
}

export function CompactToolGroupLabel({ block, open, expandable = true, hideLineCounts, onToggle, panelRef, headerRef }: {
    onToggle?: () => void
    headerRef?: RefObject<HTMLButtonElement | null>
    panelRef?: RefObject<HTMLDivElement | null>
    block: ToolGroupBlock
    open: boolean
    expandable?: boolean
    hideLineCounts?: boolean
}) {
    const ctx = useHappyChatContext()
    const { t } = useTranslation()
    const steps = useExecutionSteps(block.tools)
    const candidates = useMemo(() => activeExecutionSteps(steps), [steps])
    const running = candidates.length > 0
    const files = useMemo(() => running ? null : summarizeCompletedToolFiles(block.tools, ctx.metadata?.path),
        [running, block.tools, ctx.metadata?.path])
    const failed = useMemo(() => steps.filter((step) => step.stage === 'failed' && !step.recovered), [steps])
    const errors = failed.length
    const diagnostic = steps.findLast(isExecutionDiagnostic)
    const error = failed.at(-1)
    const approval = steps.some(step => step.stage === 'approval')
    const subagents = useMemo(() => getDedupedSubagents(block.tools.filter(isSubagentInvocation)), [block.tools])
    const runningSubagents = subagents.filter((subagent) => subagent.tool.state === 'running' || subagent.tool.state === 'pending').length
    const failedSubagents = subagents.filter((subagent) => subagent.tool.state === 'error').length
    const agentsLabel = subagents.length > 0 ? [
        t(subagents.length === 1 ? 'execution.subagents.one' : 'execution.subagents.many', { n: subagents.length }),
        runningSubagents > 0 ? t('execution.subagents.running', { n: runningSubagents }) : null,
        failedSubagents > 0 ? t('execution.subagents.failed', { n: failedSubagents }) : null
    ].filter(Boolean).join(' · ') : null
    const queued = steps.find((step) => step.stage === 'pending')
    const live = block.turnActive === true || Boolean(ctx.toolGroupRunActive && block.defaultOpen)
    const recentDetail = block.detailBlocks?.at(-1)
    const thought = recentDetail?.kind === 'agent-reasoning' || recentDetail?.kind === 'agent-text'
        ? formatLiveProcessText(recentDetail.text) : null
    const last = steps.at(-1)
    const brief = !last?.retryCount && last?.endedAt != null && last.endedAt - last.startedAt < ACTIVITY_DELAY_MS
    const { active, bridge, settling } = useSettledActivity(candidates, steps,
        live && brief && !thought && !running && !queued && !diagnostic && !runningSubagents ? last.endedAt : null)
    const current = active.at(-1)
    const now = useSharedNow(running || bridge)
    const announcedSkill = useMemo(() => getAnnouncedSkill(block), [block])
    const [completed, alsoCompleted] = useMemo(() => getCompletedExecutionHighlights(steps, files, announcedSkill, t),
        [steps, files, announcedSkill, t])
    const previousSkill = steps.findLast(step => step.stage === 'completed' && step.skill)?.skill
    const successes = useMemo(() => errors && !running && !queued && !approval && !live
        && steps.every(step => step.stage === 'completed' || step.stage === 'failed')
        ? steps.filter(step => step.stage === 'completed' && !step.supporting).length : 0,
    [steps, errors, running, queued, approval, live])
    const status = useMemo(() => getExecutionStatusLabel(steps, t, active, settling), [steps, t, active, settling])
    const partial = successes ? {
        done: t('execution.completedCount', { n: successes }),
        failed: t('execution.failedCount', { n: errors })
    } : null
    const title = (partial ? `${partial.done} · ${partial.failed}` : status)
        ?? (running || bridge ? t('execution.running.preparing') : null)
        ?? (subagents.length && live ? agentsLabel : null)
        ?? (live ? thought ?? t('execution.thinking') : null)
        ?? completed
        ?? agentsLabel
        ?? (block.operationGroup ? t(block.operationGroup.operations.remote.length === block.operationGroup.tools.length
            ? 'remote.process' : 'operation.process', { n: block.operationGroup.tools.length }) : t('misc.reasoning'))
    let context: string | undefined
    if (successes && status && !open) {
        context = status
    } else if (current && error && !approval && !open) {
        context = error.failure ?? t('execution.failed', { action: error.action })
    } else if (current && !approval) {
        if (active.length === 1 && current.block.tool.name !== 'Skill' && current.skill !== 'hapi-upgrade') {
            if (current.skill) context = t('execution.skill', { skill: current.skill })
            else if (current.supporting && completed && title !== t('execution.running.pipeline')) context = completed
            else if (previousSkill) context = t('execution.usedSkill', { skill: previousSkill })
            else if (announcedSkill) context = t('execution.skill', { skill: announcedSkill })
        }
    } else if (!running && !queued && !diagnostic) {
        if (!live) context = alsoCompleted
        else if (!brief || thought) context = completed
    }
    const durationSteps = running ? active : queued ? [] : error ? [error]
        : diagnostic || live || steps.length === 0 ? [] : steps
    const elapsed = getExecutionDuration(durationSteps, now)
    const waiting = !approval && active.length === 1 && (current?.wait || title === t('execution.running.pipeline')
        || title === t('execution.running.wait'))
    const duration = waiting && elapsed != null && elapsed >= 60_000
        ? t('execution.waiting', { n: Math.floor(elapsed / 60_000) })
        : formatExecutionDuration(elapsed, t)
    const headerStage = approval ? 'approval'
        : bridge || (running && (current || (!diagnostic && !queued))) ? 'running'
        : errors ? 'failed'
        : queued ? 'pending'
        : diagnostic?.stage
            ?? (!live && steps.length > 0 ? 'completed' : null)
    // A successful status check can report a failed or unfinished run.
    // Keep the check itself successful in the expanded history.
    const headlineStage = headerStage !== 'completed' ? headerStage
        : title === t('execution.result.pipelineFailed') ? 'failed'
        : title === t('execution.result.pipelineCanceled') || title === t('execution.result.pipelineRunning')
            || title === t('execution.result.pipelineQueued') || title === t('execution.result.pipelineBuilding')
            || title === t('execution.result.review') ? null : headerStage

    const { suppressFocusRing, onTriggerPointerDown, onTriggerKeyDown, onTriggerBlur } = usePointerFocusRing()
    const pendingJump = useRef(false)
    const lastFailure = useRef<string | null>(null)
    const jump = useCallback(() => {
        const failures = panelRef?.current?.querySelectorAll<HTMLButtonElement>(':scope > [data-execution-diagnostics] > [data-execution-stage="failed"]')
        if (!failures?.length) return
        // Recovered attempts move to history. Continue from their position
        // in the original sequence rather than a now-stale error index.
        const lastIndex = steps.findIndex(step => step.id === lastFailure.current)
        const next = steps.find((step, i) => i > lastIndex && step.stage === 'failed' && !step.recovered) ?? failed[0]
        if (!next) return
        const row = failures[failed.indexOf(next)]
        if (!row) return
        lastFailure.current = next.id
        row.focus({ preventScroll: true })
        row.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    }, [panelRef, steps, failed])
    useEffect(() => {
        if (open && pendingJump.current) {
            pendingJump.current = false
            jump()
        }
    }, [open, jump])
    const content = (
        <>
            {headlineStage
                ? <ExecutionStatusIcon stage={headlineStage} />
                : <ListChecks size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />}
            <span className={cn('min-w-0', headerStage === 'completed' && 'truncate')}>
                <span className={cn(
                    headerStage === 'completed' ? 'text-[var(--app-fg)]/70' : 'block font-semibold',
                    diagnostic || current?.target ? 'line-clamp-2 [overflow-wrap:anywhere]' : 'truncate',
                    headerStage === 'running' && 'text-[var(--app-link)]',
                    headlineStage === 'failed' && !partial && 'text-[var(--app-badge-error-text)]'
                )} title={title}>
                    {partial ? <>
                        <span className="text-[var(--app-fg)]/70">{partial.done}</span>
                        <span className="text-[var(--app-hint)]"> · </span>
                        <span className="text-[var(--app-badge-error-text)]">{partial.failed}</span>
                    </> : title}
                </span>
                {context && context !== title ? (
                    <span className={cn('font-normal', (current || successes) && error ? 'text-[var(--app-badge-error-text)]' : 'text-[var(--app-hint)]',
                        headerStage === 'completed' ? 'ml-2' : 'block truncate text-xs leading-5'
                    )} title={context}>{context}</span>
                ) : null}
            </span>
            {!running && !hideLineCounts && files?.lines ? <ChangeLineCounts {...files.lines} /> : null}
            {duration ? <span className="shrink-0 text-xs font-normal tabular-nums text-[var(--app-hint)]">{duration}</span> : null}
            {expandable ? <span aria-hidden="true" className="shrink-0 text-[var(--app-hint)]"><DetailsIcon open={open} /></span> : null}
        </>
    )
    if (!onToggle) return content
    const trigger = (
        <button ref={headerRef} type="button" aria-expanded={open} onClick={onToggle}
            onPointerDown={onTriggerPointerDown} onKeyDown={onTriggerKeyDown} onBlur={onTriggerBlur}
            className={cn(COMPACT_TOOL_GROUP_TRIGGER_CLASS, 'min-w-0', suppressFocusRing && 'focus-visible:ring-0')}>
            {content}
        </button>
    )
    return (
        <div className="flex min-w-0 items-center gap-1">
            {trigger}
            {errors > 0 && (
                <button type="button" aria-label={t('execution.jumpFailed', { n: errors })}
                    className="flex min-h-10 shrink-0 items-center rounded-md px-1 pointer-coarse:min-h-11"
                    onClick={() => {
                        if (open) return jump()
                        lastFailure.current = null
                        pendingJump.current = true
                        onToggle()
                    }}>
                    <SummaryBadge className="bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]"
                        text={t('toolGroup.badge.error', { n: errors })} />
                </button>
            )}
        </div>
    )
}

function ExecutionStepRow(props: { step: ExecutionStep; onClick: () => void }) {
    const { t } = useTranslation()
    const { step } = props
    const now = useSharedNow(step.stage === 'running')
    const duration = formatExecutionDuration(getExecutionDuration([step], now), t)
    const status = step.statusNotice ? null : step.failure ?? step.uncertain ?? getExecutionStageText(step.stage, t)
    return (
        <button type="button" onClick={props.onClick} data-execution-stage={step.stage} aria-haspopup="dialog"
            className={cn(COMPACT_TOOL_ROW, COMPACT_TOOL_ROW_INSETS, step.stage === 'failed' && 'focus:bg-[var(--app-badge-error-bg)]', 'min-h-9 min-w-0 rounded-md text-left text-[13px] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]')}>
            <ExecutionStatusIcon stage={step.stage} />
            <span className="min-w-0 flex-1 truncate" title={step.action}>{step.action}</span>
            {status ? <span className={cn('max-w-[55%] truncate', step.stage === 'failed'
                ? 'text-[var(--app-badge-error-text)]' : 'text-[var(--app-hint)]')} title={status}>{status}</span> : null}
            {duration ? <span className="shrink-0 tabular-nums text-[var(--app-hint)]">{duration}</span> : null}
            <ChevronRight size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
        </button>
    )
}

function CompactDetailBlock(props: { block: Exclude<NonNullable<ToolGroupBlock['detailBlocks']>[number], ToolCallBlock> }) {
    const block = props.block

    if (block.kind === 'agent-text') {
        return (
            <div className="min-w-0 pl-[15px] whitespace-pre-wrap [overflow-wrap:anywhere] text-[13px] leading-5 text-[var(--app-fg)]">
                {block.text}
            </div>
        )
    }

    if (block.kind === 'agent-reasoning') {
        const lines = block.text
            .split(/\n\s*\n/)
            .map(formatLiveProcessText)
            .filter((line): line is string => line !== null)
            .filter((line, index, source) => source.indexOf(line) === index)
        return (
            <div className="min-w-0 space-y-0.5 pl-[15px] [overflow-wrap:anywhere] text-[13px] leading-5 text-[var(--app-hint)]">
                {lines.map((line) => <div key={line}>{line}</div>)}
            </div>
        )
    }

    if (block.kind === 'cli-output') {
        return (
            <div className="pl-[15px]">
                <CliOutputBlock text={block.text} />
            </div>
        )
    }

    if (block.kind === 'agent-event') {
        const presentation = getEventPresentation(block.event)
        return (
            <div className="pl-[15px] text-sm text-[var(--app-hint)]">
                {presentation.text}
            </div>
        )
    }

    if (block.kind === 'codex-review') {
        return null
    }

    if (block.kind === 'generated-image') {
        return null
    }

    return null
}

function CompactDetailItem(props: {
    step?: ExecutionStep
    block: NonNullable<ToolGroupBlock['detailBlocks']>[number]
    metadata: SessionMetadataSummary | null
    onSelectTool: (toolId: string) => void
}) {
    const block = props.block
    const file = useMemo(() => block.kind === 'tool-call' ? getCompletedFileRow(block, props.metadata?.path) : null,
        [block, props.metadata?.path])

    if (block.kind === 'tool-call') {
        if (!props.step) return null
        const isTerminalExecution = isTerminalExecutionTool(block.tool.name)
        const displayedToolState = isFailedTool(block) ? 'error' : isTerminalExecution ? getTerminalExecutionToolState(block) : block.tool.state
        if (file) {
            return (
                <button type="button" onClick={() => props.onSelectTool(block.id)} title={file.path}
                    className={cn(COMPACT_TOOL_ROW, COMPACT_TOOL_ROW_INSETS, COMPACT_TOOL_HISTORY_ROW, 'min-h-9 min-w-0 border-y border-[var(--app-divider)] text-left text-[13px] text-[var(--app-accent)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-accent)]')}>
                    <FileDiff size={14} className="shrink-0" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{basename(file.path)}</span>
                    {file.lines ? <ChangeLineCounts {...file.lines} /> : null}
                    <ChevronRight size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
                </button>
            )
        }

        return (
            <button
                type="button"
                className={cn(COMPACT_TOOL_ROW, COMPACT_TOOL_HISTORY_ROW, 'min-h-8 min-w-0 rounded-md px-0 py-1 text-left transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]')}
                onClick={() => props.onSelectTool(block.id)}
            >
                <span className={cn(COMPACT_TOOL_ICON_SLOT, toolStatusColorClass(displayedToolState))}>
                    <ToolStatusIcon state={displayedToolState} />
                </span>
                <CompactRowLabel step={props.step} block={block} metadata={props.metadata} />
                {isBlockedTool(block) || displayedToolState === 'error' ? <RowStatusBadge block={block} /> : null}
            </button>
        )
    }

    return <CompactDetailBlock block={block} />
}

function SummaryBadge(props: { className: string; text: string }) {
    return (
        <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', props.className)}>
            {props.text}
        </span>
    )
}

function RowStatusBadge(props: { block: ToolCallBlock }) {
    const { t } = useTranslation()
    if (isBlockedTool(props.block)) {
        return <SummaryBadge className="bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]"
            text={t('toolGroup.badge.blocked', { n: 1 })} />
    }
    const state = isTerminalExecutionTool(props.block.tool.name)
        ? getTerminalExecutionToolState(props.block)
        : props.block.tool.state
    if (isFailedTool(props.block)) {
        return <SummaryBadge className="bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]" text={t('toolGroup.rowStatus.error')} />
    }
    if (state === 'running') {
        return <SummaryBadge className="bg-sky-500/10 text-sky-600" text={t('toolGroup.rowStatus.running')} />
    }
    if (state === 'pending') {
        return <SummaryBadge className="bg-amber-500/10 text-amber-700" text={t('toolGroup.rowStatus.pending')} />
    }
    return null
}

function formatActionSummary(block: ToolGroupBlock, t: (key: string, params?: Record<string, string | number>) => string): string | null {
    const parts: string[] = []
    const { countsByKind } = block.summary

    if (countsByKind.mutation > 0) {
        parts.push(t('toolGroup.summary.mutation', { n: countsByKind.mutation }))
    }
    if (countsByKind.read > 0) {
        parts.push(t('toolGroup.summary.read', { n: countsByKind.read }))
    }
    if (countsByKind.command > 0) {
        parts.push(t('toolGroup.summary.command', { n: countsByKind.command }))
    }
    if (countsByKind.search > 0) {
        parts.push(t('toolGroup.summary.search', { n: countsByKind.search }))
    }
    if (countsByKind.web > 0) {
        parts.push(t('toolGroup.summary.web', { n: countsByKind.web }))
    }
    if (countsByKind.other > 0 && parts.length > 0) {
        parts.push(t('toolGroup.summary.other', { n: countsByKind.other }))
    }

    return parts.length > 0 ? parts.join(' · ') : null
}

function CompactRowLabel(props: { step: ExecutionStep; block: ToolCallBlock; metadata: SessionMetadataSummary | null }) {
    const { t } = useTranslation()
    const terminal = isTerminalExecutionTool(props.block.tool.name)
    const presentation = useMemo(() => terminal || props.step.skill ? null : getToolPresentation({
        toolName: props.block.tool.name,
        input: props.block.tool.input,
        result: props.block.tool.result,
        childrenCount: props.block.children.length,
        description: props.block.tool.description,
        metadata: props.metadata
    }, t), [terminal, props.step.skill, props.block, props.metadata, t])
    const kind = presentation ? getToolGroupActionKind(props.block) : undefined
    const label = !presentation ? props.step.action
        : kind === 'search' ? t('toolGroup.compact.row.search')
        : kind === 'read' ? t('toolGroup.compact.row.read')
        : kind === 'mutation' ? t('toolGroup.compact.row.mutation')
        : kind === 'web' ? t('toolGroup.compact.row.web')
        : presentation.title
    // Keep terminal source in the detail drawer, including verification scripts.
    const detail = !presentation ? null : presentation.subtitle ?? (kind === 'other' ? null : presentation.title)

    return (
        <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap text-[13px] leading-5">
                <span className={cn('min-w-0 truncate font-medium', props.step.skill ? 'text-[var(--app-fg)]' : 'text-[var(--app-hint)]')} title={label}>{label}</span>
                {detail ? (
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--app-tool-card-subtitle)]">
                        {detail}
                    </span>
                ) : null}
            </div>
        </div>
    )
}

function RowLabel(props: { block: ToolCallBlock; metadata: SessionMetadataSummary | null }) {
    const { t } = useTranslation()
    const presentation = useMemo(() => getToolPresentation({
        toolName: props.block.tool.name,
        input: props.block.tool.input,
        result: props.block.tool.result,
        childrenCount: props.block.children.length,
        description: props.block.tool.description,
        metadata: props.metadata
    }, t), [props.block, props.metadata, t])

    return (
        <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--app-tool-card-accent)] leading-none">
                    {presentation.icon}
                </div>
                <div className="min-w-0 flex-1">
                    <div className="truncate whitespace-nowrap text-sm font-medium text-[var(--app-fg)]">
                        {presentation.title}
                    </div>
                    {presentation.subtitle ? (
                        <div className="truncate whitespace-nowrap font-mono text-xs text-[var(--app-tool-card-subtitle)]">
                            {presentation.subtitle}
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    )
}

function ToolGroupDetailSurface(props: {
    selectedTool: ToolCallBlock | null
    title: string
    metadata: SessionMetadataSummary | null
    onClose: () => void
}) {
    const lastTool = useRef(props.selectedTool)
    useEffect(() => { if (props.selectedTool) lastTool.current = props.selectedTool }, [props.selectedTool])
    const selectedTool = props.selectedTool ?? lastTool.current
    if (!selectedTool) return null

    if (isTerminalExecutionTool(selectedTool.tool.name)) {
        return (
            <TerminalExecutionDrawer
                block={selectedTool}
                open={props.selectedTool !== null}
                onOpenChange={(nextOpen) => {
                    if (!nextOpen) props.onClose()
                }}
            />
        )
    }

    const useFileMutationDialog = getFileMutationDialogSummary(selectedTool, props.metadata) !== null

    return (
        <ChatDetailDialog open={props.selectedTool !== null} onOpenChange={(nextOpen) => {
            if (!nextOpen) props.onClose()
        }}
            title={props.title}
            desktopClassName={cn('max-w-2xl', useFileMutationDialog ? FILE_MUTATION_DIALOG_CLASS_NAME : null)}
            header={<ToolDetailDialogHeader block={selectedTool} metadata={props.metadata} fallbackTitle={props.title} />}
        >
            <ToolDetailDialogContent block={selectedTool} metadata={props.metadata} />
        </ChatDetailDialog>
    )
}

const ACTIVE_LIMIT = 5

function ActiveRows({ steps, select }: { steps: ExecutionStep[]; select: (id: string) => void }) {
    const { t } = useTranslation()
    const [all, setAll] = useState(false)
    return (
        <div className="mt-1 flex flex-col border-t border-[var(--app-divider)] py-1">
            {(all ? steps : steps.slice(0, ACTIVE_LIMIT)).map(step =>
                <ExecutionStepRow key={step.id} step={step} onClick={() => select(step.id)} />)}
            {steps.length > ACTIVE_LIMIT && (
                <button type="button" aria-expanded={all} onClick={() => setAll(value => !value)}
                    className="min-h-8 self-start pl-[15px] text-xs text-[var(--app-link)] pointer-coarse:min-h-11">
                    {all ? t('execution.lessActive') : t('execution.moreActive', { n: steps.length - ACTIVE_LIMIT })}
                </button>
            )}
        </div>
    )
}

type ToolGroupCardProps = { block: ToolGroupBlock; metadata: SessionMetadataSummary | null }

export function ToolGroupCard(props: ToolGroupCardProps) {
    if (isOperationGroup(props.block)) return <TurnOperationsCard group={props.block} />
    return <ProcessCard {...props} />
}

function ProcessCard(props: ToolGroupCardProps) {
    const { t } = useTranslation()
    const ctx = useHappyChatContext()
    const compactMode = ctx.terminalToolDisplayMode === 'compact' || props.block.forceCompact === true
    const [unmanagedOpen, setUnmanagedOpen] = useState<boolean | null>(null)
    const [selectedToolId, setSelectedToolId] = useState<string | null>(null)
    const [selectedSubagentKey, setSelectedSubagentKey] = useState<string | null>(null)
    const [autoExpansionReady, setAutoExpansionReady] = useState(false)
    const { suppressFocusRing, onTriggerPointerDown, onTriggerKeyDown, onTriggerBlur } = usePointerFocusRing()
    const localHeader = useRef<HTMLButtonElement>(null)
    const localPanel = useRef<HTMLDivElement>(null)
    const compactHeaderState = useContext(ToolGroupCompactHeaderContext)
    const requestsAutomaticExpansion = !compactMode && (
        props.block.defaultOpen || props.block.tools.some((tool) =>
            tool.tool.state === 'running' || tool.tool.state === 'pending')
    )
    const useExternalCompactHeader = compactMode && compactHeaderState?.groupId === props.block.id
    const expansionStateKeys = getToolGroupExpansionStateKeys(props.block)
    const primaryExpansionStateKey = getPrimaryToolGroupExpansionStateKey(props.block)
    const usesManagedExpansionState = ctx.setToolGroupExpansionState !== undefined
    const defaultExpansionState = getDefaultToolGroupExpansionState(
        requestsAutomaticExpansion && autoExpansionReady
    )
    const expansionState = resolveToolGroupExpansionState(
        props.block,
        ctx.toolGroupExpansionStates,
        defaultExpansionState
    )
    const managedOpen = isToolGroupExpansionOpen(expansionState)
    const displayedOpen = useExternalCompactHeader
        ? compactHeaderState.open
        : usesManagedExpansionState
            ? managedOpen
            : unmanagedOpen ?? requestsAutomaticExpansion
    const externalSetOpen = compactHeaderState?.setOpen
    const setDisplayedOpen = useCallback((nextOpen: SetStateAction<boolean>) => {
        if (useExternalCompactHeader && externalSetOpen) {
            externalSetOpen(nextOpen)
            return
        }
        const resolvedOpen = typeof nextOpen === 'function'
            ? nextOpen(displayedOpen)
            : nextOpen
        if (usesManagedExpansionState) {
            ctx.setToolGroupExpansionState?.(
                primaryExpansionStateKey,
                resolvedOpen ? 'user-open' : 'user-closed'
            )
            return
        }
        setUnmanagedOpen(resolvedOpen)
    }, [ctx, displayedOpen, externalSetOpen, primaryExpansionStateKey, useExternalCompactHeader, usesManagedExpansionState])

    useEffect(() => {
        setAutoExpansionReady(false)
        if (!requestsAutomaticExpansion) {
            return
        }
        const timer = setTimeout(() => {
            setAutoExpansionReady(true)
        }, 3_000)
        return () => clearTimeout(timer)
    }, [props.block.id, requestsAutomaticExpansion])

    useEffect(() => {
        if (!usesManagedExpansionState) {
            return
        }
        if (expansionStateKeys.some((key) => ctx.toolGroupExpansionStates?.[key] !== undefined)) {
            return
        }
        ctx.setToolGroupExpansionState?.(primaryExpansionStateKey, defaultExpansionState)
    }, [ctx, defaultExpansionState, expansionStateKeys, primaryExpansionStateKey, usesManagedExpansionState])

    // Do not flash open for sub-second work. Once the active group has stayed
    // visible for three full seconds, promote only untouched automatic state.
    useEffect(() => {
        if (!usesManagedExpansionState || !autoExpansionReady || !requestsAutomaticExpansion) {
            return
        }
        const states = expansionStateKeys.map((key) => ctx.toolGroupExpansionStates?.[key])
        if (states.some((state) => state === 'user-open' || state === 'user-closed')) {
            return
        }
        if (states.some((state) => state === 'auto-open')) {
            return
        }
        ctx.setToolGroupExpansionState?.(primaryExpansionStateKey, 'auto-open')
    }, [
        autoExpansionReady,
        ctx,
        expansionStateKeys,
        primaryExpansionStateKey,
        requestsAutomaticExpansion,
        usesManagedExpansionState,
    ])

    // A live process becomes a historical Processed card as the next snapshot
    // arrives. Close only automatic expansion; an explicit user choice stays.
    useEffect(() => {
        if (!usesManagedExpansionState || defaultExpansionState !== 'auto-closed') {
            return
        }
        const autoOpenKeys = expansionStateKeys.filter((key) => (
            ctx.toolGroupExpansionStates?.[key] === 'auto-open'
        ))
        for (const key of autoOpenKeys) {
            ctx.setToolGroupExpansionState?.(key, 'auto-closed')
        }
    }, [ctx, defaultExpansionState, expansionStateKeys, usesManagedExpansionState])

    useEffect(() => {
        setSelectedToolId(null)
        setSelectedSubagentKey(null)
    }, [props.block.id])

    const subagents = useMemo(() => getDedupedSubagents(props.block.tools.filter(isSubagentInvocation))
        .sort((left, right) => (left.tool.startedAt ?? left.tool.createdAt) - (right.tool.startedAt ?? right.tool.createdAt)),
        [props.block.tools])
    const selectedTool = useMemo(() => selectedSubagentKey
        ? subagents.find((tool) => getSubagentKey(tool) === selectedSubagentKey)
            ?? subagents.find((tool) => tool.id === selectedToolId) ?? null
        : props.block.tools.find((tool) => tool.id === selectedToolId) ?? null,
        [props.block.tools, selectedSubagentKey, selectedToolId, subagents])
    const closeDetail = () => {
        setSelectedSubagentKey(null)
        setSelectedToolId(null)
    }
    const selectedPresentation = useMemo(() => {
        if (!selectedTool) return null
        return getToolPresentation({
            toolName: selectedTool.tool.name,
            input: selectedTool.tool.input,
            result: selectedTool.tool.result,
            childrenCount: selectedTool.children.length,
            description: selectedTool.tool.description,
            metadata: props.metadata
        }, t)
    }, [selectedTool, props.metadata, t])
    const steps = useExecutionSteps(props.block.tools)
    const activeSteps = [
        ...steps.filter(step => step.stage === 'running' && !step.supporting),
        ...steps.filter(step => step.stage === 'running' && step.supporting),
        ...steps.filter(step => step.stage === 'pending')
    ]
    const diagnostics = steps.filter(isExecutionDiagnostic)
    const approvals = diagnostics.filter((step) => step.stage === 'approval')
    const otherDiagnostics = diagnostics.filter((step) => step.stage !== 'approval')
    const toggleOpen = () => {
        setDisplayedOpen((value) => !value)
    }

    if (compactMode) {
        const headerRef = useExternalCompactHeader ? compactHeaderState.headerRef : localHeader
        const panelRef = useExternalCompactHeader ? compactHeaderState.panelRef : localPanel
        const expandable = hasExpandableToolGroupContent(props.block)
        return (
            <div ref={panelRef} className={cn('overflow-hidden bg-transparent', useExternalCompactHeader ? 'py-0' : 'py-1')}>
                {!useExternalCompactHeader && expandable ? (
                    <CompactToolGroupLabel block={props.block} open={displayedOpen} onToggle={toggleOpen} panelRef={panelRef} headerRef={headerRef} />
                ) : !useExternalCompactHeader && subagents.length <= 1 ? (
                    <div className={COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS}>
                        <CompactToolGroupLabel block={props.block} open={false} expandable={false} />
                    </div>
                ) : null}

                <SubagentPanel tools={subagents} root={props.metadata?.path} onSelect={(tool) => {
                    setSelectedSubagentKey(getSubagentKey(tool))
                    setSelectedToolId(tool.id)
                }} />

                {[
                    ...approvals.map((step) => step.block),
                    ...subagents.flatMap((agent) => agent.tool.permission?.status === 'pending' ? [agent] : getPendingChildTools(agent))
                ].map((tool) => (
                    <ToolCard key={tool.id} block={tool} metadata={props.metadata}
                        api={ctx.api} sessionId={ctx.sessionId} terminalToolDisplayMode={ctx.terminalToolDisplayMode}
                        disabled={ctx.disabled} onDone={ctx.onRefresh} />
                ))}
                {displayedOpen && activeSteps.length > 0 && (
                    <ActiveRows key={props.block.id} steps={activeSteps} select={setSelectedToolId} />
                )}

                {displayedOpen && otherDiagnostics.length > 0 ? (
                    <div data-execution-diagnostics className="flex flex-col">
                        {otherDiagnostics.map((step) => (
                            <ExecutionStepRow key={step.id} step={step} onClick={() => setSelectedToolId(step.id)} />
                        ))}
                    </div>
                ) : null}

                {displayedOpen ? (
                    <div className="flex flex-col">
                        <CompactHistory key={props.block.id} steps={steps} root={props.metadata?.path ?? undefined}
                            blocks={props.block.detailBlocks?.length ? props.block.detailBlocks : props.block.tools}
                            renderItem={(block, step) => <CompactDetailItem key={block.kind + ':' + block.id}
                                block={block} step={step} metadata={props.metadata} onSelectTool={setSelectedToolId} />} />
                        {props.block.operationGroup && <TurnOperationsCard group={props.block.operationGroup} />}
                        {props.block.needsOlderHistory && <EarlierHistory key={'older:' + props.block.id} />}
                        {((props.block.detailBlocks?.length ?? 0) > 10 || steps.length > 10) && (
                            <button type="button" className="min-h-9 self-end px-2 text-xs text-[var(--app-link)] pointer-coarse:min-h-11"
                                onClick={() => {
                                    setDisplayedOpen(false)
                                    const header = headerRef?.current
                                    header?.focus({ preventScroll: true })
                                    header?.scrollIntoView?.({ block: 'nearest' })
                                }}>
                                {t('execution.collapse')}
                            </button>
                        )}
                    </div>
                ) : null}

                <ToolGroupDetailSurface
                    selectedTool={selectedTool}
                    title={selectedTool && isSubagentInvocation(selectedTool)
                        ? getCodexSubagentCardIdentity(selectedTool)
                        : selectedPresentation?.title ?? selectedTool?.tool.name ?? ''}
                    metadata={props.metadata}
                    onClose={closeDetail}
                />
            </div>
        )
    }

    const recovered = steps.filter(step => step.recovered)
    const remainingErrors = Math.max(
        props.block.summary.errorCount - recovered.filter(step => step.block.tool.state === 'error').length,
        diagnostics.filter(step => step.stage === 'failed').length + subagents.filter(agent => agent.tool.state === 'error').length
    )
    const recoveredTitle = recovered.length && !remainingErrors && !activeSteps.length && !diagnostics.length
        ? getCompletedVerificationLabel(steps, t) : null
    const primaryTitle = recoveredTitle ?? formatGroupedHeaderTitle(props.block, t)
    const subtitle = formatGroupedHeaderSubtitle(props.block, t) ?? formatActionSummary(props.block, t)
    const fileCount = props.block.summary.fileTargets.length
    return (
        <Card className="overflow-hidden rounded-[18px] border border-[var(--app-border)] bg-[var(--app-tool-group-bg)] shadow-none">
            <CardHeader className={cn('space-y-0 p-3', subtitle ? 'pb-2' : null)}>
                <button
                    type="button"
                    onClick={toggleOpen}
                    className={cn(
                        'w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]',
                        suppressFocusRing && 'focus-visible:ring-0'
                    )}
                    onPointerDown={onTriggerPointerDown}
                    onKeyDown={onTriggerKeyDown}
                    onBlur={onTriggerBlur}
                    aria-expanded={displayedOpen}
                >
                    <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex flex-1 flex-col gap-1">
                            <div className="min-w-0 flex items-center gap-2">
                                <div className="shrink-0 flex h-3.5 w-3.5 items-center justify-center text-[var(--app-tool-card-accent)] leading-none">
                                    <DetailsIcon open={displayedOpen} />
                                </div>
                                <CardTitle className="min-w-0 truncate whitespace-nowrap text-sm font-medium leading-tight text-[var(--app-fg)]">
                                    {primaryTitle}
                                </CardTitle>
                            </div>
                            {subtitle ? (
                                <CardDescription className="truncate whitespace-nowrap font-mono text-xs text-[var(--app-tool-card-subtitle)]">
                                    {subtitle}
                                </CardDescription>
                            ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-2 self-center text-[var(--app-hint)]">
                            <SummaryBadge
                                className="bg-[var(--app-subtle-bg)] text-[var(--app-hint)]"
                                text={t('toolGroup.toolCount', { n: props.block.tools.length })}
                            />
                            {props.block.summary.runningCount > 0 ? (
                                <SummaryBadge
                                    className="bg-sky-500/10 text-sky-600"
                                    text={t('toolGroup.badge.running', { n: props.block.summary.runningCount })}
                                />
                            ) : null}
                            {props.block.summary.pendingCount > 0 ? (
                                <SummaryBadge
                                    className="bg-amber-500/10 text-amber-700"
                                    text={t('toolGroup.badge.pending', { n: props.block.summary.pendingCount })}
                                />
                            ) : null}
                            {remainingErrors > 0 ? (
                                <SummaryBadge
                                    className="bg-red-500/10 text-red-600"
                                    text={t('toolGroup.badge.error', { n: remainingErrors })}
                                />
                            ) : null}
                            {fileCount > 0 ? (
                                <SummaryBadge
                                    className="bg-[var(--app-subtle-bg)] text-[var(--app-hint)]"
                                    text={t('toolGroup.badge.fileTargets', { n: fileCount })}
                                />
                            ) : null}
                        </div>
                    </div>
                </button>
            </CardHeader>

            {displayedOpen ? (
                <CardContent className="px-3 pb-3 pt-1">
                    <div className="flex flex-col gap-2">
                        {props.block.tools.map((tool) => {
                            const displayedToolState = isTerminalExecutionTool(tool.tool.name)
                                ? getTerminalExecutionToolState(tool)
                                : tool.tool.state
                            return (
                                <button
                                    key={tool.id}
                                    type="button"
                                    className="flex items-center gap-3 rounded-[12px] border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-left transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                    onClick={() => setSelectedToolId(tool.id)}
                                >
                                    <span className={cn('shrink-0', toolStatusColorClass(displayedToolState))}>
                                        <ToolStatusIcon state={displayedToolState} />
                                    </span>
                                    <RowLabel block={tool} metadata={props.metadata} />
                                    <div className="flex shrink-0 items-center gap-2">
                                        <RowStatusBadge block={tool} />
                                    </div>
                                </button>
                            )
                        })}
                    </div>

                    {props.block.needsOlderHistory && <EarlierHistory key={props.block.id} />}
                </CardContent>
            ) : null}

            <ToolGroupDetailSurface
                selectedTool={selectedTool}
                title={selectedTool && isSubagentInvocation(selectedTool)
                    ? getCodexSubagentCardIdentity(selectedTool)
                    : selectedPresentation?.title ?? selectedTool?.tool.name ?? ''}
                metadata={props.metadata}
                onClose={closeDetail}
            />
        </Card>
    )
}
