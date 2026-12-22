import { useState } from 'react'
import { workTaskReviewStage, type WorkAcceptance, type WorkEvidenceReviewInput, type WorkTask } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'
import { fieldClass } from './WorkbenchUI'

const en = {
    contract: 'Acceptance contract (optional)',
    criteria: 'Acceptance criteria',
    deliverables: 'Expected deliverables',
    required: 'Enter both acceptance criteria and expected deliverables.',
    evidence: 'Delivery evidence',
    result: 'Result',
    verification: 'Verification',
    artifacts: 'Delivered materials',
    problem: 'Blocker or failure',
    pending: 'Awaiting acceptance',
    accepted: 'Accepted',
    rework: 'Rework requested',
    approve: 'Accept delivery',
    requestRework: 'Request rework',
    reason: 'Reason (optional)',
    back: 'Back',
    noResend: 'The original evidence is kept. No task is resent.',
    reviewError: 'Could not confirm the review. Check the current status before trying again.',
    noEvidence: 'Required evidence could not be confirmed. Dependencies will not run.'
}
type Copy = typeof en
const zh: Copy = {
    contract: '验收契约（选填）',
    criteria: '验收标准',
    deliverables: '应交付资料',
    required: '请同时填写验收标准和应交付资料。',
    evidence: '交付证据',
    result: '结果',
    verification: '验证依据',
    artifacts: '已交付资料',
    problem: '阻塞或失败原因',
    pending: '等待验收',
    accepted: '已验收',
    rework: '已要求返工',
    approve: '验收通过',
    requestRework: '要求返工',
    reason: '原因（选填）',
    back: '返回',
    noResend: '保留原证据，不会重发任务。',
    reviewError: '无法确认验收操作。请先查看当前状态。',
    noEvidence: '无法确认所需证据，依赖此步骤的任务不会运行。'
}

export const evidenceCopy = (locale: string): Copy => locale === 'zh-CN' ? zh : en

export function EvidenceContractFields({ value, onChange }: {
    value?: WorkAcceptance
    onChange: (value: WorkAcceptance) => void
}) {
    const { locale } = useTranslation()
    const copy = evidenceCopy(locale)
    const contract = value ?? { criteria: '', deliverables: '' }
    return <details>
        <summary className="cursor-pointer text-sm">{copy.contract}</summary>
        <div className="mt-2 grid gap-3">
            <label className="grid gap-1.5 text-sm">
                {copy.criteria}
                <textarea className={fieldClass} rows={2} maxLength={1000} value={contract.criteria}
                    onChange={event => onChange({ ...contract, criteria: event.currentTarget.value })} />
            </label>
            <label className="grid gap-1.5 text-sm">
                {copy.deliverables}
                <textarea className={fieldClass} rows={2} maxLength={1000} value={contract.deliverables}
                    onChange={event => onChange({ ...contract, deliverables: event.currentTarget.value })} />
            </label>
        </div>
    </details>
}

export function TaskEvidence({ task, busy, error, onReview }: {
    task: WorkTask
    busy: boolean
    error: boolean
    onReview: (input: WorkEvidenceReviewInput) => void
}) {
    const { locale } = useTranslation()
    const copy = evidenceCopy(locale)
    const [rework, setRework] = useState(false)
    const [note, setNote] = useState('')
    const { acceptance, evidence, review } = task
    if (!acceptance) return null
    if (!evidence) return task.state === 'uncertain' ? <p className="text-sm">{copy.noEvidence}</p> : null
    const pending = workTaskReviewStage(task) === 'pending'
    return <details open={pending || undefined} className="min-w-0 rounded-lg border border-[var(--app-border)] p-2.5 text-sm">
        <summary className="cursor-pointer font-medium">{copy.evidence}</summary>
        <dl className="mt-2 grid gap-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {([
                [copy.criteria, acceptance.criteria], [copy.deliverables, acceptance.deliverables],
                [copy.result, evidence.result], [copy.problem, evidence.problem], [copy.reason, review?.note]
            ] as const).map(([label, value]) => value ? <div key={label}>
                <dt className="font-medium">{label}</dt><dd>{value}</dd>
            </div> : null)}
            {([[copy.verification, evidence.verification], [copy.artifacts, evidence.deliverables]] as const).map(([label, entries]) =>
                entries.length ? <div key={label}><dt className="font-medium">{label}</dt><dd>
                    <ul className="list-disc ps-5">{entries.map((entry, index) => <li key={index}>{entry}</li>)}</ul>
                </dd></div> : null
            )}
        </dl>
        {pending ? <div className="mt-3 grid gap-2">
            {rework ? <label className="grid gap-1">
                {copy.reason}
                <textarea className={fieldClass} value={note} maxLength={600} rows={2}
                    onChange={event => setNote(event.currentTarget.value)} />
            </label> : null}
            {rework ? <p className="text-[var(--app-hint)]">{copy.noResend}</p> : null}
            <div className="flex flex-wrap gap-2">
                {rework ? <Button type="button" variant="outline" disabled={busy} onClick={() => setRework(false)}>{copy.back}</Button>
                    : <Button type="button" disabled={busy} onClick={() => onReview({ evidenceId: evidence.messageId, decision: 'accepted' })}>
                        {copy.approve}
                    </Button>}
                <Button type="button" variant="outline" disabled={busy} onClick={() => {
                    if (!rework) return setRework(true)
                    onReview({ evidenceId: evidence.messageId, decision: 'rework', note: note.trim() || undefined })
                }}>{copy.requestRework}</Button>
            </div>
        </div> : null}
        {error ? <p role="alert" className="mt-2 text-[var(--app-badge-error-text)]">{copy.reviewError}</p> : null}
    </details>
}
