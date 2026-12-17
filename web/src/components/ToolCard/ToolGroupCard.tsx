import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { ChevronRight, CircleHelp, FileDiff, ListChecks } from 'lucide-react'
import { getToolGroupActionKind, type ToolGroupBlock } from '@/chat/toolGroups'
import { getPendingChildTools } from '@/chat/subagentTool'
import type { ToolCallBlock } from '@/chat/types'
import type { SessionMetadataSummary } from '@/types/api'
import { useHappyChatContext } from '@/components/AssistantChat/context'
import { FILE_MUTATION_DIALOG_CLASS_NAME, ToolCard, ToolDetailDialogContent, ToolDetailDialogHeader, ToolStatusIcon, toolStatusColorClass } from '@/components/ToolCard/ToolCard'
import { getTerminalExecutionToolState, isTerminalExecutionTool } from '@/components/ToolCard/terminalExecution'
import { TerminalExecutionDrawer } from '@/components/ToolCard/TerminalExecutionDrawer'
import { getToolPresentation } from '@/components/ToolCard/knownTools'
import { getTerminalCommandSummary } from '@/components/ToolCard/terminalCommandIntent'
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
import {
    describeExecutionStep,
    formatExecutionDuration,
    formatExecutionLine,
    getCompletedExecutionHighlights,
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

function useExecutionSteps(tools: readonly ToolCallBlock[]) {
    const { t } = useTranslation()
    const watches = useCommandWatchItems()
    return useMemo(() => {
        const watchesById = new Map(watches.map((watch) => [watch.callId, watch]))
        const unique = new Map(tools.map((tool) => [tool.id, tool]))
        return [...unique.values()]
            .filter((tool) => !isSubagentInvocation(tool))
            .map((tool) => describeExecutionStep(tool, t, watchesById.get(tool.tool.id) ?? watchesById.get(tool.id)))
    }, [t, tools, watches])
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

export const COMPACT_TOOL_GROUP_TRIGGER_CLASS = `${COMPACT_TOOL_ROW} ${COMPACT_TOOL_ROW_INSETS} min-h-10 w-full rounded-lg py-1 text-left text-[13px] font-medium leading-5 text-[var(--app-fg)] transition-colors hover:bg-[var(--app-subtle-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--app-link)]`
export const COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS = `${COMPACT_TOOL_ROW} ${COMPACT_TOOL_ROW_INSETS} min-h-8 text-[13px] font-medium text-[var(--app-hint)]`

export function hasExpandableToolGroupContent(block: ToolGroupBlock): boolean {
    return block.needsOlderHistory || block.tools.some((tool) => !isSubagentInvocation(tool))
        || (block.detailBlocks ?? []).some((detail) =>
            detail.kind !== 'tool-call' && detail.kind !== 'generated-image' && detail.kind !== 'codex-review')
}

export function CompactToolGroupLabel({ block, open, expandable = true, hideLineCounts }: {
    block: ToolGroupBlock
    open: boolean
    expandable?: boolean
    hideLineCounts?: boolean
}) {
    const ctx = useHappyChatContext()
    const { t } = useTranslation()
    const steps = useExecutionSteps(block.tools)
    const current = steps.findLast((step) => step.stage === 'running')
    const running = Boolean(current)
    const now = useSharedNow(running)
    const files = useMemo(() => running ? null : summarizeCompletedToolFiles(block.tools, ctx.metadata?.path),
        [running, block.tools, ctx.metadata?.path])
    const failed = steps.filter((step) => step.stage === 'failed')
    const errors = failed.length
    const diagnostic = steps.findLast(isExecutionDiagnostic)
    const error = failed.at(-1)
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
    const announcedSkill = useMemo(() => getAnnouncedSkill(block), [block])
    const [completed, alsoCompleted] = useMemo(() => getCompletedExecutionHighlights(steps, files, announcedSkill, t),
        [steps, files, announcedSkill, t])
    const previousSkill = steps.findLast(step => step.stage === 'completed' && step.skill)?.skill
    const title = getExecutionStatusLabel(steps, t)
        ?? (subagents.length && live ? agentsLabel : null)
        ?? (live ? thought ?? t('execution.thinking') : null)
        ?? completed
        ?? agentsLabel
        ?? t('misc.reasoning')
    let context: string | undefined
    if (current) {
        if (current.block.tool.name !== 'Skill') {
            if (current.skill) context = t('execution.skill', { skill: current.skill })
            else if (current.supporting && completed) context = completed
            else if (previousSkill) context = t('execution.usedSkill', { skill: previousSkill })
            else if (announcedSkill) context = t('execution.skill', { skill: announcedSkill })
        }
    } else if (!queued && !diagnostic) {
        context = live ? completed : alsoCompleted
    }
    const durationSteps = running ? steps : queued ? [] : error ? [error]
        : diagnostic || live || steps.length === 0 ? [] : steps
    const duration = formatExecutionDuration(getExecutionDuration(durationSteps, now), t)
    const headerStage = running ? 'running'
        : queued ? 'pending'
        : errors ? 'failed'
        : diagnostic?.stage
            ?? (!live && steps.length > 0 ? 'completed' : null)

    return (
        <>
            {headerStage
                ? <ExecutionStatusIcon stage={headerStage} />
                : <ListChecks size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />}
            <span className={cn('min-w-0', headerStage === 'completed' && 'truncate')}>
                <span className={cn(
                    headerStage === 'completed' ? 'text-[var(--app-fg)]/70' : 'block font-semibold',
                    diagnostic ? 'line-clamp-2 [overflow-wrap:anywhere]' : 'truncate',
                    running && 'text-[var(--app-link)]',
                    headerStage === 'failed' && 'text-[var(--app-badge-error-text)]'
                )} title={title}>{title}</span>
                {context && context !== title ? (
                    <span className={cn('font-normal text-[var(--app-hint)]',
                        headerStage === 'completed' ? 'ml-2' : 'block truncate text-xs leading-5'
                    )} title={context}>{context}</span>
                ) : null}
            </span>
            {!running && !hideLineCounts && files?.lines ? <ChangeLineCounts {...files.lines} /> : null}
            {errors > (running ? 0 : 1) ? (
                <SummaryBadge className="shrink-0 bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]"
                    text={t('toolGroup.badge.error', { n: errors })} />
            ) : null}
            {duration ? <span className="shrink-0 text-xs font-normal tabular-nums text-[var(--app-hint)]">{duration}</span> : null}
            {expandable ? <span aria-hidden="true" className="shrink-0 text-[var(--app-hint)]"><DetailsIcon open={open} /></span> : null}
        </>
    )
}

function ExecutionStepRow(props: { step: ExecutionStep; onClick: () => void }) {
    const { t } = useTranslation()
    const { step } = props
    const now = useSharedNow(step.stage === 'running')
    const duration = formatExecutionDuration(getExecutionDuration([step], now), t)
    const status = step.statusNotice ? null : getExecutionStageText(step.stage, t)
    return (
        <button type="button" onClick={props.onClick} data-execution-stage={step.stage} aria-haspopup="dialog"
            className={cn(COMPACT_TOOL_ROW, COMPACT_TOOL_ROW_INSETS, 'min-h-9 min-w-0 rounded-md text-left text-[13px] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]')}>
            <ExecutionStatusIcon stage={step.stage} />
            <span className="min-w-0 flex-1 truncate" title={step.action}>{step.action}</span>
            {status ? <span className="shrink-0 text-[var(--app-hint)]">{status}</span> : null}
            {duration ? <span className="shrink-0 tabular-nums text-[var(--app-hint)]">{duration}</span> : null}
            <ChevronRight size={14} className="shrink-0 text-[var(--app-hint)]" aria-hidden="true" />
        </button>
    )
}

function CompactDetailBlock(props: { block: Exclude<NonNullable<ToolGroupBlock['detailBlocks']>[number], ToolCallBlock> }) {
    const block = props.block

    if (block.kind === 'agent-text') {
        return (
            <div className="min-w-0 pl-[15px] whitespace-pre-wrap text-[13px] leading-5 text-[var(--app-fg)]">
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
            <div className="min-w-0 space-y-0.5 pl-[15px] text-[13px] leading-5 text-[var(--app-hint)]">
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
    const presentation = useMemo(() => getToolPresentation({
        toolName: props.block.tool.name,
        input: props.block.tool.input,
        result: props.block.tool.result,
        childrenCount: props.block.children.length,
        description: props.block.tool.description,
        metadata: props.metadata
    }, t), [props.block, props.metadata, t])
    const kind = getToolGroupActionKind(props.block)
    const terminal = isTerminalExecutionTool(props.block.tool.name)
    const label = terminal || props.step.skill ? props.step.action
        : kind === 'search' ? t('toolGroup.compact.row.search')
        : kind === 'read' ? t('toolGroup.compact.row.read')
        : kind === 'mutation' ? t('toolGroup.compact.row.mutation')
        : kind === 'web' ? t('toolGroup.compact.row.web')
        : presentation.title
    const detail = terminal
        ? props.step.verification ? getTerminalCommandSummary(props.block.tool.input) : null
        : props.step.skill ? null : presentation.subtitle ?? (kind === 'other' ? null : presentation.title)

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

export function ToolGroupCard(props: {
    block: ToolGroupBlock
    metadata: SessionMetadataSummary | null
}) {
    const { t } = useTranslation()
    const ctx = useHappyChatContext()
    const compactMode = ctx.terminalToolDisplayMode === 'compact' || props.block.forceCompact === true
    const [unmanagedOpen, setUnmanagedOpen] = useState(() => !compactMode && (
        props.block.defaultOpen || props.block.tools.some((tool) =>
            tool.tool.state === 'running' || tool.tool.state === 'pending')
    ))
    const [selectedToolId, setSelectedToolId] = useState<string | null>(null)
    const [selectedSubagentKey, setSelectedSubagentKey] = useState<string | null>(null)
    const [isHydratingHistory, setIsHydratingHistory] = useState(false)
    const [historyExhausted, setHistoryExhausted] = useState(false)
    const [retryNonce, setRetryNonce] = useState(0)
    const [autoExpansionReady, setAutoExpansionReady] = useState(false)
    const hydrationRunRef = useRef(0)
    const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const { suppressFocusRing, onTriggerPointerDown, onTriggerKeyDown, onTriggerBlur } = usePointerFocusRing()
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
            : unmanagedOpen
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

    function clearRetryTimer() {
        if (retryTimerRef.current === null) {
            return
        }
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
    }

    useEffect(() => {
        clearRetryTimer()
        hydrationRunRef.current += 1
        setSelectedToolId(null)
        setSelectedSubagentKey(null)
        setIsHydratingHistory(false)
        setHistoryExhausted(false)
    }, [
        props.block.id
    ])

    useEffect(() => {
        return () => {
            clearRetryTimer()
        }
    }, [])

    useEffect(() => {
        if (!displayedOpen) {
            clearRetryTimer()
            hydrationRunRef.current += 1
            setIsHydratingHistory(false)
            setHistoryExhausted(false)
            return
        }
        if (!props.block.needsOlderHistory) {
            clearRetryTimer()
            hydrationRunRef.current += 1
            setIsHydratingHistory(false)
            setHistoryExhausted(false)
            return
        }
        if (isHydratingHistory || historyExhausted) {
            return
        }
        if (ctx.isLoadingMoreMessages) {
            return
        }
        if (!ctx.hasMoreMessages) {
            hydrationRunRef.current += 1
            setIsHydratingHistory(false)
            setHistoryExhausted(true)
            return
        }

        const runId = hydrationRunRef.current + 1
        hydrationRunRef.current = runId
        setHistoryExhausted(false)
        setIsHydratingHistory(true)
        void ctx.loadOlderMessagesPreservingScroll()
            .then((loaded) => {
                if (hydrationRunRef.current !== runId) return
                setIsHydratingHistory(false)
                if (!loaded) {
                    if (!ctx.hasMoreMessages) {
                        setHistoryExhausted(true)
                        return
                    }
                    clearRetryTimer()
                    retryTimerRef.current = setTimeout(() => {
                        retryTimerRef.current = null
                        if (hydrationRunRef.current !== runId) return
                        setRetryNonce((value) => value + 1)
                    }, 150)
                }
            })
            .catch(() => {
                if (hydrationRunRef.current !== runId) return
                clearRetryTimer()
                setIsHydratingHistory(false)
                setHistoryExhausted(true)
            })
    }, [
        displayedOpen,
        props.block.needsOlderHistory,
        ctx.hasMoreMessages,
        ctx.isLoadingMoreMessages,
        ctx.loadOlderMessagesPreservingScroll,
        historyExhausted,
        isHydratingHistory,
        retryNonce,
    ])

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
    const activeSteps = [...steps.filter((step) => step.stage === 'running'), ...steps.filter((step) => step.stage === 'pending')]
    const diagnostics = steps.filter(isExecutionDiagnostic)
    const approvals = diagnostics.filter((step) => step.stage === 'approval')
    const otherDiagnostics = diagnostics.filter((step) => step.stage !== 'approval')
    const completedSteps = useMemo(() => new Map(steps.filter(step => step.stage === 'completed').map(step => [step.id, step])), [steps])
    const historicalBlocks = useMemo(() => {
        const blocks = props.block.detailBlocks?.length ? props.block.detailBlocks : props.block.tools
        const seen = new Set<string>()
        return blocks.filter((block) => {
            const key = `${block.kind}:${block.id}`
            if (seen.has(key)) return false
            seen.add(key)
            if (block.kind === 'tool-call') return completedSteps.has(block.id)
            return block.kind !== 'generated-image' && block.kind !== 'codex-review'
        })
    }, [completedSteps, props.block.detailBlocks, props.block.tools])

    const primaryTitle = formatGroupedHeaderTitle(props.block, t)
    const subtitle = formatGroupedHeaderSubtitle(props.block, t) ?? formatActionSummary(props.block, t)
    const fileCount = props.block.summary.fileTargets.length
    const toggleOpen = () => {
        setDisplayedOpen((value) => !value)
    }

    if (compactMode) {
        const expandable = hasExpandableToolGroupContent(props.block)
        return (
            <div className={cn('overflow-hidden bg-transparent', useExternalCompactHeader ? 'py-0' : 'py-1')}>
                {!useExternalCompactHeader && expandable ? (
                    <button
                        type="button"
                        onClick={toggleOpen}
                        className={cn(
                            COMPACT_TOOL_GROUP_TRIGGER_CLASS,
                            suppressFocusRing && 'focus-visible:ring-0'
                        )}
                        onPointerDown={onTriggerPointerDown}
                        onKeyDown={onTriggerKeyDown}
                        onBlur={onTriggerBlur}
                        aria-expanded={displayedOpen}
                    >
                        <CompactToolGroupLabel block={props.block} open={displayedOpen} />
                    </button>
                ) : !useExternalCompactHeader && subagents.length <= 1 ? (
                    <div className={COMPACT_TOOL_GROUP_STATIC_HEADER_CLASS}>
                        <CompactToolGroupLabel block={props.block} open={false} expandable={false} />
                    </div>
                ) : null}

                <SubagentPanel tools={subagents} root={props.metadata?.path} onSelect={(tool) => {
                    setSelectedSubagentKey(getSubagentKey(tool))
                    setSelectedToolId(tool.id)
                }} />

                {displayedOpen && activeSteps.length > 0 ? (
                    <div className="mt-1 flex flex-col border-t border-[var(--app-divider)] py-1">
                        {activeSteps.map((step) => <ExecutionStepRow key={step.id} step={step} onClick={() => setSelectedToolId(step.id)} />)}
                    </div>
                ) : null}

                {[
                    ...approvals.map((step) => step.block),
                    ...subagents.flatMap((agent) => agent.tool.permission?.status === 'pending' ? [agent] : getPendingChildTools(agent))
                ].map((tool) => (
                    <ToolCard key={tool.id} block={tool} metadata={props.metadata}
                        api={ctx.api} sessionId={ctx.sessionId} terminalToolDisplayMode={ctx.terminalToolDisplayMode}
                        disabled={ctx.disabled} onDone={ctx.onRefresh} />
                ))}
                {displayedOpen && otherDiagnostics.length > 0 ? (
                    <div className="flex flex-col">
                        {otherDiagnostics.map((step) => (
                            <ExecutionStepRow key={step.id} step={step} onClick={() => setSelectedToolId(step.id)} />
                        ))}
                    </div>
                ) : null}

                {displayedOpen ? (
                    <div className="flex flex-col">
                        {historicalBlocks.length > 0 ? (
                            <div className="relative ml-[7px] flex flex-col gap-0.5">
                                <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-px bg-[var(--app-divider)]" data-tool-group-timeline />
                                {historicalBlocks.map((block) => <CompactDetailItem
                                    key={`${block.kind}:${block.id}`}
                                    block={block}
                                    step={completedSteps.get(block.id)}
                                    metadata={props.metadata}
                                    onSelectTool={setSelectedToolId}
                                />)}
                            </div>
                        ) : null}
                        {isHydratingHistory ? (
                            <div className="pl-[15px] text-xs text-[var(--app-hint)]">
                                {t('toolGroup.loadingOlderHistory')}
                            </div>
                        ) : null}
                        {!isHydratingHistory && historyExhausted && props.block.needsOlderHistory ? (
                            <div className="pl-[15px] text-xs text-[var(--app-hint)]">
                                {t('toolGroup.historyUnavailable')}
                            </div>
                        ) : null}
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
                            {props.block.summary.errorCount > 0 ? (
                                <SummaryBadge
                                    className="bg-red-500/10 text-red-600"
                                    text={t('toolGroup.badge.error', { n: props.block.summary.errorCount })}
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

                    {isHydratingHistory ? (
                        <div className="mt-3 text-xs text-[var(--app-hint)]">
                            {t('toolGroup.loadingOlderHistory')}
                        </div>
                    ) : null}
                    {!isHydratingHistory && historyExhausted && props.block.needsOlderHistory ? (
                        <div className="mt-3 text-xs text-[var(--app-hint)]">
                            {t('toolGroup.historyUnavailable')}
                        </div>
                    ) : null}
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
