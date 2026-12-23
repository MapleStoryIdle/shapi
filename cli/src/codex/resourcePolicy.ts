import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { RunnerResourcePolicySchema, type RunnerResourcePolicy, type RunnerResourceRequest } from '@hapi/protocol/schemas'

// On disk, ignore retired fields without losing sleep settings. RPC stays strict.
const storedPolicy = RunnerResourcePolicySchema.strip()

function policyPath(home: string, machineId: string) {
    return join(home, 'resources-' + createHash('sha256').update(machineId).digest('hex') + '.json')
}

export async function readResourcePolicy(home: string, machineId: string): Promise<RunnerResourcePolicy> {
    try {
        const policy = storedPolicy.parse(JSON.parse(await readFile(policyPath(home, machineId), 'utf8')))
        if (policy.machineId !== machineId) throw new Error('Unexpected resource policy owner')
        return policy
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        return { machineId, minutes: 15, protectedIds: [] }
    }
}

export async function changeResourcePolicy(home: string, machineId: string, request: RunnerResourceRequest) {
    const policy = await readResourcePolicy(home, machineId)
    if (request.action === 'status') return policy
    const toggle = (values: string[], value: string, enabled: boolean) =>
        enabled ? Array.from(new Set([...values, value])) : values.filter(item => item !== value)
    switch (request.action) {
        case 'timeout': policy.minutes = request.minutes; break
        case 'protect': policy.protectedIds = toggle(policy.protectedIds, request.sessionId, request.enabled); break
        case 'sleep': policy.release = { at: Date.now(), sessionId: request.sessionId }; break
    }
    const path = policyPath(home, machineId)
    const temp = path + '.' + process.pid + '.tmp'
    try {
        await writeFile(temp, JSON.stringify(RunnerResourcePolicySchema.parse(policy)), { mode: 0o600 })
        await rename(temp, path)
    } finally {
        await rm(temp, { force: true })
    }
    return policy
}

export function sleepDue(policy: RunnerResourcePolicy, id: string, idleSince: number, now: number): boolean {
    if (policy.protectedIds.includes(id) || now < idleSince) return false
    const request = policy.release
    if (request && (!request.sessionId || request.sessionId === id)
        && request.at > idleSince && request.at <= now && now - request.at < 90_000) return true
    return policy.minutes > 0 && now - idleSince >= policy.minutes * 60_000
}

// Count from the last activity, not from the time the wrapper started.
// Longer user-selected timeouts still get at least 15 minutes of light sleep.
export function deepSleepDue(policy: RunnerResourcePolicy, id: string, idleSince: number, now: number): boolean {
    return policy.minutes > 0 && idleSince > 0 && !policy.protectedIds.includes(id)
        && now - idleSince >= Math.max(60, policy.minutes + 15) * 60_000
}

export function sleepMarker(home: string, machineId: string, pid: number) {
    return policyPath(home, machineId) + '.sleep-' + pid
}
