import { useEffect, useRef, useState } from 'react'
import { CircleHelp, Pencil } from 'lucide-react'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { Spinner } from '@/components/Spinner'
import { AskUserQuestionOptionBody, getAskUserQuestionOptionFrameClassName } from './askUserQuestionOptionCard'
import { useComposerEnterBehavior } from '@/hooks/useComposerEnterBehavior'
import { usePlatform } from '@/hooks/usePlatform'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { NativeQuestionSummary } from '@/components/NativeQuestionCards'
import { canAnswerQuestionInMessage, requiresQuestionConfirmation } from './questionPresentation'

export type AnswerQuestion = {
    id: string
    question: string
    header?: string | null
    multiSelect: boolean
    options: { value: string; label: string; description: string | null }[]
}
export type QuestionSelection = { selected: string[]; other: boolean; text: string }
const EMPTY_SELECTION: QuestionSelection = { selected: [], other: false, text: '' }

// Keep a full touch target around each compact option, including the custom reply.
const quickAction = 'inline-flex min-h-11 min-w-11 max-w-full items-center justify-center rounded-xl text-[13px] leading-5 focus-visible:outline-2 focus-visible:outline-[var(--app-link)] disabled:opacity-60'

/** Both protocols share interaction; only their wire answer formats differ. */
export function QuestionAnswerForm(props: {
    questions: AnswerQuestion[]
    disabled: boolean
    onSubmit: (answers: QuestionSelection[]) => Promise<unknown>
    onDone: () => void
    textPlaceholder: string
    inlineChoices?: boolean
    messageCard?: boolean
    autoOpenKey?: string
    summaryQuestions?: readonly { id: string; question: string; options?: readonly (string | { label: string })[] }[]
    summaryAnswers?: Record<string, string[]>
    summaryStatus?: string
}) {
    const { t } = useTranslation()
    const { haptic } = usePlatform()
    const { composerEnterBehavior } = useComposerEnterBehavior()
    const quickChoices = Boolean(props.inlineChoices && (!props.summaryQuestions || props.summaryQuestions.length === 1) && canAnswerQuestionInMessage(props.questions))
    const confirmChoices = Boolean(props.inlineChoices && props.questions.some(requiresQuestionConfirmation))
    const [open, setOpen] = useState(!quickChoices && !props.messageCard && !props.autoOpenKey)
    const shownKey = useRef<string | null>(null)
    useEffect(() => {
        if (quickChoices || !props.autoOpenKey || props.disabled || shownKey.current === props.autoOpenKey) return
        shownKey.current = props.autoOpenKey
        const key = `hapi.question.shown:${props.autoOpenKey}`
        try {
            if (sessionStorage.getItem(key)) return
            sessionStorage.setItem(key, '1')
        } catch { /* Storage can be unavailable; still open once per mounted request. */ }
        setOpen(true)
    }, [props.autoOpenKey, props.disabled, quickChoices])
    const [step, setStep] = useState(0)
    const [selections, setSelections] = useState<QuestionSelection[]>([])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    // A double tap must not approve the same request twice.
    const submitting = useRef(false)
    const questionRef = useRef<HTMLDivElement>(null)
    const textInputRef = useRef<HTMLTextAreaElement>(null)
    const previousStep = useRef(step)
    const question = props.questions[step]
    const selection = selections[step] ?? EMPTY_SELECTION
    const pureText = question.options.length === 0
    const needsSend = question.multiSelect || pureText || selection.other || confirmChoices
    const enterSends = composerEnterBehavior === 'send'
    const isLast = step === props.questions.length - 1
    const submitLabel = !isLast ? t('tool.next') : confirmChoices ? t('button.confirm') : t('tool.sendAnswer')

    useEffect(() => {
        if (previousStep.current === step) return
        previousStep.current = step
        // After advancing, keyboard users start at the new question, not a removed option.
        questionRef.current?.focus({ preventScroll: true })
        const body = questionRef.current?.closest('[data-question-drawer-body]')
        if (body) body.scrollTop = 0
    }, [step])

    useEffect(() => {
        if (!open || (!pureText && !selection.other)) return
        const frame = window.requestAnimationFrame(() => textInputRef.current?.focus({ preventScroll: true }))
        return () => window.cancelAnimationFrame(frame)
    }, [open, pureText, selection.other, step])

    const isAnswered = (answer: QuestionSelection | undefined, index: number) => {
        if (!answer) return false
        if ((answer.other || props.questions[index].options.length === 0) && !answer.text.trim()) return false
        return answer.selected.length > 0 || answer.text.trim().length > 0
    }

    const continueOrSubmit = async (nextSelections: QuestionSelection[]) => {
        if (props.disabled || submitting.current) return
        if (!isAnswered(nextSelections[step], step)) {
            setError(t('tool.selectOption'))
            return
        }
        setError(null)
        if (!isLast) {
            setStep(step + 1)
            return
        }
        const missing = props.questions.findIndex((_, index) => !isAnswered(nextSelections[index], index))
        if (missing !== -1) {
            setStep(missing)
            return
        }
        submitting.current = true
        setLoading(true)
        let result: unknown
        try {
            result = await props.onSubmit(nextSelections)
        } catch (cause) {
            submitting.current = false
            haptic.notification('error')
            setError(cause instanceof Error ? cause.message : t('dialog.error.default'))
            setLoading(false)
            return
        }
        if (result === false) {
            // E.g. navigation to the session owner without submitting an answer.
            submitting.current = false
            setLoading(false)
        } else {
            haptic.notification('success')
        }
        // A refresh failure must not reopen a successfully answered request.
        setOpen(false)
        props.onDone()
    }

    const update = (answer: QuestionSelection) => {
        const next = [...selections]
        next[step] = answer
        setSelections(next)
        setError(null)
        return next
    }

    const chooseOption = (value: string) => {
        if (props.disabled || submitting.current) return
        haptic.selection()
        if (question.multiSelect) {
            const values = new Set(selection.selected)
            if (values.has(value)) values.delete(value)
            else values.add(value)
            update({ ...selection, selected: question.options.filter((option) => values.has(option.value)).map((option) => option.value) })
        } else if (confirmChoices) {
            update({ selected: [value], other: false, text: '' })
        } else {
            void continueOrSubmit(update({ selected: [value], other: false, text: '' }))
        }
    }

    const option = (value: string, label: string, description: string | null, other = false) => {
        const checked = other ? selection.other : selection.selected.includes(value)
        return (
            <button
                key={other ? 'other' : `option:${value}`}
                type="button"
                role={question.multiSelect ? 'checkbox' : 'radio'}
                aria-checked={checked}
                disabled={props.disabled || loading}
                className={getAskUserQuestionOptionFrameClassName(checked, 'chat-sheet-option min-h-11 w-full text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)] disabled:pointer-events-none disabled:opacity-50', true)}
                onClick={() => {
                    if (!other) return chooseOption(value)
                    haptic.selection()
                    update(question.multiSelect
                        ? { ...selection, other: !selection.other, text: selection.other ? '' : selection.text }
                        : { selected: [], other: true, text: selection.text })
                }}
            >
                <AskUserQuestionOptionBody checked={checked} mode={question.multiSelect ? 'multi' : 'single'} title={label} description={description} interactive />
            </button>
        )
    }

    // Short single-question decisions stay in the queue. Long forms keep the
    // stepper, option descriptions and keyboard handling in the drawer.
    const drawer = (
        <BottomDrawer
            open={open}
            onOpenChange={setOpen}
            busy={loading}
            inputDialog={quickChoices || pureText || selection.other}
            title={t('tool.answerQuestion')}
            testId="question-answer-form-drawer"
            desktopClassName="max-w-2xl"
            trigger={quickChoices ? (
                <button type="button" className={cn(quickAction, 'gap-1.5 px-2 text-[var(--app-hint)] hover:text-[var(--app-link)]')} disabled={props.disabled || loading}
                    data-question-custom-answer onClick={() => update({ selected: [], other: true, text: selection.text })}>
                    <Pencil aria-hidden className="size-3.5 shrink-0" />
                    {t('tool.other')}
                </button>
            ) : props.messageCard ? (
                <button type="button" className="w-full min-h-11 rounded-2xl text-left focus-visible:ring-2 focus-visible:ring-[var(--app-link)] disabled:opacity-50" disabled={props.disabled || loading} aria-label={t('tool.answerQuestion')}>
                    <NativeQuestionSummary questions={props.summaryQuestions ?? props.questions} answers={props.summaryAnswers} status={props.summaryStatus ?? t('tool.waitingForAnswer')} pending />
                </button>
            ) : <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={props.disabled || loading}>{t('tool.answerQuestion')}</Button>}
            footer={step > 0 || needsSend || loading ? (
                <div className="flex min-h-11 items-center justify-between gap-3">
                    {step > 0 ? <Button type="button" variant="outline" className="chat-sheet-action chat-sheet-action-secondary" disabled={props.disabled || loading} onClick={() => { setStep(step - 1); setError(null) }}>{t('tool.prev')}</Button> : <span />}
                    {needsSend ? (
                        <Button type="button" disabled={props.disabled || loading || !isAnswered(selection, step)}
                            onMouseDown={event => {
                                // Blurring on press can hide the keyboard and move the button before click.
                                if (document.activeElement === textInputRef.current) event.preventDefault()
                            }}
                            onClick={() => { void continueOrSubmit(selections) }}
                            aria-busy={loading} className="chat-sheet-action chat-sheet-action-primary px-6">
                            {loading ? <Spinner size="sm" label={null} /> : null}
                            {loading ? t('tool.submitting') : submitLabel}
                        </Button>
                    ) : loading ? <span role="status" className="flex items-center gap-2 text-sm text-[var(--app-hint)]"><Spinner size="sm" label={null} />{t('tool.submitting')}</span> : null}
                </div>
            ) : undefined}
        >
            <div key={question.id}>
                <div className="mb-3 flex items-center justify-between gap-2 text-xs text-[var(--app-hint)]">
                    <span>{question.header || t('tool.question')}</span>
                    <span className="tabular-nums">{step + 1} / {props.questions.length}</span>
                </div>
                <div ref={questionRef} tabIndex={-1} role="heading" aria-level={3} className="mb-4 text-base font-medium outline-none"><MarkdownRenderer standalone content={question.question} /></div>
                {error ? <p role="alert" className="chat-sheet-feedback mb-3">{error}</p> : null}
                {!pureText && !quickChoices ? (
                    <div className="flex flex-col gap-2" role={question.multiSelect ? 'group' : 'radiogroup'} aria-label={question.question}>
                        {question.options.map((item) => option(item.value, item.label, item.description))}
                        {option('', t('tool.other'), t('tool.otherDescription'), true)}
                    </div>
                ) : null}
                {pureText || selection.other ? (
                    <textarea
                        ref={textInputRef}
                        data-drawer-initial-focus
                        aria-label={question.question || t('tool.answerQuestion')}
                        value={selection.text}
                        onChange={(event) => update({ ...selection, text: event.target.value })}
                        enterKeyHint={!enterSends ? 'enter' : isLast ? 'send' : 'next'}
                        onKeyDown={event => {
                            if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.keyCode === 229) return
                            if (enterSends === (event.ctrlKey || event.metaKey)) return
                            event.preventDefault()
                            if (!event.repeat && isAnswered(selection, step)) void continueOrSubmit(selections)
                        }}
                        disabled={props.disabled || loading}
                        placeholder={props.textPlaceholder}
                        className="ios-form-control chat-sheet-input mt-3 min-h-[96px] resize-none"
                    />
                ) : null}
            </div>
        </BottomDrawer>
    )
    if (quickChoices) {
        const detailed = question.options.some(item => item.description || item.label.length > 18)
        return (
            <div data-inline-question-choices className="question-card @container/question">
                <div className="flex min-w-0 items-start gap-2">
                    {loading
                        ? <Spinner size="sm" className="mt-[3px] size-[18px] shrink-0 text-[var(--app-link)]" label={t('tool.submitting')} />
                        : <CircleHelp aria-hidden className="mt-[3px] size-[18px] shrink-0 text-[var(--app-link)]" />}
                    <div className="question-card-prompt min-w-0 [&_.aui-md-p]:my-0">
                        <MarkdownRenderer standalone content={question.question} />
                    </div>
                </div>
                <div className={cn('mt-1 flex min-w-0 flex-wrap gap-x-1.5 @min-[34rem]/question:ml-[26px] @max-[18rem]/question:gap-x-1',
                    detailed && 'mt-1.5 gap-y-1.5')}
                    role="group" aria-label={question.question} aria-busy={loading}>
                    {question.options.map((item) => (
                        <button key={item.value} type="button"
                            className={cn(quickAction, 'text-left', !props.disabled && !loading && 'group/choice', detailed && 'w-full')}
                            disabled={props.disabled || loading} onClick={() => chooseOption(item.value)}>
                            <span className={cn(
                                'min-w-0 px-3 font-[550] text-[var(--app-link)] [overflow-wrap:anywhere] transition-colors',
                                'group-hover/choice:bg-[color-mix(in_srgb,var(--app-link)_19%,transparent)] group-active/choice:bg-[color-mix(in_srgb,var(--app-link)_24%,transparent)]',
                                detailed
                                    ? 'w-full rounded-xl bg-[var(--app-bg)] py-2'
                                    : 'rounded-full bg-[color:var(--question-choice-bg)] py-1.5 @max-[34rem]/question:px-2.5',
                                loading && selection.selected.includes(item.value) && 'bg-[var(--app-button)] text-[var(--app-button-text)] [&>span]:text-inherit'
                            )}>
                                <span className="block">{item.label}</span>
                                {item.description && <span className="mt-0.5 block text-xs font-normal leading-4 text-[var(--app-hint)]">{item.description}</span>}
                            </span>
                        </button>
                    ))}
                    {drawer}
                </div>
                {error && !open ? <p role="alert" className="chat-sheet-feedback mb-1 ml-6">{error}</p> : null}
            </div>
        )
    }

    return (
        <div className={props.messageCard ? '' : 'mt-3 flex items-center justify-between gap-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-3'}>
            {!props.messageCard ? <span className="min-w-0 text-sm text-[var(--app-hint)]">{t('tool.waitingForAnswer')}</span> : null}
            {drawer}
        </div>
    )
}
