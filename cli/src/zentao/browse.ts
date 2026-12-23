import { z } from 'zod'
import { zenPageSize, type ZenBrowse, type ZenCard, type ZenReply } from '@hapi/protocol/schemas'

type Get = (path: string) => Promise<Record<string, unknown>>
type Result = Extract<ZenReply, { kind: 'browse' }>
type Product = Result['products'][number]
type Page = { rows: ZenCard[], total: number }
const numeric = z.coerce.number().int().nonnegative()
const id = numeric.positive()
const pager = z.object({ total: numeric, page: id.optional(), limit: id.optional() })
const account = z.union([z.string(), z.object({ account: z.string() }).transform(u => u.account)])
const product = z.object({ id, name: z.string() })
const entry = z.object({
    id, title: z.string(), product: id, story: numeric.nullish(), status: z.string(), assignedTo: account.nullish(),
    pri: numeric.nullish(), severity: numeric.nullish(), openedDate: z.string(),
    closedDate: z.string().nullish(), resolvedDate: z.string().nullish(), resolution: z.string().nullish()
})
function card(row: z.infer<typeof entry>): ZenCard {
    // v1 browse replaces the real status with labels such as delay or storyChanged.
    const status = ['active', 'resolved', 'closed'].includes(row.status) ? row.status
        : row.closedDate ? 'closed' : row.resolvedDate && row.resolution ? 'resolved' : 'active'
    const opened = Date.parse(row.openedDate)
    if (!Number.isFinite(opened)) throw Error('Invalid opening date')
    return { id: row.id, title: row.title, product: row.product, story: row.story ?? 0, status, opened,
        assignedTo: row.assignedTo ?? '', priority: row.pri ?? 0, severity: row.severity ?? 0 }
}

const limit = 20
// v1 requires a product. Cache only parsed summaries, never the full bug bodies, per Runner profile.
export class ZenBrowser {
    private pages = new Map<string, Promise<Page>>()
    private stories = new Map<number, Promise<string | undefined>>()
    private catalog?: Promise<Product[]>
    private expires = 0

    private async products(get: Get) {
        const products = new Map<number, Product>()
        for (let page = 1; page <= 10; page++) {
            const raw = await get('products?limit=100&page=' + page)
            const list = z.union([z.array(product), z.record(z.string(), product).transform(rows => Object.values(rows))]).parse(raw.products)
            for (const p of list) products.set(p.id, p)
            if (products.size >= pager.parse(raw).total) return [...products.values()]
            if (!list.length || products.size > 500) break
        }
        throw Error('Incomplete product list')
    }

    async browse(req: ZenBrowse, account: string, get: Get): Promise<Result> {
        const started = Date.now()
        if (req.refresh || Date.now() > this.expires) {
            this.pages = new Map()
            this.stories = new Map()
            this.catalog = undefined
            this.expires = Date.now() + 180_000
        }
        const pages = this.pages
        const stories = this.stories
        const catalog = this.catalog ??= this.products(get)
        const products = await catalog.catch(error => {
            if (this.catalog === catalog) this.catalog = undefined
            throw error
        })
        const selected = products.filter(p => !req.product || p.id === req.product)
        if (req.product && !selected.length) throw Error('Unknown product')
        const deadline = started + 16_000
        let budget = 120
        const compare = (a: ZenCard, b: ZenCard) => (req.order === 'asc' ? 1 : -1) * (a.opened - b.opened || a.id - b.id)
        const order = 'openedDate_' + req.order + ',id_' + req.order
        const scope = req.mine ? 'assigntome' : 'all'
        const read = (product: number, page: number) => {
            const path = 'products/' + product + '/bugs?status=' + scope + '&order=' + encodeURIComponent(order)
                + '&limit=' + limit + '&page=' + page
            const cached = pages.get(path)
            if (cached) return cached
            if (--budget < 0 || Date.now() > deadline) return
            const request = get(path).then(raw => {
                const meta = pager.parse(raw)
                const rows = z.array(entry).parse(raw.bugs).map(card).sort(compare)
                if (meta.page && meta.page !== page || meta.limit && meta.limit !== limit ||
                    rows.length !== Math.min(limit, Math.max(0, meta.total - (page - 1) * limit)) || rows.some(b => b.product !== product || req.mine && b.assignedTo !== account)) {
                    throw Error('Unexpected product page')
                }
                return { rows, total: meta.total }
            }).catch(error => { pages.delete(path); throw error })
            if (pages.size >= 1500) pages.delete(pages.keys().next().value!)
            pages.set(path, request)
            return request
        }

        // Merge sorted per-product streams. Only fetch a subsequent page when its head is needed.
        type Stream = Page & { product: number, page: number, index: number }
        const streams: Stream[] = []
        let next = 0
        let loaded = 0
        let failure: unknown
        let partial = false
        let total = 0
        await Promise.all(Array.from({ length: 4 }, async () => {
            while (next < selected.length) {
                const product = selected[next++].id
                try {
                    const first = await read(product, 1)
                    if (!first) { partial = true; break }
                    loaded++
                    total += first.total
                    if (first.rows.length) streams.push({ product, ...first, page: 1, index: 0 })
                } catch (error) { partial = true; failure ??= error }
            }
        }))
        if (selected.length && !loaded) throw failure ?? Error('No products available')
        const keyword = req.keyword?.toLowerCase()
        const filtered = !!(keyword || req.story || req.assignee || req.status !== 'all')
        const offset = (req.page - 1) * zenPageSize
        const items: ZenCard[] = []
        const seen = new Set<number>()
        let matched = 0
        while (streams.length) {
            streams.sort((a, b) => compare(a.rows[a.index], b.rows[b.index]))
            const s = streams[0]
            const bug = s.rows[s.index++]
            if (!seen.has(bug.id) && (!req.assignee || bug.assignedTo === req.assignee)
                && (!req.story || req.story === bug.story)
                && (req.status === 'all' || req.status === bug.status)
                && (!keyword || bug.title.toLowerCase().includes(keyword))) {
                if (matched++ >= offset) items.push(bug)
                if (items.length > zenPageSize || !filtered && items.length === zenPageSize) break
            }
            seen.add(bug.id)
            if (s.index < s.rows.length) continue
            if (s.page * limit >= s.total) { streams.shift(); continue }
            const more = await read(s.product, ++s.page)?.catch(() => undefined)
            if (!more?.rows.length || more.total !== s.total || compare(bug, more.rows[0]) >= 0) {
                partial = true
                break
            }
            s.rows = more.rows
            s.index = 0
        }
        const exact = !partial && (!filtered || items.length <= zenPageSize)
        // Only enrich the visible page. A deleted or inaccessible story still has a usable ID.
        const visible = items.slice(0, zenPageSize).map(b => ({ ...b }))
        const pending = [...new Set(visible.map(b => b.story).filter(Boolean))]
        await Promise.all(Array.from({ length: 3 }, async () => {
            while (pending.length && Date.now() < deadline) {
                const id = pending.pop()!
                if (!stories.has(id)) {
                    stories.set(id, get('stories/' + id).then(row =>
                        Number(row.id) === id && typeof row.title === 'string' ? row.title.slice(0, 300) : undefined
                    ).catch(() => undefined))
                }
                const title = await stories.get(id)
                if (title) for (const b of visible) if (b.story === id) b.storyTitle = title
            }
        }))
        return { kind: 'browse', products, items: visible, partial,
            total: exact ? filtered ? matched : total : null,
            hasMore: !partial && (filtered ? items.length > zenPageSize : offset + zenPageSize < total) }
    }
}
