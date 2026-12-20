import { useId, type ComponentPropsWithRef } from 'react'
import { ArrowRight, ChevronRight, CircleCheck, CircleHelp } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

type Props = ComponentPropsWithRef<'button'> & {
    questions: readonly { question: string | null }[]
    answer: string
    confirmed: boolean
    status?: string
}

/** Shared trigger for read-only replies. The drawer retains the unabridged content. */
export function QuestionReceipt({ questions, answer, confirmed, status, ...button }: Props) {
    const { t } = useTranslation()
    const id = useId()
    const prompt = questions.length > 1
        ? t('questionAnswer.count', { count: questions.length })
        : questions[0]?.question?.replace(/\s+/g, ' ').trim()
    const answered = confirmed && Boolean(answer)
    const showStatus = !answered && !!status
    return (
        <button
            type="button"
            aria-label={t('questionAnswer.viewOptions')}
            aria-describedby={id}
            {...button}
            className="question-receipt flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl bg-[var(--app-subtle-bg)] px-3 text-left text-[13px] leading-5 text-[var(--app-hint)] transition-colors hover:bg-[var(--app-divider)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]"
        >
            {answered
                ? <CircleCheck data-question-answer-summary-mark aria-hidden className="size-4 shrink-0 text-[var(--app-link)]" />
                : <CircleHelp aria-hidden className="size-4 shrink-0 text-[var(--app-hint)]" />}
            <span id={id} className="flex min-w-0 flex-1 items-center gap-2">
                {status && <span role="status" className={showStatus ? 'min-w-0 truncate text-[var(--app-hint)]' : 'sr-only'}>{status}</span>}
                {prompt && (!showStatus || !answer) && <span className="min-w-0 truncate text-[var(--app-hint)]">{prompt}</span>}
                {answer && <>
                    {(prompt || showStatus) && <ArrowRight aria-hidden className="size-3.5 shrink-0 text-[var(--app-hint)]" />}
                    <span className={cn('min-w-0 truncate font-[550]', answered && 'text-[var(--app-link)]', (prompt || showStatus) && 'max-w-[55%] shrink-0')}>{answer}</span>
                </>}
            </span>
            <ChevronRight aria-hidden className="size-4 shrink-0 text-[var(--app-hint)]" />
        </button>
    )
}
