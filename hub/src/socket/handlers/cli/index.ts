import { RunnerStateSchema, AgentPipelinePushSchema, MihomoStatusPayloadSchema } from '@hapi/protocol/schemas'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'
import type { CodexCollaborationMode, PermissionMode } from '@hapi/protocol/types'
import type { ExternalCodexRequestPayload } from '@hapi/protocol'
import type { Store, StoredMachine, StoredSession } from '../../../store'
import type { RpcRegistry } from '../../rpcRegistry'
import type { SyncEvent } from '../../../sync/syncEngine'
import type { TerminalRegistry } from '../../terminalRegistry'
import type { CliSocketWithData, SocketServer } from '../../socketTypes'
import type { AccessErrorReason, AccessResult } from './types'
import { registerMachineHandlers } from './machineHandlers'
import { registerRpcHandlers } from './rpcHandlers'
import { registerSessionHandlers } from './sessionHandlers'
import { cleanupTerminalHandlers, registerTerminalHandlers } from './terminalHandlers'
import type { GeneratedImageStore } from '../../../generatedImages/store'

type SessionAlivePayload = {
    sid: string
    time: number
    thinking?: boolean
    mode?: 'local' | 'remote'
    permissionMode?: PermissionMode
    model?: string | null
    modelReasoningEffort?: string | null
    effort?: string | null
    collaborationMode?: CodexCollaborationMode
}

type SessionEndPayload = {
    sid: string
    time: number
}

type SessionReadyPayload = {
    sid: string
    time: number
}

type MachineAlivePayload = {
    machineId: string
    time: number
}

export type CliHandlersDeps = {
    io: SocketServer
    store: Store
    rpcRegistry: RpcRegistry
    terminalRegistry: TerminalRegistry
    onSessionAlive?: (payload: SessionAlivePayload) => void
    onSessionReady?: (payload: SessionReadyPayload) => void
    onSessionEnd?: (payload: SessionEndPayload) => void
    onMachineAlive?: (payload: MachineAlivePayload) => void
    onExternalCodexRequest?: (payload: ExternalCodexRequestPayload & { namespace: string }) => void
    onWebappEvent?: (event: SyncEvent) => void
    hibernateCodex?: (sid: string, threadId: string, launchId: string) => Promise<boolean>
    canParkCodex?: (sid: string, threadId: string) => boolean
    onBackgroundTaskDelta?: (sessionId: string, delta: { started: number; completed: number }) => void
    onSessionActivity?: (sessionId: string, updatedAt: number) => void
    onMessagesConsumed?: (sessionId: string) => void
    generatedImageStore?: GeneratedImageStore
}

export function registerCliHandlers(socket: CliSocketWithData, deps: CliHandlersDeps): void {
    const { io, store, rpcRegistry, terminalRegistry, onSessionAlive, onSessionReady, onSessionEnd, onMachineAlive, onExternalCodexRequest, onWebappEvent, onBackgroundTaskDelta, onSessionActivity, onMessagesConsumed, generatedImageStore } = deps
    const terminalNamespace = io.of('/terminal')
    const namespace = typeof socket.data.namespace === 'string' ? socket.data.namespace : null
    const boundMachineId = socket.data.accessKind === 'runner' ? socket.data.boundMachineId : null

    const resolveSessionAccess = (sessionId: string): AccessResult<StoredSession> => {
        if (!namespace) {
            return { ok: false, reason: 'namespace-missing' }
        }
        const session = store.sessions.getSessionByNamespace(sessionId, namespace)
        if (session && (!boundMachineId || session.machineId === boundMachineId)) {
            return { ok: true, value: session }
        }
        if (store.sessions.getSession(sessionId)) {
            return { ok: false, reason: 'access-denied' }
        }
        return { ok: false, reason: 'not-found' }
    }

    const resolveMachineAccess = (machineId: string): AccessResult<StoredMachine> => {
        if (!namespace) {
            return { ok: false, reason: 'namespace-missing' }
        }
        const machine = store.machines.getMachineByNamespace(machineId, namespace)
        if (machine && (!boundMachineId || machine.id === boundMachineId)) {
            return { ok: true, value: machine }
        }
        if (store.machines.getMachine(machineId)) {
            return { ok: false, reason: 'access-denied' }
        }
        return { ok: false, reason: 'not-found' }
    }

    const auth = socket.handshake.auth as Record<string, unknown> | undefined
    const sessionId = typeof auth?.sessionId === 'string' ? auth.sessionId : null
    if (sessionId && resolveSessionAccess(sessionId).ok) {
        socket.join(`session:${sessionId}`)
    }

    const requestedMachineId = typeof auth?.machineId === 'string' ? auth.machineId : null
    const machineId = boundMachineId ?? requestedMachineId
    if (machineId && resolveMachineAccess(machineId).ok) {
        socket.join(`machine:${machineId}`)
    }

    const emitAccessError = (scope: 'session' | 'machine', id: string, reason: AccessErrorReason) => {
        const message = reason === 'access-denied'
            ? `${scope} access denied`
            : reason === 'not-found'
                ? `${scope} not found`
                : 'Namespace missing'
        socket.emit('error', { message, code: reason, scope, id })
    }

    socket.on('agent-git-pushed', (data) => {
        const parsed = AgentPipelinePushSchema.safeParse(data)
        if (!namespace || !sessionId || !parsed.success || parsed.data.sid !== sessionId) return
        const session = store.sessions.getSessionByNamespace(sessionId, namespace)
        // Session creation stores the Runner identity in metadata.
        const metadata = session?.metadata as { machineId?: string; runnerLaunchId?: string; startedFromRunner?: boolean } | null | undefined
        if (!session || (boundMachineId && (session.machineId ?? metadata?.machineId) !== boundMachineId)) return
        try {
            // An old socket can outlive handoff. Never attach its late receipts
            // to the replacement, or trust unmarked shared legacy trace streams.
            if (parsed.data.launchId && parsed.data.launchId !== metadata?.runnerLaunchId) return
            const owner = session.machineId ?? metadata?.machineId
            if (!parsed.data.launchId && metadata?.startedFromRunner && owner) {
                const machine = store.machines.getMachineByNamespace(owner, namespace)
                if (RunnerStateSchema.safeParse(machine?.runnerState).data?.sessionUpgradeVersion) return
            }
            if (!store.pipelines.listConnections(namespace).length) return
            const { github, launchId } = parsed.data
            if (github) {
                const age = Date.now() - github.startedAt
                if (age < -5000 || age > 16 * 60_000) return
                const valid = () => {
                    const current = store.sessions.getSessionByNamespace(sessionId, namespace)
                    const meta = current?.metadata as typeof metadata
                    return !!current && (current.machineId ?? meta?.machineId) === owner &&
                        meta?.runnerLaunchId === metadata?.runnerLaunchId && (!launchId || launchId === meta?.runnerLaunchId)
                }
                void store.pipelines.attachGithubRun?.(namespace, sessionId, { project: github.project, runId: github.runId },
                    { startedAt: github.startedAt, valid }).catch(() => {})
                return
            }
            let staged = false
            for (const { git, pushedAt } of parsed.data.refs) {
                if (store.pipelines.stagePushes(namespace, sessionId, [git], pushedAt).length) staged = true
            }
            if (staged) onWebappEvent?.({ type: 'session-pipelines-changed', namespace, sessionId })
        } catch {
            // Optional pipeline tracking must not interrupt the session socket.
        }
    })

    socket.on('mihomo-status', (data) => {
        const parsed = MihomoStatusPayloadSchema.safeParse(data)
        if (!namespace || sessionId || !parsed.success || machineId !== parsed.data.machineId
            || !resolveMachineAccess(machineId).ok) return
        onWebappEvent?.({ ...parsed.data, type: 'mihomo-status', namespace })
    })

    registerRpcHandlers(socket, rpcRegistry, (method) => {
        const separator = method.indexOf(':')
        if (separator <= 0) return false
        const scopeId = method.slice(0, separator)
        const name = method.slice(separator + 1)
        if (name === RPC_METHODS.Capability || name === RPC_METHODS.MemoryEmbed || name === RPC_METHODS.ProjectMemoryContext) {
            return !sessionId && auth?.clientType === 'machine-scoped' && scopeId === boundMachineId
                && socket.data.authMode === 'ticket' && !!namespace && resolveMachineAccess(scopeId).ok
        }
        const machine = store.machines.getMachineByNamespace(scopeId, namespace!)
        if (machine) return !boundMachineId || machine.id === boundMachineId
        const session = store.sessions.getSessionByNamespace(scopeId, namespace!)
        return Boolean(session && (!boundMachineId || session.machineId === boundMachineId))
    })
    registerSessionHandlers(socket, {
        store,
        resolveSessionAccess,
        emitAccessError,
        onSessionAlive,
        onSessionReady,
        onSessionEnd,
        onWebappEvent,
        hibernateCodex: deps.hibernateCodex,
        canParkCodex: deps.canParkCodex,
        onBackgroundTaskDelta,
        onSessionActivity,
        onMessagesConsumed,
        generatedImageStore
    })
    registerMachineHandlers(socket, {
        store,
        resolveMachineAccess,
        emitAccessError,
        onMachineAlive,
        onWebappEvent,
        onExternalCodexRequest
    })
    registerTerminalHandlers(socket, {
        terminalRegistry,
        terminalNamespace,
        resolveSessionAccess,
        emitAccessError
    })

    socket.on('ping', (callback: () => void) => {
        callback()
    })

    socket.on('disconnect', () => {
        rpcRegistry.unregisterAll(socket)
        cleanupTerminalHandlers(socket, { terminalRegistry, terminalNamespace })
    })
}
