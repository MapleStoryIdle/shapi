import { DataButton } from '@/components/dataView/Entry'
import { useChatPreview, previewableWebUrl, type ChatFilePreview } from '@/components/ChatPreviewContext'

import type { ComponentPropsWithoutRef, MouseEvent } from 'react'
import { useState, useCallback, useEffect, useMemo, createContext, useContext, type ReactNode } from 'react'
import {
    MarkdownTextPrimitive,
    unstable_memoizeMarkdownComponents as memoizeMarkdownComponents,
    useIsMarkdownCodeBlock,
    type CodeHeaderProps,
} from '@assistant-ui/react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { Check as CheckIconNode, Copy as CopyIconNode } from 'lucide'
import { MESSAGE_LINK_CLASS, MessageLinkIcon } from '@/components/MessageLink'
import remarkDisableIndentedCode from '@/lib/remark-disable-indented-code'
import remarkRepairTables from '@/lib/remark-repair-tables'
import { useNavigate } from '@tanstack/react-router'
import remarkStripCjkAutolink from '@/lib/remark-strip-cjk-autolink'
import remarkNonHttpsAutolink from '@/lib/remark-non-https-autolink'
import remarkRepairAdjacentStrong from '@/lib/remark-repair-adjacent-strong'
import { cn, decodeBase64, encodeBase64 } from '@/lib/utils'
import { SyntaxHighlighter, isPlainTextCodeLanguage } from '@/components/assistant-ui/shiki-highlighter'
import { MermaidDiagram } from '@/components/assistant-ui/mermaid-diagram'
import { parseGitCodeBlock } from '@/components/assistant-ui/git-codeblock'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { MotionIcon, toMotionIcon } from '@/components/MotionIcon'
import { useOptionalHappyChatContext } from '@/components/AssistantChat/context'
import { classifyMarkdownFileLink, decodeFilePathLinkHref, isProjectFilePathTarget, isWindowsDriveRootPath, remarkFilePathLinks, type ClassifiedFileLink, type FilePathLinkTarget } from '@/lib/remark-file-path-links'
import { UriConfirmDialog } from '@/components/UriConfirmDialog'
import { useTranslation } from '@/lib/use-translation'
import { useOptionalToast } from '@/lib/toast-context'
import { useLocalServiceLink } from '@/lib/local-service-links'
import { SkillPreviewTrigger } from '@/components/SkillPreviewTrigger'
import { ImagePreview } from '@/components/ImagePreview'
import { parseNativeCodexAttachmentImageUrl } from '@hapi/protocol/nativeCodexAttachments'
import { queueSessionImageLoad } from '@/lib/session-image-load-queue'
import type { ImageDownloadProgress } from '@/lib/image-download-progress'
import { ImageLoadPlaceholder } from '@/components/AssistantChat/messages/ImageLoadPlaceholder'

import type { MarkdownTextPrimitiveProps } from '@assistant-ui/react-markdown'

// ── Plugin array ────────────────────────────────────────────────────────────
// Order: remarkGfm → remarkRepairTables → remarkNonHttpsAutolink → remarkStripCjkAutolink → remarkMath → remarkDisableIndentedCode → remarkRepairAdjacentStrong → remarkFilePathLinks
// remarkRepairTables must run immediately after remarkGfm — it reads file.value
// (raw source) to pad short separator rows before remark-gfm parses the table.
// remarkNonHttpsAutolink must run BEFORE remarkStripCjkAutolink so that the
// CJK strip plugin sees the new link nodes and can trim trailing CJK punctuation
// from them. Both must come before remarkMath (to avoid treating TeX as URI).
// remarkFilePathLinks runs last to convert file paths → links after all other
// transforms have settled.
//
// remarkMath is configured with `singleDollarTextMath: false` so that prose
// containing currency amounts (e.g. "$200/mo ... $80 bill") is not garbled
// into KaTeX output. Block math `$$...$$` (on its own line) still works.
// This matches GitHub-flavored markdown behavior. The option lives on the
// shared TAIL so both MARKDOWN_PLUGINS (default) and MARKDOWN_PLUGINS_WITH_BREAKS
// (user-prompt rendering with hard breaks) inherit the fix.
const MARKDOWN_PLUGIN_TAIL = [
    remarkNonHttpsAutolink,
    remarkStripCjkAutolink,
    [remarkMath, { singleDollarTextMath: false }],
    remarkDisableIndentedCode,
    remarkRepairAdjacentStrong,
    remarkFilePathLinks,        // upstream — file path → link conversion, runs last
] satisfies NonNullable<MarkdownTextPrimitiveProps['remarkPlugins']>

export const MARKDOWN_PLUGINS = [
    remarkGfm,
    remarkRepairTables,
    ...MARKDOWN_PLUGIN_TAIL,
] satisfies NonNullable<MarkdownTextPrimitiveProps['remarkPlugins']>

// User-authored prompts should preserve Shift+Enter/newline intent without
// changing assistant/tool markdown behavior globally.
export const MARKDOWN_PLUGINS_WITH_BREAKS = [
    remarkGfm,
    remarkRepairTables,
    remarkBreaks,
    ...MARKDOWN_PLUGIN_TAIL,
] satisfies NonNullable<MarkdownTextPrimitiveProps['remarkPlugins']>

export const MARKDOWN_REHYPE_PLUGINS = [rehypeKatex] satisfies NonNullable<MarkdownTextPrimitiveProps['rehypePlugins']>
export const MARKDOWN_CLASSNAME = 'aui-md happy-chat-text min-w-0 max-w-full break-words text-[var(--app-fg)]'
export const MARKDOWN_COMPONENTS_BY_LANGUAGE = {
    mermaid: {
        SyntaxHighlighter: MermaidDiagram,
    },
} satisfies NonNullable<MarkdownTextPrimitiveProps['componentsByLanguage']>

const CODE_BLOCK_COPY_BUTTON_CLASS = 'rounded-md p-0.5 text-[var(--app-hint)] opacity-70 transition-colors hover:bg-[var(--app-code-copy-hover-bg)] hover:text-[var(--app-fg)] hover:opacity-100'

type FileNavigation = Pick<ChatFilePreview, 'api' | 'source' | 'workspacePath'>
export type MarkdownDocumentSource = FileNavigation & Pick<ChatFilePreview, 'path' | 'anchor'>
export const MarkdownDocumentContext = createContext<(MarkdownDocumentSource & {
    scrollToAnchor: (anchor: string) => boolean
}) | null>(null)

/**
 * Selects the file-link transformer for the current rendering surface.
 * Standalone previews have no session boundary, so leave file-looking text
 * and explicit Markdown links alone. Session chat surfaces retain relative
 * file links and pass the workspace to absolute-path detection.
 */
export function useMarkdownRemarkPlugins(preserveSingleLineBreaks = false) {
    const chat = useOptionalHappyChatContext()
    const hasChat = chat !== null
    const workspacePath = chat?.metadata?.path
    const basePlugins = preserveSingleLineBreaks ? MARKDOWN_PLUGINS_WITH_BREAKS : MARKDOWN_PLUGINS

    return useMemo(() => {
        const withoutFilePathLinks = basePlugins.slice(0, -1)
        if (!hasChat) {
            return withoutFilePathLinks
        }

        return [
            ...withoutFilePathLinks,
            workspacePath ? [remarkFilePathLinks, { workspacePath }] : remarkFilePathLinks
        ] satisfies NonNullable<MarkdownTextPrimitiveProps['remarkPlugins']>
    }, [basePlugins, hasChat, workspacePath])
}

// ── URI scheme policy (inlined from url-scheme-policy.ts) ───────────────────
//
// IANA-registered safe schemes — mirrors react-markdown defaultUrlTransform exactly.
// Source: node_modules/react-markdown/lib/index.js:124  /^(https?|ircs?|mailto|xmpp)$/i
const IANA_SAFE_SCHEMES: ReadonlySet<string> = new Set([
    'http',
    'https',
    'irc',
    'ircs',
    'mailto',
    'xmpp',
])

// Schemes that must always be blocked regardless of user preference.
// Includes file: because Chromium denies navigation from http(s) origins.
const DENY_SCHEMES: ReadonlySet<string> = new Set([
    'javascript',
    'data',
    'vbscript',
    'file',
])

/**
 * Extract the normalised scheme from a URL string.
 *
 * Applies up to two rounds of decodeURIComponent so that double-encoded
 * bypass attempts (`javascript%253A` → `javascript%3A` → `javascript:`)
 * are unwrapped before the scheme is extracted.
 *
 * After decoding, ASCII control characters (U+0000–U+001F, U+007F) and
 * all whitespace are stripped from the extracted scheme string so that
 * browsers' built-in normalization — which silently discards \t, \n, \r
 * and space from scheme names during navigation — cannot be used to bypass
 * the deny list (e.g. `java\nscript:alert(1)` → scheme `"javascript"`).
 *
 * Returns null when no valid scheme separator is found.
 */
function normalizedScheme(url: string): string | null {
    let value = url.trimStart()
    for (let i = 0; i < 2; i++) {
        try {
            const next = decodeURIComponent(value)
            if (next === value) break
            value = next
        } catch {
            break
        }
    }
    const colonIndex = value.indexOf(':')
    if (colonIndex <= 0) return null
    // Strip ASCII control chars (U+0000–U+001F, DEL U+007F) and all whitespace
    // from the scheme name. Browsers strip exactly these characters during
    // navigation, so `java\nscript` navigates as `javascript`.
    return value.slice(0, colonIndex).replace(/[\x00-\x1F\x7F\s]/g, '').toLowerCase()
}

/**
 * Classify a URL string by its scheme.
 *
 * Uses normalizedScheme() so that common bypass patterns — control characters
 * spliced into the scheme name, tab/space prefix, single- and double-encoded
 * scheme characters — are all caught before the deny/IANA comparison.
 *
 * @returns 'iana' | 'deny' | 'custom'
 */
export function classifyScheme(url: string): 'iana' | 'deny' | 'custom' {
    const scheme = normalizedScheme(url)
    if (scheme === null) return 'deny'
    if (DENY_SCHEMES.has(scheme)) return 'deny'
    if (IANA_SAFE_SCHEMES.has(scheme)) return 'iana'
    return 'custom'
}

/**
 * Returns true when href contains a URL scheme (i.e. a "scheme:" prefix that
 * appears before any path/query/fragment delimiter).
 *
 * This distinguishes `mailto:foo@bar` (has scheme → true) from purely relative
 * hrefs like `/settings`, `./foo`, `#section`, `?q=1`, or paths that contain a
 * colon after a path segment like `/path:colon` (→ false, because `/` appears
 * before `:`). Protocol-relative URLs (`//host/path`) have no colon and are
 * also treated as scheme-less; browsers navigate them as the current origin's
 * protocol, same as a normal relative path would do.
 *
 * Used by <A> to short-circuit classifyScheme for no-scheme hrefs and treat them
 * as 'iana' so the browser/router can handle them normally (fixing the regression
 * where relative markdown links were silently blocked by the onClick deny guard).
 */
function hasScheme(href: string): boolean {
    if (isWindowsDriveRootPath(href.trimStart())) return false
    const colonIdx = href.indexOf(':')
    if (colonIdx <= 0) return false
    const boundaryIdx = href.search(/[/?#]/)
    return boundaryIdx < 0 || colonIdx < boundaryIdx
}

// ── URL sanitize transform (deny-only) ──────────────────────────────────────
// Passed as urlTransform to MarkdownTextPrimitive. Only deny-listed schemes
// are stripped; every other scheme (IANA + custom) passes through so the
// <a href> is preserved for the onClick layer to handle.
//
// Uses classifyScheme as the single source of truth for scheme extraction so
// that percent-encoded bypass patterns (jav%61script:, %6Aavascript:) are
// caught by the same decoding logic used at click time.
//
// Relative paths (no colon, or colon only in path/query) have no scheme and
// are always passed through — they are safe and used for img src etc.
//
// data: remains denied. First-party image previews should use SHAPI's blob/file
// routes instead of embedding base64 data URLs in message content.
export function denyOnlyTransform(url: string): string {
    if (!url) return url
    const trimmed = url.trimStart()
    const colonIdx = trimmed.indexOf(':')
    const slashIdx = trimmed.search(/[/?#]/)
    if (colonIdx < 0 || (slashIdx >= 0 && slashIdx < colonIdx)) {
        return url
    }
    return classifyScheme(url) === 'deny' ? '' : url
}

// ── Allowed-schemes state (inlined from useAllowedSchemes.ts) ───────────────

const STORAGE_KEY = 'hapi-allowed-schemes'

// Module-level subscriber set for intra-tab cross-provider sync (P7e.1).
//
// `window` `storage` events fire only in OTHER tabs/windows, not in the same
// tab that called setItem. When two <UriConfirmProvider>s exist in the same
// window (e.g. MarkdownText + Reasoning as sibling providers in AssistantMessage),
// clicking "Always allow" in one provider's dialog must immediately update the
// other without waiting for a page reload.
//
// Solution: a module-level Set of subscriber callbacks. writeAllowedToStorage
// calls each subscriber synchronously after writing to localStorage. Each
// useAllowedSchemes instance registers on mount and unregisters on unmount.
// Cross-tab sync continues to use the existing window `storage` event.
type SchemeListener = (schemes: ReadonlySet<string>) => void
const schemeListeners = new Set<SchemeListener>()

function readAllowedFromStorage(): Set<string> {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (!raw) return new Set()
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return new Set()
        return new Set(
            parsed
                .filter((s): s is string => typeof s === 'string')
                .filter((s) => !DENY_SCHEMES.has(s))
        )
    } catch {
        return new Set()
    }
}

function writeAllowedToStorage(schemes: ReadonlySet<string>): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(schemes)))
    } catch {
        // Storage quota exceeded — silently ignore; in-memory set still works.
    }
    // Notify all same-tab subscribers synchronously so sibling providers
    // (e.g. MarkdownText + Reasoning) update in the same React event loop tick.
    for (const listener of schemeListeners) {
        listener(schemes)
    }
}

function useAllowedSchemes() {
    const [allowed, setAllowed] = useState<ReadonlySet<string>>(() => readAllowedFromStorage())

    useEffect(() => {
        // Cross-tab sync: storage event fires in other tabs/windows.
        function handleStorage(e: StorageEvent) {
            if (e.key !== STORAGE_KEY) return
            setAllowed(readAllowedFromStorage())
        }
        window.addEventListener('storage', handleStorage)

        // Intra-tab sync: subscribe to module-level emitter so sibling
        // providers in the same window see updates without page reload.
        function handleIntraTab(schemes: ReadonlySet<string>) {
            setAllowed(new Set(schemes))
        }
        schemeListeners.add(handleIntraTab)

        return () => {
            window.removeEventListener('storage', handleStorage)
            schemeListeners.delete(handleIntraTab)
        }
    }, [])

    const allow = useCallback((scheme: string) => {
        if (DENY_SCHEMES.has(scheme)) return
        setAllowed((prev) => {
            if (prev.has(scheme)) return prev
            const next = new Set(prev)
            next.add(scheme)
            writeAllowedToStorage(next)
            return next
        })
    }, [])

    const isAllowed = useCallback(
        (scheme: string): boolean => {
            if (DENY_SCHEMES.has(scheme)) return false
            return allowed.has(scheme)
        },
        [allowed]
    )

    return { allowed, allow, isAllowed }
}

// ── UriConfirmContext — one dialog per markdown root ────────────────────────

type DialogState = {
    url: string
    scheme: string
} | null

type UriConfirmContextValue = {
    openUri: (url: string, scheme: string) => void
    /** Shared isAllowed so all <a> tags in this tree re-render on the same state update. */
    isAllowed: (scheme: string) => boolean
}

const UriConfirmContext = createContext<UriConfirmContextValue | null>(null)

/**
 * Provider that mounts a single <UriConfirmDialog> for all <a> links in its
 * subtree. Wrap each MarkdownText / MarkdownRenderer / Reasoning surface with
 * this so that only one dialog instance exists per markdown root instead of
 * one per <a> tag.
 *
 * The allowed-schemes state lives here so all child <A> components share the
 * same React state — when "Always allow" is clicked, every link in the tree
 * re-renders in the same React commit (no cross-tab storage event required).
 */
export function UriConfirmProvider({ children }: { children: ReactNode }) {
    const [dialog, setDialog] = useState<DialogState>(null)
    const [dialogOpen, setDialogOpen] = useState(false)
    const { allow, isAllowed } = useAllowedSchemes()

    const openUri = useCallback((url: string, scheme: string) => {
        setDialog({ url, scheme })
        setDialogOpen(true)
    }, [])

    // Retain content during the shared sheet exit animation.
    const closeDialog = () => setDialogOpen(false)

    const handleOpen = () => {
        if (!dialog) return
        closeDialog()
        window.open(dialog.url, '_blank', 'noopener,noreferrer')
    }

    const handleAlwaysAllow = (allowedScheme: string) => {
        allow(allowedScheme)
        closeDialog()
        if (dialog) {
            window.open(dialog.url, '_blank', 'noopener,noreferrer')
        }
    }

    const contextValue = useMemo(() => ({ openUri, isAllowed }), [openUri, isAllowed])

    return (
        <UriConfirmContext.Provider value={contextValue}>
            {children}
            {dialog !== null && (
                <UriConfirmDialog
                    open={dialogOpen}
                    url={dialog.url}
                    scheme={dialog.scheme}
                    onCancel={closeDialog}
                    onOpen={handleOpen}
                    onAlwaysAllow={handleAlwaysAllow}
                />
            )}
        </UriConfirmContext.Provider>
    )
}

// ── Components ───────────────────────────────────────────────────────────────

function CodeHeader(props: CodeHeaderProps) {
    const { copied, copy } = useCopyToClipboard()

    if (parseGitCodeBlock(props.code, props.language)) {
        return null
    }

    if (isPlainTextCodeLanguage(props.language)) {
        return <DataButton code={props.code} />
    }

    const language = props.language && props.language !== 'unknown' ? props.language : 'text'

    return (
        <div className="aui-code-shell-header flex items-center justify-between gap-2 rounded-t-[16px] border border-b-0 border-[var(--app-border)] bg-[var(--app-code-bg)] px-3.5 py-2 text-xs font-medium leading-5 text-[var(--app-hint)]">
            <div className="min-w-0 flex-1 truncate">
                {language}
            </div>
            <DataButton code={props.code} language={props.language} />
            <button
                type="button"
                onClick={() => copy(props.code)}
                className={`shrink-0 ${CODE_BLOCK_COPY_BUTTON_CLASS}`}
                title="Copy"
            >
                <MotionIcon
                    icon={toMotionIcon(copied ? CheckIconNode : CopyIconNode)}
                    className="h-4 w-4"
                    data-motion-icon={copied ? 'check' : 'copy'}
                    aria-hidden="true"
                />
            </button>
        </div>
    )
}

function Pre(props: ComponentPropsWithoutRef<'pre'>) {
    const { className, ...rest } = props

    return (
        <div className="aui-md-pre-wrapper min-w-0 w-full max-w-full overflow-x-auto overflow-y-hidden rounded-b-[16px] border border-t-0 border-[var(--app-border)] bg-[var(--app-code-bg)]">
            <pre
                {...rest}
                className={cn('aui-md-pre m-0 w-max min-w-full bg-transparent px-3.5 py-2.5 text-[0.875rem] leading-6', className)}
            />
        </div>
    )
}

function Code(props: ComponentPropsWithoutRef<'code'>) {
    const isCodeBlock = useIsMarkdownCodeBlock()

    if (isCodeBlock) {
        return (
            <code
                {...props}
                className={cn('aui-md-codeblockcode font-mono', props.className)}
            />
        )
    }

    return (
        <code
            {...props}
            className={cn(
                'aui-md-code break-words rounded-md border border-[var(--app-inline-code-border)] bg-[var(--app-inline-code-bg)] px-[0.38em] py-[0.14em] font-mono text-[0.86em] text-[var(--app-inline-code-fg)]',
                props.className
            )}
        />
    )
}

function formatFileTargetTitle(fileTarget: FilePathLinkTarget): string {
    if (fileTarget.line === undefined) {
        return fileTarget.anchor ? `${fileTarget.path}#${fileTarget.anchor}` : fileTarget.path
    }

    const range = fileTarget.lineEnd !== undefined ? `-${fileTarget.lineEnd}` : ''
    return `${fileTarget.path}:${fileTarget.line}${range}${fileTarget.column !== undefined ? `:${fileTarget.column}` : ''}`
}

function compactFileTargetLabel(fileTarget: FilePathLinkTarget): string {
    const filename = fileTarget.path.split(/[\\/]/).at(-1) ?? fileTarget.path
    if (fileTarget.line === undefined) return filename
    const range = fileTarget.lineEnd !== undefined ? `-${fileTarget.lineEnd}` : ''
    return `${filename}:${fileTarget.line}${range}`
}

function shouldCompactFileLinkLabel(children: ReactNode, href: string, fileTarget: FilePathLinkTarget): boolean {
    if (typeof children !== 'string') return false
    const label = children.trim()
    if (!label) return false
    if (label === href || label === fileTarget.path || label.includes(fileTarget.path)) return true
    try {
        const decoded = decodeURIComponent(label)
        if (decoded === label) return false
        return decoded === fileTarget.path
            || decoded === formatFileTargetTitle(fileTarget)
            || decoded === compactFileTargetLabel(fileTarget)
            || decoded === fileTarget.path.split(/[\\/]/).at(-1)
    } catch {
        return false
    }
}

const FILE_PATH_LINK_CLASS = `${MESSAGE_LINK_CLASS} aui-md-file-link`

function UnavailableFilePathChip(props: ComponentPropsWithoutRef<'a'> & {
    fileTarget: FilePathLinkTarget
}) {
    const { t } = useTranslation()
    const { copy } = useCopyToClipboard()
    const toast = useOptionalToast()
    const { children, className, fileTarget, title } = props
    const linkTitle = title ?? formatFileTargetTitle(fileTarget)
    const copyLabel = t('file.page.copyPath')

    return (
        <button
            type="button"
            title={`${linkTitle} — ${copyLabel}`}
            aria-label={`${linkTitle} — ${copyLabel}`}
            onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                void copy(fileTarget.path).then((success) => {
                    toast?.addToast({
                        title: t(success ? 'button.copied' : 'terminal.execution.copyFailed'),
                        kind: success ? 'success' : 'error',
                    })
                })
            }}
            className={cn(FILE_PATH_LINK_CLASS, 'text-left', className)}
        >
            <MessageLinkIcon filePath={fileTarget.path} disabled />
            <span className="message-content-link-label">{children}</span>
        </button>
    )
}

function fileViewerPath(source: FileNavigation['source']): string {
    const base = import.meta.env.BASE_URL.replace(/\/$/, '')
    const root = source.type === 'native-codex' ? '/sessions/codex' : '/sessions'
    return `${base}${root}/${encodeURIComponent(source.sessionId)}/file`
}

function classifyCurrentFileViewerLink(href: string, navigation: FileNavigation): ClassifiedFileLink | null {
    if (!href.includes('/file?') || typeof window === 'undefined') return null
    try {
        const url = new URL(href, window.location.href)
        const { source } = navigation
        if (url.origin !== window.location.origin || url.username || url.password || url.pathname !== fileViewerPath(source)
            || (source.type === 'native-codex' && url.searchParams.get('machineId') !== source.machineId)) return null
        const path = decodeBase64(url.searchParams.get('path') ?? '')
        if (!path.ok || !path.text) return null
        const positiveInt = (key: string) => {
            const value = Number(url.searchParams.get(key))
            return Number.isSafeInteger(value) && value > 0 ? value : undefined
        }
        const target: FilePathLinkTarget = {
            path: path.text,
            line: positiveInt('line'),
            column: positiveInt('column'),
            anchor: url.searchParams.get('anchor') || undefined
        }
        return { target, access: isProjectFilePathTarget(target, navigation) ? 'readable' : 'copy-only' }
    } catch {
        return null
    }
}

function FilePathAnchor(props: ComponentPropsWithoutRef<'a'> & {
    fileTarget: FilePathLinkTarget
    navigation: FileNavigation
}) {
    const navigate = useNavigate()
    const preview = useChatPreview()
    const doc = useContext(MarkdownDocumentContext)
    const { fileTarget, navigation, className, title, onClick, target, rel: propRel, children, ...anchorProps } = props
    const { source } = navigation
    const rel = target === '_blank' ? (propRel ?? 'noreferrer') : propRel
    const linkTitle = title ?? formatFileTargetTitle(fileTarget)
    const search = {
        path: encodeBase64(fileTarget.path),
        ...(fileTarget.line !== undefined ? { line: fileTarget.line } : {}),
        ...(fileTarget.column !== undefined ? { column: fileTarget.column } : {}),
        ...(fileTarget.anchor ? { anchor: fileTarget.anchor } : {})
    }
    const searchParams = new URLSearchParams({ path: search.path })
    if (search.line !== undefined) searchParams.set('line', String(search.line))
    if (search.column !== undefined) searchParams.set('column', String(search.column))
    if (search.anchor) searchParams.set('anchor', search.anchor)
    if (source.type === 'native-codex') searchParams.set('machineId', source.machineId)
    else searchParams.set('from', 'session')
    const href = `${fileViewerPath(source)}?${searchParams.toString()}`

    const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event)
        if (event.defaultPrevented) return
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return

        event.preventDefault()
        if (fileTarget.anchor && doc?.path === fileTarget.path) {
            doc.scrollToAnchor(fileTarget.anchor)
            return
        }
        if (preview?.({ type: 'file', ...navigation, ...fileTarget })) return
        if (source.type === 'native-codex') {
            void navigate({
                to: '/sessions/codex/$codexSessionId/file',
                params: { codexSessionId: source.sessionId },
                search: { ...search, machineId: source.machineId }
            })
            return
        }
        void navigate({
            to: '/sessions/$sessionId/file',
            params: { sessionId: source.sessionId },
            search: { ...search, from: 'session' }
        })
    }

    return (
        <span className="aui-md-file-link-group">
            <a
                {...anchorProps}
                href={href}
                target={target}
                rel={rel}
                title={linkTitle}
                onClick={handleClick}
                data-hapi-file-link="true"
                className={cn(
                    FILE_PATH_LINK_CLASS,
                    className
                )}
            >
                <MessageLinkIcon filePath={fileTarget.path} />
                <span className="message-content-link-label">{children}</span>
            </a>
        </span>
    )
}

export type SkillReference = {
    id: string
    label: string
}

const SKILL_LINK_PATH_RE = /(?:^|[\\/])(?<skill>[A-Za-z][\w-]{1,50})[\\/]SKILL\.md$/i
const PLUGIN_SKILL_LINK_PATH_RE = /[\\/]plugins[\\/]cache[\\/][^\\/]+[\\/](?<plugin>[A-Za-z][\w-]{1,50})[\\/][^\\/]+[\\/]skills[\\/](?<skill>[A-Za-z][\w-]{1,50})[\\/]SKILL\.md$/i
const EXPLICIT_SKILL_LABEL_RE = /^\$(?<skill>[A-Za-z][\w:-]{1,100})$/

function getPlainText(value: ReactNode): string {
    if (typeof value === 'string' || typeof value === 'number') {
        return String(value)
    }
    if (Array.isArray(value)) {
        return value.map(getPlainText).join('')
    }
    return ''
}

function getSkillLinkPath(href: string): string | null {
    const path = href.trim().replace(/[?#].*$/, '')
    if (!path) return null
    try {
        return decodeURIComponent(path).replace(/\\/g, '/')
    } catch {
        return path.replace(/\\/g, '/')
    }
}

function titleCaseSkillPart(value: string): string {
    const specialWords: Record<string, string> = {
        ai: 'AI',
        api: 'API',
        hapi: 'HAPI',
        mcp: 'MCP',
        ui: 'UI',
        ux: 'UX',
    }

    return value
        .split(/[-_]+/)
        .filter(Boolean)
        .map((word) => {
            const normalized = word.toLowerCase()
            return specialWords[normalized] ?? `${word.slice(0, 1).toUpperCase()}${word.slice(1).toLowerCase()}`
        })
        .join(' ')
}

export function formatSkillReferenceLabel(skillId: string): string {
    return skillId
        .replace(/^\$/, '')
        .split(':')
        .filter(Boolean)
        .map(titleCaseSkillPart)
        .join(': ')
}

/**
 * Codex announces skills as Markdown links to their SKILL.md files. These
 * files often live outside the session workspace, so classify them before the
 * normal file-link path and preserve their meaning instead of showing an
 * unavailable-file control.
 */
export function parseSkillReference(href: string | undefined, children: ReactNode): SkillReference | null {
    if (!href) return null

    const path = getSkillLinkPath(href)
    if (!path) return null

    const pathMatch = path.match(SKILL_LINK_PATH_RE)
    if (!pathMatch) return null

    const explicitSkill = getPlainText(children).trim().match(EXPLICIT_SKILL_LABEL_RE)?.groups?.skill ?? null
    const inSkillDirectory = /(?:^|\/)skills\//i.test(path)
    if (!explicitSkill && !inSkillDirectory) return null

    const pathSkill = pathMatch.groups?.skill ?? null
    const pluginMatch = path.match(PLUGIN_SKILL_LINK_PATH_RE)
    const pluginSkill = pluginMatch?.groups?.plugin && pluginMatch.groups.skill
        ? `${pluginMatch.groups.plugin}:${pluginMatch.groups.skill}`
        : null
    const id = explicitSkill?.includes(':')
        ? explicitSkill
        : pluginSkill ?? explicitSkill ?? pathSkill
    if (!id) return null

    return { id, label: formatSkillReferenceLabel(id) }
}

function SkillCubeIcon() {
    return (
        <svg className="h-[0.85em] w-[0.85em] shrink-0 translate-y-[0.08em]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m12 2.8 8 4.6v9.2l-8 4.6-8-4.6V7.4l8-4.6Z" />
            <path d="m4 7.4 8 4.6 8-4.6M12 12v9.2" />
        </svg>
    )
}

function SkillReferenceLink(props: { skill: SkillReference; className?: string }) {
    return (
        <SkillPreviewTrigger
            skillName={props.skill.id}
            label={props.skill.label}
            className={cn(
                'aui-md-skill-link mx-0.5 inline-flex max-w-full items-baseline gap-1 align-baseline font-medium text-[var(--app-markdown-link)]',
                props.className
            )}
        >
            <span
                className="inline-flex items-baseline gap-1"
                data-hapi-skill-link
                data-skill-id={props.skill.id}
            >
                <SkillCubeIcon />
                <span className="min-w-0 [overflow-wrap:anywhere]">{props.skill.label}</span>
            </span>
        </SkillPreviewTrigger>
    )
}

/**
 * Anchor component with URI scheme policy enforcement.
 *
 * - Relative / no-scheme hrefs (/settings, ./foo, #section, ?q=1): passed through
 *   without interception so the browser or SPA router can navigate normally.
 * - HTTP(S) content opens in the session preview; app routes and other safe
 *   schemes retain their own navigation.
 * - Deny schemes (javascript/data/vbscript/file): silently block. href="" in DOM
 *   so middle-click / drag-to-bar cannot bypass the click preventDefault guard.
 * - Custom schemes, NOT yet allowed by user: href="#" in DOM (not the live URL)
 *   so middle-click / drag-to-bar cannot bypass the dialog. Dialog opens on left-click
 *   via the shared UriConfirmContext (single dialog per markdown root).
 * - Custom schemes, already allowed by user: live href in DOM; middle-click works.
 * - File-path links (decoded from hapi-file: or recognized from project-local
 *   Markdown hrefs): delegated to FilePathAnchor for preview, with SPA
 *   routing only outside preview-enabled surfaces. Authored protocol payloads, absolute file-looking hrefs
 *   outside the workspace, and traversal paths are unavailable copyable chips,
 *   never web links.
 */
function A(props: ComponentPropsWithoutRef<'a'>) {
    const preview = useChatPreview()
    const chat = useOptionalHappyChatContext()
    const doc = useContext(MarkdownDocumentContext)
    const localServiceLink = useLocalServiceLink(props.href, doc ?? undefined)
    const navigation: FileNavigation | null = doc ? { api: doc.api, source: doc.source, workspacePath: doc.workspacePath }
        : chat ? { api: chat.api, source: chat.fileLinkTarget ?? { type: 'session', sessionId: chat.sessionId }, workspacePath: chat.metadata?.path } : null
    // useContext must be called unconditionally before any early return so that
    // the Rules of Hooks are satisfied regardless of whether `filePath` is set.
    // isAllowed comes exclusively from the shared context. Every call site
    // (MarkdownText, Reasoning, MarkdownRenderer) wraps its surface with
    // <UriConfirmProvider>, so ctx is always present in production.
    //
    // The previous localHook fallback instantiated useAllowedSchemes() even
    // when ctx was present — 20 anchors → 21 storage listeners per mount.
    // Removing it requires tests that render <A> directly to wrap with
    // <UriConfirmProvider> (or supply a mock UriConfirmContext.Provider).
    const ctx = useContext(UriConfirmContext)
    const markdownHref = typeof props.href === 'string' ? props.href : null
    const fileLink = markdownHref && navigation
        ? classifyCurrentFileViewerLink(markdownHref, navigation) ?? classifyMarkdownFileLink(markdownHref, {
            workspacePath: navigation.workspacePath,
            documentPath: doc?.path,
            origin: typeof window === 'undefined' ? null : window.location.origin
        })
        : null
    const rel = props.target === '_blank' ? (props.rel ?? 'noreferrer') : props.rel
    const skillReference = parseSkillReference(markdownHref ?? undefined, props.children)

    if (skillReference) {
        return <SkillReferenceLink skill={skillReference} className={props.className} />
    }

    if (!navigation && markdownHref && decodeFilePathLinkHref(markdownHref)) {
        return <>{props.children}</>
    }

    if (fileLink && markdownHref && navigation) {
        const fileTarget = fileLink.target
        const children = shouldCompactFileLinkLabel(props.children, markdownHref, fileTarget)
            ? compactFileTargetLabel(fileTarget)
            : props.children
        if (fileLink.access === 'copy-only') {
            return <UnavailableFilePathChip {...props} children={children} fileTarget={fileTarget} />
        }
        return <FilePathAnchor
            {...props}
            children={children}
            fileTarget={fileTarget}
            navigation={navigation}
        />
    }

    const isAllowed = ctx?.isAllowed ?? (() => false)

    const { onClick, href, children, ...rest } = props
    // Relative / no-scheme hrefs (/settings, ./foo, #section, ?q=1) must not be
    // classified via classifyScheme — it returns 'deny' for inputs with no valid
    // scheme, which previously caused the onClick handler to preventDefault and
    // silently break all relative markdown links. Treat them as 'iana' so the
    // browser or SPA router can navigate normally.
    const isRelative = href ? !hasScheme(href) : false
    const classification = href && !isRelative ? classifyScheme(href) : 'iana'
    const colonIdx = href ? href.indexOf(':') : -1
    const scheme = colonIdx > 0 && !isRelative ? href!.slice(0, colonIdx).toLowerCase() : ''
    const isCustomAllowed = classification === 'custom' && isAllowed(scheme)
    const isExternalLink = Boolean(
        href
        && classification !== 'deny'
        && (href.startsWith('//') || hasScheme(href))
    )

    const domHref =
        classification === 'iana' || isCustomAllowed
            ? href
            : classification === 'custom'
                ? '#'
                : ''

    const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        const url = href ?? ''

        if (!url) {
            e.preventDefault()
            return
        }

        if (classification === 'deny') {
            e.preventDefault()
            return
        }

        if (classification === 'iana') {
            onClick?.(e)
            if (!e.defaultPrevented && !localServiceLink && props.download === undefined && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                const destination = previewableWebUrl(url)
                if (destination && preview?.({ type: 'url', url: destination })) e.preventDefault()
            }
            localServiceLink?.onClick(e)
            return
        }

        if (isCustomAllowed) {
            onClick?.(e)
            return
        }

        // Unallowed custom scheme: show confirmation dialog via context.
        e.preventDefault()
        ctx?.openUri(url, scheme)
    }

    return (
        <a
            {...rest}
            href={localServiceLink?.href ?? domHref}
            target={localServiceLink ? '_blank' : props.target}
            rel={localServiceLink ? 'noopener noreferrer' : rel}
            onClick={handleClick}
            data-hapi-external-link={isExternalLink ? 'true' : undefined}
            data-local-service-link={localServiceLink ? 'true' : undefined}
            aria-disabled={classification === 'deny' || !href ? true : undefined}
            className={cn(MESSAGE_LINK_CLASS, props.className)}
        >
            <MessageLinkIcon href={href} external={isExternalLink} disabled={classification === 'deny' || !href} />
            <span className="message-content-link-label">{children}</span>
        </a>
    )
}

function Paragraph(props: ComponentPropsWithoutRef<'p'>) {
    return <p {...props} className={cn('aui-md-p my-2.5 leading-[1.62] first:mt-0 last:mb-0', props.className)} />
}

function Blockquote(props: ComponentPropsWithoutRef<'blockquote'>) {
    return (
        <blockquote
            {...props}
            className={cn(
                'aui-md-blockquote my-5 rounded-r-2xl border-l-[3px] border-[var(--app-md-quote-border)] bg-[var(--app-md-quote-bg)] px-5 py-4 text-[var(--app-md-quote-fg)]',
                props.className
            )}
        />
    )
}

function UnorderedList(props: ComponentPropsWithoutRef<'ul'>) {
    return <ul {...props} className={cn('aui-md-ul my-2.5 list-none pl-5', props.className)} />
}

function OrderedList(props: ComponentPropsWithoutRef<'ol'>) {
    return <ol {...props} className={cn('aui-md-ol my-2.5 list-decimal pl-5 marker:text-[var(--app-hint)] [&>li]:mt-1', props.className)} />
}

function ListItem(props: ComponentPropsWithoutRef<'li'>) {
    return <li {...props} className={cn('aui-md-li leading-[1.58]', props.className)} />
}

function Hr(props: ComponentPropsWithoutRef<'hr'>) {
    return <hr {...props} className={cn('aui-md-hr my-3 border-[var(--app-divider)]', props.className)} />
}

function Table(props: ComponentPropsWithoutRef<'table'>) {
    const { className, ...rest } = props

    return (
        <div tabIndex={0} className="aui-md-table-wrapper my-4 max-w-full overflow-x-auto rounded-[18px] bg-[var(--app-md-table-bg)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--app-link)]">
            <DataButton table />
            <table {...rest} className={cn('aui-md-table w-full border-collapse text-sm', className)} />
        </div>
    )
}

function Thead(props: ComponentPropsWithoutRef<'thead'>) {
    return <thead {...props} className={cn('aui-md-thead bg-[var(--app-md-table-head-bg)]', props.className)} />
}

function Tbody(props: ComponentPropsWithoutRef<'tbody'>) {
    return <tbody {...props} className={cn('aui-md-tbody', props.className)} />
}

function Tr(props: ComponentPropsWithoutRef<'tr'>) {
    return <tr {...props} className={cn('aui-md-tr border-t border-[var(--app-divider)] first:border-t-0', props.className)} />
}

function Th(props: ComponentPropsWithoutRef<'th'>) {
    return (
        <th
            {...props}
            className={cn(
                'aui-md-th px-3 py-2 text-left font-semibold text-[var(--app-fg)] [[align=center]]:text-center [[align=right]]:text-right',
                props.className
            )}
        />
    )
}

function Td(props: ComponentPropsWithoutRef<'td'>) {
    return <td {...props} className={cn('aui-md-td px-3 py-2 align-top text-[var(--app-fg)] [[align=center]]:text-center [[align=right]]:text-right', props.className)} />
}

function H1(props: ComponentPropsWithoutRef<'h1'>) {
    return <h1 {...props} className={cn('aui-md-h1 mb-3 mt-8 text-[1.35rem] font-semibold first:mt-0', props.className)} />
}

function H2(props: ComponentPropsWithoutRef<'h2'>) {
    return <h2 {...props} className={cn('aui-md-h2 mb-3 mt-8 text-[1.2rem] font-semibold first:mt-0', props.className)} />
}

function H3(props: ComponentPropsWithoutRef<'h3'>) {
    return <h3 {...props} className={cn('aui-md-h3 mb-2.5 mt-7 text-[1.08rem] font-semibold first:mt-0', props.className)} />
}

function H4(props: ComponentPropsWithoutRef<'h4'>) {
    return <h4 {...props} className={cn('aui-md-h4 mb-2 mt-6 text-[1rem] font-semibold first:mt-0', props.className)} />
}

function H5(props: ComponentPropsWithoutRef<'h5'>) {
    return <h5 {...props} className={cn('aui-md-h5 mt-2.5 text-[0.9rem] font-semibold first:mt-0', props.className)} />
}

function H6(props: ComponentPropsWithoutRef<'h6'>) {
    return <h6 {...props} className={cn('aui-md-h6 mt-2.5 text-[0.88rem] font-semibold first:mt-0', props.className)} />
}

function Strong(props: ComponentPropsWithoutRef<'strong'>) {
    return <strong {...props} className={cn('aui-md-strong font-semibold text-[var(--app-fg)]', props.className)} />
}

function Em(props: ComponentPropsWithoutRef<'em'>) {
    return <em {...props} className={cn('aui-md-em italic', props.className)} />
}

function NativeCodexMarkdownImage(props: ComponentPropsWithoutRef<'img'> & { attachmentId: string }) {
    const chat = useOptionalHappyChatContext()
    const { t } = useTranslation()
    const target = chat?.fileLinkTarget?.type === 'native-codex' ? chat.fileLinkTarget : null
    const api = chat?.api
    const targetSessionId = target?.sessionId
    const targetMachineId = target?.machineId
    const [objectUrl, setObjectUrl] = useState<string | null>(null)
    const [status, setStatus] = useState<'queued' | 'loading' | 'ready' | 'error'>('queued')
    const [progress, setProgress] = useState<ImageDownloadProgress | null>(null)
    const [retryCount, setRetryCount] = useState(0)

    useEffect(() => {
        let disposed = false
        let nextObjectUrl: string | null = null
        setObjectUrl(null)
        setStatus('queued')
        setProgress(null)
        if (!api || !targetSessionId || !targetMachineId) {
            setStatus('error')
            return () => { disposed = true }
        }
        void queueSessionImageLoad(
            `native:${targetMachineId}:${targetSessionId}`,
            () => {
                if (disposed) return Promise.resolve(null)
                setStatus('loading')
                return api.getNativeCodexAttachmentBlob(targetSessionId, targetMachineId, props.attachmentId, 0, undefined,
                    (next) => { if (!disposed) setProgress(next) })
            }
        )
            .then((blob) => {
                if (disposed || !blob) return
                nextObjectUrl = URL.createObjectURL(blob)
                setObjectUrl(nextObjectUrl)
                setStatus('ready')
            })
            .catch(() => {
                if (!disposed) setStatus('error')
            })
        return () => {
            disposed = true
            if (nextObjectUrl) URL.revokeObjectURL(nextObjectUrl)
        }
    }, [api, props.attachmentId, retryCount, targetMachineId, targetSessionId])

    const label = props.alt?.trim() || 'Image'
    if (status === 'error') {
        return (
            <button
                type="button"
                onClick={() => setRetryCount((count) => count + 1)}
                className="my-3 inline-flex max-w-full items-center gap-2 rounded-xl border border-[var(--app-border)] px-3 py-2 text-left text-sm text-[var(--app-hint)]"
            >
                <span className="min-w-0 truncate">{label}</span>
                <span className="shrink-0 text-[var(--app-link)]">{t('imagePreview.retry')}</span>
            </button>
        )
    }
    if (!objectUrl || status !== 'ready') {
        return <ImageLoadPlaceholder status={status === 'queued' ? 'queued' : 'loading'}
            label={label} progress={progress} className="my-3 h-40 max-w-full rounded-xl" />
    }
    return (
        <ImagePreview
            src={objectUrl}
            fileName={label}
            label={label}
            buttonClassName={cn('aui-md-img my-3 inline-block max-w-full cursor-zoom-in overflow-hidden rounded-xl text-left', props.className)}
            imageClassName="max-h-[min(24rem,52vh)] max-w-full rounded-xl object-contain"
            onImageError={() => setStatus('error')}
        />
    )
}

function Image(props: ComponentPropsWithoutRef<'img'>) {
    const attachmentId = parseNativeCodexAttachmentImageUrl(props.src)
    if (attachmentId) return <NativeCodexMarkdownImage {...props} attachmentId={attachmentId} />
    if (props.src?.startsWith('native-codex:')) {
        const label = props.alt?.trim() || 'Image unavailable'
        return <span role="img" aria-label={label} className="my-3 block text-sm text-[var(--app-hint)]">{label}</span>
    }
    return <img {...props} className={cn('aui-md-img my-3 max-w-full rounded-xl', props.className)} />
}

export const defaultComponents = memoizeMarkdownComponents({
    SyntaxHighlighter,
    CodeHeader,
    pre: Pre,
    code: Code,
    h1: H1,
    h2: H2,
    h3: H3,
    h4: H4,
    h5: H5,
    h6: H6,
    a: A,
    p: Paragraph,
    strong: Strong,
    em: Em,
    blockquote: Blockquote,
    ul: UnorderedList,
    ol: OrderedList,
    li: ListItem,
    hr: Hr,
    table: Table,
    thead: Thead,
    tbody: Tbody,
    tr: Tr,
    th: Th,
    td: Td,
    img: Image,
} as const)

export function MarkdownText() {
    const remarkPlugins = useMarkdownRemarkPlugins()

    return (
        <UriConfirmProvider>
            <MarkdownTextPrimitive
                remarkPlugins={remarkPlugins}
                rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
                components={defaultComponents}
                componentsByLanguage={MARKDOWN_COMPONENTS_BY_LANGUAGE}
                urlTransform={denyOnlyTransform}
                className={cn(MARKDOWN_CLASSNAME)}
            />
        </UriConfirmProvider>
    )
}
