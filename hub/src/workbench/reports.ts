import type { WorkSchedule } from '@hapi/protocol/schemas'
import type { WorkReportStore } from '../store/workReports'
import type { WorkMetrics } from './metrics'
import type { WorkAssistant } from './assistant'

function clock(zone: string) {
    const formatter = new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    })
    return (time: number) => formatter.format(time)
}

// Resolve midnight in the user's time zone (including 23/25 hour days).
export function reportWindow(now: number, zone: string) {
    const local = clock(zone)
    const day = local(now).slice(0, 10)
    function boundary(end: boolean) {
        let lo = now - 26 * 3600_000
        let hi = now + 26 * 3600_000
        while (lo < hi) {
            const mid = lo + Math.floor((hi - lo) / 2)
            const date = local(mid).slice(0, 10)
            if (end ? date > day : date >= day) hi = mid
            else lo = mid + 1
        }
        return hi
    }
    return { from: boundary(false), to: boundary(true) }
}

export class WorkReports {
    private timer?: ReturnType<typeof setInterval>
    private readonly pending = new Map<string, AbortController>()

    constructor(private readonly store: WorkReportStore,
        private readonly assistant: Pick<WorkAssistant, 'draft' | 'checkSource'>,
        private readonly metrics: Pick<WorkMetrics, 'day'>,
        private readonly briefs?: Pick<import('./briefs').Briefs, 'tick' | 'stop'>) {}

    get(namespace: string) { return this.store.get(namespace) }

    configure(namespace: string, schedule: WorkSchedule | null) {
        if (schedule) this.assistant.checkSource(namespace, schedule.sourceSessionId)
        else this.pending.get(namespace)?.abort()
        return this.store.set(namespace, schedule)
    }

    start() {
        if (this.timer) return
        this.store.recover()
        this.timer = setInterval(() => this.tick(Date.now()), 30_000)
        this.timer.unref()
    }

    stop() {
        this.briefs?.stop()
        clearInterval(this.timer)
        this.timer = undefined
        for (const abort of this.pending.values()) abort.abort()
    }

    tick(now: number) {
        this.briefs?.tick(now)
        for (const { namespace, schedule, day } of this.store.schedules()) {
            const local = clock(schedule.timeZone)(now)
            const today = local.slice(0, 10)
            if (day === today || this.pending.has(namespace) || local.slice(-5) < schedule.time) continue
            // Do not consume the daily opportunity while the selected Runner is offline.
            try { this.assistant.checkSource(namespace, schedule.sourceSessionId) } catch { continue }
            if (!this.store.claim(namespace, today)) continue
            const abort = new AbortController()
            this.pending.set(namespace, abort)
            void this.generate(namespace, today, now, schedule, abort.signal)
                .finally(() => this.pending.delete(namespace))
        }
    }

    private async generate(namespace: string, day: string, now: number, schedule: WorkSchedule, signal: AbortSignal) {
        try {
            const { sourceSessionId, locale, audience } = schedule
            const range = reportWindow(now, schedule.timeZone)
            if (!this.metrics.day(namespace, range.from, range.to).sessions.length) {
                this.store.complete(namespace, day, 'empty')
                return
            }
            const result = await this.assistant.draft(namespace, { kind: 'daily', ...range, sourceSessionId, locale, audience }, signal)
            if (!signal.aborted) this.store.complete(namespace, day, 'ready', result.text.slice(0, 32_000))
        } catch {
            if (!signal.aborted) this.store.complete(namespace, day, 'failed')
        }
    }
}
