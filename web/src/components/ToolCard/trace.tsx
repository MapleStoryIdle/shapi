/**
 * TraceSection — shows child tool calls inside a Task/Agent tool dialog.
 * Placed between Input and Result sections.
 */
import { useState } from 'react'
import { CircleCheck, CircleX, LoaderCircle, LockKeyhole } from 'lucide-react'
import { isObject, safeStringify } from '@hapi/protocol'
import type { ChatBlock, ToolCallBlock } from '@/chat/types'
import type { SessionMetadataSummary } from '@/types/api'
import { getToolFullViewComponent } from '@/components/ToolCard/views/_all'
import { getToolResultViewComponent } from '@/components/ToolCard/views/_results'
import { formatTaskChildLabel, TaskStateIcon } from '@/components/ToolCard/helpers'
import { CodeBlock } from '@/components/CodeBlock'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { CliOutputBlock } from '@/components/CliOutputBlock'
import { getEventPresentation } from '@/chat/presentation'
import { useTranslation } from '@/lib/use-translation'
import { isSubagentToolName } from '@/chat/subagentTool'
import { getToolPresentation } from '@/components/ToolCard/knownTools'
import { getTerminalExecutionDetails, getTerminalExecutionState, isTerminalExecutionTool } from '@/components/ToolCard/terminalExecution'
import { TerminalTranscript } from '@/components/ToolCard/TerminalTranscript'
import { buildVisibleChatBlocks, isToolGroupBlock, type ToolGroupBlock } from '@/chat/toolGroups'
import { describeExecutionStep, getCompletedExecutionHighlights, getExecutionStatusLabel } from './executionSummary'
import { reconcileExecutionSteps } from './executionSequence'

// ---------------------------------------------------------------------------
// Result type narrowing (trace.tsx-internal; do NOT move to shared protocol)
// ---------------------------------------------------------------------------

type TaskToolResultSummary = {
    totalTokens?: number
    totalDurationMs?: number
    totalToolUseCount?: number
}

function readSummaryFields(result: unknown): {
    totalTokens: number | null
    totalDurationMs: number | null
    totalToolUseCount: number | null
} {
    if (!isObject(result)) {
        return { totalTokens: null, totalDurationMs: null, totalToolUseCount: null }
    }
    const r = result as Record<string, unknown>
    return {
        totalTokens: typeof r.totalTokens === 'number' ? r.totalTokens : null,
        totalDurationMs: typeof r.totalDurationMs === 'number' ? r.totalDurationMs : null,
        totalToolUseCount: typeof r.totalToolUseCount === 'number' ? r.totalToolUseCount : null,
    }
}

// Keep the type alias visible for documentation purposes
type _TaskToolResultSummary = TaskToolResultSummary

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests)
// ---------------------------------------------------------------------------

/**
 * Returns tool-call children of the given Task/Agent block, or null if none exist.
 */
export function getTaskTraceChildren(block: ToolCallBlock): ToolCallBlock[] | null {
    if (!isSubagentToolName(block.tool.name)) return null
    const children = block.children.filter(
        (c): c is ToolCallBlock => c.kind === 'tool-call',
    )
    return children.length === 0 ? null : children
}

function getTraceChildren(block: ToolCallBlock): ChatBlock[] | null {
    if (block.tool.name === 'CodexAgent') {
        return block.children.length === 0 ? null : block.children
    }
    return getTaskTraceChildren(block)
}

/**
 * Formats the summary line shown in the Trace header.
 * Falls back gracefully when token / duration data is unavailable.
 */
export function getTraceSummaryText(
    calls: number,
    totalTokens: number | null,
    totalDurationMs: number | null,
    callsSuffix: string,
): string {
    const parts: string[] = [`${calls} ${callsSuffix}`]

    if (totalTokens !== null) {
        const k = totalTokens / 1000
        parts.push(`${k.toFixed(1)}k tok`)
    }

    if (totalDurationMs !== null) {
        const s = totalDurationMs / 1000
        parts.push(`${s.toFixed(1)}s`)
    }

    return parts.join(' · ')
}

// ---------------------------------------------------------------------------
// TraceSection component
// ---------------------------------------------------------------------------

type TraceSectionProps = {
    layout?: 'default' | 'drawer'
    block: ToolCallBlock
    metadata: SessionMetadataSummary | null
}

export function TraceSection({ block, metadata, layout = 'default' }: TraceSectionProps) {
    const { t } = useTranslation()
    const children = getTraceChildren(block)
    if (!children) return null
    const orderedChildren = children

    const state = block.tool.state
    const isCodexAgentTrace = block.tool.name === 'CodexAgent'
    const defaultOpen = layout === 'drawer' || isCodexAgentTrace || state === 'running' || state === 'error' || state === 'pending'
    const fixedHeight = layout !== 'drawer' && isCodexAgentTrace
    const mode = layout === 'drawer' ? 'drawer' : isCodexAgentTrace ? 'session' : 'trace'

    // Extract summary metadata from result using typed helper
    const { totalTokens, totalDurationMs, totalToolUseCount } = readSummaryFields(block.tool.result)
    const callCount = totalToolUseCount !== null ? totalToolUseCount : children.length

    const summaryText = getTraceSummaryText(callCount, totalTokens, totalDurationMs, t('tool.trace.callsSuffix'))

    return (
        <TraceSectionInner
            items={orderedChildren}
            title={undefined}
            metadata={metadata}
            defaultOpen={defaultOpen}
            summaryText={summaryText}
            fixedHeight={fixedHeight}
            mode={mode}
        />
    )
}

// ---------------------------------------------------------------------------
// Inner component (holds open/close state)
// ---------------------------------------------------------------------------

type TraceSectionInnerProps = {
    title?: string
    items: ChatBlock[]
    metadata: SessionMetadataSummary | null
    defaultOpen: boolean
    summaryText: string
    fixedHeight: boolean
    mode: 'trace' | 'session' | 'drawer'
}

function TraceSectionInner({
    title,
    items,
    metadata,
    defaultOpen,
    summaryText,
    fixedHeight,
    mode,
}: TraceSectionInnerProps) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(defaultOpen)

    return (
        <div className="flex flex-col gap-1">
            {/* Header row — clickable to toggle */}
            {mode !== 'drawer' ? <button
                type="button"
                className="chat-trace-toggle flex items-center gap-1 text-left text-xs font-medium text-[var(--app-hint)] hover:text-[var(--app-fg)] transition-colors"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
            >
                <span className="w-3 text-center select-none">{open ? '▾' : '▸'}</span>
                <span>{title ?? t('tool.trace')}</span>
                <span className="chat-trace-summary font-mono font-normal opacity-70">({summaryText})</span>
            </button> : null}

            {open ? (
                <div className={fixedHeight ? 'min-h-[260px] max-h-[45vh] overflow-y-auto pr-1' : undefined}>
                    <TraceChildList items={items} metadata={metadata} mode={mode} />
                </div>
            ) : null}
        </div>
    )
}

// ---------------------------------------------------------------------------
// Child list
// ---------------------------------------------------------------------------

type TraceChildListProps = {
    items: ChatBlock[]
    metadata: SessionMetadataSummary | null
    mode: 'trace' | 'session' | 'drawer'
}

function TraceChildList({ items, metadata, mode }: TraceChildListProps) {
    const [expandedId, setExpandedId] = useState<string | null>(null)
    const [expandedProcessId, setExpandedProcessId] = useState<string | null>(null)
    const visibleItems: Array<ChatBlock | ToolGroupBlock> = mode === 'drawer'
        ? buildVisibleChatBlocks(items, { hasMoreMessages: false }).flatMap((item) => {
            if (item.kind !== 'question-answer') return [item]
            const original = items.find((candidate) => candidate.id === item.id)
            return original ? [original] : []
        })
        : items

    return (
        <div className={mode === 'drawer'
            ? 'subagent-session-messages'
            : mode === 'session'
            ? 'chat-trace-list flex flex-col gap-3'
            : 'flex flex-col gap-1 pl-4 border-l border-[var(--app-border)]'
        }>
            {visibleItems.map((child) => mode === 'drawer' ? (
                isToolGroupBlock(child) ? (
                    <SubagentProcessRow
                        key={child.id}
                        group={child}
                        metadata={metadata}
                        expanded={expandedProcessId === child.id}
                        onToggle={() => setExpandedProcessId((prev) => (prev === child.id ? null : child.id))}
                        expandedChildId={expandedId}
                        onToggleChild={(id) => setExpandedId((prev) => (prev === id ? null : id))}
                    />
                ) : <SubagentMessageRow
                    key={child.id}
                    child={child}
                    metadata={metadata}
                    expanded={expandedId === child.id}
                    onToggle={() => setExpandedId((prev) => (prev === child.id ? null : child.id))}
                />
            ) : child.kind !== 'tool-group' ? (
                <TraceChildRow
                    key={child.id}
                    child={child}
                    metadata={metadata}
                    expanded={expandedId === child.id}
                    onToggle={() => setExpandedId((prev) => (prev === child.id ? null : child.id))}
                    mode={mode}
                />
            ) : null)}
        </div>
    )
}

function SubagentProcessRow(props: {
    group: ToolGroupBlock
    metadata: SessionMetadataSummary | null
    expanded: boolean
    onToggle: () => void
    expandedChildId: string | null
    onToggleChild: (id: string) => void
}) {
    const { t } = useTranslation()
    const steps = reconcileExecutionSteps(props.group.tools.map(tool => describeExecutionStep(tool, t)))
    const label = getExecutionStatusLabel(steps, t) ?? getCompletedExecutionHighlights(steps, null, null, t)[0]
    const details = props.group.detailBlocks ?? props.group.tools

    return <section className="subagent-session-process" data-trace-kind="tool-group">
        <button type="button" className="subagent-session-process-toggle" onClick={props.onToggle} aria-expanded={props.expanded}>
            <span className="subagent-session-process-chevron" aria-hidden="true">{props.expanded ? '▾' : '▸'}</span>
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            <span className="subagent-session-process-count">{props.group.tools.length}</span>
        </button>
        {props.expanded ? <div className="subagent-session-process-items">
            {details.map((child) => <SubagentMessageRow
                key={child.id}
                child={child}
                metadata={props.metadata}
                expanded={props.expandedChildId === child.id}
                onToggle={() => props.onToggleChild(child.id)}
            />)}
        </div> : null}
    </section>
}

function SubagentMessageRow({ child, metadata, expanded, onToggle }: Omit<TraceChildRowProps, 'mode'>) {
    const { t } = useTranslation()
    if (child.kind === 'agent-event') {
        const presentation = getEventPresentation(child.event)
        return (
            <div className="subagent-session-event" data-trace-kind={child.kind}>
                {presentation.icon ? <span aria-hidden="true">{presentation.icon}</span> : null}
                <span>{presentation.text}</span>
            </div>
        )
    }

    if (child.kind === 'agent-text') {
        return <div className="happy-assistant-message subagent-session-message" data-trace-kind={child.kind}>
            <MarkdownRenderer standalone content={child.text} />
        </div>
    }

    if (child.kind === 'agent-reasoning') {
        const preview = child.text.trim().replace(/\s+/g, ' ').slice(0, 180)
        return <div className="aui-reasoning-group subagent-session-reasoning" data-trace-kind={child.kind}>
            <button type="button" className="subagent-session-reasoning-toggle" onClick={onToggle} aria-expanded={expanded}>
                <span>{t('misc.reasoning')}</span>
                {!expanded && preview ? <span className="min-w-0 flex-1 truncate font-normal opacity-80">· {preview}</span> : <span className="flex-1" />}
                <span aria-hidden="true">{expanded ? '⌄' : '›'}</span>
            </button>
            {expanded ? <div className="aui-reasoning-content subagent-session-reasoning-body"><MarkdownRenderer standalone content={child.text} /></div> : null}
        </div>
    }

    if (child.kind === 'cli-output') {
        return <div className="subagent-session-output" data-trace-kind={child.kind}><CliOutputBlock text={child.text} /></div>
    }

    if (child.kind !== 'tool-call') return null

    const presentation = getToolPresentation({
        toolName: child.tool.name,
        input: child.tool.input,
        result: child.tool.result,
        childrenCount: child.children.length,
        description: child.tool.description,
        metadata,
    }, t)
    const terminal = isTerminalExecutionTool(child.tool.name)
    const state = child.tool.state
    const StatusIcon = state === 'completed' ? CircleCheck : state === 'error' ? CircleX
        : state === 'pending' ? LockKeyhole : LoaderCircle
    const FullInputView = getToolFullViewComponent(child.tool.name)
    const ResultView = getToolResultViewComponent(child.tool.name)

    return (
        <div className="subagent-session-tool" data-trace-kind={child.kind}>
            <button type="button" className="subagent-session-tool-toggle" onClick={onToggle} aria-expanded={expanded}>
                <span className="subagent-session-tool-icon" aria-hidden="true">{presentation.icon}</span>
                <span className="subagent-session-tool-heading">
                    <span className="subagent-session-tool-title">{presentation.title}</span>
                    {presentation.subtitle ? <span className="subagent-session-tool-subtitle">{presentation.subtitle}</span> : null}
                </span>
                <span className="subagent-session-tool-state" data-state={state ?? undefined}
                    role={state ? 'img' : undefined} aria-label={state ? t(`subagents.state.${state}`) : undefined}
                    aria-hidden={state ? undefined : true}><StatusIcon size={14} aria-hidden="true" /></span>
                <span className="subagent-session-tool-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
            </button>
            {expanded ? (
                <div className="subagent-session-tool-body">
                    {terminal ? (
                        <TerminalTranscript details={getTerminalExecutionDetails(child)} state={getTerminalExecutionState(child)} />
                    ) : <>
                        <div className="subagent-session-tool-detail">
                            <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.input')}</div>
                            {FullInputView ? <FullInputView block={child} metadata={metadata} />
                                : <CodeBlock code={safeStringify(child.tool.input)} language="json" />}
                        </div>
                        {ResultView ? <div className="subagent-session-tool-detail">
                            <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.result')}</div>
                            <ResultView block={child} metadata={metadata} />
                        </div> : null}
                    </>}
                </div>
            ) : null}
        </div>
    )
}

// ---------------------------------------------------------------------------
// Individual child row
// ---------------------------------------------------------------------------

type TraceChildRowProps = {
    child: ChatBlock
    metadata: SessionMetadataSummary | null
    expanded: boolean
    onToggle?: () => void
    mode: 'trace' | 'session'
}

function TraceChildRow({ child, metadata, expanded, onToggle, mode }: TraceChildRowProps) {
    const { t } = useTranslation()
    const isSessionMode = mode === 'session'
    const rowClassName = isSessionMode
        ? 'chat-trace-row flex flex-col gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-2'
        : 'flex flex-col gap-1'
    const detailClassName = isSessionMode
        ? 'rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-2 text-sm'
        : 'ml-8 rounded border border-[var(--app-border)] p-2 text-sm'
    const detailPlainClassName = isSessionMode ? '' : 'ml-8'
    const chevron = onToggle ? (
        <span className="w-3 text-center select-none">{expanded ? '▾' : '▸'}</span>
    ) : (
        <span className="w-3 text-center select-none text-[var(--app-hint)]">•</span>
    )

    if (child.kind === 'agent-text' || child.kind === 'agent-reasoning') {
        const label = child.kind === 'agent-reasoning' ? 'Reasoning' : 'Message'
        const preview = child.text.trim().split('\n')[0] ?? ''
        return (
            <div className={rowClassName}>
                <button
                    type="button"
                    className="chat-trace-toggle flex items-center gap-2 text-left text-xs text-[var(--app-hint)] hover:text-[var(--app-fg)] transition-colors disabled:pointer-events-none"
                    onClick={onToggle}
                    aria-expanded={expanded}
                    disabled={!onToggle}
                >
                    {chevron}
                    <span className="chat-trace-label shrink-0 whitespace-nowrap font-medium">{label}</span>
                    {!expanded && <span className="chat-trace-preview min-w-0 truncate">{preview}</span>}
                </button>
                {expanded && (
                    <div className={isSessionMode ? 'chat-trace-text-content text-sm' : detailClassName}>
                        <MarkdownRenderer standalone content={child.text} />
                    </div>
                )}
            </div>
        )
    }

    if (child.kind === 'cli-output') {
        return (
            <div className={rowClassName}>
                <button
                    type="button"
                    className="chat-trace-toggle flex items-center gap-2 text-left text-xs text-[var(--app-hint)] hover:text-[var(--app-fg)] transition-colors disabled:pointer-events-none"
                    onClick={onToggle}
                    aria-expanded={expanded}
                    disabled={!onToggle}
                >
                    {chevron}
                    <span className="font-medium">Output</span>
                    <span className="min-w-0 truncate">{child.text.trim().split('\n')[0]}</span>
                </button>
                {expanded && (
                    <div className={detailPlainClassName}>
                        <CodeBlock code={child.text} language="text" />
                    </div>
                )}
            </div>
        )
    }

    if (child.kind === 'agent-event') {
        const presentation = getEventPresentation(child.event)
        return (
            <div className={isSessionMode
                ? 'flex items-center gap-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-subtle-bg)] p-2 text-xs text-[var(--app-hint)]'
                : 'flex items-center gap-2 text-xs text-[var(--app-hint)]'
            }>
                <span className="w-3 text-center select-none">•</span>
                {presentation.icon ? <span aria-hidden="true">{presentation.icon}</span> : null}
                <span>{presentation.text}</span>
            </div>
        )
    }

    if (child.kind !== 'tool-call') {
        return null
    }

    const label = formatTaskChildLabel(child, metadata, t)
    const FullInputView = getToolFullViewComponent(child.tool.name)
    const ResultView = getToolResultViewComponent(child.tool.name)

    return (
        <div className={rowClassName}>
            <button
                type="button"
                className="chat-trace-toggle flex items-center gap-2 text-left text-xs text-[var(--app-hint)] hover:text-[var(--app-fg)] transition-colors disabled:pointer-events-none"
                onClick={onToggle}
                aria-expanded={expanded}
                disabled={!onToggle}
            >
                {chevron}
                <span className="w-4 text-center shrink-0">
                    <TaskStateIcon state={child.tool.state} />
                </span>
                <span className={isSessionMode ? 'min-w-0 truncate font-mono' : 'font-mono break-all'}>{label}</span>
            </button>

            {expanded && (
                <div className={isSessionMode ? 'flex flex-col gap-2' : 'ml-8 flex flex-col gap-2 rounded border border-[var(--app-border)] p-2'}>
                    <div>
                        <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.input')}</div>
                        {FullInputView ? (
                            <FullInputView block={child} metadata={metadata} />
                        ) : (
                            <CodeBlock code={safeStringify(child.tool.input)} language="json" />
                        )}
                    </div>
                    <div>
                        <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.result')}</div>
                        <ResultView block={child} metadata={metadata} />
                    </div>
                </div>
            )}
        </div>
    )
}
