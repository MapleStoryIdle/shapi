import { useEffect, useState } from 'react'
import type { MihomoStatus } from '@hapi/protocol/schemas'

type Listener = (status: MihomoStatus | null) => void
const listeners = new Map<string, Set<Listener>>()
const SAMPLE_TTL_MS = 4_000

export function publishMihomoStatus(event: { machineId: string; status: MihomoStatus | null }): void {
    for (const listener of listeners.get(event.machineId) ?? []) listener(event.status)
}

export function useMihomoStatus(machineId?: string | null): MihomoStatus | null {
    const [current, setCurrent] = useState<{ machineId: string; status: MihomoStatus } | null>(null)
    useEffect(() => {
        setCurrent(null)
        if (!machineId) return
        const bucket = listeners.get(machineId) ?? new Set<Listener>()
        listeners.set(machineId, bucket)
        let expires: ReturnType<typeof setTimeout> | undefined
        const receive: Listener = (status) => {
            clearTimeout(expires)
            setCurrent((previous) => {
                if (!status) return null
                if (previous?.machineId === machineId && previous.status.selection?.node === status.selection?.node
                    && previous.status.selection?.delayMs === status.selection?.delayMs
                    && previous.status.traffic?.uploadBps === status.traffic?.uploadBps
                    && previous.status.traffic?.downloadBps === status.traffic?.downloadBps) return previous
                return { machineId, status }
            })
            if (status) expires = setTimeout(() => setCurrent(null), SAMPLE_TTL_MS)
        }
        bucket.add(receive)
        return () => {
            clearTimeout(expires)
            bucket.delete(receive)
            if (bucket.size === 0) listeners.delete(machineId)
        }
    }, [machineId])
    return current?.machineId === machineId ? current?.status ?? null : null
}

export function formatRate(bytes: number): string {
    const units = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s']
    let unit = 0
    while (bytes >= 1_024 && unit < units.length - 1) {
        bytes /= 1_024
        unit++
    }
    const value = unit > 0 && bytes < 10 ? bytes.toFixed(1) : String(Math.round(bytes))
    return `${value} ${units[unit]}`
}
