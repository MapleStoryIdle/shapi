import { zenDailySummary, type BriefDay, type ZenDaily } from '@hapi/protocol/schemas'
import { createHash } from 'node:crypto'
import type { Store } from '../store'
import type { SyncEngine } from '../sync/syncEngine'
import { clean } from '../workbench/briefEvidence'

type Result = BriefDay['zentao']
function missing(state: 'unavailable' | 'offline'): ZenDaily {
    return { state, total: 0, opened: 0, assigned: 0, activated: 0, resolved: 0, closed: 0, pending: 0, items: [] }
}

// One read per workspace, window and assignee selection, even for concurrent brief subscribers.
export class ZenReports {
    private cache = new Map<string, { expires: number, result: Promise<Result> }>()
    constructor(private store: Store, private engine: Pick<SyncEngine, 'zenTao' | 'getMachineByNamespace'>) {}

    source(ns: string) {
        const config = this.store.zentao.config(ns)
        if (!config?.enabled) return
        const { machineId, profile, routes } = config
        const key = createHash('sha256').update(JSON.stringify([machineId, profile.id, routes.assignees])).digest('hex')
        return { key, machineId, profile: profile.id, assignees: routes.assignees,
            online: !!this.engine.getMachineByNamespace(machineId, ns)?.active }
    }

    async read(ns: string, from: number, to: number, refresh = false): Promise<Result> {
        const cfg = this.source(ns)
        if (!cfg) return
        const { key: source, machineId, profile, assignees } = cfg
        if (!cfg.online) return { ...missing('offline'), source }
        const key = JSON.stringify([ns, source, from, to])
        const now = Date.now()
        for (const [id, item] of this.cache) if (item.expires < now) this.cache.delete(id)
        const hit = this.cache.get(key)
        if (hit && (!refresh || hit.expires === Infinity)) return hit.result
        const result = this.engine.zenTao(machineId, ns, { profile, request: { op: 'daily', from, to, assignees } })
            .then(reply => {
                if (reply.kind !== 'daily') return missing('unavailable')
                return { ...reply.daily, items: reply.daily.items.map(v => ({ ...v, title: clean(v.title, 100) })) }
            }).catch(() => missing('unavailable')).then(day => {
                this.cache.set(key, { result, expires: Date.now() + (day.state === 'ok' ? 3600000 : 300000) })
                return this.source(ns)?.key === source ? { ...day, source } : undefined
            })
        this.cache.set(key, { result, expires: Infinity })
        return result
    }

    async evidence(ns: string, from: number, to: number) {
        const d = await this.read(ns, from, to)
        return d && d.total ? zenDailySummary(d) : ''
    }
}
