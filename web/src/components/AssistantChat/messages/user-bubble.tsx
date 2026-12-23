import { useId, useState, type ReactNode } from 'react'
import { BookOpenCheck } from 'lucide-react'
import { splitMemoryReference } from '@hapi/protocol/memoryReference'
import type { MessageStatus } from '@/types/api'
import { LazyRainbowText } from '@/components/LazyRainbowText'
import { LongMessage, MAX_CHAT_MARKDOWN_LENGTH } from './LongMessage'
import { PuzzleIcon, SparklesIcon } from '@/components/ToolCard/icons'
import { getSkillMarkdownBody, SkillPreviewTrigger } from '@/components/SkillPreviewTrigger'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

export { getSkillMarkdownBody } from '@/components/SkillPreviewTrigger'

const LEADING_DIRECTIVE_REGEX = /^([$\/][a-z0-9][\w:-]*)(?=\s|$)/i
// Desktop skill mentions are Markdown links, unlike composer $skill tokens.
// Restrict this to explicit skill labels and SKILL.md targets, not file links.
const LEADING_SKILL_LINK_REGEX = /^\[(\$[a-z0-9][\w:-]*)\]\((?:<[^>\r\n]*\/SKILL\.md>|[^\s)]+\/SKILL\.md)\)(?=\s|$)/i

export function getUserBubbleClassName(status?: MessageStatus) {
    return cn(
        'happy-user-bubble happy-chat-text mr-1 ml-auto w-fit min-w-0 max-w-[90%] sm:max-w-[80%] rounded-[18px] border border-[var(--app-chat-user-border)] bg-[var(--app-chat-user-surface-bg)] px-4 py-2.5 text-[var(--app-chat-user-fg)] [overflow-wrap:anywhere] shadow-none',
        status === 'queued' && 'opacity-60'
    )
}

export function getQuestionAnswerMessageClassName() {
    return 'happy-question-answer-message ml-auto w-full min-w-0 max-w-[min(30rem,92%)] scroll-mt-4'
}

export function shouldShowMessageStatus(status?: MessageStatus): boolean {
    return status === 'queued' || status === 'sending' || status === 'failed'
}

export function extractLeadingDirectives(text: string): { directives: string[]; body: string } {
    let rest = text.trimStart()
    const directives: string[] = []

    while (rest.length > 0) {
        const match = rest.match(LEADING_SKILL_LINK_REGEX) ?? rest.match(LEADING_DIRECTIVE_REGEX)
        if (!match) break

        directives.push(match[1])
        rest = rest.slice(match[0].length).trimStart()
    }

    return {
        directives,
        body: rest,
    }
}

export function formatDirectiveLabel(value: string): string {
    return value
        .replace(/^[$/]/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
}

export function DirectiveChip(props: { value: string }) {
    const label = formatDirectiveLabel(props.value)
    const isSkill = props.value.startsWith('$')

    if (isSkill) {
        return <SkillDirective value={props.value} label={label} />
    }

    return (
        <span
            className={cn(
                'inline-flex items-center justify-center gap-[0.2rem] whitespace-nowrap align-middle text-[length:var(--app-chat-font-size)] leading-[1.4] shadow-none',
                'rounded-full border border-[var(--app-chat-user-border)] bg-[var(--app-chat-user-chip-bg)] px-2 py-px font-normal text-[var(--app-chat-user-chip-fg)]'
            )}
            title={props.value}
            aria-label={props.value}
            data-user-directive-kind="command"
        >
            <SparklesIcon className="h-[0.92em] w-[0.92em] shrink-0 [stroke-width:1.6]" />
            <span>{label}</span>
        </span>
    )
}

function SkillDirective(props: { value: string; label: string }) {
    const skillName = props.value.slice(1)

    return (
        <SkillPreviewTrigger
            skillName={skillName}
            label={props.label}
            dataKind="skill"
            className="happy-user-skill-directive inline-flex items-center justify-center gap-[0.2rem] whitespace-nowrap align-middle text-[length:var(--app-chat-font-size)] leading-[1.4] shadow-none"
        >
                <PuzzleIcon className="h-[0.92em] w-[0.92em] shrink-0 [stroke-width:1.6]" />
                <span>{props.label}</span>
        </SkillPreviewTrigger>
    )
}

export function UserBubbleContent(props: { text: string }) {
    const reference = splitMemoryReference(props.text)
    if (!reference) return <UserBubbleBody text={props.text} />
    return <MemoryDisclosure key={reference.suffix} {...reference} />
}

function MemoryDisclosure({ body, count, suffix }: { body: string; count: number; suffix: string }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const id = useId()
    return (
        <>
            <UserBubbleBody text={body} trailing={
                <button
                    type="button"
                    className="-mr-1 inline-flex size-6 items-center justify-center align-middle opacity-50 hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
                    aria-label={t('growth.referenceCount', { count })}
                    aria-expanded={open}
                    aria-controls={id}
                    onClick={() => setOpen(value => !value)}
                >
                    <BookOpenCheck aria-hidden size={14} />
                </button>
            } />
            <div id={id} hidden={!open} data-message-details-ignore className="mt-1 whitespace-pre-wrap text-xs leading-relaxed opacity-85">
                {open && suffix}
            </div>
        </>
    )
}

function UserBubbleBody(props: { text: string; trailing?: ReactNode }) {
    if (props.text.length > MAX_CHAT_MARKDOWN_LENGTH) return <><LongMessage text={props.text} />{props.trailing}</>
    const { directives, body } = extractLeadingDirectives(props.text)
    const hasBody = body.trim().length > 0
    const shouldRenderInline = directives.length > 0 && hasBody && !/[\r\n]/.test(body)

    const content = hasBody && <LazyRainbowText text={body} inline={shouldRenderInline} preserveSingleLineBreaks />
    // Keep earlier Markdown blocks intact. Only the last paragraph shares its line with the icon.
    const text = props.trailing && hasBody ? (
        <div className="min-w-0 [&>div]:inline [&_.aui-md]:inline [&_.aui-md>p:last-child]:inline">
            {content}{props.trailing}
        </div>
    ) : content

    if (shouldRenderInline) {
        return (
            <div className="happy-chat-text min-w-0">
                <div className="inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5 align-top">
                    {directives.map((directive) => <DirectiveChip key={directive} value={directive} />)}
                    {text}
                </div>
            </div>
        )
    }

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {directives.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                    {directives.map((directive) => <DirectiveChip key={directive} value={directive} />)}
                    {!hasBody && props.trailing}
                </div>
            ) : null}
            {text}
        </div>
    )
}
