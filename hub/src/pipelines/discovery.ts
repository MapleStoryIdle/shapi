import type { PipelinePush } from '@hapi/protocol/schemas'

export type PendingPush = {
    namespace: string
    sessionId: string
    push: PipelinePush
    expiresAt: number
    nextProbeAt: number
}

// Discover verified pushes independently of browser visibility and SSE.
// One timer for all pending receipts, no repository scans or status polling.
const offsets = [10_000, 30_000, 45_000, 60_000, 120_000]
export const DISCOVERY_WINDOW_MS = offsets[offsets.length - 1]
// A backlog of invisible cards must not consume every interactive slot.
// Foreground refreshes of the same card join the route's in-flight probe.
const maxActive = 2

export class PipelineDiscovery {
    private timer?: ReturnType<typeof setTimeout>
    private wakeAt = Infinity
    private active = 0
    private stopped = false

    constructor(
        private readonly pending: ReadonlyMap<string, PendingPush>,
        private readonly probe: (namespace: string, sessionId: string, id: string) => Promise<unknown>
    ) {}

    staged(entry: PendingPush) {
        entry.nextProbeAt = entry.push.pushedAt + offsets[0]
        this.schedule(entry.nextProbeAt)
    }

    stop() {
        this.stopped = true
        clearTimeout(this.timer)
    }

    private schedule(at: number) {
        if (this.stopped || this.active >= maxActive || at >= this.wakeAt) return
        clearTimeout(this.timer)
        this.wakeAt = at
        this.timer = setTimeout(() => {
            this.wakeAt = Infinity
            this.drain()
        }, Math.max(0, at - Date.now()))
        this.timer.unref()
    }

    private drain() {
        if (this.stopped) return
        const now = Date.now()
        let wake = Infinity
        for (const entry of this.pending.values()) {
            if (this.active >= maxActive) return // completion resumes the queue
            if (entry.expiresAt <= now) continue
            if (entry.nextProbeAt <= now) {
                const { push, namespace, sessionId } = entry
                const next = offsets.find(offset => push.pushedAt + offset > now)
                entry.nextProbeAt = next === undefined ? Infinity : push.pushedAt + next
                if (push.checkedAt === null || now - push.checkedAt >= 5_000) {
                    this.active++
                    void this.probe(namespace, sessionId, push.id)
                        .catch(() => { /* A failed lookup is not a failed build. */ })
                        .finally(() => { this.active--; this.drain() })
                }
            }
            wake = Math.min(wake, entry.nextProbeAt)
        }
        this.schedule(wake)
    }
}
