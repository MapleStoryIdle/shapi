import type { ToolCallBlock } from '@/chat/types'
import type { ApiClient } from '@/api/client'
import type { SessionMetadataSummary } from '@/types/api'
import { lazy, Suspense, memo, useContext, useMemo, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { QuestionCards } from '@/components/NativeQuestionCards'
import { isObject, safeStringify } from '@hapi/protocol'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CodeBlock } from '@/components/CodeBlock'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { ChatDetailDialog } from '@/components/ui/ChatDetailDialog'
import { DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PendingPermissionStatus, PermissionFooter } from '@/components/ToolCard/PermissionFooter'
import { AskUserQuestionFooter } from '@/components/ToolCard/AskUserQuestionFooter'
import { RequestUserInputFooter } from '@/components/ToolCard/RequestUserInputFooter'
import { isAskUserQuestionToolName } from '@/components/ToolCard/askUserQuestion'
import { isRequestUserInputToolName } from '@/components/ToolCard/requestUserInput'
import { getToolPresentation } from '@/components/ToolCard/knownTools'
import { getToolFullViewComponent, getToolViewComponent } from '@/components/ToolCard/views/_all'
import { getToolResultViewComponent } from '@/components/ToolCard/views/_results'
import type { TerminalToolDisplayMode } from '@/hooks/useTerminalToolDisplayMode'
import { usePointerFocusRing } from '@/hooks/usePointerFocusRing'
import { getInputStringAny, truncate } from '@/lib/toolInputUtils'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/use-translation'
import { TraceSection } from '@/components/ToolCard/trace'
import { SubagentDetailView } from '@/components/ToolCard/SubagentDetailView'
import { isSubagentToolName } from '@/chat/subagentTool'
import { formatTerminalExecutionDuration, getTerminalExecutionToolState, isTerminalExecutionTool, TerminalExecutionDetail } from '@/components/ToolCard/terminalExecution'
import { TerminalExecutionDrawer } from '@/components/ToolCard/TerminalExecutionDrawer'
import { ViewerButton, useOpenViewer } from '@/components/CodeViewer/Entry'
import { getToolFileChanges, getTurnDiffChanges, resolveSessionFilePath } from '@/components/session-details/sessionFileEvents'
import { getTerminalReadRequest, getNativeReadTarget, getMcpReadTarget } from '@/components/ToolCard/fileAccess'
import { getFileMutationDialogSummary } from '@/components/ToolCard/fileMutationDetail'
import { useSharedNow } from '@/hooks/useSharedNow'
import { getCodexSubagentCardIdentity } from './subagentPresentation'
import { SubagentSummaryRow } from './SubagentSummaryRow'
import { isSubagentInvocation } from './executionSummary'
import { canAnswerQuestionInMessage, getToolAnswerQuestions } from './questionPresentation'
import { toQuestionAnswerBlock } from '@/chat/questionAnswers'
import { QuestionAnswerBubble } from '@/components/AssistantChat/messages/QuestionAnswerBubble'

export const FILE_MUTATION_DIALOG_CLASS_NAME = 'flex flex-col overflow-hidden sm:h-[min(75dvh,50rem)] sm:max-h-[calc(100dvh-2rem)]'

export function shouldUseCompactTerminalToolCard(toolName: string, terminalToolDisplayMode: TerminalToolDisplayMode): boolean {
    return isTerminalExecutionTool(toolName) && terminalToolDisplayMode === 'compact'
}

export function shouldShowInlineToolCardBody(
    toolName: string,
    presentationMinimal: boolean
): boolean {
    if (isSubagentToolName(toolName)) return false
    // Terminal command/output is log-like content. Keep it out of the
    // message flow for every display mode; its only full-detail surface is
    // the terminal modal.
    if (isTerminalExecutionTool(toolName)) return false
    return !presentationMinimal
}

function ElapsedView(props: { from: number; active: boolean }) {
    const now = useSharedNow(props.active)

    if (!props.active) return null

    const elapsed = Math.max(0, now - props.from) / 1000
    if (!Number.isFinite(elapsed)) return null

    return (
        <span className="font-mono text-xs text-[var(--app-hint)]">
            {elapsed.toFixed(1)}s
        </span>
    )
}

function isActivityToolCard(block: ToolCallBlock): boolean {
    return block.tool.name.startsWith('mcp__')
        || block.tool.name === 'Skill'
        || block.tool.name === 'CodexBash' && getTerminalReadRequest(block.tool.input) !== null
}

function getActivityToolStatusLabel(
    state: ToolCallBlock['tool']['state'],
    t: (key: string, params?: Record<string, string | number>) => string
): string {
    if (state === 'pending') return t('terminal.execution.pending')
    if (state === 'running') return t('terminal.execution.running')
    if (state === 'error') return t('terminal.execution.failed')
    return t('terminal.execution.completed')
}

function getActivityToolDurationMs(block: ToolCallBlock, now: number): number {
    const startedAt = block.tool.startedAt ?? block.tool.createdAt
    const active = block.tool.state === 'pending' || block.tool.state === 'running'
    const recordedDurationMs = typeof block.tool.durationMs === 'number' && Number.isFinite(block.tool.durationMs)
        ? Math.max(0, block.tool.durationMs)
        : typeof block.durationMs === 'number' && Number.isFinite(block.durationMs)
            ? Math.max(0, block.durationMs)
            : null
    if (!active && recordedDurationMs !== null) {
        return recordedDurationMs
    }
    const completedAt = active
        ? now
        : block.tool.completedAt ?? startedAt
    return Math.max(0, completedAt - startedAt)
}

function ActivityToolTiming(props: { block: ToolCallBlock }) {
    const { t } = useTranslation()
    const active = props.block.tool.state === 'pending' || props.block.tool.state === 'running'
    const startedAt = props.block.tool.startedAt ?? props.block.tool.createdAt
    const now = useSharedNow(active)

    const duration = formatTerminalExecutionDuration(getActivityToolDurationMs(props.block, now)) ?? '0.0s'
    const state = props.block.tool.state
    const stateColor = toolStatusColorClass(state)

    return (
        <span
            aria-label={`${getActivityToolStatusLabel(state, t)} ${duration}`}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px]"
            data-activity-tool-timing
            role="status"
        >
            <span className="text-[var(--app-hint)]">{duration}</span>
            <span aria-hidden="true" className={stateColor}><ToolStatusIcon state={state} /></span>
        </span>
    )
}

function renderToolInput(block: ToolCallBlock, surface: 'inline' | 'dialog' = 'inline'): ReactNode {
    const collapseLongContent = surface === 'inline'
    const codeBlockSurfaceProps = surface === 'dialog'
        ? { size: 'comfortable' as const, scrollY: true }
        : {}
    const toolName = block.tool.name
    const input = block.tool.input

    if (isSubagentToolName(toolName) && isObject(input) && typeof input.prompt === 'string') {
        return <MarkdownRenderer content={input.prompt} />
    }

    const commandArray = isObject(input) && Array.isArray(input.command) ? input.command : null
    if ((toolName === 'CodexBash' || toolName === 'Bash') && (typeof commandArray?.[0] === 'string' || typeof input === 'object')) {
        const cmd = Array.isArray(commandArray)
            ? commandArray.filter((part) => typeof part === 'string').join(' ')
            : getInputStringAny(input, ['command', 'cmd'])
        if (cmd) {
            return <CodeBlock code={cmd} language="bash" title="Command" collapseLongContent={collapseLongContent} {...codeBlockSurfaceProps} />
        }
    }

    return <CodeBlock code={safeStringify(input)} language="json" title="Input" collapseLongContent={collapseLongContent} {...codeBlockSurfaceProps} />
}

export function ToolStatusIcon(props: { state: ToolCallBlock['tool']['state'] }) {
    if (props.state === 'completed') {
        return (
            <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
                <path d="M5.2 8.3l1.8 1.8 3.8-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
        )
    }
    if (props.state === 'error') {
        return (
            <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
                <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
        )
    }
    if (props.state === 'pending') {
        return (
            <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none">
                <rect x="4.5" y="7" width="7" height="6" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
                <path d="M6 7V5.8a2 2 0 0 1 4 0V7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
        )
    }
    return (
        <svg className="h-3 w-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
            <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" opacity="0.75" />
        </svg>
    )
}

export function toolStatusColorClass(state: ToolCallBlock['tool']['state']): string {
    if (state === 'completed') return 'text-emerald-600'
    if (state === 'error') return 'text-red-600'
    if (state === 'pending') return 'text-amber-600'
    return 'text-[var(--app-hint)]'
}

function DetailsIcon() {
    return (
        <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none">
            <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    )
}

const INLINE_PREVIEW_INTERACTIVE_SELECTOR = 'a, button, input, textarea, select, summary, [role="button"], [contenteditable="true"]'

function isNestedInteractiveElement(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>): boolean {
    if (event.target === event.currentTarget) return false
    if (!(event.target instanceof Element)) return false

    const interactive = event.target.closest(INLINE_PREVIEW_INTERACTIVE_SELECTOR)
    return interactive !== null && interactive !== event.currentTarget
}

type ToolCardProps = {
    api: ApiClient
    sessionId: string
    metadata: SessionMetadataSummary | null
    terminalToolDisplayMode: TerminalToolDisplayMode
    disabled: boolean
    onDone: () => void
    block: ToolCallBlock
}

export function ToolDetailDialogContent(props: {
    block: ToolCallBlock
    metadata: SessionMetadataSummary | null
}) {
    const { t } = useTranslation()
    const toolName = props.block.tool.name
    if (isTerminalExecutionTool(toolName)) {
        return <TerminalExecutionDetail block={props.block} />
    }
    if (toolName === 'CodexAgent' || isSubagentToolName(toolName)) {
        return <SubagentDetailView key={props.block.id} block={props.block} metadata={props.metadata} />
    }
    const FullToolView = getToolFullViewComponent(toolName)
    const ResultToolView = getToolResultViewComponent(toolName)
    const fileMutationSummary = getFileMutationDialogSummary(props.block, props.metadata)
    if (fileMutationSummary && FullToolView) {
        return (
            <div className="mt-3 min-h-0 flex-1">
                <FullToolView block={props.block} metadata={props.metadata} surface="dialog" />
            </div>
        )
    }
    const permission = props.block.tool.permission
    const isAskUserQuestion = isAskUserQuestionToolName(toolName)
    const isRequestUserInput = isRequestUserInputToolName(toolName)
    const isQuestionTool = isAskUserQuestion || isRequestUserInput
    const isQuestionToolWithAnswers = isQuestionTool
        && permission?.answers
        && Object.keys(permission.answers).length > 0

    return (
        <div className={cn(
            'mt-3 flex min-h-0 flex-col gap-4',
            toolName === 'CodexPatch' ? 'max-sm:mt-0 max-sm:flex-1' : null
        )}>
            <div>
                <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">
                    {isQuestionToolWithAnswers ? t('tool.questionsAnswers') : t('tool.input')}
                </div>
                {FullToolView ? (
                    <FullToolView block={props.block} metadata={props.metadata} surface="dialog" />
                ) : (
                    renderToolInput(props.block, 'dialog')
                )}
            </div>
            <TraceSection block={props.block} metadata={props.metadata} />
            {!isQuestionToolWithAnswers ? (
                <div>
                    <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.result')}</div>
                    <ResultToolView block={props.block} metadata={props.metadata} surface="dialog" />
                </div>
            ) : null}
        </div>
    )
}

function ToolSourceButton({ block, root }: { block: ToolCallBlock; root?: string }) {
    const open = useOpenViewer()
    if (!open) return null
    const { name, input } = block.tool
    const read = name === 'CodexBash' ? getTerminalReadRequest(input)
        : name.startsWith('mcp__') ? getMcpReadTarget(input)
        : /^(read|readfile|read_file|notebookread)$/i.test(name) ? getNativeReadTarget(input) : null
    if (read) {
        const cwd = getInputStringAny(input, ['cwd', 'workdir', 'working_directory']) ?? undefined
        return <ViewerButton path={resolveSessionFilePath(read.path, root, cwd)} line={read.lineRange?.start} />
    }
    const changes = name === 'CodexDiff' ? getTurnDiffChanges(block, root) : getToolFileChanges(block, root)
    return changes.length === 1 && changes[0].kind !== 'deleted' ? <ViewerButton compact path={changes[0].path} /> : null
}

export function ToolDetailDialogHeader(props: {
    block: ToolCallBlock
    metadata: SessionMetadataSummary | null
    fallbackTitle: string
}) {
    const { t } = useTranslation()
    const summary = getFileMutationDialogSummary(props.block, props.metadata)
    const isSubagent = isSubagentInvocation(props.block)
    const agentName = isSubagent ? getCodexSubagentCardIdentity(props.block) : props.fallbackTitle
    const active = props.block.tool.state === 'running' || props.block.tool.state === 'pending'
    const now = useSharedNow(isSubagent && active)
    const duration = formatTerminalExecutionDuration(getActivityToolDurationMs(props.block, now))

    return (
        <DialogHeader className={cn('max-sm:pr-0 max-sm:text-left', summary ? 'shrink-0 border-b border-[var(--app-border)] pb-3 text-left' : undefined)}>
            {summary ? (
                <div className="flex min-w-0 items-center gap-3" data-file-mutation-dialog-header>
                    <DialogTitle className="min-w-0 flex-1 truncate font-mono" title={summary.fileNames.join(', ')}>
                        {summary.title}
                    </DialogTitle>
                    <ToolSourceButton block={props.block} root={props.metadata?.path} />
                    <span className="inline-flex shrink-0 items-center gap-2 font-mono text-xs">
                        <span className="text-emerald-600">+{summary.additions}</span>
                        <span className="text-red-600">−{summary.deletions}</span>
                    </span>
                </div>
            ) : isSubagent ? (
                <div className="subagent-detail-heading min-w-0 pr-12">
                    <DialogTitle className="break-words font-semibold leading-tight" data-subagent-title>{agentName}</DialogTitle>
                    <div className="subagent-detail-meta mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--app-hint)]">
                        <span className={cn('subagent-detail-state', toolStatusColorClass(props.block.tool.state))} role="status">{t(`subagents.state.${props.block.tool.state}`)}</span>
                        {duration ? <span>{duration}</span> : null}
                    </div>
                </div>
            ) : (
                <div className="flex min-w-0 items-center justify-between gap-2">
                    <DialogTitle className="min-w-0 break-all">{props.fallbackTitle}</DialogTitle>
                    <ToolSourceButton block={props.block} root={props.metadata?.path} />
                </div>
            )}
        </DialogHeader>
    )
}

const MemorySaveResult = lazy(() => import('@/components/growth/MemorySaveResult'))

function ToolCardInner(props: ToolCardProps) {
    const { t } = useTranslation()
    const [detailsOpen, setDetailsOpen] = useState(false)
    const presentation = useMemo(() => getToolPresentation({
        toolName: props.block.tool.name,
        input: props.block.tool.input,
        result: props.block.tool.result,
        childrenCount: props.block.children.length,
        description: props.block.tool.description,
        metadata: props.metadata
    }, t), [
        props.block.tool.name,
        props.block.tool.input,
        props.block.tool.result,
        props.block.children.length,
        props.block.tool.description,
        props.metadata,
        t
    ])

    const toolName = props.block.tool.name
    const toolTitle = presentation.title
    const subtitle = presentation.subtitle ?? props.block.tool.description
    const runningFrom = props.block.tool.startedAt ?? props.block.tool.createdAt
    const isCodexAgentCard = toolName === 'CodexAgent'
    const isActivityTool = isActivityToolCard(props.block)
    const isTerminalExecution = isTerminalExecutionTool(toolName)
    const useFileMutationDialog = getFileMutationDialogSummary(props.block, props.metadata) !== null
    const useCompactTerminalCard = shouldUseCompactTerminalToolCard(toolName, props.terminalToolDisplayMode)
    const showInline = shouldShowInlineToolCardBody(toolName, presentation.minimal)
    const CompactToolView = showInline ? getToolViewComponent(toolName) : null
    const ResultToolView = getToolResultViewComponent(toolName)
    const permission = props.block.tool.permission
    const isAskUserQuestion = isAskUserQuestionToolName(toolName)
    const isRequestUserInput = isRequestUserInputToolName(toolName)
    const isQuestionTool = isAskUserQuestion || isRequestUserInput
    const showsPermissionFooter = Boolean(permission && (
        permission.status === 'pending'
        || ((permission.status === 'denied' || permission.status === 'canceled') && Boolean(permission.reason))
    ))
    const isPendingApproval = !isQuestionTool && permission?.status === 'pending'
    const hasBody = showInline || showsPermissionFooter
    const displayedToolState = isTerminalExecution ? getTerminalExecutionToolState(props.block) : props.block.tool.state
    const stateColor = toolStatusColorClass(displayedToolState)
    const { suppressFocusRing, onTriggerPointerDown, onTriggerKeyDown, onTriggerBlur } = usePointerFocusRing()
    const openDetails = () => setDetailsOpen(true)
    const openDetailsFromInlinePreview = (event: MouseEvent<HTMLElement>) => {
        if (isNestedInteractiveElement(event)) return
        openDetails()
    }
    const openDetailsFromInlinePreviewKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (isNestedInteractiveElement(event)) return
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openDetails()
        }
    }

    const header = (
        <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex flex-1 flex-col gap-1">
                <div className="min-w-0 flex items-center gap-2">
                    <div className="shrink-0 flex h-3.5 w-3.5 items-center justify-center text-[var(--app-tool-card-accent)] leading-none">
                        {presentation.icon}
                    </div>
                    <CardTitle className={cn(
                        'min-w-0 leading-tight text-[var(--app-fg)]',
                        isPendingApproval ? 'text-[15px] font-semibold' : 'text-sm font-medium',
                        isCodexAgentCard ? 'truncate whitespace-nowrap' : 'break-words'
                    )}>
                        {toolTitle}
                    </CardTitle>
                </div>

                {subtitle ? (
                    <CardDescription className={cn(
                        'font-mono text-xs text-[var(--app-tool-card-subtitle)]',
                        isCodexAgentCard || useCompactTerminalCard ? 'truncate whitespace-nowrap' : 'break-all'
                    )}>
                        {truncate(subtitle, 160)}
                    </CardDescription>
                ) : null}
            </div>

            <div className={cn(
                'flex shrink-0 items-center gap-2 self-center text-[var(--app-hint)]',
                subtitle ? '-translate-y-0.5' : null
            )}>
                {isPendingApproval ? null : isActivityTool ? (
                    <ActivityToolTiming block={props.block} />
                ) : (
                    <>
                        <ElapsedView from={runningFrom} active={props.block.tool.state === 'running'} />
                        <span className={stateColor}>
                            <ToolStatusIcon state={displayedToolState} />
                        </span>
                    </>
                )}
                <span className="text-[var(--app-hint)]">
                    <DetailsIcon />
                </span>
            </div>
        </div>
    )

    return (
        <Card className={cn(
            'overflow-hidden rounded-[var(--app-radius-panel)] border shadow-none',
            isPendingApproval
                ? 'border-[var(--app-badge-warning-border)] bg-[color-mix(in_srgb,var(--app-badge-warning-text)_5%,var(--app-bg))]'
                : 'border-[var(--app-border)] bg-[var(--app-tool-card-bg)]'
        )}>
            <CardHeader className={cn('space-y-0 p-3', isPendingApproval ? 'p-4 pb-3' : subtitle ? 'pb-2' : null)}>
                {isPendingApproval ? <div className="mb-3"><PendingPermissionStatus /></div> : null}
                {isTerminalExecution ? (
                    <button
                        type="button"
                        className={cn(
                            'w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]',
                            suppressFocusRing && 'focus-visible:ring-0'
                        )}
                        onClick={openDetails}
                        onPointerDown={onTriggerPointerDown}
                        onKeyDown={onTriggerKeyDown}
                        onBlur={onTriggerBlur}
                        aria-expanded={detailsOpen}
                        aria-haspopup="dialog"
                    >
                        {header}
                    </button>
                ) : (
                    <ChatDetailDialog open={detailsOpen} onOpenChange={setDetailsOpen}
                        title={toolTitle}
                        desktopClassName={cn('max-w-2xl', useFileMutationDialog ? FILE_MUTATION_DIALOG_CLASS_NAME : null)}
                        header={<ToolDetailDialogHeader block={props.block} metadata={props.metadata} fallbackTitle={toolTitle} />}
                        trigger={
                            <button
                                type="button"
                                className={cn(
                                    'w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]',
                                    suppressFocusRing && 'focus-visible:ring-0'
                                )}
                                onPointerDown={onTriggerPointerDown}
                                onKeyDown={onTriggerKeyDown}
                                onBlur={onTriggerBlur}
                            >
                                {header}
                            </button>
                        }
                    >
                        <ToolDetailDialogContent block={props.block} metadata={props.metadata} />
                    </ChatDetailDialog>
                )}
            </CardHeader>

            {props.block.tool.state === 'completed' && /^(?:(?:mcp__)?(?:hapi|shapi|shapi_project|happy)__)?memory_(?:save|suggest)$/.test(toolName) &&
                <Suspense fallback={null}><MemorySaveResult result={props.block.tool.result} /></Suspense>}
            {hasBody ? (
                <CardContent className={isPendingApproval ? 'px-4 pb-3 pt-1' : 'px-3 pb-3 pt-1'}>
                    {showInline ? (
                        CompactToolView ? (
                            <div
                                className="mt-3 cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                role="button"
                                tabIndex={0}
                                onClick={openDetailsFromInlinePreview}
                                onKeyDown={openDetailsFromInlinePreviewKeyDown}
                            >
                                <CompactToolView block={props.block} metadata={props.metadata} surface="inline" />
                            </div>
                        ) : (
                            <div className="mt-3 flex flex-col gap-3">
                                <div
                                    className="cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                    role="button"
                                    tabIndex={0}
                                    onClick={openDetailsFromInlinePreview}
                                    onKeyDown={openDetailsFromInlinePreviewKeyDown}
                                >
                                    <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.input')}</div>
                                    {renderToolInput(props.block, 'inline')}
                                </div>
                                <div
                                    className="cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                    role="button"
                                    tabIndex={0}
                                    onClick={openDetailsFromInlinePreview}
                                    onKeyDown={openDetailsFromInlinePreviewKeyDown}
                                >
                                    <div className="mb-1 text-xs font-medium text-[var(--app-hint)]">{t('tool.result')}</div>
                                    <ResultToolView block={props.block} metadata={props.metadata} surface="inline" />
                                </div>
                            </div>
                        )
                    ) : null}

                    {isAskUserQuestion && permission?.status === 'pending' ? (
                        <AskUserQuestionFooter
                            inlineChoices
                            api={props.api}
                            sessionId={props.sessionId}
                            tool={props.block.tool}
                            disabled={props.disabled}
                            onDone={props.onDone}
                        />
                    ) : isRequestUserInput && permission?.status === 'pending' ? (
                        <RequestUserInputFooter
                            inlineChoices
                            api={props.api}
                            sessionId={props.sessionId}
                            tool={props.block.tool}
                            disabled={props.disabled}
                            onDone={props.onDone}
                        />
                    ) : (
                        <PermissionFooter
                            api={props.api}
                            sessionId={props.sessionId}
                            metadata={props.metadata}
                            tool={props.block.tool}
                            disabled={props.disabled}
                            onDone={props.onDone}
                        />
                    )}
                </CardContent>
            ) : null}

            {isTerminalExecution ? (
                <TerminalExecutionDrawer
                    block={props.block}
                    open={detailsOpen}
                    onOpenChange={setDetailsOpen}
                />
            ) : null}
        </Card>
    )
}

function StandaloneSubagentCard(props: ToolCardProps) {
    const [open, setOpen] = useState(false)
    const title = getCodexSubagentCardIdentity(props.block)
    return (
        <>
            <SubagentSummaryRow block={props.block} root={props.metadata?.path} onClick={() => setOpen(true)} />
            <ChatDetailDialog open={open} onOpenChange={setOpen} title={title} desktopClassName="max-w-2xl"
                header={<ToolDetailDialogHeader block={props.block} metadata={props.metadata} fallbackTitle={title} />}>
                <ToolDetailDialogContent block={props.block} metadata={props.metadata} />
            </ChatDetailDialog>
        </>
    )
}

export const ToolCard = memo(function ToolCard(props: ToolCardProps) {
    const cards = useContext(QuestionCards)
    if (cards.has(props.block.tool.id)) return cards.get(props.block.tool.id)
    const { tool } = props.block
    const isRequestUserInput = isRequestUserInputToolName(tool.name)
    if (isRequestUserInput || isAskUserQuestionToolName(tool.name)) {
        if (tool.permission?.status === 'pending') {
            const isNonBlocking = isRequestUserInput && isObject(tool.input) && tool.input.isBlocking === false
            if (isNonBlocking || canAnswerQuestionInMessage(getToolAnswerQuestions(tool))) {
                const Footer = isRequestUserInput ? RequestUserInputFooter : AskUserQuestionFooter
                return <Footer inlineChoices api={props.api} sessionId={props.sessionId} tool={tool}
                    disabled={props.disabled} onDone={props.onDone} />
            }
        } else {
            const answered = toQuestionAnswerBlock(props.block)
            if (answered) return <QuestionAnswerBubble answer={answered.answer} />
        }
    }
    if (isSubagentInvocation(props.block) && props.block.tool.permission?.status !== 'pending') {
        return <StandaloneSubagentCard {...props} />
    }
    return <ToolCardInner {...props} />
})
