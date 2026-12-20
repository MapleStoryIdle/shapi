import { readFile } from 'node:fs/promises'
import { availableParallelism, totalmem } from 'node:os'
import { RunnerResourceRequestSchema, type RunnerResources } from '@hapi/protocol/schemas'
import { changeResourcePolicy, sleepMarker } from '@/codex/resourcePolicy'
import { readUnixProcessTable, selectManagedProcessRows, sessionMemoryBreakdown, summarizeManagedProcessRows } from '@/utils/shapiResourceUsage'
import { inspectRunnerProcessClaim, listRunnerProcessClaims } from './processClaims'

export function createResourceHandler(home: string, machineId: string) {
    let writing = false
    return async (input: unknown): Promise<RunnerResources> => {
        const request = RunnerResourceRequestSchema.parse(input)
        if (writing) throw new Error('Resource policy update in progress')
        writing = true
        let policy
        try {
            policy = await changeResourcePolicy(home, machineId, request)
        } finally {
            writing = false
        }
        const claims = (await listRunnerProcessClaims()).filter(c => c.machineId === machineId && c.hapiHome === home
            && c.state === 'running' && c.sessionId && inspectRunnerProcessClaim(c).status === 'verified-live')
        const rows = process.platform === 'win32' ? [] : await readUnixProcessTable(true)
        const sessions = await Promise.all(claims.map(async claim => {
            const tree = selectManagedProcessRows(rows, new Set([claim.pid]))
            const breakdown = sessionMemoryBreakdown(tree, claim.pid)
            const { memoryBytes, cpuPercent } = summarizeManagedProcessRows(tree, availableParallelism(), totalmem())
            const marker = await readFile(sleepMarker(home, machineId, claim.pid), 'utf8').catch(() => null)
            return { sessionId: claim.sessionId!, breakdown, memoryBytes, cpuPercent, sleeping: marker === claim.sessionId }
        }))
        return { policy, sessions, runnerBytes: rows.find(row => row.pid === process.pid)?.rssBytes }
    }
}
