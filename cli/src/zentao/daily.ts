import { z } from 'zod'
import type { ZenDaily, ZenRpc } from '@hapi/protocol/schemas'

type Range = Extract<ZenRpc['request'], { op: 'daily' }>
type Get = (path: string) => Promise<Record<string, unknown>>
type Item = ZenDaily['items'][number]
const id = z.coerce.number().int().positive()
const page = z.object({ total: z.coerce.number().int().nonnegative(), page: id.optional() })
const user = z.union([z.string(), z.object({ account: z.string() }).transform(v => v.account)]).nullish()
const list = z.array(z.object({ id, openedDate: z.string().nullish(), lastEditedDate: z.string().nullish() }))
const detail = z.object({
    id, title: z.string(), status: z.string(), assignedTo: user,
    actions: z.array(z.object({
        id, date: z.string(), actor: user, action: z.string(),
        history: z.array(z.object({ field: z.string(), old: z.string().nullish(), new: z.string().nullish() })).nullish()
    })).min(1)
})

// REST list timestamps are UTC; v1 action history uses unzoned China local time.
function timestamp(value: string) {
    const t = Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(value)
        ? value.replace(' ', 'T') + '+08:00' : value)
    if (!Number.isFinite(t)) throw Error('Invalid ZenTao time')
    return t
}

function activity(raw: unknown, range: Range): Item | undefined {
    const bug = detail.parse(raw)
    const tracked = (account?: string | null) => !!account && range.assignees.includes(account)
    const kinds = new Set<Item['actions'][number]>()
    let owner = bug.assignedTo
    let status = bug.status
    let pending: boolean | undefined
    let touched = false
    // Rewind changes newer than the report so today's transfer/closure doesn't rewrite yesterday.
    for (const a of bug.actions.sort((a, b) => b.id - a.id)) {
        const at = timestamp(a.date)
        if (at < range.from) continue
        const assignment = a.history?.find(h => h.field === 'assignedTo')
        const transition = a.history?.find(h => h.field === 'status')
        if (at < range.to) {
            pending ??= tracked(owner) && status === 'active'
            if (tracked(owner) || tracked(assignment?.old) || tracked(assignment?.new) || tracked(a.actor)) {
                touched = true
                if (a.action === 'opened') kinds.add('opened')
                if (a.action !== 'opened' && (assignment ? tracked(assignment.new) && assignment.old !== assignment.new
                    : a.action === 'assigned' && tracked(owner))) kinds.add('assigned')
                if (a.action === 'resolved' || transition?.new === 'resolved') kinds.add('resolved')
                if (a.action === 'closed' || transition?.new === 'closed') kinds.add('closed')
                if (a.action === 'activated' || transition?.new === 'active' && a.action !== 'opened') kinds.add('activated')
            }
        }
        if (assignment) owner = assignment.old
        if (transition?.old) status = transition.old
    }
    if (!touched) return
    if (!kinds.size) kinds.add('updated')
    return { id: bug.id, title: bug.title.slice(0, 120), pending: !!pending, actions: [...kinds] }
}

export async function readZenDay(range: Range, get: Get): Promise<ZenDaily> {
    if (range.to <= range.from || range.to - range.from > 26 * 3600000) throw Error('Invalid interval')
    const deadline = Date.now() + 20_000
    const ids = new Set<number>()
    const items: Item[] = []
    let partial = false
    let budget = 320
    async function read(path: string) {
        if (Date.now() >= deadline || --budget < 0) throw Error('ZenTao collection limit')
        return get(path)
    }
    async function parallel<T>(queue: T[], fn: (v: T) => Promise<void>) {
        let next = 0
        await Promise.all(Array.from({ length: 3 }, async () => {
            while (next < queue.length) {
                const item = queue[next++]
                try { await fn(item) } catch { partial = true }
            }
        }))
    }
    const products = new Set<number>()
    for (let n = 1; n <= 3; n++) {
        const raw = await read('products?limit=100&page=' + n)
        const rows = z.array(z.object({ id })).parse(raw.products)
        rows.forEach(p => products.add(p.id))
        if (products.size >= page.parse(raw).total) break
        if (n === 3 || !rows.length) { partial = true; break }
    }
    await parallel([...products], async product => {
        // Newly opened bugs may have no lastEditedDate. For small products the first page already covers both.
        let complete = false
        for (const field of ['lastEditedDate', 'openedDate'] as const) {
            if (complete) break
            for (let n = 1; n <= 5; n++) {
                const raw = await read('products/' + product + '/bugs?status=all&order=' + field + '_desc&limit=30&page=' + n)
                const bugs = list.parse(raw.bugs)
                const meta = page.parse(raw)
                if (meta.page && meta.page !== n || !bugs.length && meta.total) throw Error('Invalid page')
                for (const b of bugs) {
                    if ([b.lastEditedDate, b.openedDate].some(v => v && timestamp(v) >= range.from)) ids.add(b.id)
                }
                if (n === 1 && bugs.length >= meta.total) complete = true
                if (complete || n * 30 >= meta.total || bugs.some(b => !b[field] || timestamp(b[field]) < range.from)) break
                if (n === 5) partial = true
            }
        }
    })
    await parallel([...ids], async bugId => {
        const item = activity(await read('bugs/' + bugId), range)
        if (item && item.id !== bugId) throw Error('Unexpected bug')
        if (item) items.push(item)
    })
    items.sort((a, b) => Number(b.pending) - Number(a.pending) || b.id - a.id)
    const count = (kind: Item['actions'][number]) => items.filter(item => item.actions.includes(kind)).length
    return { state: partial ? 'partial' : 'ok', total: items.length, opened: count('opened'), assigned: count('assigned'),
        resolved: count('resolved'), activated: count('activated'), closed: count('closed'),
        pending: items.filter(i => i.pending).length, items: items.slice(0, 8) }
}
