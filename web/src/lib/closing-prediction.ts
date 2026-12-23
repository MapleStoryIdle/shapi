import { closingIntent, forbidsClosing } from '@hapi/protocol'
import {
    ClosingIntentSchema, pipelineIsFinal, type ClosingCounts, type ClosingIntent, type ClosingPhase,
    type PipelinePush, type PredictionSettings, type PromptPredictionInput
} from '@hapi/protocol/schemas'
import type { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import type { I18nContextValue } from '@/lib/use-translation'
import type { Candidate } from './prompt-prediction'

type History = NonNullable<PredictionSettings['history'][string]['closing']>
type Git = Pick<ReturnType<typeof useMachineGitBranch>, 'branch' | 'isDirty' | 'tracking' | 'conflicted' | 'repositoryState'>
type Step = ClosingIntent | 'reviewPlan' | 'test' | 'watch' | 'checkCi' | 'verifyDeploy' | 'sync' | 'diagnoseChecks'

function today() {
    const d = new Date()
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
}

export function recentClosingDays(history: History): History {
    const day = today()
    return history.filter(row => row.day > day - 7 && row.day <= day)
}

export function addClosingSample(history: History = [], intent: ClosingIntent): History {
    const day = today()
    const counts = history.find(row => row.day === day)?.counts ?? {}
    return [...history.filter(row => row.day > day - 7 && row.day < day),
        { day, counts: { ...counts, [intent]: (counts[intent] ?? 0) + 1 } }]
}

// Never fall back to a different project's release habits or feed these
// counters into the workspace-wide model preferences.
export function closingHabit(history?: History): ClosingIntent | undefined {
    if (!history?.length) return
    const totals: ClosingCounts = {}
    for (const row of recentClosingDays(history)) {
        for (const intent of ClosingIntentSchema.options) {
            totals[intent] = (totals[intent] ?? 0) + (row.counts[intent] ?? 0)
        }
    }
    const score = (key: ClosingIntent) => totals[key] ?? 0
    const [first, second] = [...ClosingIntentSchema.options].sort((a, b) => score(b) - score(a))
    return score(first) >= 2 && score(first) > score(second) ? first : undefined
}

const pendingDeployment = /(?:尚未|还未|还没|暂未|没有|未)(?:部署|发布|上线)|\bnot (?:yet )?(?:deployed|released|live)\b/i
const checksPassed = /(?:测试|验证|检查|构建).{0,12}(?:通过|成功)|\b(?:tests? passed|tests? passing|all checks passed)\b/i

export { nextDiagnostic } from '@hapi/protocol'

function isDeployment(intent?: ClosingIntent) {
    return intent === 'hybridDeploy' || intent === 'testDeploy' || intent === 'deploy'
}

// Use only the already bounded context. Never infer a deployment mode from
// assistant examples or save a one-off request as a project habit.
export function deploymentHint(context: PromptPredictionInput['context']): ClosingIntent | undefined {
    const reply = context.at(-1)
    if (reply?.role !== 'assistant' || !pendingDeployment.test(reply.text)) return
    for (let i = context.length - 2; i >= 0; i--) {
        const row = context[i]
        if (row.role !== 'user') continue
        const intent = closingIntent(row.text)
        if (intent) return isDeployment(intent) ? intent : undefined
    }
    return 'deploy'
}

export function closingPhase(context: PromptPredictionInput['context'], reported?: ClosingPhase): ClosingPhase | undefined {
    const last = context.at(-1)
    if (last?.role !== 'assistant' || reported === 'blocked') return
    const user = context.findLast(row => row.role === 'user')?.text ?? ''
    const reply = last.text.replace(/[*_]/g, '')
    if (forbidsClosing(user) || /(?:只|仅)(?:看|读|讨论|问|检查|审查|解释)|先不做|暂不做|只读|\b(?:read.only|review only)\b/i.test(user)
        || /(?:测试|验证|构建|编译|推送|部署|发布|合并)(?:仍|未|没有|没能|不|尚未)?(?:失败|通过不了|成功不了)|(?:测试|验证|构建)(?:未|没|不)通过|尚未完成|暂未完成|等待确认|需要你确认|\b(?:blocked|tests? failed|build failed|not implemented|awaiting confirmation)\b/i.test(reply)
        || /[?？]\s*$/.test(reply) || /(?:方案|分析|设计|规划)(?:已完成|如下)|尚未(?:开始|修改)|未改动代码/.test(reply)) return
    if (/(?:已(?:经)?(?:成功)?(?:部署|上线|发布)|部署完成|上线成功|发布成功)|\b(?:successfully deployed|now live)\b/i.test(reply)) return 'deployed'
    if (/(?:测试|验证|构建)\s*(?:(?:未|没有|没|不)通过|(?:有\s*)?[1-9]\d*\s*项?失败)/.test(reply)) return
    if (/(?:尚未|还未|暂未|没有|未)(?:执行|运行|进行|跑过?)?(?:测试|验证)|\b(?:not tested|tests? not run)\b/i.test(reply)) return 'changed'
    if (reported === 'deployed' || reported === 'ciRunning' || reported === 'ciPassed') return reported
    if (/(?:流水线|\bci\b).{0,10}(?:运行中|执行中|排队中|running|queued)/i.test(reply)) return 'ciRunning'
    if (/(?:流水线|\bci\b).{0,10}(?:已通过|成功|passed|succeeded)/i.test(reply)) return 'ciPassed'
    if (pendingDeployment.test(reply) && checksPassed.test(reply)) return 'verified'
    if (reported) return reported
    if (/已(?:经)?(?:提交并|合并并|成功)?推送|推送成功|\bpushed to\b/i.test(reply)) return 'pushed'
    if (/已提交(?:代码|到|，|。|但|，?尚未推送)|\bcommitted (?:locally|as)\b/i.test(reply)) return 'committed'
    const changed = /改好了?|已(?:经)?(?:完成|实现|修复|修改|改好)|实现完成|代码写完|功能完成|尚未(?:部署|上线|推送)|\b(?:implemented|fixed|changes (?:are )?complete)\b/i.test(reply)
    if (!changed) return
    return checksPassed.test(reply) ? 'verified' : 'changed'
}

function pipelineStep(git: Git, pushes: readonly PipelinePush[]): 'watch' | 'checkCi' | 'passed' | undefined {
    const oid = git.tracking?.oid
    if (!oid || !git.branch) return
    const push = pushes.findLast(item => item.git.sha === oid && item.git.branch === git.branch && item.runs.length)
    if (!push) return
    if (push.runs.some(run => run.status === 'failed' || run.status === 'unknown' || run.status === 'canceled')
        || push.blockedProviders.length) return 'checkCi'
    if (push.runs.some(run => !pipelineIsFinal(run.status))) return 'watch'
    return push.runs.some(run => run.status === 'success') ? 'passed' : 'checkCi'
}

export function closingStep(phase: ClosingPhase, git: Git, pushes: readonly PipelinePush[], habit?: ClosingIntent): Step | undefined {
    if (phase === 'blocked' || git.repositoryState === 'non-git') return
    if (phase === 'deployed') return 'verifyDeploy'
    if (git.conflicted || git.branch === 'detached' || git.tracking?.behind) return 'sync'
    if (phase === 'changed') return 'test'
    const ci = pipelineStep(git, pushes)
    if (ci && ci !== 'passed') return ci
    if (!ci && phase === 'ciRunning') return 'watch'
    const feature = !!git.branch && !/^(?:main|master|develop|dev|trunk|release|production|staging)$/i.test(git.branch)
    // Ahead is a property of the whole branch, not proof that this change
    // must be pushed before this project's normal deployment.
    if (isDeployment(habit) && (phase !== 'committed' || ci === 'passed')) return habit
    if (phase === 'committed' || git.tracking?.ahead) return 'push'
    if (phase === 'verified' && git.isDirty) return 'commitPush'
    if (feature && (habit === 'merge' || habit === 'mergePush')) return habit
    if (phase === 'ciPassed' || ci === 'passed') return feature ? 'mergePush' : 'testDeploy'
    if (phase === 'pushed') return feature ? 'mergePush' : 'checkCi'
    if (feature) return 'mergePush'
    if (git.repositoryState === 'git' && git.branch) return git.tracking?.upstream ? 'deploy' : 'push'
    return undefined
}

export function closingDraft(step: Step, habit: ClosingIntent | undefined, t: I18nContextValue['t']): Candidate {
    return {
        type: 'likely', text: t('prediction.close.' + step),
        reason: t(step === habit ? 'prediction.close.habit' : 'prediction.close.progress'),
        tips: [t('prediction.close.edit')]
    }
}
