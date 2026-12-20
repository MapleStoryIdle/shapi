// bun hub/scripts/benchmarkDailyMemory.ts /path/to/private-fixture.json [training.json]
// Never read a live Hub or print queries, notes or credentials.
import { Database } from 'bun:sqlite'
import { setSystemTime } from 'bun:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { GrowthActionSchema, GrowthTextSchema, MemoryOperationSchema, MemoryResultSchema } from '@hapi/protocol/schemas'
import { GrowthStore } from '../src/store/growth'
import { learningDay } from '../src/store/predictionLearning'

const file = process.argv[2]
if (!file) throw Error('Expected a private JSON fixture path')
const queries = z.array(z.string().min(1).max(300)).min(1).max(50)
const data = z.array(z.tuple([z.string(), GrowthTextSchema, z.string(), z.string(), z.array(z.string()).max(3),
    queries, queries])).min(1).max(100).parse(await Bun.file(file).json())
const owner = { namespace: 'sample', userId: 1, workspaceId: 'validation' }
const project = { machineId: 'sample', path: '/example' }
const context = { path: project.path, root: project.path, repository: 'example.org/test/repo' }
const unique = new Set<string>()
for (const [, , , , , yes, no] of data) {
    for (const text of [...yes, ...no]) {
        assert(!unique.has(text) && MemoryOperationSchema.safeParse({ action: 'search', text }).success)
        unique.add(text)
    }
}

// Optional disjoint [query, expected scenario name or null] pairs. Simulated
// working-agent labels, only for items actually returned by the normal API.
const training = process.argv[3] ? z.array(z.tuple([z.string(), z.string().nullable()]))
    .min(1).max(100).parse(await Bun.file(process.argv[3]).json()) : []
for (const [text, name] of training) {
    assert(!unique.has(text) && MemoryOperationSchema.safeParse({ action: 'search', text }).success)
    assert(name === null || data.filter(row => row[0] === name).length === 1)
    unique.add(text)
}
const start = Date.UTC(2026, 11, 19, 4)
const day = 86_400_000
async function simulate(store: GrowthStore) {
    for (let n = 0; n < 2; n++) {
        setSystemTime(new Date(start + n * day))
        const sessionId = 'training-' + n
        let used = 0, irrelevant = 0
        for (const [text, name] of training) {
            const result = MemoryResultSchema.parse(await store.recall(owner, project, context, text, 'mcp',
                undefined, undefined, undefined, { review: true, sessionId }))
            if (!('ticket' in result) || !result.ticket) continue
            const expected = data.find(row => row[0] === name)?.[1]
            const decisions = result.items.map(item => item.text === expected ? 'used' as const : 'irrelevant' as const)
            used += decisions.filter(value => value === 'used').length
            irrelevant += decisions.filter(value => value === 'irrelevant').length
            assert(store.mcp(owner, project.machineId, { context, sessionId,
                request: { action: 'feedback', ticket: result.ticket, decisions } }))
        }
        const at = (learningDay(Date.now()) + 1) * day - 4.5 * 3600_000
        setSystemTime(new Date(at))
        const begin = performance.now()
        store.reviewDay(at, () => new Set())
        const ms = +(performance.now() - begin).toFixed(3)
        const learned = store.view(owner, false, at).dailyReviews?.[0]?.benchmark?.learned ?? false
        console.log(JSON.stringify({ night: n + 1, used, irrelevant, learned, ms }))
    }
}

for (const variant of ['baseline', 'nightly', 'manual']) {
    if (variant === 'nightly' && !training.length) continue
    const db = new Database(':memory:')
    try {
        setSystemTime(new Date(start))
        const store = new GrowthStore(db)
        store.apply(owner, { action: 'enable', enabled: true })
        store.apply(owner, { action: 'retrieval', backend: 'local', auto: true })
        for (const [, text, applies, excludes, aliases] of data) {
            const action = GrowthActionSchema.parse({ action: 'remember', project, text, scope: 'project',
                ...(variant === 'manual' ? { profile: { category: 'procedure', applies, excludes, aliases } } : {}) })
            assert(store.apply(owner, action, Date.now(), context))
        }
        assert.equal(store.view(owner).items.length, data.length)
        if (variant === 'nightly') await simulate(store)
        setSystemTime(new Date(start + 2 * day))
        for (const mode of ['auto', 'mcp'] as const) {
            let hits = 0, falseHits = 0, positives = 0, negatives = 0
            const times: number[] = []
            for (const [, expected, , , , yes, no] of data) {
                positives += yes.length
                negatives += no.length
                for (const text of [...yes, ...no]) {
                    const start = performance.now()
                    const result = await store.recall(owner, project, context, text, mode, undefined, undefined, undefined,
                        { review: mode === 'mcp', sessionId: 'fixture' })
                    times.push(performance.now() - start)
                    assert(result)
                    if (yes.includes(text)) hits += Number(result.items.some(item => item.text === expected))
                    else falseHits += Number(result.items.length > 0)
                }
            }
            const p95 = times.sort((a, b) => a - b)[Math.ceil(times.length * .95) - 1]
            console.log(JSON.stringify({ variant, mode, hits, positives, falseHits, negatives, p95ms: +p95.toFixed(3) }))
        }
    } finally {
        setSystemTime()
        db.close()
    }
}
