import type { CommandWatch } from '@hapi/protocol/schemas'
import { getToolGroupActionKind } from '@/chat/toolGroups'
import { isSubagentToolName } from '@/chat/subagentTool'
import type { ToolCallBlock } from '@/chat/types'
import type { I18nContextValue } from '@/lib/i18n-context'
import { getInputStringAny } from '@/lib/toolInputUtils'
import { basename } from '@/utils/path'
import { isBlockedTool, isFailedTool } from './completedToolSummary'
import { getCodexPatchChanges } from './codexPatch'
import { getNativeReadTarget } from './fileAccess'
import { getTerminalCommandIntent, getTerminalCommandIntentDetail, getTerminalCommandIntentLabel, getTerminalCommandIntentTitle, getTerminalReadRequestLabel, getTerminalVerificationIntent, type TerminalCommandIntent } from './terminalCommandIntent'
import { getTerminalExecutionDetails, isTerminalExecutionTool } from './terminalExecution'

type Translate = I18nContextValue['t']
type Verification = 'test' | 'typecheck' | 'testAndTypecheck' | 'build'
type ExecutionStage = 'running' | 'pending' | 'approval' | 'completed' | 'failed' | 'blocked'
    | 'missing' | 'stopped' | 'unconfirmed'

export type ExecutionStep = {
    id: string
    block: ToolCallBlock
    action: string
    skill: string | null
    supporting: boolean
    stage: ExecutionStage
    verification: Verification | null
    verified: boolean
    statusNotice: boolean
    startedAt: number
    endedAt: number | null
}

export function isSubagentInvocation(block: ToolCallBlock): boolean {
    return block.tool.name === 'CodexAgent' || isSubagentToolName(block.tool.name)
}

export function formatExecutionLine(value: string): string {
    const normalized = value.replace(/\s+/g, ' ').trim()
    return normalized.length > 96 ? `${normalized.slice(0, 95)}…` : normalized
}

function terminalAction(intent: TerminalCommandIntent, input: unknown, t: Translate): string {
    if (intent.kind === 'read-request') return getTerminalReadRequestLabel(intent, t)
    if (intent.kind === 'search-files') {
        if (intent.symbol) {
            const scope = intent.directory === '.' ? null : intent.directory ?? getTerminalCommandIntentDetail(intent, t)
            return [`${t('tool.semanticTitle.search')} ${intent.symbol}`, scope].filter(Boolean).join(' · ')
        }
        if (intent.directory) return getTerminalCommandIntentLabel(input, intent, t)
    }
    if (intent.kind === 'orchestration') {
        const title = getTerminalCommandIntentTitle(intent, t)
        return title === t('terminal.execution.execCommandFallback') ? t('execution.action.run') : title
    }
    if (intent.kind === 'remote-command') {
        if (intent.action?.kind === 'manage-service') return getTerminalCommandIntentTitle(intent.action, t)
        return t(intent.mode === 'transfer' ? 'tool.semanticTitle.transferFiles' : 'tool.semanticTitle.remote-command')
    }
    if (intent.kind === 'request-url') {
        const label = t('tool.semanticTitle.request-url')
        return intent.host ? `${label} ${intent.host}` : label
    }
    const title = getTerminalCommandIntentTitle(intent, t)
    const detail = getTerminalCommandIntentDetail(intent, t)
    return detail ? `${title} ${detail}` : title
}

function toolAction(block: ToolCallBlock, t: Translate): string {
    const { name, input } = block.tool
    const kind = getToolGroupActionKind(block)
    const title = getInputStringAny(input, ['title'])?.trim()
    if (title) return title
    if (kind === 'read' || kind === 'mutation') {
        const target = name === 'CodexPatch' ? getCodexPatchChanges(input)[0] : getNativeReadTarget(input)
        if (target) return t(kind === 'read' ? 'toolGroup.compact.row.readNamed' : 'execution.action.edit', {
            first: basename(target.path)
        })
        return t(kind === 'read' ? 'tool.semanticTitle.readFile' : 'tool.semanticTitle.modifyFile')
    }
    if (kind === 'search' || name === 'WebSearch') {
        const query = getInputStringAny(input, ['pattern', 'query'])?.trim()
        return query ? `${t('tool.semanticTitle.search')} ${query}` : t('tool.semanticTitle.search-files')
    }
    if (kind === 'web') return t('tool.semanticTitle.openUrl')
    if (kind === 'command') return t('execution.action.run')
    return name
}

export function describeExecutionStep(block: ToolCallBlock, t: Translate, watch?: CommandWatch): ExecutionStep {
    const { tool } = block
    const isTerminal = isTerminalExecutionTool(tool.name)
    let verification: Verification | null = null
    let skill: string | null = null
    let supporting = false
    let tracksExitStatus = false
    let action: string
    if (isTerminal) {
        const intent = getTerminalCommandIntent(tool.input)
        if (intent?.kind === 'skill-script') skill = intent.skill
        if (intent?.kind === 'run-tests' || intent?.kind === 'run-checks'
            || intent?.kind === 'typecheck' || intent?.kind === 'build-project') {
            const checks = getTerminalVerificationIntent(tool.input)
            tracksExitStatus = checks.tracksExitStatus
            verification = checks.test && checks.typecheck ? 'testAndTypecheck'
                : checks.test ? 'test' : checks.typecheck ? 'typecheck' : checks.build ? 'build' : null
        }
        if (verification === 'testAndTypecheck') action = t('execution.action.testAndTypecheck')
        else if (intent?.kind === 'typecheck' && !verification) action = t('tool.semanticTitle.run-checks')
        else if (intent) action = terminalAction(intent, tool.input, t)
        else action = getInputStringAny(tool.input, ['title'])?.trim() || t('execution.action.run')
        supporting = intent?.kind === 'wait' || intent?.kind === 'inspect-output'
            || action === t('terminal.execution.readCommandOutput') || action === t('execution.action.run')
    } else if (tool.name === 'Skill') {
        skill = getInputStringAny(tool.input, ['skill', 'name'])?.trim() || null
        action = skill ? t('execution.action.skill', { skill }) : tool.name
    } else {
        action = toolAction(block, t)
    }

    const terminal = isTerminal ? getTerminalExecutionDetails(block) : null
    const resultStatus = terminal?.status?.trim().toLowerCase()
    // Skill normalization intentionally strips the SKILL.md payload. A
    // confirmed load still belongs in history, not in "Result unavailable".
    const recordedResult = tool.state === 'completed'
        && (tool.result != null || tool.name === 'Skill' && tool.resultUnavailableAt == null)
    const watchTerminal = watch?.phase === 'stopped' || watch?.phase === 'unconfirmed' || watch?.phase === 'ended'
    let stage: ExecutionStage
    if (tool.permission?.status === 'pending') stage = 'approval'
    else if (isBlockedTool(block)) stage = 'blocked'
    else if (resultStatus === 'interrupted') stage = 'stopped'
    else if (resultStatus === 'unconfirmed') stage = watch?.phase === 'unconfirmed' ? 'unconfirmed' : 'missing'
    else if (isFailedTool(block)) stage = 'failed'
    else if (recordedResult) stage = 'completed'
    else if (watchTerminal) {
        stage = watch.phase === 'stopped' || watch.phase === 'unconfirmed' ? watch.phase : 'missing'
    } else if (tool.resultUnavailableAt !== undefined && !watch) stage = 'missing'
    else if (tool.state === 'running') stage = 'running'
    else if (tool.state === 'pending') stage = 'pending'
    else stage = 'missing'

    const startedAt = tool.startedAt ?? tool.createdAt
    const recordedDuration = tool.durationMs
    const endedAt = stage === 'running' || stage === 'pending' || stage === 'approval'
        || watchTerminal && !recordedResult && tool.completedAt == null && tool.resultUnavailableAt == null
        ? null
        : typeof recordedDuration === 'number' && Number.isFinite(recordedDuration)
            ? startedAt + Math.max(0, recordedDuration)
            : tool.completedAt ?? tool.resultUnavailableAt ?? startedAt
    const verified = verification !== null && stage === 'completed' && terminal?.exitCode === 0
        && tracksExitStatus
    const statusNotice = watch?.phase === 'stopped' && stage === 'stopped'
        || watch?.phase === 'unconfirmed' && stage === 'unconfirmed'
    return { id: block.id, block, action: formatExecutionLine(action), skill, supporting, stage, verification, verified, startedAt, endedAt, statusNotice }
}

export function getExecutionStageText(stage: ExecutionStage, t: Translate): string | null {
    switch (stage) {
        case 'approval': return t('execution.approval')
        case 'pending': return t('execution.queued')
        case 'blocked': return t('toolGroup.badge.blocked', { n: 1 })
        case 'failed': return t('toolGroup.rowStatus.error')
        case 'missing': return t('execution.resultMissing')
        case 'stopped': return t('execution.stopped')
        case 'unconfirmed': return t('execution.stopUnconfirmed')
        default: return null
    }
}

export function isExecutionDiagnostic(step: ExecutionStep): boolean {
    return step.stage !== 'running' && step.stage !== 'pending' && step.stage !== 'completed'
}

function verificationFlags(steps: readonly ExecutionStep[]) {
    return {
        test: steps.some(({ verification }) => verification === 'test' || verification === 'testAndTypecheck'),
        typecheck: steps.some(({ verification }) => verification === 'typecheck' || verification === 'testAndTypecheck'),
        build: steps.some(({ verification }) => verification === 'build')
    }
}

export function getRunningExecutionLabel(steps: readonly ExecutionStep[], t: Translate): string | null {
    const running = steps.filter((step) => step.stage === 'running')
    const current = running.at(-1)
    if (!current) return null
    const { test, typecheck } = verificationFlags(running)
    if (current.verification !== 'build' && current.verification && test && typecheck) return t('execution.running.testAndTypecheck')
    if (current.verification) return t(`execution.running.${current.verification}`)
    if (current.block.tool.name === 'Skill' && current.skill) return t('execution.running.skill', { skill: current.skill })
    return t('execution.running', { action: current.action })
}

export function getExecutionStatusLabel(steps: readonly ExecutionStep[], t: Translate): string | null {
    const running = getRunningExecutionLabel(steps, t)
    if (running) return running
    const queued = steps.find(step => step.stage === 'pending')
    if (queued) return `${t('execution.queued')} · ${queued.action}`
    const error = steps.findLast(step => step.stage === 'failed')
    if (error) return t('execution.failed', { action: error.action })
    const diagnostic = steps.findLast(isExecutionDiagnostic)
    if (!diagnostic) return null
    const status = diagnostic.statusNotice ? null : getExecutionStageText(diagnostic.stage, t)
    return status ? `${status} · ${diagnostic.action}` : diagnostic.action
}

export function getCompletedVerificationLabel(steps: readonly ExecutionStep[], t: Translate): string | null {
    const checks = steps.filter((step) => step.verification !== null)
    if (checks.length === 0 || checks.some((step) => !step.verified)) return null
    const { test, typecheck, build } = verificationFlags(checks)
    if (test && typecheck) return t('execution.passed.testAndTypecheck')
    if (test) return t('execution.passed.test')
    if (typecheck) return t('execution.passed.typecheck')
    return build ? t('execution.passed.build') : null
}

// Show at most two distinct outcomes. Polls and log inspection are useful in
// the timeline, but must not displace the work that produced the output.
export function getCompletedExecutionHighlights(
    steps: readonly ExecutionStep[],
    files: { read: number; changed: number } | null,
    announcedSkill: string | null,
    t: Translate
): string[] {
    const done = steps.filter(step => step.stage === 'completed')
    const skillStep = done.findLast(step => step.skill)
    const skill = skillStep?.skill
        ? t('execution.usedSkill', { skill: skillStep.skill })
        : announcedSkill ? t('execution.skill', { skill: announcedSkill }) : null
    const verified = getCompletedVerificationLabel(steps, t)
    const filesLabel = [
        files?.changed ? t(files.changed === 1 ? 'toolGroup.compact.modifiedOne' : 'toolGroup.compact.modifiedFiles', { n: files.changed }) : null,
        files?.read ? t(files.read === 1 ? 'toolGroup.compact.readOne' : 'toolGroup.compact.readMany', { n: files.read }) : null
    ].filter(Boolean).join(' · ')
    const script = skillStep && isTerminalExecutionTool(skillStep.block.tool.name) ? skillStep : null
    const results = [
        script ? t('execution.finished', { action: script.action }) : null,
        skill,
        verified,
        filesLabel
    ].filter((label): label is string => Boolean(label))
    if (results.length >= 2 || filesLabel || verified) return results.slice(0, 2)

    const actions = done.filter(step => !step.supporting && !step.skill)
    if (!actions.length && !results.length && done.length) actions.push(done[done.length - 1]!)
    const distinct = [...new Set(actions.map(step => step.action))]
    if (distinct.length) {
        const action = distinct.slice(-2).join(' · ')
        results.push(done.length > 1 ? t('execution.finished', { action }) : action)
    }
    return results
}

export function getExecutionDuration(steps: readonly ExecutionStep[], now: number): number {
    const running = steps.filter((step) => step.stage === 'running')
    if (running.length > 0) return Math.max(0, now - Math.min(...running.map((step) => step.startedAt)))
    const finished = steps.filter((step) => step.endedAt !== null)
    if (finished.length === 0) return 0
    return Math.max(0,
        Math.max(...finished.map((step) => step.endedAt ?? step.startedAt))
        - Math.min(...finished.map((step) => step.startedAt)))
}

export function formatExecutionDuration(durationMs: number, t: Translate): string {
    const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
    if (totalSeconds === 0) return ''
    const h = Math.floor(totalSeconds / 3600)
    const m = Math.floor(totalSeconds / 60) % 60
    const s = totalSeconds % 60
    return h ? t('execution.duration.hms', { h, m })
        : m ? t('execution.duration.ms', { m, s }) : t('execution.duration.s', { s })
}
