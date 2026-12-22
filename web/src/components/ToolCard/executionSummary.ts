import { hintText, nativeActivity, terminalActivity } from './activityHints'
import type { CommandWatch } from '@hapi/protocol/schemas'
import { getToolGroupActionKind } from '@/chat/toolGroups'
import { isSubagentToolName } from '@/chat/subagentTool'
import type { ToolCallBlock } from '@/chat/types'
import type { I18nContextValue } from '@/lib/i18n-context'
import { formatMCPTitle, getInputStringAny } from '@/lib/toolInputUtils'
import { basename } from '@/utils/path'
import { isBlockedTool, isFailedTool } from './completedToolSummary'
import { executionOutcome, failedTestCount, passedTestCount, type PipelineEvidence } from './executionOutcome'
import { samePipelineCheck, verificationTarget } from './executionSequence'
import { getCodexPatchChanges } from './codexPatch'
import { getNativeReadTarget } from './fileAccess'
import { shapiToolAction, type ShapiAction } from './shapiCommand'
import { getTerminalCommandForDetail, getTerminalCommandIntent, getTerminalCommandIntentDetail, getTerminalCommandIntentLabel, getTerminalCommandIntentTitle, getTerminalReadRequestLabel, getTerminalVerificationIntent, type TerminalCommandIntent } from './terminalCommandIntent'
import { getTerminalExecutionMeta, isTerminalExecutionTool } from './terminalExecution'

type Translate = I18nContextValue['t']
type Verification = 'test' | 'typecheck' | 'testAndTypecheck' | 'build'
type Phase = 'analyze' | 'edit' | 'verify' | 'release' | 'diagnose'
type ExecutionStage = 'running' | 'pending' | 'approval' | 'completed' | 'failed' | 'blocked'
    | 'missing' | 'stopped' | 'unconfirmed'

export type ExecutionStep = {
    id: string
    block: ToolCallBlock
    action: string
    skill: string | null
    shapiAction?: ShapiAction
    supporting: boolean
    checkingCode: boolean
    phase?: Phase
    batch?: 'read' | 'search' | 'poll'
    wait?: boolean
    target?: string
    recovered?: boolean
    retryCount?: number
    attempt?: number
    pipeline?: PipelineEvidence
    deploying: boolean
    outcome?: string
    failure?: string
    uncertain?: string
    passedTests?: number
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

function pipelinePoll(action: ShapiAction | undefined) {
    return action === 'execution.shapi.flowRuns' || action === 'execution.shapi.pipelineList'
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
    const native = nativeActivity(name, input)
    if (native) return hintText(native, t)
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
    if (name.startsWith('mcp__')) return formatMCPTitle(name, t)
    if (name === 'update_plan') return t('execution.action.plan')
    if (name === 'TodoWrite') return t('execution.action.todos')
    return name
}

// Deliberately narrow: a direct table argument or one plain SELECT source.
// Joins, subqueries, comments, identifiers with credentials and raw arguments
// are never used as display text.
function tableTarget(action: ShapiAction | undefined, input: unknown) {
    let table: string | null | undefined
    if (action === 'execution.shapi.query') {
        const sql = getInputStringAny(input, ['sql'])
        if (!sql || sql.length > 2048 || /--|\/\*|\\|\b(?:join|union|into)\b/i.test(sql)) return
        const normalized = sql.trim().replace(/\s+/g, ' ')
        if (!/^select /i.test(normalized) || /\bselect\b/i.test(normalized.slice(7))) return
        table = /^select [a-z0-9_.*, ]+ from (?:[a-z_]\w*\.)?([a-z_]\w*)(?: (?:where|limit|order by|group by) [^;]+)?;?$/i.exec(normalized)?.[1]
    } else if (action === 'execution.shapi.schema' || action === 'execution.shapi.indexes' || action === 'execution.shapi.ddl') {
        table = getInputStringAny(input, ['table'])
    }
    if (table && /^[a-z][a-z0-9_]{0,47}$/i.test(table) && !/(?:token|secret|password|credential|private|api_?key|ghp_|\d{6})/i.test(table)) return table
    return undefined
}

export function describeExecutionStep(block: ToolCallBlock, t: Translate, watch?: CommandWatch): ExecutionStep {
    const { tool } = block
    const isTerminal = isTerminalExecutionTool(tool.name)
    let verification: Verification | null = null
    let skill: string | null = null
    let shapiAction: ShapiAction | undefined
    let supporting = false
    let checkingCode = false
    let phase: Phase | undefined
    let batch: ExecutionStep['batch']
    let wait = false
    let deploying = false
    let tracksExitStatus = false
    let action: string
    if (isTerminal) {
        const intent = getTerminalCommandIntent(tool.input)
        if (intent?.kind === 'read-request') batch = 'read'
        if (intent?.kind === 'search-files') batch = 'search'
        wait = intent?.kind === 'wait' && /^sleep\s+\d+(?:\.\d+)?[smh]?$/.test(getTerminalCommandForDetail(tool.input) ?? '')
        checkingCode = intent?.kind === 'inspect-git' || intent?.kind === 'run-checks'
        if (intent?.kind === 'read-request' || intent?.kind === 'search-files' || intent?.kind === 'browse-files'
            || intent?.kind === 'inspect-git') phase = 'analyze'
        if (intent?.kind === 'inspect-processes' || intent?.kind === 'inspect-output') phase = 'diagnose'
        if (intent?.kind === 'manage-hapi') shapiAction = intent.action
        if (intent?.kind === 'skill-script') {
            skill = intent.skill
            deploying = skill === 'hapi-upgrade' && intent.script === 'upgrade_remote_hapi_hub.sh'
        }
        if (intent?.kind === 'run-tests' || intent?.kind === 'run-checks'
            || intent?.kind === 'typecheck' || intent?.kind === 'build-project') {
            const checks = getTerminalVerificationIntent(tool.input)
            tracksExitStatus = checks.tracksExitStatus
            verification = checks.test && checks.typecheck ? 'testAndTypecheck'
                : checks.test ? 'test' : checks.typecheck ? 'typecheck' : checks.build ? 'build' : null
        }
        const hint = terminalActivity(tool.input, intent)
        if (hint) {
            action = hintText(hint, t)
            batch = hint === 'search' ? 'search' : ['read', 'section', 'head'].includes(hint) ? 'read' : undefined
            if (batch || hint === 'analyze') phase = 'analyze'
            if (hint === 'edit' || hint === 'write') phase = 'edit'
        } else if (verification === 'testAndTypecheck') action = t('execution.action.testAndTypecheck')
        else if (intent?.kind === 'typecheck' && !verification) action = t('tool.semanticTitle.run-checks')
        else if (intent) action = terminalAction(intent, tool.input, t)
        else action = getInputStringAny(tool.input, ['title'])?.trim() || t('execution.action.run')
        supporting = hint === 'wait' || intent?.kind === 'wait' || intent?.kind === 'inspect-output'
            || action === t('terminal.execution.readCommandOutput') || action === t('execution.action.run')
    } else if (tool.name === 'Skill') {
        skill = getInputStringAny(tool.input, ['skill', 'name'])?.trim() || null
        action = skill ? t('execution.action.skill', { skill }) : tool.name
    } else {
        shapiAction = shapiToolAction(tool.name, tool.input)
        action = shapiAction ? t(shapiAction) : toolAction(block, t)
        if (!shapiAction) {
            const kind = getToolGroupActionKind(block)
            if (kind === 'read' || kind === 'search') batch = kind
            if (kind === 'mutation') phase = 'edit'
            if (kind === 'read' || kind === 'search') phase = 'analyze'
        }
    }

    if (pipelinePoll(shapiAction)) batch = 'poll'
    if (verification === 'build' || deploying) phase = 'release'
    else if (verification || (checkingCode && !phase)) phase = 'verify'
    if (shapiAction === 'execution.shapi.logs' || shapiAction === 'execution.shapi.containerLogs'
        || shapiAction === 'execution.shapi.pods') phase = 'diagnose'
    supporting ||= shapiAction === 'execution.shapi.capabilities' || shapiAction === 'execution.shapi.feedback'
        || pipelinePoll(shapiAction)
    const terminal = isTerminal ? getTerminalExecutionMeta(block) : null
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

    const evidence = stage === 'completed' || stage === 'failed'
        ? executionOutcome(block, shapiAction, stage === 'failed', t) : undefined
    if (evidence?.uncertain) stage = 'missing'
    else if (evidence?.failure) stage = 'failed'
    const failedTests = stage === 'failed' && verification === 'test' && tracksExitStatus && terminal?.exitCode
        ? failedTestCount(tool.result) : undefined
    const failure = typeof evidence?.failure === 'string' ? evidence.failure
        : failedTests ? t('execution.failedTests', { n: failedTests }) : undefined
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
    const passedTests = verified && (verification === 'test' || verification === 'testAndTypecheck')
        ? passedTestCount(tool.result) : undefined
    const target = verification && (stage === 'running' || stage === 'failed' || stage === 'completed')
        ? verificationTarget(tool.input, verification, t('execution.targetSeparator')) : undefined
    if (target) action = verification === 'test' ? t('execution.testFor', { target }) : `${action} · ${target}`
    const table = stage === 'running' && !isTerminal ? tableTarget(shapiAction, tool.input) : undefined
    if (table) action = shapiAction === 'execution.shapi.query' ? t('execution.queryTable', { table }) : action + ' · ' + table
    return { id: block.id, block, target, pipeline: evidence?.pipeline, action: formatExecutionLine(action), skill, shapiAction, supporting, phase, batch, wait,
        checkingCode: checkingCode || Boolean(verification), deploying, outcome: evidence?.outcome, failure, uncertain: evidence?.uncertain, passedTests,
        stage, verification, verified, startedAt, endedAt, statusNotice }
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
    return !step.recovered && step.stage !== 'running' && step.stage !== 'pending' && step.stage !== 'completed'
}

function verificationFlags(steps: readonly ExecutionStep[]) {
    return {
        test: steps.some(({ verification }) => verification === 'test' || verification === 'testAndTypecheck'),
        typecheck: steps.some(({ verification }) => verification === 'typecheck' || verification === 'testAndTypecheck'),
        build: steps.some(({ verification }) => verification === 'build')
    }
}

export function activeExecutionSteps(steps: readonly ExecutionStep[]) {
    const running = steps.filter((step) => step.stage === 'running')
    const primary = running.filter(step => !step.supporting)
    return primary.length ? primary : running.slice(-1)
}

// Collapse adjacent, related actions only. A standalone build, for example,
// does not establish a deployment, and an unrelated operation ends a phase.
function phaseTitle(steps: readonly ExecutionStep[], active: readonly ExecutionStep[], current: ExecutionStep, t: Translate) {
    const phase = current.phase
    if (!phase || active.some(step => step.phase !== phase)) return
    if (active.length < 2) {
        let i = steps.lastIndexOf(current) - 1
        while (i >= 0 && steps[i]?.supporting && steps[i]?.stage === 'completed') i--
        if (steps[i]?.stage !== 'completed' || steps[i]?.phase !== phase) return
    }
    if (phase === 'release' && !active.some(step => step.deploying)) return
    return t(`execution.phase.${phase}`)
}

export function getRunningExecutionLabel(steps: readonly ExecutionStep[], t: Translate, active = activeExecutionSteps(steps), settling = false): string | null {
    const current = active.at(-1)
    if (!current) return null
    const phase = phaseTitle(steps, active, current, t)
    if (settling) {
        if (phase) return phase
        if (current.phase && current.phase !== 'release' && active.every(step => step.phase === current.phase)) {
            return t(`execution.phase.${current.phase}`)
        }
        return t('execution.running.parallel')
    }
    if (active.length > 1) {
        const same = active.every(step => step.action === current.action)
        const title = phase ?? (active.every(step => step.checkingCode) ? t('execution.running.code')
            : same ? t('execution.running', { action: current.action })
            : t('execution.running.parallel'))
        return t('execution.parallel', { title, n: active.length })
    }
    if (current.attempt) return t('execution.retrying', { action: current.action, n: current.attempt })
    if (current.wait || current.batch === 'poll') {
        let index = steps.lastIndexOf(current) - 1
        if (current.batch === 'poll' && steps[index]?.wait && steps[index]?.stage === 'completed') index--
        const previous = steps[index]
        if (previous?.pipeline && ['queued', 'running', 'building'].includes(previous.pipeline.status) && previous.stage === 'completed'
            && (current.wait || samePipelineCheck(previous, current))) return t('execution.running.pipeline')
    }
    if (current.target) {
        if (current.verification === 'test' && current.target.includes(t('execution.targetSeparator'))) {
            return t('execution.running', { action: current.action })
        }
        return t(current.verification === 'test' ? 'execution.running.testTarget'
            : current.verification === 'build' ? 'execution.running.buildTarget' : 'execution.running.typeTarget', { target: current.target })
    }
    if (phase) return phase
    if (current.verification) return t(`execution.running.${current.verification}`)
    if (current.skill === 'hapi-upgrade' && current.block.tool.name === 'Skill') return t('execution.running.prepareDeploy')
    if (current.deploying) return t('execution.running.deploy')
    if (current.action === t('terminal.execution.readCommandOutput') || current.action === t('tool.semanticTitle.wait')) return t('execution.running.wait')
    if (current.shapiAction === 'execution.shapi.feedback') return t('execution.thinking')
    if (current.block.tool.name === 'Skill' && current.skill) return t('execution.running.skill', { skill: current.skill })
    if (current.action === t('execution.action.run') || current.action === t('tool.semanticTitle.manage-hapi')
        || current.action === current.block.tool.name && /^[\w.]+$/.test(current.action)) return t('execution.running.preparing')
    return t('execution.running', { action: current.action })
}

export function getExecutionStatusLabel(steps: readonly ExecutionStep[], t: Translate, active = activeExecutionSteps(steps), settling = false): string | null {
    const approval = steps.find(step => step.stage === 'approval')
    if (approval) return `${t('execution.approval')} · ${approval.action}`
    const running = getRunningExecutionLabel(steps, t, active, settling)
    if (running) return running
    const error = steps.findLast(step => step.stage === 'failed' && !step.recovered)
    if (error) return error.failure ?? t('execution.failed', { action: error.action })
    const queued = steps.find(step => step.stage === 'pending')
    if (queued) return `${t('execution.queued')} · ${queued.action}`
    const diagnostic = steps.findLast(isExecutionDiagnostic)
    if (!diagnostic) return null
    if (diagnostic.uncertain) return diagnostic.uncertain
    const status = diagnostic.statusNotice ? null : getExecutionStageText(diagnostic.stage, t)
    return status ? `${status} · ${diagnostic.action}` : diagnostic.action
}

export function getCompletedVerificationLabel(steps: readonly ExecutionStep[], t: Translate): string | null {
    const checks = steps.filter((step) => step.verification !== null && !step.recovered)
    if (checks.length === 0 || checks.some((step) => !step.verified)) return null
    const { test, typecheck, build } = verificationFlags(checks)
    const tests = checks.filter(step => step.verification === 'test' || step.verification === 'testAndTypecheck')
    const retries = checks.reduce((n, step) => n + (step.retryCount ?? 0), 0)
    if (retries) {
        const label = build && (test || typecheck) ? t('execution.passed.all')
            : t(`execution.passed.${test && typecheck ? 'testAndTypecheck' : test ? 'test' : typecheck ? 'typecheck' : 'build'}`)
        return t('execution.recovered', { label, n: retries })
    }
    if (tests.length === 1 && tests[0]?.passedTests) {
        return t(typecheck ? 'execution.result.checked' : 'execution.result.tests', { n: tests[0].passedTests })
    }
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
    const deployed = script?.deploying
    const retried = verified && done.some(step => step.retryCount)
    const results = [
        retried ? verified : null,
        deployed ? t('execution.result.deployScript') : script ? t('execution.finished', { action: script.action }) : null,
        deployed ? null : skill,
        retried ? null : verified,
        filesLabel
    ].filter((label): label is string => Boolean(label))
    // A confirmed status is more useful than the polling command. Only use
    // the last relevant response, never an earlier success after a newer poll.
    const latest = done.findLast(step => !step.supporting || pipelinePoll(step.shapiAction))
    if (latest?.outcome) return [latest.outcome, ...results].slice(0, 2)
    if (results.length >= 2 || filesLabel || verified) return results.slice(0, 2)
    let actions = done.filter(step => !step.supporting && !step.skill)
    if (!actions.length && !results.length) {
        const fallback = latest ?? done.findLast(step => step.shapiAction !== 'execution.shapi.feedback')
        if (fallback) actions = fallback.shapiAction ? done.filter(step => step.shapiAction === fallback.shapiAction) : [fallback]
    }
    const last = actions.at(-1)
    if (last?.outcome) return [last.outcome, ...results].slice(0, 2)
    const distinct = [...new Set(actions.map(step => step.action))]
    if (distinct.length) {
        const action = distinct.slice(-2).join(' · ')
        const firstAction = actions[0]?.shapiAction
        const repeated = actions.length > 1 && firstAction && actions.every(step => step.shapiAction === firstAction)
        results.push(repeated ? t('execution.repeated', { action, n: actions.length })
            : done.length > 1 ? t('execution.finished', { action }) : action)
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
