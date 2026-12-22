import type { Machine, Session } from '@hapi/protocol/types'
import { SessionUpgradeProbeSchema, type SessionUpgradeProbe } from '@hapi/protocol/schemas'

function olderWrapper(current: string | undefined, installed: string): boolean {
    // Legacy sessions predate the per-process version. A verified re-adoption
    // by a capable daemon is still mandatory before touching such a session.
    if (current === undefined) return true
    if (current === installed) return false
    if (!/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(current)) return false
    const target = installed.split('.').map(Number)
    for (const [index, part] of current.split('.').entries()) {
        if (Number(part) !== target[index]) return Number(part) < target[index]
    }
    return false
}

export function sessionUpgradeProbe(session: Session, machine: Machine | undefined, hibernate = false): SessionUpgradeProbe | null {
    const meta = session.metadata
    const version = machine?.runnerState?.sessionUpgradeVersion
    if (!machine?.active || machine.namespace !== session.namespace || machine.runnerState?.status !== 'running'
        || !version || machine.metadata?.runnerVersion !== version || meta?.machineId !== machine.id
        || !meta.startedFromRunner || !meta.runnerLaunchId
        || (hibernate ? meta.runnerVersion !== version || meta.flavor !== 'codex' || !machine.metadata.managedCodexRuntime
            : !olderWrapper(meta.runnerVersion, version))
        || !session.active || session.thinking || session.backgroundTaskCount || session.agentState?.controlledByUser !== false
        || session.agentState.codex?.activeSubagentId || session.agentState.codex?.steerableTurnId
        || session.agentState.codex?.commandWatch?.items.some(item => item.phase !== 'stopped' && item.phase !== 'ended')
        || Object.keys(session.agentState.requests ?? {}).length || meta.controlOwner === 'external'
        || meta.lifecycleState !== 'running' || meta.codexSwitchState === 'switching'
        || (meta.flavor !== 'codex' && meta.flavor !== 'claude')) return null
    const parsed = SessionUpgradeProbeSchema.safeParse({
        sessionId: session.id, directory: meta.path, launchId: meta.runnerLaunchId, pid: meta.hostPid, version, ...(hibernate ? { hibernate: true } : {}),
        flavor: meta.flavor, threadId: meta.flavor === 'codex' ? meta.codexSessionId : meta.claudeSessionId
    })
    return parsed.success ? parsed.data : null
}
