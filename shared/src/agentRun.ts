import { z } from 'zod'
import type { CodexFailureCode } from './codexFailure'

export const AgentRunStateSchema = z.enum([
    'queued', 'running', 'waiting_input', 'waiting_approval', 'retrying',
    'succeeded', 'failed', 'cancelled'
])
export type AgentRunState = z.infer<typeof AgentRunStateSchema>

export const AgentRunSchema = z.object({
    id: z.string().trim().min(1).max(256),
    sessionId: z.string().trim().min(1).max(256),
    state: AgentRunStateSchema,
    attempt: z.number().int().min(0),
    maxAttempts: z.number().int().min(1).max(10),
    failureCode: z.string().trim().min(1).max(64).optional(),
    failureMessage: z.string().trim().min(1).max(4_000).optional(),
    startedAt: z.number().int().nonnegative().nullable(),
    endedAt: z.number().int().nonnegative().nullable()
}).strict()
export type AgentRun = z.infer<typeof AgentRunSchema>

export const AgentRunPolicySchema = z.object({
    maxAttempts: z.number().int().min(1).max(10).default(3),
    baseDelayMs: z.number().int().positive().max(60_000).default(1_000),
    maxDelayMs: z.number().int().positive().max(300_000).default(30_000)
}).strict()
export type AgentRunPolicy = z.infer<typeof AgentRunPolicySchema>

export type AgentRunTransition = {
    state: AgentRunState
    at: number
    failureCode?: string
    failureMessage?: string
}

const terminalStates = new Set<AgentRunState>(['succeeded', 'failed', 'cancelled'])
const allowedTransitions: Record<AgentRunState, ReadonlySet<AgentRunState>> = {
    queued: new Set(['running', 'failed', 'cancelled']),
    running: new Set(['waiting_input', 'waiting_approval', 'retrying', 'succeeded', 'failed', 'cancelled']),
    waiting_input: new Set(['running', 'failed', 'cancelled']),
    waiting_approval: new Set(['running', 'failed', 'cancelled']),
    retrying: new Set(['running', 'failed', 'cancelled']),
    succeeded: new Set(),
    failed: new Set(),
    cancelled: new Set()
}

export function canTransition(from: AgentRunState, to: AgentRunState): boolean {
    return from === to || allowedTransitions[from].has(to)
}

export function transitionAgentRun(run: AgentRun, transition: AgentRunTransition): AgentRun {
    const next = AgentRunStateSchema.parse(transition.state)
    if (terminalStates.has(run.state) && next !== run.state) {
        throw new Error(`Terminal agent run cannot transition: ${run.state} -> ${next}`)
    }
    if (!canTransition(run.state, next)) {
        throw new Error(`Invalid agent run transition: ${run.state} -> ${next}`)
    }
    if (transition.at < (run.startedAt ?? 0)) {
        throw new Error('Agent run transition timestamp precedes start')
    }
    const updated: AgentRun = {
        ...run,
        state: next,
        attempt: next === 'retrying' ? run.attempt + 1 : run.attempt,
        startedAt: run.startedAt ?? (next === 'running' || next === 'retrying' ? transition.at : null),
        endedAt: terminalStates.has(next) ? transition.at : null,
        ...(transition.failureCode ? { failureCode: transition.failureCode } : {}),
        ...(transition.failureMessage ? { failureMessage: transition.failureMessage } : {})
    }
    return AgentRunSchema.parse(updated)
}

const retryableFailureCodes = new Set<CodexFailureCode>(['network_error', 'model_capacity', 'system_error'])

export function shouldRetryAgentRun(code: string | undefined, attempt: number, policy: AgentRunPolicy): boolean {
    return attempt < policy.maxAttempts && !!code && retryableFailureCodes.has(code as CodexFailureCode)
}

export function retryDelayMs(attempt: number, policy: AgentRunPolicy): number {
    const safeAttempt = Math.max(0, Math.floor(attempt))
    return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** safeAttempt)
}

