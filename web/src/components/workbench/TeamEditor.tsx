import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Bug, ChevronDown, Code2, GitPullRequest, LockKeyhole, Play, Plus, Sparkles, X, Zap } from 'lucide-react'
import { WorkAcceptanceSchema, type WorkAcceptance, type WorkPlanInput } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import type { useWorkbenchTasks } from '@/hooks/mutations/useWorkbenchTasks'
import { useCodexModels } from '@/hooks/queries/useCodexModels'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { useTranslation } from '@/lib/use-translation'
import { randomId } from '@/lib/randomId'
import type { CodexModelSummary } from '@/types/api'
import {
    availableWorker, BUILD_MODEL, PLAN_MODEL, buildTemplatePlan, modelEfforts, teamPlanStages,
    TEAM_EFFORTS, TEAM_TEMPLATES, toTeamDraft, validateTeamDraft, type TeamPlanDraftNode
} from './TeamPlan'
import { WorkError, WorkSessionSelect, fieldClass, hintClass, type WorkSession } from './WorkbenchUI'
import { EvidenceContractFields, evidenceCopy } from './TeamEvidence'

const templateIcons = { feature: Code2, bug: Bug, review: GitPullRequest, economy: Zap }
const maxAgents = 6
const buttonClass = 'h-auto min-h-10 min-w-0 max-w-full gap-2 whitespace-normal py-2 leading-tight'
const checkboxClass = 'size-4 shrink-0 accent-[var(--app-link)]'
const invalidFields = 'text-sm text-[var(--app-badge-error-text)]'
type TeamDraftNode = TeamPlanDraftNode & { acceptance?: WorkAcceptance }

export function TeamEditor({ api, visible, onOpenChange, initialSourceId, initialGoal, options, sessionsLoading, sessionsError, plan, create, onLaunch, result }: {
    api: ApiClient
    visible: boolean
    onOpenChange: (open: boolean) => void
    initialSourceId?: string
    initialGoal?: string
    options: WorkSession[]
    sessionsLoading: boolean
    sessionsError: string | null
    plan: ReturnType<typeof useWorkbenchTasks>['plan']
    create: ReturnType<typeof useWorkbenchTasks>['create']
    onLaunch: (id: string) => void
    result?: ReactNode
}) {
    const { locale, t } = useTranslation()
    const mobile = useMobileSheet()
    const [goal, setGoal] = useState(initialGoal?.slice(0, 4000) ?? '')
    const [sourceOverride, setSourceOverride] = useState<string>()
    const [template, setTemplate] = useState<WorkPlanInput['template']>('feature')
    const [draft, setDraft] = useState<{ input: WorkPlanInput; nodes: TeamDraftNode[] } | null>(null)
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
    const [error, setError] = useState<string | null>(null)
    const goalRef = useRef<HTMLTextAreaElement>(null)
    const planHeadingRef = useRef<HTMLHeadingElement>(null)
    const shouldFocusPlan = useRef(false)
    const requestIds = useRef(new Map<string, string>())
    const pending = useRef<'plan' | 'launch' | null>(null)
    const source = sourceOverride ?? initialSourceId ?? options[0]?.id ?? ''
    // Starting a planning turn also inserts a newer session into the list.
    // Do not let a background reorder change the project under the user's goal.
    useEffect(() => {
        if (visible && !result && source && sourceOverride === undefined && !sessionsLoading) setSourceOverride(source)
    }, [source, sourceOverride, sessionsLoading, visible, result])
    const sourceOption = options.find((option) => option.id === source)
    const catalog = useCodexModels({ api, machineId: sourceOption?.metadata?.machineId, enabled: visible && !result })
    const planner = availableWorker({
        model: template === 'economy' ? BUILD_MODEL : PLAN_MODEL,
        effort: template === 'economy' ? 'medium' : 'high',
        readOnly: true
    }, catalog.models)
    const busy = plan.isPending || create.isPending
    const inputsReady = Boolean(sourceOption && goal.trim())
    const draftCurrent = draft && draft.input.sourceSessionId === source && draft.input.goal === goal.trim()
        && draft.input.template === template
    const unknownWorker = draftCurrent && catalog.models.length && draft.nodes.some((node) => {
        const model = catalog.models.find(({ id }) => id === node.worker.model.trim())
        return !model || !modelEfforts(model).includes(node.worker.effort)
    })

    useEffect(() => {
        if (!visible || !draft || !shouldFocusPlan.current || !planHeadingRef.current) return
        shouldFocusPlan.current = false
        planHeadingRef.current.focus()
    }, [draft, visible])

    function update(nodes: TeamDraftNode[]) {
        setDraft((previous) => previous ? { ...previous, nodes } : null)
        setError(null)
        create.reset()
    }

    function prepare(nextTemplate = template): WorkPlanInput | null {
        setError(null)
        plan.reset()
        setTemplate(nextTemplate)
        if (!goal.trim()) goalRef.current?.focus()
        if (!inputsReady) return null
        return { sourceSessionId: source, goal: goal.trim(), template: nextTemplate, locale }
    }

    function showDraft(input: WorkPlanInput, nodes: TeamDraftNode[]) {
        create.reset()
        shouldFocusPlan.current = true
        setDraft({ input, nodes })
        setExpanded(new Set())
    }

    function useTemplate(nextTemplate = template) {
        if (pending.current) return
        const input = prepare(nextTemplate)
        if (input) showDraft(input, toTeamDraft(buildTemplatePlan(nextTemplate, input.goal, t, catalog.models), source))
    }

    async function askAi() {
        if (pending.current) return
        const input = prepare()
        if (!input) return
        pending.current = 'plan'
        try {
            const { model, effort } = planner
            const { nodes } = await plan.mutateAsync({ ...input, planner: { model, effort } })
            showDraft(input, toTeamDraft(nodes.map(node => ({
                ...node, worker: availableWorker(node.worker, catalog.models)
            })), input.sourceSessionId))
        } catch {
            // The planner mutation explains why no draft was created.
        } finally {
            pending.current = null
        }
    }

    async function launch() {
        if (!draft || !draftCurrent || !sourceOption || pending.current || unknownWorker) return
        if (draft.nodes.length > maxAgents) {
            setError('workbench.team.tooMany')
            return
        }
        const validation = validateTeamDraft(draft.nodes, source)
        if (!validation.nodes) {
            setError(validation.error === 'worker' ? 'workbench.team.invalidWorker' : validation.error === 'fields'
                ? 'workbench.team.invalidFields' : `workbench.tasks.invalid.${validation.error}`)
            return
        }
        const contracts = draft.nodes.map(({ acceptance }) => {
            if (!acceptance?.criteria.trim() && !acceptance?.deliverables.trim()) return null
            return WorkAcceptanceSchema.safeParse(acceptance)
        })
        if (contracts.some(contract => contract && !contract.success)) {
            setError('evidence')
            return
        }
        const nodes = validation.nodes.map((node, index) => {
            const contract = contracts[index]
            return contract?.success ? { ...node, acceptance: contract.data } : node
        })
        const batchTitle = draft.input.goal.replace(/\s+/g, ' ').slice(0, 160)
        const fingerprint = JSON.stringify([batchTitle, nodes])
        // A timeout does not tell us whether the Hub accepted the plan.
        const requestId = requestIds.current.get(fingerprint) ?? randomId()
        requestIds.current.set(fingerprint, requestId)
        pending.current = 'launch'
        setError(null)
        try {
            const { tasks } = await create.mutateAsync({ requestId, batchTitle, nodes })
            requestIds.current.delete(fingerprint)
            setDraft(null)
            if (tasks[0]) {
                setGoal(initialGoal?.slice(0, 4000) ?? '')
                setSourceOverride(undefined)
                setTemplate('feature')
                onLaunch(tasks[0].id)
            }
        } catch {
            // Keep the draft and request ID; the same plan is safe to submit again.
        } finally {
            pending.current = null
        }
    }

    return (
        <BottomDrawer open={visible} onOpenChange={open => {
            if (pending.current !== 'launch') onOpenChange(open)
        }} title={t(result ? 'workbench.team.runs' : 'workbench.home.new')}
            inputDialog={mobile} fixedHeight={!mobile} busy={create.isPending}>
            {result ?? (
                <div className="grid min-w-0 gap-5">
                    <section className="grid min-w-0 gap-4">
                        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                            {t('workbench.team.goal')}
                            <textarea ref={goalRef} className={`${fieldClass} min-h-24 resize-y`} rows={3} maxLength={4000}
                                value={goal} disabled={busy} placeholder={t('workbench.team.goalPlaceholder')}
                                onChange={(event) => { setGoal(event.currentTarget.value); setError(null) }} />
                        </label>
                        <WorkSessionSelect label={t('workbench.team.source')} options={options} value={source} disabled={busy || sessionsLoading}
                            onChange={(id) => { setSourceOverride(id); setError(null) }} />
                        {sessionsError ? <WorkError operation="sessions" /> : null}
                        {!sourceOption && !sessionsError ? (
                            <p className={hintClass}>{t(sessionsLoading ? 'workbench.loading' : options.length ? 'workbench.team.chooseSource' : 'workbench.team.noSource')}</p>
                        ) : null}
                        <div role="group" aria-label={t('workbench.team.templates')} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {TEAM_TEMPLATES.map((item) => {
                                const Icon = templateIcons[item]
                                return (
                                    <Button key={item} type="button" variant={template === item ? 'secondary' : 'outline'}
                                        className={`h-auto min-h-11 min-w-0 justify-start gap-2 whitespace-normal px-2 py-2 text-start leading-tight ${template === item ? 'border border-[var(--app-link)]' : ''}`}
                                        aria-pressed={template === item} disabled={busy} onClick={() => useTemplate(item)}>
                                        <Icon size={16} className="shrink-0" aria-hidden="true" />
                                        {t(`workbench.team.template.${item}`)}
                                    </Button>
                                )
                            })}
                        </div>
                        {plan.isError ? <WorkError operation="plan" error={plan.error} /> : null}
                        <div className="grid gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                                <Button type="button" variant="outline" className={buttonClass} disabled={busy || !inputsReady} onClick={() => useTemplate()}>
                                    {t('workbench.team.useTemplate')}
                                </Button>
                                <Button type="button" className={buttonClass} disabled={busy || !inputsReady || catalog.isLoading} onClick={() => void askAi()}>
                                    <Sparkles size={15} aria-hidden="true" />
                                    {t(plan.isPending ? 'workbench.team.planning' : 'workbench.team.askAi')}
                                </Button>
                            </div>
                            <p className="text-xs text-[var(--app-hint)]">{t('workbench.team.aiCost')}</p>
                        </div>
                    </section>
                    {draft ? (
                        <section className="grid min-w-0 gap-3 border-t border-[var(--app-border)] pt-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h2 ref={planHeadingRef} tabIndex={-1} className="text-base font-semibold">{t('workbench.team.plan')}</h2>
                                <span className="text-xs font-medium text-[var(--app-hint)]">{t('workbench.team.notStarted')}</span>
                            </div>
                            {!draftCurrent ? <p role="status" className="rounded-lg bg-[var(--app-badge-warning-bg)] p-3 text-sm text-[var(--app-badge-warning-text)]">{t('workbench.team.staleDraft')}</p> : null}
                            <TeamPlanFields nodes={draft.nodes} models={catalog.models} sourceId={draft.input.sourceSessionId} disabled={busy || !draftCurrent}
                                expanded={expanded} onToggle={(id, open) => setExpanded((previous) => {
                                    if (previous.has(id) === open) return previous
                                    const next = new Set(previous)
                                    if (open) next.add(id)
                                    else next.delete(id)
                                    return next
                                })} onChange={update} />
                            <div className="grid gap-2 border-t border-[var(--app-border)] pt-3">
                                <p className={hintClass}>{t('workbench.team.resultFlow')}</p>
                                {unknownWorker && !catalog.isLoading ? (
                                    <p role="alert" className={invalidFields}>{t('workbench.team.unavailableModel')}</p>
                                ) : null}
                                {error ? <p role="alert" className={invalidFields}>{error === 'evidence' ? evidenceCopy(locale).required : t(error)}</p> : null}
                                {create.isError ? <WorkError operation="launch" error={create.error} /> : null}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <Button type="button" variant="outline" className={buttonClass} disabled={busy}
                                        onClick={() => { setDraft(null); setError(null); create.reset() }}>
                                        {t('workbench.team.discard')}
                                    </Button>
                                    <Button type="button" className={buttonClass} disabled={busy || !draftCurrent || !sourceOption || Boolean(unknownWorker)}
                                        onClick={() => void launch()}>
                                        <Play size={15} aria-hidden="true" />
                                        {t(create.isPending ? 'workbench.team.starting' : 'workbench.team.start', { n: draft.nodes.length })}
                                    </Button>
                                </div>
                            </div>
                        </section>
                    ) : null}
                </div>
            )}
        </BottomDrawer>
    )
}

function TeamPlanFields({ nodes, models, sourceId, disabled, expanded, onToggle, onChange }: {
    nodes: TeamDraftNode[]
    models: CodexModelSummary[]
    sourceId: string
    disabled: boolean
    expanded: ReadonlySet<string>
    onToggle: (id: string, open: boolean) => void
    onChange: (nodes: TeamDraftNode[]) => void
}) {
    const { t } = useTranslation()
    const stages = teamPlanStages(nodes)
    const byId = new Map(nodes.map((node) => [node.id, node]))
    function updateNode(id: string, changes: Partial<TeamDraftNode>) {
        onChange(nodes.map((node) => node.id === id ? { ...node, ...changes } : node))
    }
    function removeNode(id: string) {
        onChange(nodes.filter((node) => node.id !== id).map((node) => ({
            ...node, dependencies: node.dependencies.filter((dependency) => dependency !== id)
        })))
    }
    function title(node: TeamPlanDraftNode) {
        return node.key.trim() || t('workbench.tasks.node', { n: nodes.indexOf(node) + 1 })
    }

    return (
        <div className="grid min-w-0 gap-4">
            {!stages ? <p role="alert" className={invalidFields}>{t('workbench.team.invalidDependencies')}</p> : null}
            {(stages ?? [nodes]).map((row, index) => (
                <div key={index} className="grid gap-2 border-s-2 border-[var(--app-link)]/30 ps-3">
                    {stages && nodes.length > 1 ? (
                        <h3 className="text-xs font-semibold text-[var(--app-hint)]">
                            {t(row.length > 1 ? 'workbench.team.parallelStage' : 'workbench.team.stage', { n: index + 1 })}
                        </h3>
                    ) : null}
                    {row.map((item) => {
                        const node = byId.get(item.id)!
                        const selectedModel = models.find(({ id }) => id === node.worker.model)
                        const efforts = modelEfforts(selectedModel)
                        const dependencies = node.dependencies.map((id) => byId.get(id)).flatMap((item) => item ? [title(item)] : [])
                        return (
                            <details key={node.id} open={expanded.has(node.id)}
                                onToggle={(event) => onToggle(node.id, event.currentTarget.open)}
                                className="group min-w-0 rounded-xl border border-[var(--app-border)]">
                                <summary className="flex min-h-11 cursor-pointer list-none items-start justify-between gap-2 rounded-xl px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-[var(--app-link)] [&::-webkit-details-marker]:hidden">
                                    <span className="grid min-w-0 gap-1 text-sm">
                                        <span className="font-semibold [overflow-wrap:anywhere]">{title(node)}</span>
                                        <span className="text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">
                                            {node.worker.model || '—'} · {t(`workbench.team.effort.${node.worker.effort}`)} · {t(node.worker.readOnly ? 'workbench.team.readOnly' : 'workbench.team.write')}
                                        </span>
                                        {dependencies.length ? <span className="text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{t('workbench.tasks.after', { names: dependencies.join(', ') })}</span> : null}
                                        {node.approvalRequired ? (
                                            <span className="inline-flex items-center gap-1 text-xs text-[var(--app-badge-warning-text)]">
                                                <LockKeyhole size={12} aria-hidden="true" />{t('workbench.team.gate')}
                                            </span>
                                        ) : null}
                                    </span>
                                    <ChevronDown size={16} className="mt-0.5 shrink-0 text-[var(--app-hint)] group-open:rotate-180" aria-hidden="true" />
                                </summary>
                                <fieldset disabled={disabled} className="grid min-w-0 gap-3 border-t border-[var(--app-border)] px-3 py-3">
                                    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                        {t('workbench.tasks.name')}
                                        <input className={fieldClass} value={node.key} maxLength={64}
                                            onChange={(event) => updateNode(node.id, { key: event.currentTarget.value })} />
                                    </label>
                                    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                        {t('workbench.tasks.prompt')}
                                        <textarea className={`${fieldClass} resize-y`} value={node.prompt} maxLength={8000} rows={4}
                                            onChange={(event) => updateNode(node.id, { prompt: event.currentTarget.value })} />
                                    </label>
                                    <EvidenceContractFields value={node.acceptance}
                                        onChange={acceptance => updateNode(node.id, { acceptance })} />
                                    <div className="grid min-w-0 gap-3 sm:grid-cols-[2fr_1fr]">
                                        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                            {t('workbench.team.model')}
                                            {models.length ? (
                                                <select className={fieldClass} value={node.worker.model}
                                                    onChange={(event) => updateNode(node.id, {
                                                        worker: availableWorker({ ...node.worker, model: event.currentTarget.value }, models)
                                                    })}>
                                                    {!selectedModel ? <option value={node.worker.model} disabled>{node.worker.model || '—'}</option> : null}
                                                    {models.map((model) => <option key={model.id} value={model.id}>{model.displayName || model.id}</option>)}
                                                </select>
                                            ) : (
                                                <input className={fieldClass} autoCapitalize="none" spellCheck={false} value={node.worker.model} maxLength={128}
                                                    onChange={(event) => updateNode(node.id, { worker: { ...node.worker, model: event.currentTarget.value } })} />
                                            )}
                                        </label>
                                        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                            {t('workbench.team.effort')}
                                            <select className={fieldClass} value={node.worker.effort}
                                                onChange={(event) => {
                                                    const effort = TEAM_EFFORTS.find((option) => option === event.currentTarget.value)
                                                    if (effort) updateNode(node.id, { worker: { ...node.worker, effort } })
                                                }}>
                                                {!efforts.includes(node.worker.effort) ? <option value={node.worker.effort} disabled>{t(`workbench.team.effort.${node.worker.effort}`)}</option> : null}
                                                {efforts.map((effort) => <option key={effort} value={effort}>{t(`workbench.team.effort.${effort}`)}</option>)}
                                            </select>
                                        </label>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-x-4 text-sm">
                                        <label className="flex min-h-10 items-center gap-2">
                                            <input type="checkbox" className={checkboxClass} checked={node.worker.readOnly}
                                                onChange={(event) => updateNode(node.id, { worker: { ...node.worker, readOnly: event.currentTarget.checked } })} />
                                            {t('workbench.team.readOnly')}
                                        </label>
                                        <label className="flex min-h-10 items-center gap-2">
                                            <input type="checkbox" className={checkboxClass} checked={node.approvalRequired}
                                                onChange={(event) => updateNode(node.id, { approvalRequired: event.currentTarget.checked })} />
                                            {t('workbench.team.gate')}
                                        </label>
                                    </div>
                                    {nodes.length > 1 ? (
                                        <fieldset className="grid min-w-0 gap-1">
                                            <legend className="text-sm font-medium">{t('workbench.tasks.dependencies')}</legend>
                                            <div className="flex flex-wrap gap-2 pt-1">
                                                {nodes.filter(({ id }) => id !== node.id).map((dependency) => (
                                                    <label key={dependency.id} className="flex min-h-10 items-center gap-2 rounded-lg border border-[var(--app-border)] px-2 text-sm [overflow-wrap:anywhere]">
                                                        <input type="checkbox" className={checkboxClass} checked={node.dependencies.includes(dependency.id)}
                                                            onChange={(event) => updateNode(node.id, { dependencies: event.currentTarget.checked
                                                                ? [...node.dependencies, dependency.id] : node.dependencies.filter((id) => id !== dependency.id) })} />
                                                        {title(dependency)}
                                                    </label>
                                                ))}
                                            </div>
                                        </fieldset>
                                    ) : null}
                                    {node.dependencies.some((id) => !byId.has(id)) ? (
                                        <Button type="button" variant="outline" className="justify-self-start"
                                            onClick={() => updateNode(node.id, { dependencies: node.dependencies.filter((id) => byId.has(id)) })}>
                                            {t('workbench.team.clearBrokenDependencies')}
                                        </Button>
                                    ) : null}
                                    {nodes.length > 1 ? (
                                        <Button type="button" variant="outline" className="min-h-10 gap-2 justify-self-end"
                                            onClick={() => removeNode(node.id)}><X size={15} aria-hidden="true" />{t('workbench.team.removeStep')}</Button>
                                    ) : null}
                                </fieldset>
                            </details>
                        )
                    })}
                </div>
            ))}
            <Button type="button" variant="outline" className={`${buttonClass} justify-self-start`} disabled={disabled || nodes.length >= maxAgents}
                onClick={() => onChange([...nodes, {
                    id: randomId(), sessionId: sourceId, key: '', prompt: '', dependencies: [], approvalRequired: false,
                    worker: availableWorker({ model: BUILD_MODEL, effort: 'high', readOnly: true }, models)
                }])}>
                <Plus size={16} aria-hidden="true" />{t('workbench.team.addStep')}
            </Button>
        </div>
    )
}
