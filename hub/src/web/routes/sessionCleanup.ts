import type { SessionCleanupPreview, SessionCleanupRequest } from '@hapi/protocol/schemas'
import type { Store } from '../../store'
import type { Session, SyncEngine } from '../../sync/syncEngine'

type CleanupEngine = Pick<SyncEngine, 'getSessionsByNamespace' | 'getSessionByNamespace' | 'getMachineByNamespace' | 'listCodexLocalSessions' | 'deleteSession'>

const DESKTOP_PROBE_TIMEOUT_MS = 5_000
const PROTECTION_MAX_AGE_MS = 5_000
const WORK_BUDGET_MS = 8

// A disconnected SHAPI child can still have a live conversation on the desktop.
// Use the same per-machine activity signal as the sidebar. Never touch transcripts.
async function desktopProtection(engine: CleanupEngine, namespace: string, sessions: Session[], cutoff: number) {
    const machineIds = new Set<string>()
    for (const { metadata } of sessions) {
        if (metadata?.codexSessionId && metadata.machineId && metadata.lifecycleState !== 'archived') {
            machineIds.add(metadata.machineId)
        }
    }
    const snapshots = new Map<string, { threads: Set<string>; observedAt: number }>()
    const limit = 100
    await Promise.all([...machineIds].map(async machineId => {
        if (!engine.getMachineByNamespace(machineId, namespace)?.active) return
        const result = await engine.listCodexLocalSessions(machineId, limit, {
            forceRefresh: true, timeoutMs: DESKTOP_PROBE_TIMEOUT_MS
        }).catch(() => null)
        if (!result?.success) return
        const recent = result.sessions.filter(row =>
            row.runState === 'processing' || row.waitingForUserInput
            || (row.modifiedAt < 1e12 ? row.modifiedAt * 1000 : row.modifiedAt) >= cutoff
        )
        // The Runner caps its result. If even the last row is recent, the
        // snapshot cannot rule out more recent continuations outside that cap.
        if (recent.length >= limit) return
        snapshots.set(machineId, { threads: new Set(recent.map(row => row.id)), observedAt: performance.now() })
    }))
    return (session: Session) => {
        const meta = session.metadata
        if (!meta?.codexSessionId || !meta.machineId || meta.lifecycleState === 'archived') return false
        const snapshot = snapshots.get(meta.machineId)
        // Offline, unreadable, or stale during a large cleanup: skip rather than guessing.
        return !snapshot || performance.now() - snapshot.observedAt > PROTECTION_MAX_AGE_MS
            || snapshot.threads.has(meta.codexSessionId)
    }
}

function lastActivity(session: Session): number {
    return Math.max(session.createdAt, session.activeAt, session.updatedAt)
}

export async function cleanupSessionHistory(
    engine: CleanupEngine,
    store: Store,
    namespace: string,
    days: SessionCleanupRequest['days'],
    confirmed?: SessionCleanupRequest['targets'],
    signal?: AbortSignal
): Promise<SessionCleanupPreview & { deleted: string[] }> {
    const cutoff = Date.now() - days * 86_400_000
    const expected = confirmed && new Map(confirmed.map(item => [item.id, item.revision]))
    // Confirmed batches already name the exact IDs; don't scan the workspace again.
    const sessions = confirmed
        ? confirmed.flatMap(({ id }) => engine.getSessionByNamespace(id, namespace) ?? [])
        : engine.getSessionsByNamespace(namespace)
    const candidates = sessions.filter(session => session.namespace === namespace && lastActivity(session) < cutoff)
    const targets: SessionCleanupPreview['targets'] = []
    const deleted: string[] = []
    let sliceStart = performance.now()

    const revisionFor = (session: Session): string | null => {
        if (session.namespace !== namespace || lastActivity(session) >= cutoff
            || session.active || session.thinking || (session.backgroundTaskCount ?? 0) > 0
            || Object.keys(session.agentState?.requests ?? {}).length) return null
        const stored = store.sessions.historyCleanupRevision(namespace, session.id, cutoff)
        if (!stored) return null
        const revision = [days, stored, session.activeAt, session.updatedAt, session.metadataVersion, session.agentStateVersion].join(':')
        return !expected || expected.get(session.id) === revision ? revision : null
    }

    // Check local protections first; pinned/linked/active sessions need no native RPC.
    const eligible: Session[] = []
    for (const candidate of candidates) {
        if (performance.now() - sliceStart >= WORK_BUDGET_MS) {
            await new Promise<void>(resolve => setImmediate(resolve))
            sliceStart = performance.now()
        }
        if (signal?.aborted) break
        if (revisionFor(candidate)) eligible.push(candidate)
    }
    const isProtected = await desktopProtection(engine, namespace, signal?.aborted ? [] : eligible, cutoff)
    sliceStart = performance.now()
    for (const candidate of eligible) {
        if (performance.now() - sliceStart >= WORK_BUDGET_MS) {
            await new Promise<void>(resolve => setImmediate(resolve))
            sliceStart = performance.now()
        }
        if (signal?.aborted) break
        const session = engine.getSessionByNamespace(candidate.id, namespace)
        if (!session || isProtected(session)) continue
        // No yield between these final guards and the synchronous SQLite delete in SessionCache.
        const revision = revisionFor(session)
        if (!revision) continue
        if (expected) {
            await engine.deleteSession(session.id)
            deleted.push(session.id)
        } else {
            const meta = session.metadata
            const title = meta?.name?.trim() || meta?.summary?.text?.trim() || meta?.path || session.id
            targets.push({ id: session.id, revision, updatedAt: lastActivity(session), title: title.slice(0, 160) })
        }
    }
    targets.sort((a, b) => a.updatedAt - b.updatedAt)
    return { days, targets, deleted, protectedCount: candidates.length - targets.length - deleted.length }
}
