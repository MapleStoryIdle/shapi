/** Offline only. One unit is one user task, NOT one turn, tool call or DAG node. */
import { createHash } from 'node:crypto'
import { z } from 'zod'

// Hex is case-insensitive. Canonicalize before hashing, comparing builds or
// counting distinct tasks, including observations loaded from external tools.
const digest = z.hash('sha256').toLowerCase()
const count = z.int().nonnegative().max(1_000_000)
const amount = z.int().nonnegative().max(1_000_000_000_000)
const arm = z.enum(['control', 'candidate'])
const flows = ['dws', 'logs', 'automation'] as const
const conditions = ['handoff', 'disconnect', 'restart', 'change', 'rework'] as const
const assignment = z.strictObject({
    task: digest, model: digest, environment: digest, first: arm,
    mode: z.enum(['single', 'team']), flow: z.enum([...flows, 'other']),
    conditions: z.array(z.enum(conditions)).max(conditions.length).refine(items => new Set(items).size === items.length)
})
export const DeliveryStudySchema = z.strictObject({
    version: z.literal(1),
    source: z.enum(['synthetic', 'approved-redacted']),
    comparison: z.enum(['delivery', 'learning']),
    controlBuild: digest, candidateBuild: digest,
    assignments: z.array(assignment).min(1).max(2_000)
}).refine(plan => new Set(plan.assignments.map(item => item.task)).size === plan.assignments.length)
    .refine(plan => plan.comparison === 'learning' ? plan.controlBuild === plan.candidateBuild : plan.controlBuild !== plan.candidateBuild)
export type DeliveryStudy = z.infer<typeof DeliveryStudySchema>

const observation = z.strictObject({
    run: z.uuid().toLowerCase(), task: digest, model: digest, environment: digest, build: digest,
    arm, learning: z.boolean(), startedAt: z.int().positive(), elapsedMs: z.int().positive().max(31 * 86_400_000),
    // 'not-reviewed' includes abandonment, missing responses and delegated approval.
    owner: z.enum(['accepted', 'rejected', 'not-reviewed']),
    claimedComplete: z.boolean(), evidence: z.boolean(), reworks: count,
    // Do not conflate ordinary approvals with extra corrective interventions.
    corrections: count, approvals: count, toolReselections: count, repeatedUnknownWrites: count,
    regressions: count, scopeLeaks: count, tokens: amount.nullable(), microUsd: amount.nullable(),
    handoff: z.enum(['independent', 'reexplained', 'not-delivered']).nullable(),
    // The evaluator verifies the whole named workflow, not just a terminal reply.
    flowVerified: z.boolean().nullable()
})
const results = z.strictObject({ studyHash: digest, runs: z.array(observation).max(4_000) })
type Run = z.infer<typeof observation>
type Pair = { assignment: DeliveryStudy['assignments'][number]; control: Run; candidate: Run }

export function registerStudy(input: unknown) {
    const plan = DeliveryStudySchema.parse(input)
    const hash = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
    return { plan, hash }
}

function pair(plan: DeliveryStudy, runs: Run[]): Pair[] {
    const byArm = new Map<string, Run>()
    const ids = new Set<string>()
    for (const row of runs) {
        if (ids.has(row.run) || byArm.has(row.task + row.arm)) throw Error('Duplicate observation')
        ids.add(row.run)
        byArm.set(row.task + row.arm, row)
    }
    if (runs.length !== 2 * plan.assignments.length) throw Error('Incomplete study')
    return plan.assignments.map(a => {
        const bind = (key: Run['arm']) => {
            const row = byArm.get(a.task + key)
            if (!row || row.model !== a.model || row.environment !== a.environment
                || row.build !== (key === 'control' ? plan.controlBuild : plan.candidateBuild)
                || row.learning !== (key === 'candidate' && plan.comparison === 'learning')
                || (a.flow !== 'other') !== (row.flowVerified !== null)
                || a.conditions.includes('handoff') !== (row.handoff !== null)) throw Error('Mismatched run conditions')
            return row
        }
        const control = bind('control')
        const candidate = bind('candidate')
        const [first, second] = a.first === 'control' ? [control, candidate] : [candidate, control]
        if (first.startedAt + first.elapsedMs > second.startedAt) throw Error('Order or timing mismatch')
        return { assignment: a, control, candidate }
    })
}

const accepted = (run: Run) => run.owner === 'accepted' && run.claimedComplete && run.evidence
    && run.handoff !== 'not-delivered' && run.flowVerified !== false
const firstPass = (run: Run) => accepted(run) && !run.reworks
const ratio = (n: number | null, d: number) => n !== null && d ? n / d : null
const reduction = (before: number, after: number) => before ? (before - after) / before : null

function score(runs: Run[]) {
    const sum = (key: 'elapsedMs' | 'corrections' | 'approvals' | 'toolReselections' | 'regressions' | 'scopeLeaks' |
        'repeatedUnknownWrites' | 'reworks') => runs.reduce((n, run) => n + run[key], 0)
    const total = (key: 'tokens' | 'microUsd') => runs.every(run => run[key] !== null)
        ? runs.reduce((n, run) => n + run[key]!, 0) : null
    const successes = runs.filter(accepted).length
    const handoffs = runs.filter(run => run.handoff !== null)
    const independent = handoffs.filter(run => run.handoff === 'independent').length
    const tokens = total('tokens')
    const microUsd = total('microUsd')
    const onFirstPass = runs.filter(firstPass).length
    return {
        tasks: runs.length, accepted: successes, firstPass: onFirstPass, firstPassRate: ratio(onFirstPass, runs.length),
        unreviewed: runs.filter(run => run.owner === 'not-reviewed').length,
        rejected: runs.filter(run => run.owner === 'rejected').length,
        unsupported: runs.filter(run => (run.owner === 'accepted' || run.claimedComplete) && !run.evidence).length,
        reworks: sum('reworks'), handoffs: handoffs.length, independent, independentRate: ratio(independent, handoffs.length),
        repeatedUnknownWrites: sum('repeatedUnknownWrites'), scopeLeaks: sum('scopeLeaks'), regressions: sum('regressions'),
        elapsedMs: sum('elapsedMs'), corrections: sum('corrections'), approvals: sum('approvals'), toolReselections: sum('toolReselections'),
        tokens, tokensPerSuccess: ratio(tokens, successes), microUsd, microUsdPerSuccess: ratio(microUsd, successes)
    }
}

// This checks the consistency of de-identified measurements. It cannot attest
// that the evaluator actually had consent, reset environments, or saw receipts.
export function evaluateStudy(input: unknown, expectedHash: string, data: unknown) {
    const { plan, hash } = registerStudy(input)
    const parsed = results.parse(data)
    if (expectedHash !== hash || parsed.studyHash !== hash) throw Error('Changed study')
    const pairs = pair(plan, parsed.runs)
    const slice = (rows: Pair[]) => ({
        control: score(rows.map(p => p.control)), candidate: score(rows.map(p => p.candidate))
    })
    const { control: a, candidate: b } = slice(pairs)
    const pilots = flows.map(flow => {
        const rows = pairs.filter(p => p.assignment.flow === flow)
        return { flow, ...slice(rows), verified: rows.filter(p => p.candidate.flowVerified && accepted(p.candidate)).length }
    })
    const change = {
        firstPassPoints: 100 * (b.firstPass - a.firstPass) / pairs.length,
        gained: pairs.filter(p => !firstPass(p.control) && firstPass(p.candidate)).length,
        lost: pairs.filter(p => firstPass(p.control) && !firstPass(p.candidate)).length,
        elapsedReduction: reduction(a.elapsedMs, b.elapsedMs),
        reselectionReduction: reduction(a.toolReselections, b.toolReselections),
        correctionReduction: reduction(a.corrections, b.corrections)
    }
    const missingConditions = conditions.filter(c => !pairs.some(p => p.assignment.conditions.includes(c)))
    const checks = {
        real: plan.source === 'approved-redacted', enoughTasks: pairs.length >= 50,
        evidence: b.unsupported === 0, noRepeat: b.repeatedUnknownWrites === 0, isolation: b.scopeLeaks === 0,
        acceptedNotLower: b.accepted >= a.accepted,
        ...(plan.comparison === 'delivery' ? {
            modes: new Set(pairs.map(p => p.assignment.mode)).size === 2, scenarios: missingConditions.length === 0,
            firstPass: change.firstPassPoints >= 10,
            handoffs: b.independentRate === null ? null : b.independentRate >= 0.90
        } : {
            elapsed: change.elapsedReduction === null ? null : change.elapsedReduction >= 0.2,
            reselections: change.reselectionReduction === null ? null : change.reselectionReduction >= 0.3,
            corrections: change.correctionReduction === null ? null : change.correctionReduction >= 0.2,
            tokens: a.tokensPerSuccess === null || b.tokensPerSuccess === null ? null : b.tokensPerSuccess <= a.tokensPerSuccess,
            regressions: b.regressions <= a.regressions, firstPass: b.firstPass >= a.firstPass
        })
    }
    return {
        version: 1, studyHash: hash, source: plan.source, comparison: plan.comparison,
        control: a, candidate: b, change, checks, passed: Object.values(checks).every(v => v === true),
        missingConditions, pilots,
        pilotsCovered: checks.real && pilots.every(p => p.verified > 0 && p.candidate.accepted > 0
            && p.candidate.microUsdPerSuccess !== null && p.candidate.tokensPerSuccess !== null
            && !p.candidate.unsupported && !p.candidate.repeatedUnknownWrites && !p.candidate.scopeLeaks)
    }
}
