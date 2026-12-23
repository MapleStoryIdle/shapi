import { scenarioLimits } from '@hapi/protocol/schemas'
import { classify, type Window } from './scenarioPolicy'

// Offline only. A successful execution is NOT an acceptance label.
export type Label = { completed?: boolean; calls?: number; first?: boolean; explicitError?: boolean; corrected?: boolean }
export type Enrollment = { turn: string; cluster: string; unit: string; arm: 'trial' | 'control' }
const totals = () => ({ tasks: 0, completed: 0, unknown: 0, calls: 0, missingCalls: 0, first: 0, firstUnknown: 0,
    explicitErrors: 0, corrected: 0 })
type Total = ReturnType<typeof totals>
function sum(a: Total, b: Total) {
    a.tasks += b.tasks
    a.completed += b.completed
    a.unknown += b.unknown
    a.calls += b.calls
    a.missingCalls += b.missingCalls
    a.first += b.first
    a.firstUnknown += b.firstUnknown
    a.explicitErrors += b.explicitErrors
    a.corrected += b.corrected
}
type Arm = Map<string, Total>
type Group = { control: Arm; trial: Arm }
function summarize(group: Group, random?: () => number) {
    const arm = (families: Arm) => {
        const entries = [...families.values()]
        const out = totals()
        for (let i = 0; i < entries.length; i++) sum(out, entries[random ? Math.floor(random() * entries.length) : i])
        return { ...out, families: entries.length }
    }
    const trial = arm(group.trial)
    const control = arm(group.control)
    const delta = control.tasks && trial.tasks ? 100 * (trial.completed / trial.tasks - control.completed / control.tasks) : null
    return { trial, control, delta }
}
function compare(groups: ReturnType<typeof summarize>[]) {
    const a = totals(), b = totals()
    let equal = 0, lower = 0, upper = 0
    for (const { trial, control, delta } of groups) {
        sum(a, trial)
        sum(b, control)
        equal += delta ?? 0
        lower += (delta ?? 0) - 100 * control.unknown / control.tasks
        upper += (delta ?? 0) + 100 * trial.unknown / trial.tasks
    }
    const n = groups.length
    const weighted = 100 * (a.completed / a.tasks - b.completed / b.tasks)
    return { weighted, equal: equal / n,
        low: Math.min(lower / n, weighted - 100 * b.unknown / b.tasks),
        high: Math.max(upper / n, weighted + 100 * a.unknown / a.tasks),
        saved: !b.calls || a.missingCalls || b.missingCalls ? null : 100 * (1 - a.calls * b.tasks / (a.tasks * b.calls)) }
}

export function estimate(rows: Enrollment[], labels: ReadonlyMap<string, Label>, noSafetyRegression?: boolean) {
    if (rows.length > 2800) return { reason: 'overflow' } as const
    const groups = new Map<string, Group>()
    const turns = new Set<string>()
    const assignments = new Map<string, string>()
    for (const { turn, cluster, unit, arm } of rows) {
        if (!unit || !cluster || !turn || turns.has(turn) || (assignments.has(cluster) && assignments.get(cluster) !== unit + ':' + arm))
            return { reason: 'invalid' } as const
        turns.add(turn)
        assignments.set(cluster, unit + ':' + arm)
        const g = groups.get(unit) ?? { trial: new Map<string, Total>(), control: new Map<string, Total>() }
        const t = g[arm].get(cluster) ?? totals()
        const l = labels.get(turn)
        t.tasks++
        t.completed += Number(l?.completed === true)
        t.unknown += Number(l?.completed === undefined)
        t.first += Number(l?.first === true)
        t.firstUnknown += Number(l?.first === undefined)
        t.explicitErrors += Number(l?.explicitError === true)
        t.corrected += Number(l?.explicitError === true && l.corrected === true)
        if (l?.calls !== undefined && Number.isSafeInteger(l.calls) && l.calls >= 0 && l.calls <= 1000) t.calls += l.calls
        else t.missingCalls++
        g[arm].set(cluster, t)
        groups.set(unit, g)
    }
    const projects = [...groups].map(([unit, group]) => ({ unit, ...summarize(group) }))
    const families = (arm: keyof Group) => projects.reduce((n, g) => n + g[arm].families, 0)
    const a = families('trial'), b = families('control')
    const enough = projects.length && Math.min(a, b) >= scenarioLimits.minArms && Math.abs(a - b) <= 3 * Math.sqrt(a + b)
        && projects.every(g => [g.trial, g.control].every(x => x.families >= 5 && x.unknown <= x.tasks * 0.1))
    if (!enough) return { projects, reason: 'insufficient' } as const
    const overall = compare(projects)
    const worst = Math.min(...projects.map(g => g.delta!))
    let seed = 20261222
    const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296)
    const strata = [...groups.values()]
    const samples = Array.from({ length: 1000 }, () => compare(strata.map(g => summarize(g, random))))
    const quantile = (values: number[], i: number) => values.sort((x, y) => x - y)[i]
    const lower = quantile(samples.map(s => s.low), 24)
    const upper = quantile(samples.map(s => s.high), 975)
    const savings = samples.flatMap(s => s.saved === null ? [] : [s.saved])
    const summary = { projects, weighted: overall.weighted, equal: overall.equal, worst, saved: overall.saved }
    // Do not infer precision when samples have no variation or lack a denominator.
    if (lower >= upper || savings.length !== samples.length) return { ...summary, reason: 'unreliable' } as const
    if (noSafetyRegression === undefined) return { ...summary, reason: 'safety_unverified' } as const
    const window: Window = { minUnitsPerArm: Math.min(a, b), noSafetyRegression,
        unknownRate: Math.max(...projects.flatMap(p => [p.trial, p.control].map(x => x.unknown / x.tasks))),
        completion: [lower, upper], savedCalls: [quantile(savings, 24), quantile(savings, 975)] }
    const trend = classify(window)
    return { ...summary, window, reason: worst < -2 && trend === 'gain' ? 'unknown' : trend } as const
}
