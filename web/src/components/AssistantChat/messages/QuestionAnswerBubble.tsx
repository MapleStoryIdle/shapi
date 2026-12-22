import { useState, type ReactNode } from 'react'
import type { QuestionAnswerItem, QuestionAnswerPresentation } from '@/chat/questionAnswers'
import { CheckIcon } from '@/components/icons'
import { QuestionReceipt } from '@/components/QuestionReceipt'
import type { MessageStatus } from '@/types/api'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/use-translation'

function SelectedMark(props: { selected: boolean }) {
    return props.selected ? (
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--app-button)] text-[var(--app-button-text)]" aria-hidden="true">
            <CheckIcon className="h-3 w-3" />
        </span>
    ) : (
        <span className="mt-0.5 h-5 w-5 shrink-0 rounded-full border border-[var(--app-border)]" aria-hidden="true" />
    )
}

function DetailOption(props: {
    label: string
    description: string | null
    selected: boolean
}) {
    const { t } = useTranslation()

    return (
        <div
            role="listitem"
            className={cn(
                'flex min-w-0 items-start gap-3 rounded-[14px] border px-3 py-3',
                props.selected
                    ? 'border-[var(--app-border)] bg-[var(--app-subtle-bg)]'
                    : 'border-transparent bg-transparent'
            )}
            data-question-answer-option
            data-selected={props.selected ? 'true' : 'false'}
        >
            <SelectedMark selected={props.selected} />
            <div className="min-w-0 flex-1">
                <div className="break-words text-sm font-medium leading-6 text-[var(--app-fg)] [&_.aui-md]:text-inherit [&_.aui-md-p]:my-0 [&_.aui-md-p]:leading-6">
                    <MarkdownRenderer standalone content={props.label} />
                </div>
                {props.description ? (
                    <div className="mt-1 break-words text-xs leading-5 text-[var(--app-hint)] [&_.aui-md]:text-inherit [&_.aui-md-p]:my-0 [&_.aui-md-p]:leading-5">
                        <MarkdownRenderer standalone content={props.description} />
                    </div>
                ) : null}
            </div>
            {props.selected ? (
                <span className="shrink-0 pt-1 text-xs font-medium text-[var(--app-hint)]">
                    {t('questionAnswer.selected')}
                </span>
            ) : null}
        </div>
    )
}

function QuestionAnswerDetailItem(props: { item: QuestionAnswerItem; index: number }) {
    const { t } = useTranslation()
    const options = props.item.options ?? []
    const hasOriginalOptions = options.length > 0
    const knownOptionLabels = new Set(options.map((option) => option.label))
    const customAnswers = hasOriginalOptions
        ? props.item.answers.filter((answer) => !knownOptionLabels.has(answer))
        : []
    const displayOptions = hasOriginalOptions
        ? options
        : props.item.answers.map((answer) => ({
            label: answer,
            description: null,
            selected: true
        }))

    return (
        <section className="border-b border-[var(--app-divider)] py-4 first:pt-0 last:border-b-0 last:pb-0" data-question-answer-detail-item>
            <div className="mb-3 flex items-start gap-2">
                <span className="mt-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--app-subtle-bg)] px-1 text-[10px] font-semibold tabular-nums text-[var(--app-hint)]">
                    {props.index + 1}
                </span>
                <div className="min-w-0 break-words text-sm font-semibold leading-6 text-[var(--app-fg)] [&_.aui-md]:text-inherit [&_.aui-md-p]:my-0 [&_.aui-md-p]:leading-6">
                    {props.item.question ? (
                        <MarkdownRenderer standalone content={props.item.question} />
                    ) : (
                        t('questionAnswer.selectionNumber', { number: props.index + 1 })
                    )}
                </div>
            </div>

            <div className="chat-sheet-group flex flex-col gap-1 p-1" role="list" aria-label={t('questionAnswer.completeOptions')}>
                {displayOptions.map((option) => (
                    <DetailOption
                        key={`${option.label}:${option.description ?? ''}`}
                        label={option.label}
                        description={option.description}
                        selected={option.selected}
                    />
                ))}
            </div>

            {customAnswers.length > 0 ? (
                <div className="chat-sheet-group mt-3 px-4 py-3" data-question-answer-custom>
                    <div className="mb-1.5 text-xs font-medium text-[var(--app-hint)]">
                        {t('questionAnswer.additionalAnswer')}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        {customAnswers.map((answer) => (
                            <div key={answer} className="break-words text-sm leading-6 text-[var(--app-fg)] [&_.aui-md]:text-inherit [&_.aui-md-p]:my-0 [&_.aui-md-p]:leading-6">
                                <MarkdownRenderer standalone content={answer} />
                            </div>
                        ))}
                    </div>
                </div>
            ) : null}
        </section>
    )
}

/** A compact read-only receipt; full prompts and options stay in the drawer. */
export function QuestionAnswerBubble(props: { answer: QuestionAnswerPresentation; status?: MessageStatus; actions?: ReactNode }) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const title = t('questionAnswer.title')
    const summaryText = props.answer.items.flatMap(({ answers }) => answers).map(answer => answer.replace(/\s+/g, ' ').trim()).join(' · ')
    const confirmed = !props.status || props.status === 'sent'

    return (
        <div className="w-full min-w-0 max-w-full" data-question-answer-bubble>
            <BottomDrawer
                open={open}
                onOpenChange={setOpen}
                title={title}
                subtitle={t('questionAnswer.completeOptions')}
                testId="question-answer-details-drawer"
                trigger={(
                    <QuestionReceipt data-testid="question-answer-toggle" questions={props.answer.items}
                        answer={summaryText} confirmed={confirmed} />
                )}
            >
                {props.answer.items.map((item, index) => (
                    <QuestionAnswerDetailItem key={item.questionItemId ?? `${item.question ?? 'selection'}:${index}`} item={item} index={index} />
                ))}
                {props.actions}
            </BottomDrawer>
        </div>
    )
}
