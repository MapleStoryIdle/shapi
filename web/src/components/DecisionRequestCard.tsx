import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { DecisionRequest, DecisionStep, DecisionStepAnswer } from '@hapi/protocol'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'

type DecisionRequestCardProps = {
    api: ApiClient
    sessionId: string
    decision?: DecisionRequest
}

function newClientRequestId(): string {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
        const value = Math.floor(Math.random() * 16)
        const digit = char === 'x' ? value : (value & 0x3) | 0x8
        return digit.toString(16)
    })
}

function selectedCount(step: DecisionStep, selected: string[], text: string): number {
    return selected.length + (step.allowOther && text.trim() ? 1 : 0)
}

function stepIsComplete(step: DecisionStep, selected: string[], text: string, confirmed: boolean): boolean {
    if (step.mode === 'confirm') return !step.required || confirmed
    if (step.mode === 'text') return !step.required || text.trim().length > 0
    const count = selectedCount(step, selected, text)
    const min = step.minSelected ?? (step.required ? 1 : 0)
    const max = step.maxSelected ?? (step.mode === 'single' ? 1 : step.options.length)
    return count >= min && count <= max
}

function selectedLabels(step: DecisionStep, selected: string[], text: string): string[] {
    const labels = selected.flatMap(id => {
        const option = step.options.find(item => item.id === id)
        return option ? [option.label] : []
    })
    if (text.trim()) labels.push(text.trim())
    return labels
}

function emptyAnswer(): DecisionStepAnswer {
    return { selectedIds: [], text: null, confirmed: null }
}

export function DecisionRequestCard({ api, sessionId, decision: controlledDecision }: DecisionRequestCardProps) {
    const queryClient = useQueryClient()
    const query = useQuery({
        queryKey: queryKeys.decisions(sessionId),
        queryFn: () => api.getDecisions(sessionId),
        enabled: !controlledDecision && Boolean(sessionId),
        staleTime: 0,
        refetchOnWindowFocus: true,
    })
    const queriedDecision = useMemo(() => {
        const decisions = query.data?.decisions ?? []
        return decisions.find(item => item.status === 'pending') ?? decisions.at(-1) ?? null
    }, [query.data?.decisions])
    const decision = controlledDecision ?? queriedDecision
    const [stepIndex, setStepIndex] = useState(0)
    const [answers, setAnswers] = useState<Record<string, DecisionStepAnswer>>({})
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [resolvedStatus, setResolvedStatus] = useState<DecisionRequest['status'] | null>(null)

    useEffect(() => {
        setStepIndex(0)
        setAnswers(decision?.resolvedAnswers ?? {})
        setError(null)
        setResolvedStatus(null)
    }, [decision?.id, decision?.version])

    const step = decision?.steps[stepIndex] ?? null
    const answer = step ? (answers[step.id] ?? emptyAnswer()) : emptyAnswer()
    const complete = step ? stepIsComplete(step, answer.selectedIds, answer.text ?? '', answer.confirmed === true) : false
    const status = resolvedStatus ?? decision?.status ?? null
    const review = useMemo(() => decision?.steps.map(item => {
        const itemAnswer = answers[item.id] ?? emptyAnswer()
        const values = selectedLabels(item, itemAnswer.selectedIds, itemAnswer.text ?? '')
        if (item.mode === 'confirm' && itemAnswer.confirmed === true) values.push(item.confirmLabel ?? '已确认')
        return { title: item.title, values }
    }) ?? [], [answers, decision?.steps])

    if (!decision) {
        if (query.isLoading || query.isFetching) return null
        return null
    }

    if (status !== 'pending') {
        const statusLabel = status === 'submitted'
            ? '已提交'
            : status === 'canceled'
                ? '已取消'
                : status === 'expired'
                    ? '已过期'
                    : '处理失败'
        return (
            <section className="w-fit max-w-full scroll-mt-4 py-1" aria-label="Agent decision" data-testid="decision-request-message">
                <div className="w-fit max-w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-card)] p-4 shadow-sm">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--app-hint)]">Agent 决策</div>
                            <h2 className="mt-1 text-base font-semibold text-[var(--app-text)]">{decision.title}</h2>
                            {decision.summary ? <p className="mt-1 text-sm text-[var(--app-hint)]">{decision.summary}</p> : null}
                        </div>
                        <span className="shrink-0 rounded-full bg-[var(--app-border)]/60 px-2 py-1 text-[11px] font-medium text-[var(--app-hint)]">{statusLabel}</span>
                    </div>
                    <div className="mt-3 space-y-1.5 text-sm text-[var(--app-text)]">
                        {review.map(item => <div key={item.title}><span className="text-[var(--app-hint)]">{item.title}：</span>{item.values.join('、') || '未填写'}</div>)}
                    </div>
                </div>
            </section>
        )
    }

    const updateAnswer = (next: DecisionStepAnswer) => {
        if (!step || status !== 'pending') return
        setAnswers(previous => ({ ...previous, [step.id]: next }))
        setError(null)
    }

    const toggleOption = (optionId: string) => {
        if (!step || busy || status !== 'pending') return
        if (step.mode === 'single') {
            updateAnswer({ ...answer, selectedIds: [optionId], text: null })
            return
        }
        const selected = new Set(answer.selectedIds)
        if (selected.has(optionId)) selected.delete(optionId)
        else selected.add(optionId)
        updateAnswer({ ...answer, selectedIds: step.options.filter(option => selected.has(option.id)).map(option => option.id) })
    }

    const submit = async (action: 'submit' | 'cancel') => {
        if (!decision || busy || status !== 'pending') return
        setBusy(true)
        setError(null)
        try {
            if (action === 'cancel') {
                await api.cancelDecision(sessionId, decision.id, {
                    requestId: decision.id,
                    version: decision.version,
                    clientRequestId: newClientRequestId(),
                })
            } else {
                const normalized: Record<string, DecisionStepAnswer> = {}
                for (const item of decision.steps) normalized[item.id] = answers[item.id] ?? emptyAnswer()
                await api.submitDecision(sessionId, decision.id, {
                    requestId: decision.id,
                    version: decision.version,
                    clientRequestId: newClientRequestId(),
                    action: 'submit',
                    answers: normalized,
                })
            }
            setResolvedStatus(action === 'cancel' ? 'canceled' : 'submitted')
            await queryClient.invalidateQueries({ queryKey: queryKeys.decisions(sessionId) })
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '提交失败，请重试')
        } finally {
            setBusy(false)
        }
    }

    const next = () => {
        if (!step || !complete) {
            setError('请先完成这一步')
            return
        }
        setError(null)
        if (stepIndex < decision.steps.length - 1) setStepIndex(index => index + 1)
        else void submit('submit')
    }

    return (
        <section className="w-fit max-w-full scroll-mt-4 py-1" aria-label="Agent decision" data-testid="decision-request-message">
            <div className="w-fit max-w-full rounded-2xl border border-[var(--app-link)]/35 bg-[var(--app-card)] p-4 shadow-sm" data-testid="decision-request-card">
                <div className="mb-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h2 className="text-base font-semibold text-[var(--app-text)]">{decision.title}</h2>
                        {decision.summary ? <p className="mt-1 text-sm text-[var(--app-hint)]">{decision.summary}</p> : null}
                    </div>
                    <span className={cn(
                        'shrink-0 rounded-full px-2 py-1 text-[11px] font-medium',
                        decision.risk === 'high' ? 'bg-red-500/15 text-red-600' : 'bg-[var(--app-link)]/10 text-[var(--app-link)]'
                    )}>{decision.risk === 'high' ? '高风险' : '需要选择'}</span>
                </div>

                <div className="mb-3 flex items-center justify-between text-xs text-[var(--app-hint)]">
                    <span>{step?.title}</span>
                    <span>{stepIndex + 1} / {decision.steps.length}</span>
                </div>

                {step ? (
                    <div className="space-y-3">
                        {step.description ? <p className="text-sm text-[var(--app-hint)]">{step.description}</p> : null}
                        {step.mode === 'confirm' ? (
                            <button
                                type="button"
                                role="checkbox"
                                aria-checked={answer.confirmed === true}
                                className={cn('w-full rounded-xl border px-3 py-3 text-left text-sm', answer.confirmed === true
                                    ? 'border-[var(--app-link)] bg-[var(--app-link)]/10'
                                    : 'border-[var(--app-border)] bg-[var(--app-background)]')}
                                onClick={() => updateAnswer({ ...answer, confirmed: answer.confirmed === true ? false : true })}
                                disabled={busy}
                            >
                                {answer.confirmed === true ? '✓ ' : ''}{step.confirmLabel ?? '我确认继续'}
                            </button>
                        ) : step.mode === 'text' ? (
                            <textarea
                                value={answer.text ?? ''}
                                onChange={event => updateAnswer({ ...answer, text: event.target.value })}
                                placeholder={step.placeholder ?? '请输入…'}
                                disabled={busy}
                                className="min-h-24 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-background)] p-3 text-sm outline-none focus:border-[var(--app-link)]"
                            />
                        ) : (
                            <div className="grid gap-2" role={step.mode === 'multi' ? 'group' : 'radiogroup'}>
                                {step.options.map(option => {
                                    const checked = answer.selectedIds.includes(option.id)
                                    return (
                                        <button
                                            type="button"
                                            key={option.id}
                                            role={step.mode === 'multi' ? 'checkbox' : 'radio'}
                                            aria-checked={checked}
                                            disabled={busy || option.disabled}
                                            onClick={() => toggleOption(option.id)}
                                            className={cn('rounded-xl border px-3 py-3 text-left transition-colors', checked
                                                ? 'border-[var(--app-link)] bg-[var(--app-link)]/10'
                                                : 'border-[var(--app-border)] bg-[var(--app-background)] hover:border-[var(--app-link)]/60')}
                                        >
                                            <span className="text-sm font-medium text-[var(--app-text)]">{checked ? '✓ ' : ''}{option.label}</span>
                                            {option.description ? <span className="mt-1 block text-xs text-[var(--app-hint)]">{option.description}</span> : null}
                                        </button>
                                    )
                                })}
                                {step.allowOther ? (
                                    <input
                                        value={answer.text ?? ''}
                                        onChange={event => updateAnswer({ ...answer, text: event.target.value })}
                                        placeholder={step.placeholder ?? '其他答案'}
                                        disabled={busy}
                                        className="rounded-xl border border-[var(--app-border)] bg-[var(--app-background)] px-3 py-3 text-sm outline-none focus:border-[var(--app-link)]"
                                    />
                                ) : null}
                            </div>
                        )}
                    </div>
                ) : null}

                {error ? <p role="alert" className="mt-3 text-sm text-red-600">{error}</p> : null}

                {stepIndex === decision.steps.length - 1 && decision.steps.length > 1 ? (
                    <div className="mt-4 rounded-xl bg-[var(--app-background)] p-3 text-xs text-[var(--app-hint)]">
                        <div className="mb-2 font-medium text-[var(--app-text)]">提交前检查</div>
                        {review.map(item => <div key={item.title}>{item.title}：{item.values.join('、') || '未填写'}</div>)}
                    </div>
                ) : null}

                <div className="mt-4 flex items-center justify-between gap-2">
                    <button type="button" className="rounded-lg px-3 py-2 text-sm text-[var(--app-hint)] hover:bg-[var(--app-background)]" disabled={busy} onClick={() => void submit('cancel')}>取消</button>
                    <div className="flex gap-2">
                        {stepIndex > 0 ? <button type="button" className="rounded-lg border border-[var(--app-border)] px-3 py-2 text-sm" disabled={busy} onClick={() => { setStepIndex(index => index - 1); setError(null) }}>上一步</button> : null}
                        <button type="button" className="rounded-lg bg-[var(--app-link)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50" disabled={busy || !complete} onClick={next}>
                            {busy ? '提交中…' : stepIndex === decision.steps.length - 1 ? '提交' : '下一步'}
                        </button>
                    </div>
                </div>
            </div>
        </section>
    )
}

