import { AGENT_MESSAGE_PAYLOAD_TYPE, type ClientToServerEvents } from '@hapi/protocol'
import { DataImportSchema } from '@hapi/protocol/schemas'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { CodexCollaborationMode, PermissionMode } from '@hapi/protocol/types'
import { isRedundantGoalStatusEventContent, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import type { Store, StoredSession } from '../../../store'
import type { SyncEvent } from '../../../sync/syncEngine'
import { extractTodoWriteTodosFromMessageContent } from '../../../sync/todos'
import { extractTeamStateFromMessageContent, applyTeamStateDelta } from '../../../sync/teams'
import { extractBackgroundTaskDelta } from '../../../sync/backgroundTasks'
import { shouldRecordSessionActivity } from '../../../sync/sessionActivity'
import type { CliSocketWithData } from '../../socketTypes'
import type { SessionEndReason } from '@hapi/protocol'
import type { AccessErrorReason, AccessResult } from './types'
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
    serviceTier?: string | null
    collaborationMode?: CodexCollaborationMode
}

type SessionEndPayload = {
    sid: string
    time: number
    reason?: SessionEndReason
}

type SessionReadyPayload = {
    sid: string
    time: number
}

type ResolveSessionAccess = (sessionId: string) => AccessResult<StoredSession>

type EmitAccessError = (scope: 'session' | 'machine', id: string, reason: AccessErrorReason) => void

type UpdateMetadataHandler = ClientToServerEvents['update-metadata']
type UpdateStateHandler = ClientToServerEvents['update-state']

const messageSchema = z.object({
    sid: z.string(),
    message: z.union([z.string(), z.unknown()]),
    localId: z.string().optional()
})

const updateMetadataSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    metadata: z.unknown()
})

const updateStateSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    agentState: z.unknown().nullable()
})

const generatedImageStoreSchema = z.object({
    sid: z.string().min(1),
    imageId: z.string().min(1).max(256),
    fileName: z.string().max(512),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']),
    bytes: z.union([z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
})

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function getGeneratedImageMessage(value: unknown) {
    const message = asRecord(value)
    const envelope = asRecord(message?.content)
    const data = asRecord(envelope?.data)
    if (message?.role !== 'agent' || envelope?.type !== AGENT_MESSAGE_PAYLOAD_TYPE || data?.type !== 'generated-image') {
        return null
    }
    const imageId = data.imageId ?? data.image_id
    return typeof imageId === 'string' ? { message, envelope, data, imageId } : null
}

export type SessionHandlersDeps = {
    store: Store
    resolveSessionAccess: ResolveSessionAccess
    emitAccessError: EmitAccessError
    onSessionAlive?: (payload: SessionAlivePayload) => void
    onSessionReady?: (payload: SessionReadyPayload) => void
    onSessionEnd?: (payload: SessionEndPayload) => void
    onWebappEvent?: (event: SyncEvent) => void
    hibernateCodex?: (sid: string, threadId: string, launchId: string) => Promise<boolean>
    canParkCodex?: (sid: string, threadId: string) => boolean
    onBackgroundTaskDelta?: (sessionId: string, delta: { started: number; completed: number }) => void
    onSessionActivity?: (sessionId: string, updatedAt: number) => void
    /** Delegates session-end immediate-queue sweep to the MessageService layer. */
    /** Drops the queued-thinking grace so synchronous CLI handlers (e.g. slash
     *  commands) don't leave the spinner stuck for the full grace window. */
    onMessagesConsumed?: (sessionId: string) => void
    generatedImageStore?: GeneratedImageStore
}

export function registerSessionHandlers(socket: CliSocketWithData, deps: SessionHandlersDeps): void {
    const { store, resolveSessionAccess, emitAccessError, onSessionAlive, onSessionReady, onSessionEnd, onWebappEvent, onBackgroundTaskDelta, onSessionActivity, onMessagesConsumed, generatedImageStore } = deps

    socket.on('data-view:store', (request, callback) => {
        if (typeof callback !== 'function') return
        const parsed = z.object({ sid: z.string().min(1), input: DataImportSchema }).safeParse(request)
        if (!parsed.success) return callback({ success: false, error: 'Invalid data' })
        const { sid, input } = parsed.data
        const access = resolveSessionAccess(sid)
        if (!access.ok || socket.handshake.auth?.sessionId !== sid) {
            return callback({ success: false, error: 'Session access denied' })
        }
        try {
            const card = store.dataViews.create(access.value.namespace, sid, input)
            callback({ success: true, id: card.id, count: card.count })
        } catch {
            callback({ success: false, error: 'Invalid data or storage limit exceeded' })
        }
    })

    socket.on('generated-image:store', async (data, callback) => {
        const parsed = generatedImageStoreSchema.safeParse(data)
        if (!parsed.success) {
            callback({ success: false, error: 'Invalid generated image' })
            return
        }

        const sessionAccess = resolveSessionAccess(parsed.data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', parsed.data.sid, sessionAccess.reason)
            callback({ success: false, error: 'Session access denied' })
            return
        }

        if (!generatedImageStore) {
            callback({ success: false, error: 'Generated image storage unavailable' })
            return
        }

        try {
            await generatedImageStore.persist({
                namespace: sessionAccess.value.namespace,
                imageId: parsed.data.imageId,
                fileName: parsed.data.fileName,
                mimeType: parsed.data.mimeType,
                bytes: parsed.data.bytes
            })
            callback({ success: true })
        } catch (error) {
            callback({
                success: false,
                error: error instanceof Error ? error.message : 'Failed to store generated image'
            })
        }
    })

    socket.on('message', async (data: unknown) => {
        const parsed = messageSchema.safeParse(data)
        if (!parsed.success) {
            return
        }

        const { sid, localId } = parsed.data
        const raw = parsed.data.message

        let content = typeof raw === 'string'
            ? (() => {
                try {
                    return JSON.parse(raw) as unknown
                } catch {
                    return raw
                }
            })()
            : raw

        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', sid, sessionAccess.reason)
            return
        }
        const session = sessionAccess.value

        if (isRedundantGoalStatusEventContent(content)) {
            return
        }

        const image = getGeneratedImageMessage(content)
        if (image && generatedImageStore) {
            const contentHash = await generatedImageStore.getContentHash(session.namespace, image.imageId)
            const imageData = { ...image.data }
            // Only accept the digest derived from bytes persisted by the Hub.
            delete imageData.contentHash
            if (contentHash) {
                // A queued user message only starts the next turn when invoked.
                // Order by invocation, not arrival, so queueing doesn't break dedup.
                const previous = store.messages.findLatestMessage(sid, candidate => (
                    (candidate.invokedAt !== null && unwrapRoleWrappedRecordEnvelope(candidate.content)?.role === 'user')
                    || getGeneratedImageMessage(candidate.content)?.data.contentHash === contentHash
                ), 'position')
                if (getGeneratedImageMessage(previous?.content)?.data.contentHash === contentHash) return
                imageData.contentHash = contentHash
            }
            content = { ...image.message, content: { ...image.envelope, data: imageData } }
        }

        const msg = store.messages.addMessage(sid, content, localId)
        if (shouldRecordSessionActivity(content)) {
            onSessionActivity?.(sid, msg.createdAt)
        }

        const todos = extractTodoWriteTodosFromMessageContent(content)
        if (todos) {
            const updated = store.sessions.setSessionTodos(sid, todos, msg.createdAt, session.namespace)
            if (updated) {
                onWebappEvent?.({ type: 'session-updated', sessionId: sid })
            }
        }

        const teamDelta = extractTeamStateFromMessageContent(content)
        if (teamDelta) {
            const existingSession = store.sessions.getSession(sid)
            const existingTeamState = existingSession?.teamState as import('@hapi/protocol/types').TeamState | null | undefined
            const newTeamState = applyTeamStateDelta(existingTeamState ?? null, teamDelta)
            const updated = store.sessions.setSessionTeamState(sid, newTeamState, msg.createdAt, session.namespace)
            if (updated) {
                onWebappEvent?.({ type: 'session-updated', sessionId: sid })
            }
        }

        const bgDelta = extractBackgroundTaskDelta(content)
        if (bgDelta) {
            onBackgroundTaskDelta?.(sid, bgDelta)
        }

        const update = {
            id: randomUUID(),
            seq: msg.seq,
            createdAt: Date.now(),
            body: {
                t: 'new-message' as const,
                sid,
                message: {
                    id: msg.id,
                    seq: msg.seq,
                    createdAt: msg.createdAt,
                    localId: msg.localId,
                    content: msg.content
                }
            }
        }
        socket.to(`session:${sid}`).emit('update', update)

        onWebappEvent?.({
            type: 'message-received',
            sessionId: sid,
            message: {
                id: msg.id,
                seq: msg.seq,
                localId: msg.localId,
                content: msg.content,
                createdAt: msg.createdAt,
                invokedAt: msg.invokedAt
            }
        })
    })

    const handleUpdateMetadata: UpdateMetadataHandler = (data, cb) => {
        const parsed = updateMetadataSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, metadata, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const result = store.sessions.updateSessionMetadata(
            sid,
            metadata,
            expectedVersion,
            sessionAccess.value.namespace
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, metadata: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, metadata: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    // Broadcast the persisted (merged) value, not the pre-merge
                    // payload — otherwise other CLIs in the session room would
                    // overwrite their local cache with a tokenless metadata
                    // snapshot even though the DB row was preserved.
                    // See store.sessions.mergeSessionMetadata for the merge
                    // contract.
                    metadata: { version: result.version, value: result.value },
                    agentState: null
                }
            }
            socket.to(`session:${sid}`).emit('update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid })
        }
    }

    socket.on('update-metadata', handleUpdateMetadata)

    const handleUpdateState: UpdateStateHandler = (data, cb) => {
        const parsed = updateStateSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, agentState, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const result = store.sessions.updateSessionAgentState(
            sid,
            agentState,
            expectedVersion,
            sessionAccess.value.namespace
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, agentState: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, agentState: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    metadata: null,
                    agentState: { version: result.version, value: agentState }
                }
            }
            socket.to(`session:${sid}`).emit('update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid })
        }
    }

    socket.on('update-state', handleUpdateState)

    socket.on('session-hibernate', data => {
        const parsed = z.object({ sid: z.string().min(1).max(256), threadId: z.string().min(1).max(200), launchId: z.string().uuid() }).safeParse(data)
        if (!parsed.success || socket.handshake.auth?.sessionId !== parsed.data.sid || !resolveSessionAccess(parsed.data.sid).ok) return
        const { sid, threadId, launchId } = parsed.data
        void deps.hibernateCodex?.(sid, threadId, launchId).catch(() => false)
    })

    socket.on('session-can-park', (data, callback) => {
        if (typeof callback !== 'function') return
        const parsed = z.object({ sid: z.string().min(1).max(512), threadId: z.string().min(1).max(512) }).safeParse(data)
        if (!parsed.success || socket.handshake.auth?.sessionId !== parsed.data.sid
            || !resolveSessionAccess(parsed.data.sid).ok) return callback(false)
        callback(deps.canParkCodex?.(parsed.data.sid, parsed.data.threadId) === true)
    })

    socket.on('session-alive', (data: SessionAlivePayload) => {
        if (!data || typeof data.sid !== 'string' || typeof data.time !== 'number') {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        onSessionAlive?.(data)
    })

    socket.on('session-ready', (data: SessionReadyPayload) => {
        if (!data || typeof data.sid !== 'string' || typeof data.time !== 'number') {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        onSessionReady?.(data)
    })

    socket.on('messages-consumed', (data: { sid: string; localIds: string[]; clearQueuedThinkingGrace?: boolean }) => {
        if (!data || typeof data.sid !== 'string' || !Array.isArray(data.localIds)) {
            return
        }
        const localIds = data.localIds.filter((id): id is string => typeof id === 'string')
        if (localIds.length === 0) {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        const invokedAt = Date.now()
        try {
            const session = sessionAccess.value
            const meta = asRecord(session.metadata)
            const model = session.model?.trim()
            // Capture the selected configuration at consumption, not the model selected
            // when someone later opens history. This does not prove the provider used it.
            const stamped = store.messages.markMessagesInvoked(data.sid, localIds, invokedAt,
                meta?.flavor === 'codex' && meta.controlOwner !== 'external' && meta.lifecycleState !== 'imported'
                    && data.clearQueuedThinkingGrace !== true && model && model !== 'auto' && model.length <= 160
                    ? { model, reasoningEffort: session.modelReasoningEffort, serviceTier: session.serviceTier }
                    : undefined)
            const injections = store.growth?.costs.injections
            if (data.clearQueuedThinkingGrace) injections?.discard('s:' + data.sid, localIds)
            else injections?.consume('s:' + data.sid, localIds, invokedAt)
            onSessionActivity?.(data.sid, invokedAt)
            // Only drop the queued-thinking grace when the CLI explicitly opts in
            // (synchronous handlers like slash commands that will never send
            // their own `thinking=true` keepalive). Normal queue drains still
            // need the grace so the spinner doesn't flicker between the queue
            // shift and `backend.prompt` start.
            if (data.clearQueuedThinkingGrace === true) {
                onMessagesConsumed?.(data.sid)
            }
            // Emit only after the DB write succeeds. Otherwise a transient SQLite
            // failure would broadcast an `invokedAt` that was never persisted —
            // live clients would hide the queued rows while a refresh / secondary
            // client would see them as queued again, diverging the state.
            onWebappEvent?.({
                type: 'messages-consumed', source: 'runner', sessionId: data.sid, localIds, invokedAt,
                ...(stamped ? { codexTurnConfig: stamped } : {})
            })
        } catch (err) {
            console.error('markMessagesInvoked failed', err)
        }
    })

    socket.on('session-end', (data: SessionEndPayload) => {
        if (!data || typeof data.sid !== 'string' || typeof data.time !== 'number') {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }

        // Session exit is not evidence that queued input reached the agent.
        // Keep unacknowledged rows queued; only messages-consumed settles them.
        onSessionEnd?.(data)
    })
}
