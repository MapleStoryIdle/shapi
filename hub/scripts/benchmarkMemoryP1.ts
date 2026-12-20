// Run unchanged on both revisions. All existing labelled queries, no target-based seeding,
// no external services, no live messages. Measures delivery policy, not embedding quality.
import { Store } from '../src/store'
import { autoRecall } from '../src/web/routes/autoRecall'
import { holdout, notes, scenarios } from './memoryScenarios'

const project = { machineId: 'bench', path: '/fixture' }
const context = { path: project.path }
const engine = { projectMemoryContext: async () => context, memoryEmbed: async () => undefined }
const store = new Store(':memory:')
const growth = store.growth
let serial = 0
function fixture() {
    const owner = { namespace: 'bench', workspaceId: 'library-' + ++serial, userId: 1 }
    const sessionId = store.sessions.getOrCreateSession(String(serial), project, null, owner.namespace).id
    growth.apply(owner, { action: 'enable', enabled: true })
    growth.apply(owner, { action: 'retrieval', auto: true, backend: 'local' })
    function add(text: string) {
        if (!growth.apply(owner, { action: 'remember', project, scope: 'project', text }, Date.now(), context)) throw Error('Seed failed')
    }
    return { owner, sessionId, add }
}

async function searches(cases: [string, number][]) {
    const counts = () => ({ top1: 0, top3: 0, falsePositive: 0, returned: 0 })
    const cold = counts(), same = counts(), other = counts()
    let injected = 0, autoRepeats = 0, positives = 0, cpu = 0
    const times: number[] = []
    for (const [q, target] of cases) {
        const { owner, sessionId, add } = fixture()
        notes.forEach(add)
        if (target >= 0) positives++
        async function send(id: string) {
            const plan = await autoRecall(growth, engine, owner, project, q, sessionId, id)
            if (!plan) throw Error('Missing plan')
            const value = growth.enqueue(plan, sessionId, id, q, text => {
                store.messages.addMessage(sessionId, { role: 'user', text }, id)
                return text
            })
            store.messages.markMessagesInvoked(sessionId, [id], Date.now())
            growth.costs.injections.consume('s:' + sessionId, [id], Date.now())
            return value
        }
        async function ask(group: typeof cold, sid: string) {
            const start = performance.now(), before = process.cpuUsage()
            const result = await growth.recall(owner, project, context, q, 'mcp', undefined, undefined, undefined, { sessionId: sid })
            const used = process.cpuUsage(before)
            if (!result) throw Error('Unavailable')
            if (group === same) {
                times.push(performance.now() - start)
                cpu += used.user + used.system
            }
            const ids = result.items.map(i => notes.indexOf(i.text))
            if (target < 0) group.falsePositive += Number(ids.length > 0)
            else {
                group.top1 += Number(ids[0] === target)
                group.top3 += Number(ids.includes(target))
            }
            group.returned += ids.length
        }
        await ask(cold, sessionId)
        const first = await send('one')
        injected += Number(first !== q)
        await ask(same, sessionId)
        await ask(other, 'different-' + sessionId)
        const next = await send('two')
        autoRepeats += Number(notes.some(n => first.includes(n) && next.includes(n) && !q.includes(n)))
    }
    times.sort((a, b) => a - b)
    return { positives, negatives: cases.length - positives, cold, same, other, injected, autoRepeats,
        cpuUs: Math.round(cpu / cases.length), p95Us: Math.round(1000 * times[Math.ceil(.95 * times.length) - 1]) }
}

// Mixed traffic: ask before the current turn is injected. All queries once per
// permutation. No repeated wording in a session, no selection by answer or delivery.
async function mixed() {
    let seed = 20261218
    const pick = (n: number) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed % n
    }
    let positives = 0, negatives = 0, top1 = 0, top3 = 0, falsePositive = 0, wrongTop = 0, injected = 0, returned = 0
    for (let run = 0; run < 12; run++) {
        const { owner, sessionId, add } = fixture()
        notes.forEach(add)
        const inputs = [...scenarios, ...holdout]
        while (inputs.length) {
            const [[q, target]] = inputs.splice(pick(inputs.length), 1)
            const reply = await growth.recall(owner, project, context, q, 'mcp', undefined, undefined, undefined, { sessionId })
            if (!reply) throw Error('Unavailable')
            const ids = reply.items.map(i => notes.indexOf(i.text))
            returned += ids.length
            if (target < 0) {
                negatives++
                falsePositive += Number(ids.length > 0)
            } else {
                positives++
                top1 += Number(ids[0] === target)
                wrongTop += Number(ids.length > 0 && ids[0] !== target)
                top3 += Number(ids.includes(target))
            }
            const id = String(inputs.length)
            const plan = await autoRecall(growth, engine, owner, project, q, sessionId, id)
            if (!plan) throw Error('Missing plan')
            const value = growth.enqueue(plan, sessionId, id, q, text => {
                store.messages.addMessage(sessionId, { role: 'user', text }, id)
                return text
            })
            store.messages.markMessagesInvoked(sessionId, [id], Date.now())
            growth.costs.injections.consume('s:' + sessionId, [id], Date.now())
            injected += Number(value !== q)
        }
    }
    return { positives, negatives, top1, top3, falsePositive, wrongTop, returned, injected }
}

function writes() {
    const cases = ['created', 'existing', 'replayed', 'suggestion', 'external', 'no_exact_intent',
        'not_consumed', 'intent_expired', 'memory_learning_disabled', 'memory_queue_full'] as const
    let diagnosed = 0, correctState = 0, correctReceipt = 0, falseSaves = 0
    const counts: Record<string, number> = {}
    for (const text of notes) for (const expected of cases) {
        const { owner, sessionId, add } = fixture()
        let code = ''
        const submit = () => growth.mcp(owner, project.machineId, {
            context, sessionId: expected === 'external' ? undefined : sessionId,
            request: { action: expected === 'suggestion' ? 'suggest' : 'save', text }
        }, Date.now() + (expected === 'intent_expired' ? 301000 : 0), '', error => { code = error })
        if (expected === 'existing') add(text)
        if (expected === 'memory_learning_disabled') growth.apply(owner, { action: 'enable', enabled: false, feature: 'learning' })
        if (expected === 'memory_queue_full') for (let i = 0; i < 24; i++) {
            const queued = growth.mcp(owner, project.machineId, { context, request: { action: 'suggest', text: '预填候选编号' + i } })
            if (!queued || !('pending' in queued)) throw Error('Queue seed failed')
        }
        if (['created', 'existing', 'replayed', 'not_consumed', 'intent_expired'].includes(expected)) {
            growth.enqueue({ owner, sessionId, ...project, context, remember: true }, sessionId, 'one', '记住：' + text,
                value => store.messages.addMessage(sessionId, { role: 'user', text: value }, 'one'))
            if (expected !== 'not_consumed') store.messages.markMessagesInvoked(sessionId, ['one'], Date.now())
        }
        if (expected === 'replayed') submit()
        const result: unknown = submit()
        const record = result && typeof result === 'object' ? result : {}
        const reason = 'reason' in record ? String(record.reason) : code || 'unspecified'
        counts[reason] = (counts[reason] ?? 0) + 1
        const state = ['created', 'existing', 'replayed'].includes(expected) ? 'active' : expected.startsWith('memory_') ? 'absent' : 'pending'
        const receipt = 'saved' in record ? 'active' : 'pending' in record ? 'pending' : 'absent'
        const actual = growth.view(owner).items.filter(i => i.text === text)
        correctState += Number(state === 'absent' ? !actual.length : actual.length === 1 && actual[0].state === state)
        correctReceipt += Number(receipt === state)
        falseSaves += Number(receipt === 'active' && state !== 'active')
        diagnosed += Number(reason === expected && receipt === state)
    }
    return { trials: notes.length * cases.length, correctReceipt, correctState, diagnosed, falseSaves, counts }
}

try {
    console.log(JSON.stringify({ scenarios: await searches(scenarios), holdout: await searches(holdout), mixed: await mixed(), writes: writes() }))
} finally { store.close() }
