import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { compactColorWarnings } from './colorWarnings'
import { ChevronDown, ChevronUp, WrapText } from 'lucide-react'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { useTranslation } from '@/lib/use-translation'
import { useShikiHighlighter } from '@/lib/shiki'
import { formatTerminalExecutionDuration, formatTerminalOutput, terminalStateLabel, type TerminalExecutionDetails, type TerminalExecutionState } from './terminalExecution'
import { AnsiTerminalText, stripAnsiTerminalSequences } from './AnsiTerminalText'

export type RipgrepOutputEntry =
    | {
        kind: 'match' | 'context'
        path: string
        fileName: string
        lineNumber: number
        content: string
    }
    | { kind: 'separator' }

const RIPGREP_OUTPUT_LINE = /^(.+?)(:|-)(\d+)(:|-)(.*)$/

function isRipgrepCommand(command: string | null): boolean {
    return command !== null && /(?:^|[\s'"|;&(])(?:\S+\/)?(?:rg|ripgrep)(?=\s|["']?$)/.test(command)
}

function ripgrepFileName(path: string): string {
    const normalizedPath = path.replaceAll('\\', '/')
    return normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1) || normalizedPath
}

/** Parses ordinary `rg -n` output only; unknown output keeps the generic terminal view. */
export function parseRipgrepOutput(value: string): RipgrepOutputEntry[] | null {
    const entries: RipgrepOutputEntry[] = []
    const lines = stripAnsiTerminalSequences(value).split(/\r?\n/)
    let parsedLineCount = 0

    for (const [index, line] of lines.entries()) {
        if (!line && index === lines.length - 1) continue
        if (line === '--') {
            entries.push({ kind: 'separator' })
            continue
        }

        const match = line.match(RIPGREP_OUTPUT_LINE)
        if (!match || match[2] !== match[4]) return null

        const lineNumber = Number(match[3])
        if (!Number.isSafeInteger(lineNumber)) return null

        entries.push({
            kind: match[2] === ':' ? 'match' : 'context',
            path: match[1],
            fileName: ripgrepFileName(match[1]),
            lineNumber,
            content: match[5]
        })
        parsedLineCount += 1
    }

    return parsedLineCount > 0 ? entries : null
}

function JsonTranscriptOutput(props: { text: string; className: string }) {
    const highlighted = useShikiHighlighter(props.text, 'json')
    return <pre className={`terminal-transcript-code shiki ${props.className}`} data-language="json"><code>{highlighted ?? props.text}</code></pre>
}

function RipgrepTranscriptOutput(props: { entries: RipgrepOutputEntry[] }) {
    let previousPath: string | null = null

    return <div className="terminal-rg-output" data-terminal-rg-output>
        {props.entries.map((entry, index) => {
            if (entry.kind === 'separator') {
                return <div key={`separator-${index}`} className="terminal-rg-separator" aria-hidden="true" />
            }

            const showFileName = previousPath !== entry.path
            previousPath = entry.path
            return <div key={`${entry.path}:${entry.lineNumber}:${index}`}>
                {showFileName ? <div className="terminal-rg-file" title={entry.path}>{entry.fileName}</div> : null}
                <div className="terminal-rg-line" data-rg-line-kind={entry.kind}>
                    <span className="terminal-rg-line-number">{entry.lineNumber}</span>
                    <code className="terminal-rg-line-content">{entry.content}</code>
                </div>
            </div>
        })}
    </div>
}

function TranscriptOutput(props: { value: string; className: string }) {
    // Leading empty terminal rows add visual padding; copying retains the raw output.
    const display = formatTerminalOutput(props.value.replace(/^(?:[ \t]*\r?\n)+/, ''))
    if (display.language === 'json') {
        return <JsonTranscriptOutput text={display.text} className={props.className} />
    }
    return <pre className={`terminal-transcript-code ${props.className}`} data-language="text"><code><AnsiTerminalText text={display.text} /></code></pre>
}

function TranscriptCommand(props: { value: string; className: string }) {
    const plainCommand = stripAnsiTerminalSequences(props.value)
    const highlighted = useShikiHighlighter(plainCommand, 'shellscript')
    return (
        <pre className={`terminal-transcript-code shiki ${props.className}`} data-language="shellscript">
            <code>{highlighted ?? <AnsiTerminalText text={props.value} />}</code>
        </pre>
    )
}

function useTranscriptPreview(content: string, wrap = false) {
    const previewRef = useRef<HTMLDivElement>(null)
    const [expanded, setExpanded] = useState(false)
    const [hasOverflow, setHasOverflow] = useState(false)

    useLayoutEffect(() => {
        const preview = previewRef.current
        if (!preview || expanded) return

        const measure = () => {
            const nextHasOverflow = preview.scrollHeight - preview.clientHeight > 1
            setHasOverflow((current) => current === nextHasOverflow ? current : nextHasOverflow)
        }
        const viewport = window.visualViewport
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)

        measure()
        observer?.observe(preview)
        window.addEventListener('resize', measure)
        viewport?.addEventListener('resize', measure)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', measure)
            viewport?.removeEventListener('resize', measure)
        }
    }, [expanded, content, wrap])

    return { previewRef, expanded, hasOverflow, setExpanded }
}

/** Log viewer, not a PTY: never executes commands or invents stream ordering. */
export function TerminalTranscript(props: { details: TerminalExecutionDetails; state: TerminalExecutionState }) {
    const { t } = useTranslation()
    const [commandWrap, setCommandWrap] = useState(true)
    const { command, stdout, stderr } = props.details
    const stdoutFormatted = stdout ? formatTerminalOutput(stdout) : null
    const stderrFormatted = stderr ? formatTerminalOutput(stderr) : null
    const stdoutDisplay = stdoutFormatted?.text ?? null
    const stderrDisplay = stderrFormatted?.text ?? null
    const hasBothStreams = Boolean(stdoutDisplay && stderrDisplay)
    const outputWithAnsi = hasBothStreams
        ? `stdout:\n${stdoutDisplay}\n\nstderr:\n${stderrDisplay}`
        : stdoutDisplay ?? stderrDisplay ?? ''
    const output = stripAnsiTerminalSequences(outputWithAnsi)
    const ripgrepOutput = isRipgrepCommand(command)
    const stdoutRipgrep = ripgrepOutput && stdoutFormatted?.language === 'text' && stdout
        ? parseRipgrepOutput(stdout)
        : null
    const stderrRipgrep = ripgrepOutput && stderrFormatted?.language === 'text' && stderr
        ? parseRipgrepOutput(stderr)
        : null
    const waiting = props.state === 'running' || props.state === 'pending'
    const commandCodeClass = commandWrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'
    const outputCodeClass = 'whitespace-pre'
    const commandPreviewId = useId()
    const commandPreview = useTranscriptPreview(command ?? '', commandWrap)
    const outputPreviewId = useId()
    const { previewRef, expanded, hasOverflow, setExpanded } = useTranscriptPreview(output)
    const warningStream = stderr ?? (props.details.combinedOutput ? stdout : null)
    const compact = useMemo(() => compactColorWarnings(warningStream), [warningStream])
    const preview = !expanded && compact ? compact.text : null
    const duration = formatTerminalExecutionDuration(props.details.durationMs)

    return <div className="terminal-transcript terminal-transcript-surface" data-command-wrap={commandWrap}>
        <section className="terminal-transcript-section" data-terminal-execution-input>
            <div className="terminal-transcript-toolbar">
                <h3 className="terminal-transcript-label">
                    {t('terminal.execution.command')}
                </h3>
                <div className="flex shrink-0 items-center gap-2">
                    <button type="button" className="chat-detail-control" aria-pressed={commandWrap}
                        aria-label={t('terminal.execution.wrapLines')} title={t('terminal.execution.wrapLines')}
                        onClick={() => setCommandWrap((value) => !value)}>
                        <WrapText className="h-4 w-4" aria-hidden="true" />
                    </button>
                    {command ? <DetailCopyButton iconOnly value={command} label={t('terminal.execution.copyCommand')} /> : null}
                </div>
            </div>
            {command ? <>
                <div ref={commandPreview.previewRef} id={commandPreviewId}
                    className="terminal-transcript-input-preview" data-terminal-input-preview
                    data-expanded={commandPreview.expanded ? 'true' : 'false'}>
                    <div className="terminal-transcript-command-line">
                        <span className="terminal-transcript-prompt" aria-hidden="true">❯</span>
                        <TranscriptCommand value={command} className={commandCodeClass} />
                    </div>
                </div>
                {commandPreview.hasOverflow ? <button type="button" className="terminal-transcript-expand"
                    aria-controls={commandPreviewId} aria-expanded={commandPreview.expanded}
                    onClick={() => commandPreview.setExpanded((value) => !value)}>
                    <span>{t(commandPreview.expanded ? 'terminal.execution.collapseCommand' : 'terminal.execution.expandCommand')}</span>
                    {commandPreview.expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
                </button> : null}
            </> : <p className="terminal-transcript-empty">{t('terminal.execution.commandUnavailable')}</p>}
        </section>
        <section className="terminal-transcript-section" data-terminal-execution-output>
            <div className="terminal-transcript-toolbar">
                <h3 className="terminal-transcript-label">{t('terminal.execution.output')}</h3>
                {output ? <DetailCopyButton iconOnly value={output} label={t('terminal.execution.copyOutput')} /> : null}
            </div>
            {stdout || stderr ? <>
                <div
                    ref={previewRef}
                    id={outputPreviewId}
                    className="terminal-transcript-output-preview"
                    data-terminal-output-preview
                    data-expanded={expanded ? 'true' : 'false'}
                >
                    {stdout ? <div>
                        {hasBothStreams ? <h3 className="px-3 pb-1 pt-2 text-xs font-medium text-[var(--app-hint)]">stdout</h3> : null}
                        {stdoutRipgrep ? <RipgrepTranscriptOutput entries={stdoutRipgrep} /> : <TranscriptOutput value={stderr ? stdout : preview ?? stdout} className={outputCodeClass} />}
                    </div> : null}
                    {stderr ? <div>
                        {hasBothStreams ? <h3 className={`px-3 pb-1 pt-2 text-xs font-medium ${props.state === 'failed' ? 'text-[var(--app-badge-error-text)]' : 'text-[var(--app-hint)]'}`}>stderr</h3> : null}
                        {stderrRipgrep ? <RipgrepTranscriptOutput entries={stderrRipgrep} /> : <TranscriptOutput value={preview ?? stderr} className={outputCodeClass} />}
                    </div> : null}
                </div>
                {hasOverflow || compact ? <button
                    type="button"
                    className="terminal-transcript-expand"
                    aria-controls={outputPreviewId}
                    aria-expanded={expanded}
                    onClick={() => setExpanded((value) => !value)}
                >
                    <span>{!expanded && compact
                        ? t('terminal.execution.expandColorWarnings', { count: compact.count })
                        : t(expanded ? 'terminal.execution.collapseOutput' : 'terminal.execution.expandOutput')}</span>
                    {expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
                </button> : null}
            </> : null}
            {!stdout && !stderr ? <p className="terminal-transcript-empty" role="status">
                {props.state === 'unavailable' || props.state === 'stopped' || props.state === 'unconfirmed'
                    ? terminalStateLabel(props.state, t)
                    : t(waiting ? 'terminal.execution.outputPending' : 'terminal.execution.noOutput')}
            </p> : null}
            {props.details.exitCode !== null || duration ? <div className="terminal-transcript-exit" data-terminal-execution-exit-code>
                {props.details.exitCode !== null ? <>
                    <span>{t('terminal.execution.exitCodeLabel')}</span>
                    <span className="font-mono tabular-nums">{props.details.exitCode}</span>
                </> : null}
                {props.details.exitCode !== null && duration ? <span aria-hidden="true">·</span> : null}
                {duration ? <>
                    <span>{t('terminal.execution.duration')}</span>
                    <span className="font-mono tabular-nums">{duration}</span>
                </> : null}
            </div> : null}
        </section>
    </div>
}
