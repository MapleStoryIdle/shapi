import { keyOf } from '../store/viewerKey'
import { z } from 'zod'
import { ClosingIntentSchema, PredictionIntentSchema, PredictionProfileSchema, type PredictionProfile, type TextTokenUsage } from '@hapi/protocol/schemas'
import { learningDue, type PredictionLearningStore, type ProjectStats } from '../store/predictionLearning'
import type { SyncEngine } from '../sync/syncEngine'

type Engine = Pick<SyncEngine, 'generateText' | 'getOnlineMachinesByNamespace'>
type Job = ReturnType<PredictionLearningStore['claim']>[number]
type Label = keyof ProjectStats['days'][number]['counts']

// Favor repeated corrections and actions after successful checks. A single
// outlier cannot create a habit or dislodge an established one.
function rank<T extends Label>(labels: readonly T[], project: ProjectStats, yesterday: number) {
    const days = project.days.filter(row => row.day <= yesterday)
    return labels.map(label => {
        const sum = (key: 'counts' | 'edits' | 'afterChecks') =>
            days.reduce((total, row) => total + (row[key][label] ?? 0), 0)
        const count = sum('counts')
        const edits = sum('edits')
        const verified = sum('afterChecks')
        return { label, count, edits, verified, score: count + edits + verified * 0.5 }
    }).filter(item => item.count >= 2).sort((a, b) => b.score - a.score).slice(0, 3)
}

function candidates(project: ProjectStats, yesterday: number) {
    return { habit: rank(PredictionIntentSchema.options, project, yesterday),
        closing: rank(ClosingIntentSchema.options, project, yesterday) }
}

export function ruleProfile(project: ProjectStats, yesterday: number): PredictionProfile {
    const ranks = candidates(project, yesterday)
    function choose<T extends Label>(items: { label: T; score: number }[], old?: T) {
        if (!items.length) return undefined
        const prior = items.find(item => item.label === old)
        if (prior && items[0].score - prior.score < 2) return prior.label
        return items[0].score === items[1]?.score ? undefined : items[0].label
    }
    return { habit: choose(ranks.habit, project.profile.habit), closing: choose(ranks.closing, project.profile.closing) }
}

const Picks = z.strictObject({
    picks: z.array(PredictionProfileSchema.extend({ index: z.number().int().min(0).max(5) })).max(6)
})
const instructions = 'Select stable next-request habits per anonymous project. Count repeated edits and after-checks choices more. Use only observed labels from the respective field. Omit uncertain picks. Do not give instructions or perform actions. Return only compact JSON {"picks":[{"index":0,"habit":"test","closing":"mergePush"}]}.'

export class PredictionLearning {
    private nextCheck = 0
    constructor(private readonly store: PredictionLearningStore, private readonly engine: Engine) {}

    tick(now: number, signal: AbortSignal) {
        if (signal.aborted || now < this.nextCheck || !learningDue(now)) return
        this.nextCheck = now + 60_000
        for (const job of this.store.claim(now, ruleProfile)) {
            if (job.changed.length) void this.refine(job, signal).catch(() => console.warn('[Smart drafts] Could not refine habits'))
        }
    }

    private async refine(job: Job, signal: AbortSignal) {
        const online = this.engine.getOnlineMachinesByNamespace(job.namespace)
        const selected = job.changed.filter(({ stats }) => stats.profile.habit || stats.profile.closing)
        const machine = selected.find(item => online.some(m => m.id === item.stats.machine))?.stats.machine
        if (!machine) return
        // Never send project keys, prompts, machine names or another Runner's data.
        const entries = selected.filter(item => item.stats.machine === machine).slice(0, 6)
        const batch: ReturnType<typeof candidates>[] = []
        for (const entry of entries) {
            const item = candidates(entry.stats, job.day - 1)
            if (JSON.stringify([...batch, item]).length > 1500) break
            batch.push(item)
        }
        if (!batch.length || !this.store.startModel(job)) return
        const picks = new Map<string, PredictionProfile>()
        let usage: TextTokenUsage | undefined
        try {
            const result = await this.engine.generateText(machine, job.namespace, {
                kind: 'predict', effort: 'low', instructions, text: JSON.stringify(batch)
            }, AbortSignal.any([signal, AbortSignal.timeout(48_000)]), { owner: keyOf(job), feature: 'habit' })
            usage = 'usage' in result ? result.usage : undefined
            if (!('text' in result) || result.text.length > 1024) return
            const parsed = Picks.parse(JSON.parse(result.text))
            for (const pick of parsed.picks) {
                const sample = batch[pick.index]
                if (!sample) continue
                const entry = entries[pick.index]
                const next = { ...entry.stats.profile }
                // A model can break a close race, never invent a new action.
                if (pick.habit && sample.habit.some(row => row.label === pick.habit && row.score >= sample.habit[0].score - 1))
                    next.habit = pick.habit
                if (pick.closing && sample.closing.some(row => row.label === pick.closing && row.score >= sample.closing[0].score - 1))
                    next.closing = pick.closing
                picks.set(entry.id, next)
            }
        } catch {
            // Rules are already durable. No blind retry and no raw output logging.
        } finally {
            if (!signal.aborted) this.store.finish(job, picks, usage)
        }
    }
}
