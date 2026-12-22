import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { hasProcessIdentity, isProcessAlive, readProcessIdentity } from '@/utils/process'

// A local webhook is a routing hint, not an execution grant. A search still
// requires the paired bridge's signed session + real directory binding.
const terminal = z.object({
    startedBy: z.literal('terminal'),
    startedFromRunner: z.literal(false),
    machineId: z.string().min(1),
    happyHomeDir: z.string().min(1),
    hostPid: z.number().int().min(2),
    path: z.string().max(4096).refine(isAbsolute),
    flavor: z.string().min(1).max(64),
    controlOwner: z.string().optional()
})

export function terminalDiscovery(metadata: unknown, machine: string, home: string, tracked: () => boolean) {
    const meta = terminal.safeParse(metadata).data
    if (!meta || meta.controlOwner === 'external' || meta.machineId !== machine || meta.happyHomeDir !== home) return
    const identity = readProcessIdentity(meta.hostPid)
    if (!identity) return
    return {
        discoveryOnly: true as const, cwd: meta.path, flavor: meta.flavor, identity,
        verifyIdentity: () => hasProcessIdentity(identity),
        alive: () => tracked() && isProcessAlive(identity.pid)
    }
}
