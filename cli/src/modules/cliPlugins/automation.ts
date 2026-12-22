import { AutomationConfigSchema } from '@hapi/protocol/schemas'
import { z } from 'zod'
import type { SessionContext } from './writeRequests'

export const automationFailures: Record<string, string> = {
    AUTOMATION_PLAN_MISMATCH: 'Plan changed. Preview again and obtain fresh owner confirmation before creating.',
    AUTOMATION_INVALID_CONFIG: 'Use the config example from shapi plugin help automation plan --json.',
    AUTOMATION_INVALID_SOURCE: 'Use the original active SHAPI-managed Codex session, machine and project.',
    AUTOMATION_INVALID_SCHEDULE: 'Check config.schedule time, cron expression and IANA timeZone.',
    AUTOMATION_LIMIT: 'The workspace has reached its automation limit.',
    AUTOMATION_BUSY: 'An execution is still active. Check list and wait for it to finish before deleting.',
    AUTOMATION_UNAVAILABLE: 'Check the automation service and the task binding to this session.',
    SESSION_UNAVAILABLE: 'Use the original active SHAPI-managed session and its project.',
    ACTION_OUTCOME_UNKNOWN: 'Check automation list before any retry. Never repeat an unverified write.'
}

const example = {
    name: '每日进度', kind: 'session', prompt: '汇总当前项目进度',
    schedule: { mode: 'daily', time: '09:00', timeZone: 'Asia/Shanghai' },
    projectOnly: true, locale: 'zh-CN', newSession: false,
    autoSend: false, autoSave: false, notify: true, retries: 0, enabled: true,
    startAt: null, endAt: null, stopWhen: null, maxRuns: null, onComplete: 'pause'
}

export function automationGuide(action: string) {
    if (action === 'plan') return {
        usage: 'Preview only, in a managed Codex session. Send config as a JSON object or JSON text. Runner binds sourceSessionId, machineId and path; omit them. Show plan.config and plan.nextAt (epoch ms or null) and ask the owner before create.',
        example: { config: example },
        completion: 'Optional config.stopWhen: verifiable condition in plain language (session only). maxRuns: 1–100000 scheduled runs including failures, not retries, cancellations or manual runs. First limit reached pauses the schedule; resume starts a new cycle. Set onComplete=delete only on explicit request: removes schedule and history even if the last run failed. autoSend=false requires approval each time.',
        schedule: 'daily: time HH:mm; weekly: time + dayOfWeek (0=Sun); cron: five-field cron. Include IANA timeZone.',
        window: 'Replace config.startAt and config.endAt at the config root, outside schedule. Use epoch ms or ISO date-time with offset, e.g. YYYY-MM-DDT00:00:00+08:00 for local midnight. Keep null when unspecified.'
    }
    if (action === 'create') return {
        usage: 'Only after explicit owner confirmation of the preview. Copy the exact plan.config and plan.planId from plan; never retry an unknown outcome.',
        example: { config: '<plan.config>', planId: '<plan.planId>', confirmation: 'confirmed' }
    }
    return undefined
}

export function automationRequest(action: 'plan' | 'create', input: Record<string, unknown>, session: SessionContext, machineId?: string) {
    const invalid = (message: string) => ({
        ok: false as const, code: 'INVALID_INPUT', message, ...automationGuide(action)
    })
    if ('operation' in input) return invalid('Omit operation; it is determined by the action.')
    let raw = input.config
    if (typeof raw === 'string') {
        try { raw = JSON.parse(raw) } catch { return invalid('config must contain a valid JSON object.') }
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('Expected a config object.')
    const binding = { sourceSessionId: session.sessionId, machineId, path: session.directory }
    const candidate: Record<string, unknown> = { ...binding, ...raw }
    const schedule = candidate.schedule
    if (schedule && typeof schedule === 'object' && !Array.isArray(schedule)) {
        const fields: Record<string, unknown> = { ...schedule }
        for (const key of ['startAt', 'endAt']) {
            if (!Object.hasOwn(fields, key)) continue
            // A null template placeholder is not a second supplied date.
            if (candidate[key] != null && fields[key] != null) return invalid('Supply only config.' + key + ', not both it and config.schedule.' + key)
            candidate[key] ??= fields[key]
            delete fields[key]
        }
        candidate.schedule = fields
    }
    for (const key of ['startAt', 'endAt']) {
        const value = candidate[key]
        if (typeof value !== 'string') continue
        if (!z.iso.datetime({ offset: true }).safeParse(value).success) return invalid('config.' + key + ' requires epoch ms or ISO date-time with offset.')
        candidate[key] = Date.parse(value)
    }
    const parsed = AutomationConfigSchema.safeParse(candidate)
    if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 8).map(issue =>
            issue.code === 'custom' && !issue.path.length
                ? 'config.kind=session requires a non-empty prompt and, for newSession=true, a model.'
                : ['config', ...issue.path].join('.') + ': ' + issue.message.slice(0, 160))
        return invalid(issues.join('; '))
    }
    const config = parsed.data
    if (config.sourceSessionId !== session.sessionId || config.path !== session.directory
        || (machineId && config.machineId !== machineId)) {
        return invalid('config must match the current SHAPI session, machine and directory. Do not use a Codex session ID.')
    }
    if (action === 'create' && (input.confirmation !== 'confirmed' || typeof input.planId !== 'string' || !/^[a-f0-9]{64}$/.test(input.planId))) {
        return invalid('Expected the exact planId and confirmation=confirmed after owner approval.')
    }
    return { ok: true as const, request: { ...input, config, operation: action } }
}
