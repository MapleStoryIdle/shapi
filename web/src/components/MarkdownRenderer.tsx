import type { MarkdownTextPrimitiveProps } from '@assistant-ui/react-markdown'
import { MarkdownTextPrimitive } from '@assistant-ui/react-markdown'
import { TextMessagePartProvider } from '@assistant-ui/react'
import ReactMarkdown, { type Options as ReactMarkdownOptions } from 'react-markdown'
import { isValidElement, useCallback, useEffect, useRef, type ComponentPropsWithoutRef } from 'react'
import { Info } from 'lucide-react'
import {
    MARKDOWN_REHYPE_PLUGINS,
    MARKDOWN_COMPONENTS_BY_LANGUAGE,
    MARKDOWN_CLASSNAME,
    defaultComponents,
    MarkdownDocumentContext,
    type MarkdownDocumentSource,
    denyOnlyTransform,
    UriConfirmProvider,
    useMarkdownRemarkPlugins,
} from '@/components/assistant-ui/markdown-text'
import { DataButton } from '@/components/dataView/Entry'
import { cn } from '@/lib/utils'
import rehypeDocumentHeadings from '@/lib/rehype-document-headings'

interface MarkdownRendererProps {
    content: string
    components?: MarkdownTextPrimitiveProps['components']
    className?: string
    preserveSingleLineBreaks?: boolean
    standalone?: boolean
    documentPreview?: boolean
    document?: MarkdownDocumentSource
}

const documentRehypePlugins = [...MARKDOWN_REHYPE_PLUGINS, rehypeDocumentHeadings]

const documentPreviewComponents = {
    blockquote: ({ children, className, ...props }: ComponentPropsWithoutRef<'blockquote'>) => (
        <blockquote
            {...props}
            className={cn(
                'aui-md-blockquote my-4 flex gap-3 rounded-2xl border border-[var(--app-md-quote-border)] bg-[var(--app-md-quote-bg)] px-4 py-3 text-[var(--app-md-quote-fg)]',
                className
            )}
        >
            <Info className="mt-[0.18em] h-5 w-5 shrink-0 text-[var(--app-markdown-link)]" aria-hidden="true" />
            <div className="min-w-0 flex-1 [&>:first-child]:mt-0 [&>:last-child]:mb-0">{children}</div>
        </blockquote>
    ),
    ul: (props: ComponentPropsWithoutRef<'ul'>) => (
        <ul {...props} className={cn('aui-md-ul my-2.5 list-disc pl-6 marker:text-[var(--app-hint)]', props.className)} />
    ),
    ol: (props: ComponentPropsWithoutRef<'ol'>) => (
        <ol {...props} className={cn('aui-md-ol my-2.5 list-decimal pl-6 marker:text-[var(--app-hint)]', props.className)} />
    ),
    li: (props: ComponentPropsWithoutRef<'li'>) => (
        <li {...props} className={cn('aui-md-li my-0.5 leading-[1.58] pl-1', props.className)} />
    ),
    table: ({ className, ...props }: ComponentPropsWithoutRef<'table'>) => (
        <div className="aui-md-table-wrapper my-4 max-w-full overflow-x-auto border-y border-[var(--app-divider)]">
            <table {...props} className={cn('aui-md-table w-full border-collapse text-sm', className)} />
        </div>
    ),
    thead: (props: ComponentPropsWithoutRef<'thead'>) => (
        <thead {...props} className={cn('aui-md-thead text-[var(--app-hint)]', props.className)} />
    ),
    th: (props: ComponentPropsWithoutRef<'th'>) => (
        <th {...props} className={cn('aui-md-th px-1 py-2 text-left text-xs font-semibold text-[var(--app-hint)] first:pl-0 last:pr-0 [[align=center]]:text-center [[align=right]]:text-right', props.className)} />
    ),
    td: (props: ComponentPropsWithoutRef<'td'>) => (
        <td {...props} className={cn('aui-md-td px-1 py-1.5 align-top text-[var(--app-fg)] first:pl-0 last:pr-0 [[align=center]]:text-center [[align=right]]:text-right', props.className)} />
    ),
    h1: (props: ComponentPropsWithoutRef<'h1'>) => (
        <h1 {...props} className={cn('aui-md-h1 mb-2.5 mt-7 text-2xl font-semibold leading-[1.28] tracking-[-0.018em] first:mt-0', props.className)} />
    ),
    h2: (props: ComponentPropsWithoutRef<'h2'>) => (
        <h2 {...props} className={cn('aui-md-h2 mb-2.5 mt-6 border-t border-[var(--app-divider)] pt-5 text-[1.18rem] font-semibold leading-[1.35] tracking-[-0.01em] first:mt-0 first:border-t-0 first:pt-0', props.className)} />
    ),
    h3: (props: ComponentPropsWithoutRef<'h3'>) => (
        <h3 {...props} className={cn('aui-md-h3 mb-2 mt-5 text-[1.06rem] font-semibold leading-[1.4] first:mt-0', props.className)} />
    ),
} satisfies ReactMarkdownOptions['components']

function StandalonePre(props: ComponentPropsWithoutRef<'pre'>) {
    const { className, ...rest } = props
    const code = isValidElement<{ children?: unknown; className?: string }>(props.children) ? props.children.props : null

    return (
        <div className="aui-md-pre-wrapper min-w-0 w-full max-w-full overflow-x-auto overflow-y-hidden rounded-[18px] border border-[var(--app-border)] bg-[var(--app-code-bg)]">
            {typeof code?.children === 'string' && <DataButton code={code.children} language={code.className?.replace(/^language-/, '')} />}
            <pre
                {...rest}
                className={cn('aui-md-pre m-0 w-max min-w-full bg-transparent px-4 py-3 text-[0.93rem] leading-6', className)}
            />
        </div>
    )
}

function StandaloneCode(props: ComponentPropsWithoutRef<'code'>) {
    const { className, children, ...rest } = props
    const text = typeof children === 'string'
        ? children
        : Array.isArray(children)
            ? children.map((child) => typeof child === 'string' ? child : '').join('')
            : ''
    const isCodeBlock = /\blanguage-/.test(className ?? '') || text.includes('\n')

    if (isCodeBlock) {
        return (
            <code
                {...rest}
                className={cn('aui-md-codeblockcode font-mono', className)}
            >
                {children}
            </code>
        )
    }

    return (
        <code
            {...rest}
            className={cn(
                'aui-md-code break-words rounded-md border border-[var(--app-inline-code-border)] bg-[var(--app-inline-code-bg)] px-[0.38em] py-[0.14em] font-mono text-[0.86em] text-[var(--app-inline-code-fg)]',
                className
            )}
        >
            {children}
        </code>
    )
}

function MarkdownContent(props: MarkdownRendererProps) {
    const remarkPlugins = useMarkdownRemarkPlugins(props.preserveSingleLineBreaks)
    const documentElement = useRef<HTMLDivElement>(null)
    const scrollToAnchor = useCallback((anchor: string) => {
        const heading = Array.from(documentElement.current?.querySelectorAll<HTMLElement>('[data-document-anchor]') ?? [])
            .find(element => element.dataset.documentAnchor === anchor)
        if (!heading) return false
        heading.scrollIntoView?.({ block: 'start' })
        return true
    }, [])
    const anchor = props.document?.anchor
    useEffect(() => {
        if (anchor) scrollToAnchor(anchor)
    }, [anchor, props.document?.path, props.content, scrollToAnchor])

    if (props.standalone) {
        const mergedComponents = {
            ...defaultComponents,
            pre: StandalonePre,
            code: StandaloneCode,
            ...(props.documentPreview ? documentPreviewComponents : {}),
            ...props.components
        } as ReactMarkdownOptions['components']

        return (
            <UriConfirmProvider>
                <MarkdownDocumentContext.Provider value={props.document ? { ...props.document, scrollToAnchor } : null}>
                    <div ref={documentElement} className={cn(MARKDOWN_CLASSNAME, props.documentPreview && 'markdown-file-preview', props.className)}>
                        <ReactMarkdown
                            remarkPlugins={remarkPlugins}
                            rehypePlugins={props.documentPreview ? documentRehypePlugins : MARKDOWN_REHYPE_PLUGINS}
                            components={mergedComponents}
                            urlTransform={denyOnlyTransform}
                        >
                            {props.content}
                        </ReactMarkdown>
                    </div>
                </MarkdownDocumentContext.Provider>
            </UriConfirmProvider>
        )
    }

    const mergedComponents = props.components
        ? { ...defaultComponents, ...props.components }
        : defaultComponents

    return (
        <UriConfirmProvider>
            <TextMessagePartProvider text={props.content}>
                <MarkdownTextPrimitive
                    remarkPlugins={remarkPlugins}
                    rehypePlugins={MARKDOWN_REHYPE_PLUGINS}
                    components={mergedComponents}
                    componentsByLanguage={MARKDOWN_COMPONENTS_BY_LANGUAGE}
                    urlTransform={denyOnlyTransform}
                    className={cn(MARKDOWN_CLASSNAME, props.className)}
                />
            </TextMessagePartProvider>
        </UriConfirmProvider>
    )
}

export function MarkdownRenderer(props: MarkdownRendererProps) {
    return <MarkdownContent {...props} />
}
