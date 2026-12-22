import { LocatedCode, type Match } from './WorkspaceSearch/Match'
import { DataButton } from '@/components/dataView/Entry'
import { useEffect, useRef, type CSSProperties } from 'react'
import { Check as CheckIconNode, Copy as CopyIconNode } from 'lucide'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useShikiHighlighter } from '@/lib/shiki'
import { MotionIcon, toMotionIcon } from '@/components/MotionIcon'
import { useTranslation } from '@/lib/use-translation'

const DEFAULT_COLLAPSE_LINE_THRESHOLD = 18
const DEFAULT_COLLAPSE_CHAR_THRESHOLD = 1800
const DEFAULT_COLLAPSED_HEIGHT = 260
const DEFAULT_SCROLL_HEIGHT = 420

function shouldCollapseCode(code: string, lineThreshold: number, charThreshold: number): boolean {
    if (code.length > charThreshold) return true
    return code.split('\n').length > lineThreshold
}

function formatCodeLabel(language?: string, title?: string): string {
    if (title && title.trim().length > 0) return title
    if (!language || language === 'unknown') return 'Code'
    return language
}

function countCodeLines(code: string): number {
    if (code.length === 0) return 1
    const lines = code.split('\n')
    if (lines.length > 1 && lines[lines.length - 1] === '') {
        lines.pop()
    }
    return Math.max(lines.length, 1)
}

export function CodeBlock(props: {
    code: string
    language?: string
    title?: string
    showCopyButton?: boolean
    collapseLongContent?: boolean
    collapsedHeight?: number
    maxHeight?: number
    scrollY?: boolean
    size?: 'compact' | 'comfortable'
    collapseLineThreshold?: number
    collapseCharThreshold?: number
    highlightLine?: number
    searchMatch?: Match
}) {
    const { t } = useTranslation()
    const showCopyButton = props.showCopyButton ?? true
    const { copied, copy } = useCopyToClipboard()
    const highlighted = useShikiHighlighter(props.searchMatch ? '' : props.code, props.searchMatch ? undefined : props.language)
    const isCollapsed = Boolean(props.collapseLongContent) && shouldCollapseCode(
        props.code,
        props.collapseLineThreshold ?? DEFAULT_COLLAPSE_LINE_THRESHOLD,
        props.collapseCharThreshold ?? DEFAULT_COLLAPSE_CHAR_THRESHOLD
    )
    const collapsedHeight = props.collapsedHeight ?? DEFAULT_COLLAPSED_HEIGHT
    const scrollHeight = props.maxHeight ?? DEFAULT_SCROLL_HEIGHT
    const codeTextClass = props.size === 'comfortable'
        ? 'text-[0.95rem] leading-6'
        : 'text-[0.875rem] leading-6'
    const lineCount = countCodeLines(props.code)
    const highlightLine = props.highlightLine && props.highlightLine > 0 && props.highlightLine <= lineCount
        ? props.highlightLine
        : null
    const highlightRef = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const line = highlightRef.current
        const drawer = line?.closest<HTMLElement>('[data-chat-drawer-body]')
        if (line && drawer) {
            drawer.scrollTop += line.getBoundingClientRect().top - drawer.getBoundingClientRect().top - 16
        }
    }, [highlightLine, props.code])
    // Reserve room for the number plus the line-number gutter padding.
    // Without the extra character, two-digit numbers can paint into the code column.
    const lineNumberWidth = Math.max(String(lineCount).length + 2, 3)
    const lineNumbers = Array.from({ length: lineCount }, (_, index) => String(index + 1)).join('\n')
    const label = formatCodeLabel(props.language, props.title)
    const codeGridStyle = {
        gridTemplateColumns: `${lineNumberWidth}ch max-content`
    } satisfies CSSProperties
    const bodyStyle = isCollapsed
        ? { maxHeight: collapsedHeight, overflowY: 'hidden' as const }
        : props.scrollY
            ? { maxHeight: scrollHeight, overflowY: 'auto' as const }
            : { overflowY: 'hidden' as const }

    return (
        <div className="aui-code-surface relative min-w-0 max-w-full overflow-hidden rounded-[16px] border border-[var(--app-border)] bg-[var(--app-code-bg)] shadow-none">
            <div className="aui-code-surface-header flex items-center justify-between gap-3 bg-[var(--app-code-bg)] px-4 py-2.5">
                <div className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--app-hint)]">
                    {label}
                </div>
                <DataButton code={props.code} language={props.language} />
                {showCopyButton ? (
                    <button
                        type="button"
                        onClick={(event) => {
                            event.stopPropagation()
                            copy(props.code)
                        }}
                        className="shrink-0 rounded-md p-1 text-[var(--app-hint)] opacity-75 transition-colors hover:bg-[var(--app-code-copy-hover-bg)] hover:text-[var(--app-fg)] hover:opacity-100"
                        title={t('code.copy')}
                    >
                        <MotionIcon
                            icon={toMotionIcon(copied ? CheckIconNode : CopyIconNode)}
                            className="h-4 w-4"
                            data-motion-icon={copied ? 'check' : 'copy'}
                            aria-hidden="true"
                        />
                    </button>
                ) : null}
            </div>

            <div
                className="min-w-0 w-full max-w-full overflow-x-auto"
                style={bodyStyle}
            >
                <div className={`relative grid w-max min-w-full font-mono ${codeTextClass}`} style={codeGridStyle}>
                    {highlightLine !== null ? (
                        <div
                            ref={highlightRef}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 h-6 bg-[var(--app-subtle-bg)]"
                            style={{ top: `${(highlightLine - 1) * 1.5}rem` }}
                        />
                    ) : null}
                    <pre
                        aria-hidden="true"
                        className="relative z-[1] m-0 select-none px-4 pb-2 pt-0 text-left text-[var(--app-hint)]/65"
                    >
                        {lineNumbers}
                    </pre>
                    <pre className="shiki relative z-[1] m-0 px-4 pb-2 pt-0 pr-5">
                        <code className="block">{highlightLine && props.searchMatch
                            ? <LocatedCode text={props.code} line={highlightLine} match={props.searchMatch} />
                            : highlighted ?? props.code}</code>
                    </pre>
                </div>
            </div>
            {isCollapsed ? (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-[var(--app-code-bg)] via-[var(--app-code-bg)]/94 to-transparent px-2 pb-2 pt-10">
                    <span className="rounded-full bg-[var(--app-chat-user-chip-bg)] px-2 py-0.5 text-[10px] text-[var(--app-hint)] shadow-none">
                        {t('code.truncated')}
                    </span>
                </div>
            ) : null}
        </div>
    )
}
