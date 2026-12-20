import { WorkWorkerSchema, type CreateWorkTasks, type WorkPlanInput, type WorkPlanNode } from '@hapi/protocol/schemas'
import type { CodexModelSummary } from '@/types/api'
import type { I18nContextValue } from '@/lib/use-translation'
import { validateWorkNodes, type WorkNodeDraft } from '@/lib/workbench'

export const TEAM_TEMPLATES = ['feature', 'bug', 'review', 'economy'] as const satisfies WorkPlanInput['template'][]
export const TEAM_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const satisfies WorkPlanNode['worker']['effort'][]
export const PLAN_MODEL = 'gpt-6.3-astra'
export const BUILD_MODEL = 'gpt-6.2-sol'

type Worker = WorkPlanNode['worker']
type Role = 'design' | 'implement' | 'verify' | 'diagnose' | 'regression' | 'review' | 'testReview' | 'summary' | 'economy'
type Step = [role: Role, after: Role[], worker: Worker, approvalRequired?: boolean]
const design: Worker = { model: PLAN_MODEL, effort: 'high', readOnly: true }
const build: Worker = { model: BUILD_MODEL, effort: 'high', readOnly: false }
const verify: Worker = { model: BUILD_MODEL, effort: 'medium', readOnly: true }
const steps: Record<WorkPlanInput['template'], Step[]> = {
    feature: [['design', [], design], ['implement', ['design'], build, true], ['verify', ['implement'], verify]],
    bug: [['diagnose', [], design], ['implement', ['diagnose'], build, true], ['regression', ['implement'], verify]],
    review: [['review', [], design], ['testReview', [], verify], ['summary', ['review', 'testReview'], design]],
    economy: [['economy', [], { ...build, effort: 'low' }]]
}

export function modelEfforts(model?: CodexModelSummary): readonly Worker['effort'][] {
    const supported = model?.supportedReasoningEfforts?.filter((effort): effort is Worker['effort'] =>
        TEAM_EFFORTS.some((choice) => choice === effort))
    return supported?.length ? supported : TEAM_EFFORTS
}

export function availableWorker(worker: Worker, models: readonly CodexModelSummary[]): Worker {
    if (!models.length) return worker
    const model = models.find(({ id }) => id === worker.model) ?? models.find(({ isDefault }) => isDefault) ?? models[0]
    const efforts = modelEfforts(model)
    const effort = efforts.includes(worker.effort) ? worker.effort
        : efforts.find((option) => option === model.defaultReasoningEffort) ?? efforts[0]
    return { ...worker, model: model.id, effort }
}

export function buildTemplatePlan(
    template: WorkPlanInput['template'],
    goal: string,
    t: I18nContextValue['t'],
    models: readonly CodexModelSummary[] = []
): WorkPlanNode[] {
    const keyFor = (role: Role) => t(`workbench.team.role.${role}`)
    return steps[template].map(([role, after, worker, approvalRequired = false]) => ({
        key: keyFor(role),
        dependsOn: after.map(keyFor),
        worker: availableWorker(worker, models),
        approvalRequired,
        prompt: `${t('workbench.team.goal')}: ${goal.trim()}\n\n${t(`workbench.team.instruction.${role}`)}`
    }))
}

export type TeamPlanDraftNode = WorkNodeDraft & Pick<WorkPlanNode, 'worker' | 'approvalRequired'>

export function toTeamDraft(nodes: WorkPlanNode[], sourceId: string): TeamPlanDraftNode[] {
    return nodes.map(({ key, prompt, worker, approvalRequired, dependsOn }, index) => ({
        key, prompt, worker, approvalRequired,
        id: String(index + 1),
        sessionId: sourceId,
        dependencies: dependsOn.map((dependency) => {
            const position = nodes.findIndex((node) => node.key === dependency)
            // Preserve malformed references for validation instead of silently dropping them.
            return position < 0 ? `missing:${dependency}` : String(position + 1)
        })
    }))
}

export function validateTeamDraft(draft: TeamPlanDraftNode[], sourceId: string):
    | { nodes: CreateWorkTasks['nodes']; error?: never }
    | { nodes?: never; error: 'fields' | 'duplicates' | 'cycle' | 'worker' } {
    const base = validateWorkNodes(draft, new Set([sourceId]))
    if (!base.nodes) return base
    const workers = draft.map((node) => WorkWorkerSchema.safeParse(node.worker))
    if (!workers.every((worker) => worker.success)) return { error: 'worker' }
    return {
        nodes: base.nodes.map((node, index) => ({
            ...node,
            worker: workers[index].data,
            approvalRequired: draft[index].approvalRequired
        }))
    }
}

// A row is a parallel stage only when all members' dependencies are in earlier rows.
export function teamPlanStages(draft: TeamPlanDraftNode[]): TeamPlanDraftNode[][] | null {
    const byId = new Map(draft.map((node) => [node.id, node]))
    const stageById = new Map<string, number>()
    function place(id: string, path: Set<string>): number {
        const known = stageById.get(id)
        if (known !== undefined) return known
        const node = byId.get(id)
        if (!node || path.has(id)) return -1
        path.add(id)
        const previous = node.dependencies.map((dependency) => place(dependency, path))
        path.delete(id)
        if (previous.includes(-1)) return -1
        const stage = 1 + Math.max(-1, ...previous)
        stageById.set(id, stage)
        return stage
    }
    const stages: TeamPlanDraftNode[][] = []
    for (const node of draft) {
        const stage = place(node.id, new Set())
        if (stage < 0) return null
        const row = stages[stage] ?? (stages[stage] = [])
        row.push(node)
    }
    return stages
}
