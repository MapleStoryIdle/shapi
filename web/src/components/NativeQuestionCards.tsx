import { createContext, type ReactNode, useState } from 'react'
import { CheckIcon } from '@/components/icons'
import { ChevronRight, CircleHelp } from 'lucide-react'
import { QuestionReceipt } from './QuestionReceipt'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { cn } from '@/lib/utils'
import { useTranslation } from '@/lib/use-translation'
import './question-card.css'

/** Dedicated interactive cards take the place of generic tool output in the thread. */
export const QuestionCards = createContext<ReadonlyMap<string, ReactNode>>(new Map())

export function NativeQuestionSummary(props: {
    questions: readonly { id: string; question: string; options?: readonly (string | { label: string })[] | null }[]
    answers?: Record<string, string[]>
    status: string
    pending?: boolean
}) {
    return (
        <div className={cn('flex min-h-11 min-w-0 items-center gap-2', props.pending
            ? 'question-card'
            : 'rounded-xl bg-[var(--app-subtle-bg)] px-3 py-2 text-[var(--app-hint)]')}
            data-testid="native-question-summary" data-pending={props.pending || undefined}>
            <CircleHelp aria-hidden className={cn('mt-px size-[18px] shrink-0 self-start', props.pending && 'text-[var(--app-link)]')} />
            <div className="min-w-0 flex-1 space-y-1">
                <div className={cn('text-xs font-medium leading-5', props.pending && 'text-[var(--app-link)]')} role="status">{props.status}</div>
                {props.questions.map((question, index) => (
                    <div key={question.id} className="min-w-0 [overflow-wrap:anywhere]">
                        <div className={cn('line-clamp-2', props.pending ? 'question-card-prompt' : 'text-sm font-medium leading-5')}>
                            {props.questions.length > 1 && <span className="mr-1.5 text-xs tabular-nums text-[var(--app-hint)]">{index + 1}.</span>}
                            {question.question}
                        </div>
                        {props.pending && question.options?.map(option => typeof option === 'string' ? option : option.label)
                            .filter(label => /[（(]\s*(?:recommended|推荐)\s*[)）]/i.test(label))
                            .map(label => <div key={label} className="line-clamp-2 text-[13px] leading-5 text-[var(--app-link)]">{label}</div>)}
                        {props.answers?.[question.id]?.map((answer, i) => (
                            <div key={i} className="line-clamp-2 text-[13px] leading-5 text-[var(--app-hint)]">{answer}</div>
                        ))}
                    </div>
                ))}
            </div>
            {props.pending && <ChevronRight aria-hidden className="size-4 shrink-0 text-[var(--app-link)]" />}
        </div>
    )
}

export function NativeQuestionHistory(props: {
    questions: readonly {
        id: string
        question: string
        options?: readonly (string | { label: string; description?: string | null })[] | null
    }[]
    answers?: Record<string, string[]>
    status: string
    confirmed?: boolean
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const summary = props.questions.flatMap(({ id }) => props.answers?.[id] ?? [])
        .map((answer) => answer.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ')

    return (
        <BottomDrawer
            open={open}
            onOpenChange={setOpen}
            title={t('questionAnswer.title')}
            subtitle={t('questionAnswer.completeOptions')}
            testId="native-question-history-drawer"
            trigger={<QuestionReceipt data-question-history-row questions={props.questions}
                answer={summary} status={props.status} confirmed={!!props.confirmed} />}
        >
            <div className="divide-y divide-[var(--app-divider)]">
                {props.questions.map((question, index) => {
                    const answers = props.answers?.[question.id] ?? []
                    const options = (question.options ?? []).map((option) => typeof option === 'string'
                        ? { label: option, description: null }
                        : { label: option.label, description: option.description ?? null })
                    const optionLabels = new Set(options.map((option) => option.label))
                    const customAnswers = answers.filter((answer) => !optionLabels.has(answer))
                    return (
                        <section key={question.id} className="py-4 first:pt-0 last:pb-0">
                            <div className="mb-3 flex items-start gap-2">
                                <span className="mt-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--app-subtle-bg)] px-1 text-[10px] font-semibold tabular-nums text-[var(--app-hint)]">{index + 1}</span>
                                <p className="min-w-0 whitespace-pre-wrap break-words text-sm font-semibold leading-6 text-[var(--app-fg)]">{question.question}</p>
                            </div>
                            <div className="chat-sheet-group flex flex-col gap-1 p-1" role="list" aria-label={t('questionAnswer.completeOptions')}>
                                {options.map((option) => {
                                    const selected = answers.includes(option.label)
                                    return <div key={option.label} role="listitem" data-native-question-option data-selected={selected ? 'true' : 'false'} className={cn('flex min-w-0 items-start gap-3 rounded-[14px] border px-3 py-3', selected ? 'border-[var(--app-border)] bg-[var(--app-subtle-bg)]' : 'border-transparent')}>
                                        <span aria-hidden="true" className={cn('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border', selected ? 'border-[var(--app-button)] bg-[var(--app-button)] text-[var(--app-button-text)]' : 'border-[var(--app-border)]')}>
                                            {selected ? <CheckIcon className="h-3 w-3" /> : null}
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block break-words text-sm font-medium leading-6 text-[var(--app-fg)]">{option.label}</span>
                                            {option.description ? <span className="mt-1 block break-words text-xs leading-5 text-[var(--app-hint)]">{option.description}</span> : null}
                                        </span>
                                        {selected ? <span className="shrink-0 pt-1 text-xs font-medium text-[var(--app-hint)]">{t('questionAnswer.selected')}</span> : null}
                                    </div>
                                })}
                            </div>
                            {customAnswers.map((answer) => <div key={answer} className="chat-sheet-group mt-3 whitespace-pre-wrap break-words px-4 py-3 text-sm leading-6 text-[var(--app-fg)]">{answer}</div>)}
                        </section>
                    )
                })}
            </div>
        </BottomDrawer>
    )
}
