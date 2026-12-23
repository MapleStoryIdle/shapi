import { chooseScene, scenarioLimits as limits, type Facts, type GrowthItem, type MemoryContext } from '@hapi/protocol/schemas'
import { matchesScope } from './memoryScope'

// Only verified roots are eligible for aggregation. Paths are not evidence of independence.
export function evidenceUnit(ctx: MemoryContext, verifiedRootGroup?: string) {
    if (ctx.uncertain) return
    if (ctx.root && ctx.repository) return 'repo:' + ctx.repository
    return verifiedRootGroup ? 'root:' + verifiedRootGroup : undefined
}

export type Example = {
    owner: string; unit: string; family: string; day: number; vote: 'support' | 'oppose' | 'unknown'
}
type Tally = { days: Set<number>; support: number; total: number }
export function assess(owner: string, rows: readonly Example[], today: number) {
    const tasks = new Map<string, Example>()
    for (const row of rows) {
        if (row.owner !== owner || !row.unit || !row.family || row.vote === 'unknown' ||
            !Number.isSafeInteger(row.day) || today - row.day < 0 || today - row.day >= 30) continue
        const first = tasks.get(row.family)
        if (first && (first.unit !== row.unit || first.vote !== row.vote)) return 'conflict'
        if (!first || first.day > row.day) tasks.set(row.family, row)
    }
    const units = new Map<string, Tally>()
    for (const row of tasks.values()) {
        const tally = units.get(row.unit) ?? { days: new Set<number>(), total: 0, support: 0 }
        tally.days.add(row.day)
        tally.total++
        tally.support += Number(row.vote === 'support')
        units.set(row.unit, tally)
    }
    const stats = Array.from(units.values())
    if (stats.length < limits.minUnits || stats.some(u => u.days.size < 2 || u.total < 3)) return 'insufficient'
    const mean = stats.reduce((n, u) => n + u.support / u.total, 0) / stats.length
    return mean < 0.8 || stats.some(u => u.support * 3 < u.total * 2) ? 'split' : 'nominate'
}

export type Case = Pick<Example, 'owner' | 'unit' | 'family'> & {
    positive: boolean; baseline: 'correct' | 'miss' | 'wrong'; trial: 'correct' | 'miss' | 'wrong'
}
type Proposal = {
    owner: string; version: string; safe: boolean; now: number; cutoffDay: number
    training: readonly Example[]; holdout: readonly Case[]
    approval?: { owner: string; version: string; expires: number }
}
export function decideTrial(p: Proposal) {
    if (!p.safe) return 'blocked'
    const evidence = p.training.filter(task => task.owner === p.owner)
    const suitability = assess(p.owner, evidence, p.cutoffDay)
    if (suitability !== 'nominate') return suitability
    const trained = new Set(evidence.map(e => e.unit))
    const used = new Set(evidence.map(e => e.family))
    const counts = new Map<string, { positive: number; negative: number; delta: number }>()
    let wrong = false
    for (const c of p.holdout) {
        if (!c.family || !c.unit || c.owner !== p.owner || trained.has(c.unit) || used.has(c.family)) return 'invalid'
        used.add(c.family)
        const count = counts.get(c.unit) ?? { positive: 0, negative: 0, delta: 0 }
        if (!c.positive) {
            if (c.trial === 'miss' || c.baseline === 'miss') return 'invalid'
            count.negative++
        } else {
            count.positive++
            count.delta += Number(c.trial === 'correct') - Number(c.baseline === 'correct')
        }
        wrong ||= c.trial === 'wrong' && c.baseline !== 'wrong'
        counts.set(c.unit, count)
    }
    const results = Array.from(counts.values())
    if (results.length < 2 || results.some(r => r.positive < 10 || r.negative < 5)) return 'insufficient'
    if (wrong || results.some(r => r.delta < 0) || !results.some(r => r.delta > 0)) return 'reject'
    const a = p.approval
    return a && a.owner === p.owner && a.version === p.version && a.expires > p.now ? 'trial' : 'review'
}

export type Rule = {
    owner: string; slot: string; note: GrowthItem; source: 'manual' | 'learned'; value: string | null
    when: Facts; onlyUnits?: readonly string[]
}
export type Context = {
    owner: string; slot: string; machine: string; context: MemoryContext; now: number; facts: Facts
    allowed: ReadonlySet<string>; explicit?: boolean; verifiedRootGroup?: string
}

export function restrict<T extends { onlyUnits?: readonly string[] }>(rule: T, subset: readonly string[]) {
    const intersection = new Set(subset.filter(Boolean))
    return { ...rule, onlyUnits: rule.onlyUnits?.filter(unit => intersection.has(unit)) ?? [...intersection] }
}
const levels = { session: 4, directory: 3, project: 2, repository: 2, global: 1 }

export function resolveSlot(c: Context, rules: readonly Rule[]) {
    if (c.explicit) return 'base'
    if (c.context.uncertain) return 'unknown'
    const unit = evidenceUnit(c.context, c.verifiedRootGroup)
    const project = { machineId: c.machine, path: c.context.path }
    const choices = rules.flatMap(r => {
        const n = r.note
        if (r.owner !== c.owner || r.slot !== c.slot || !n.scope || n.state !== 'active' || n.candidate ||
            n.supersededById || n.useful === false || (n.validFrom ?? 0) > c.now ||
            Math.min(n.expiresAt ?? Infinity, n.validUntil ?? Infinity) <= c.now ||
            (r.onlyUnits && (!unit || !r.onlyUnits.includes(unit))) || !matchesScope(n, project, c.context)) return []
        return [{ value: r.value, when: r.when, level: levels[n.scope], manual: r.source === 'manual',
            depth: n.scope === 'directory' ? n.binding?.length ?? 0 : 0 }]
    })
    const out = chooseScene(choices, c.facts)
    if (out.reason !== 'selected') return out.reason
    const v = out.selected.value
    return v !== null && c.allowed.has(v) ? v : 'blocked'
}

// Only explicit topic keys have override semantics. Never infer conflicts from prose.
export function topicWinner(owner: string, machine: string, context: MemoryContext, now: number, notes: GrowthItem[]) {
    const slot = 'note'
    const allowed = new Set(notes.map(n => n.id))
    const choice = resolveSlot({ owner, machine, context, now, slot, allowed, facts: {} },
        notes.map(note => ({ owner, slot, note, when: {}, value: note.id,
            source: note.source === 'manual' ? 'manual' : 'learned' })))
    return allowed.has(choice) ? choice : undefined
}

type Fence = { owner: string; epoch: number; binding: string; catalog: number; enabled: boolean; until: number }
export function reusable(a: Fence, b: Fence, now: number) {
    return a.enabled && b.enabled && a.owner === b.owner && a.epoch === b.epoch && a.binding === b.binding
        && a.catalog === b.catalog && Math.min(a.until, b.until) > now
}

type Interval = readonly [number, number]
export type Window = {
    minUnitsPerArm: number; unknownRate: number; completion: Interval; savedCalls: Interval; noSafetyRegression: boolean
}
export function classify(w: Window) {
    if (!w.noSafetyRegression) return 'harm'
    const [lower, upper] = w.completion
    const [minSaved, maxSaved] = w.savedCalls
    if (![lower, upper, minSaved, maxSaved, w.minUnitsPerArm, w.unknownRate].every(Number.isFinite)
        || lower > upper || minSaved > maxSaved || lower < -100 || upper > 100 ||
        w.minUnitsPerArm < limits.minArms || w.unknownRate < 0 || w.unknownRate > 0.1) return 'unknown'
    if (upper < -2) return 'harm'
    if (lower > 2 || (lower >= -2 && minSaved >= 10)) return 'gain'
    return lower >= -2 && upper <= 2 && maxSaved < 10 ? 'low' : 'unknown'
}
type Trend = ReturnType<typeof classify>
export type Health = {
    idleDays: number; windows: readonly [Trend, Trend]; removed?: boolean; blocked?: boolean; stale?: boolean
    pinned?: boolean; trialFailure?: boolean; provenSubset?: boolean
}
export function lifecycle(h: Health) {
    if (h.removed) return 'erase'
    if (h.blocked) return 'suspend'
    if (h.stale) return 'revalidate'
    if (h.trialFailure) return 'rollback'
    if (h.windows[1] === 'harm') return h.provenSubset ? 'narrow' : 'rollback'
    if (h.pinned) return 'keep'
    if (h.idleDays >= limits.archiveDays) return 'archive'
    if (h.windows.every(w => w === 'low')) return h.provenSubset ? 'narrow' : 'pause'
    return h.idleDays >= limits.coolDays ? 'cool' : 'keep'
}
