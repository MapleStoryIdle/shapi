import { isObject } from '@hapi/protocol'
import type { ToolCallBlock } from '@/chat/types'
import type { I18nContextValue } from '@/lib/i18n-context'
import { memoryWriteResult } from '../growth/memoryReviewId'
import { stripAnsiTerminalSequences } from './AnsiTerminalText'
import type { ShapiAction } from './shapiCommand'

type Translate = I18nContextValue['t']
const limit = 16_384

// Only inspect known result envelopes. Do not traverse rows, search arbitrary
// logs for JSON, or expose any server-supplied text in a status label.
function payload(value: unknown): Record<string, unknown> | undefined {
    for (let depth = 0; depth < 6; depth++) {
        if (typeof value === 'string') {
            if (value.length > limit || !/^\s*[\[{]/.test(value)) return
            try { value = JSON.parse(value) as unknown } catch { return }
        } else if (Array.isArray(value)) {
            if (value.length !== 1 || !isObject(value[0]) || value[0].type !== 'text') return
            value = value[0].text
        } else if (isObject(value)) {
            if ('ok' in value || value.error || 'rows' in value || 'pending' in value || 'saved' in value
                || 'numFiles' in value || 'totalFiles' in value) return value
            const next = value.structuredContent ?? value.content ?? value.stdout ?? value.output ?? value.result ?? value.Ok
            if (next == null) return value
            value = next
        } else return
    }
    return undefined
}

function count(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

const pipelineLabels = {
    queued: 'execution.result.pipelineQueued',
    building: 'execution.result.pipelineBuilding',
    running: 'execution.result.pipelineRunning',
    success: 'execution.result.pipelineSuccess',
    failed: 'execution.result.pipelineFailed',
    canceled: 'execution.result.pipelineCanceled'
} as const

export type PipelineEvidence = { status: keyof typeof pipelineLabels; run?: string }

function pipelineResult(body: Record<string, unknown>, action: ShapiAction): PipelineEvidence | undefined {
    if (body.ok !== true || body.truncated === true) return
    const data = action === 'execution.shapi.pipelineList' ? body.items : body.data
    const item = Array.isArray(data) && data.length === 1 ? data[0] : data
    if (!isObject(item) || item.partial === true || typeof item.status !== 'string' || item.status.length > 24) return
    const raw = item.status.toLowerCase()
    const status = raw === 'failure' || raw === 'fail' ? 'failed' : raw === 'cancelled' ? 'canceled' : raw
    if (!Object.hasOwn(pipelineLabels, status)) return
    // A list may advance to a different run between two identical polls.
    // Compare only known run identifiers, never publish identifiers as labels.
    const id = item.runId ?? item.pipelineRunId ?? item.id
    const valid = (value: unknown) => count(value) || (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value))
    const run = valid(id) && (action === 'execution.shapi.flowRuns' || valid(item.pipelineId))
        ? JSON.stringify([item.provider, item.connectionId, item.pipelineId, id].map(value => valid(value) ? String(value) : ''))
        : undefined
    return { status: status as PipelineEvidence['status'], run }
}

// Decode only completed, typed calls. A successful shell exit alone is not a
// pipeline result, a saved memory or proof of a successful business operation.
export function executionOutcome(block: ToolCallBlock, action: ShapiAction | undefined, failed: boolean, t: Translate) {
    const { name, result } = block.tool
    const search = name === 'Grep' || name === 'Glob'
    if (!action && !search && !failed) return
    const raw = isObject(result) ? result : undefined
    const body = action || search ? payload(result) : undefined
    const error = body?.error ?? raw?.error
    if (failed || body?.ok === false || body?.success === false || body?.isError === true || body?.is_error === true || Boolean(error)) {
        const code = typeof error === 'string' ? error : body?.code ?? raw?.code
        const status = body?.status ?? raw?.status
        if (code === 'api_outcome_unknown') return { uncertain: t('execution.reason.uncertain') }
        if (code === 'db_timeout') return { failure: t('execution.reason.dbTimeout') }
        if (code === 'db_unavailable') return { failure: t('execution.reason.dbUnavailable') }
        if (code === 'api_credential_unavailable' || code === 'credential_denied') return { failure: t('execution.reason.credential') }
        if (status === 403 && code === 'api_upstream_rejected') {
            return { failure: t(action === 'execution.shapi.yunxiao' || action?.startsWith('execution.shapi.flow')
                || action === 'execution.shapi.findMembers' || action === 'execution.shapi.codeup'
                ? 'execution.reason.yunxiao' : 'execution.reason.forbidden') }
        }
        const text = raw?.stderr || raw?.error || (typeof result === 'string' ? result : raw?.stdout)
        const message = typeof text === 'string' ? text.slice(0, 1024) : ''
        if (/\bcommand not found\b|: [\w./-]+: not found\s*$/im.test(message)) return { failure: t('execution.reason.notFound') }
        if (/^(?:connect )?ETIMEDOUT\b|^connection timed out\b/im.test(message)) {
            return { failure: t(action === 'execution.shapi.query' ? 'execution.reason.dbConnect' : 'execution.reason.timeout') }
        }
        if (/^(?:connection (?:lost|reset by peer|closed unexpectedly)|ECONNRESET)\b/im.test(message)) return { uncertain: t('execution.reason.connection') }
        return { failure: true as const }
    }
    if (!body) return
    if (action === 'execution.shapi.suggest' || action === 'execution.shapi.save') {
        const receipt = memoryWriteResult(body)
        if (receipt) return { outcome: t('pending' in receipt ? 'execution.result.review' : 'execution.result.saved') }
    }
    if (action === 'execution.shapi.query' && Array.isArray(body.rows)) {
        return { outcome: t(body.truncated === true ? 'execution.result.sample' : 'execution.result.rows', { n: body.rows.length }) }
    }
    if (search && body.truncated !== true) {
        const n = body.numFiles ?? body.totalFiles
        if (count(n)) return { outcome: t('execution.result.found', { n }) }
    }
    if (action === 'execution.shapi.flowRuns' || action === 'execution.shapi.pipelineList') {
        const pipeline = pipelineResult(body, action)
        if (pipeline) return { outcome: t(pipelineLabels[pipeline.status]), pipeline }
    }
    return undefined
}

// Read just the tail: Bun reports to stderr; Jest/Vitest usually use stdout.
// Require a single unambiguous summary and a separately verified exit status.
export function passedTestCount(result: unknown): number | undefined {
    const streams = isObject(result) ? [result.stdout ?? result.output, result.stderr] : [result]
    let n: number | undefined
    for (const stream of streams) {
        if (typeof stream !== 'string') continue
        const tail = stripAnsiTerminalSequences(stream.slice(-4096))
        if (/^[ \t]*(?:[1-9]\d* fail(?:ed)?\b|Tests:?[ \t]+.*\b[1-9]\d* failed\b)/im.test(tail)) return
        for (const match of tail.matchAll(/^[ \t]*(?:Tests:?[ \t]+(\d+) passed(?:[ \t]+\((\d+)\)|,[ \t]+(\d+) total)|(\d+) pass[ \t]*\r?\n[ \t]*0 fail)[ \t]*\r?$/gim)) {
            const total = Number(match[1] ?? match[4])
            if (n !== undefined || !count(total) || !total || (match[2] ?? match[3]) && total !== Number(match[2] ?? match[3])) return
            n = total
        }
    }
    return n
}

// A failed command is not itself a count. Accept one test-runner summary
// only, never "Test Files", stack traces or a number copied from a test title.
export function failedTestCount(result: unknown): number | undefined {
    const streams = isObject(result) ? [result.stdout ?? result.output, result.stderr] : [result]
    let failures: number | undefined
    for (const stream of streams) {
        if (typeof stream !== 'string') continue
        const tail = stripAnsiTerminalSequences(stream.slice(-4096))
        for (const line of tail.split(/\r?\n/)) {
            const match = /^\s*Tests:?\s+(\d+) failed(?:\s*[,|]\s*\d+ (?:passed|skipped|todo|pending))*\s*(?:\((\d+)\)|,\s*(\d+) total)\s*$/.exec(line)
                ?? /^\s*(\d+) fail\s*$/.exec(line)
            if (!match) continue
            const n = Number(match[1])
            const total = Number(match[2] ?? match[3] ?? match[1])
            if (failures !== undefined || !count(n) || !n || !count(total) || n > total) return
            failures = n
        }
    }
    return failures
}
