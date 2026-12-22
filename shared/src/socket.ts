import type { AgentPipelinePush } from './schemas'
import { z } from 'zod'
import type { LocalServiceTransportEvents } from './localServices'
import type { CodexCollaborationMode, PermissionMode } from './modes'
import type { CodexLocalSessionSnapshotVersion } from './codexSnapshot'
import type { NativeCodexAttachment } from './nativeCodexAttachments'
import type { MihomoStatus, CodexLocalSessionListUpdate, SessionEndReason, NativeCodexAttachmentReadRequest } from './schemas'
export { SessionEndReasonSchema, type SessionEndReason } from './schemas'

export type SocketErrorReason = 'namespace-missing' | 'access-denied' | 'not-found'

type NativeCodexRealtimeSocketSnapshot = {
    version: CodexLocalSessionSnapshotVersion
    revision: number
    status: unknown
    timing: { cache: 'hit' | 'miss'; durationMs: number }
}

/**
 * A pending request reported by a Codex session that was launched outside of
 * SHAPI.  The runner forwards only routing metadata; command contents and
 * question text deliberately stay on the local machine.
 */
export const ExternalCodexRequestKindSchema = z.enum(['permission', 'user-input'])
export type ExternalCodexRequestKind = z.infer<typeof ExternalCodexRequestKindSchema>

export const ExternalCodexRequestPayloadSchema = z.object({
    machineId: z.string().min(1).max(200),
    codexSessionId: z.string().min(1).max(200),
    requestId: z.string().min(1).max(300),
    kind: ExternalCodexRequestKindSchema,
    toolName: z.string().min(1).max(200).optional(),
    /** Defaults preserve older PreToolUse hook commands. */
    phase: z.enum(['requested', 'resolved']).default('requested'),
    turnId: z.string().min(1).max(200).optional(),
    observedAt: z.number().int().nonnegative().optional()
})

export type ExternalCodexRequestPayload = z.infer<typeof ExternalCodexRequestPayloadSchema>

export const TerminalOpenPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive()
})

export type TerminalOpenPayload = z.infer<typeof TerminalOpenPayloadSchema>

export const TerminalWritePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    data: z.string()
})

export type TerminalWritePayload = z.infer<typeof TerminalWritePayloadSchema>

export const TerminalResizePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive()
})

export type TerminalResizePayload = z.infer<typeof TerminalResizePayloadSchema>

export const TerminalClosePayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1)
})

export type TerminalClosePayload = z.infer<typeof TerminalClosePayloadSchema>

export const TerminalReadyPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1)
})

export type TerminalReadyPayload = z.infer<typeof TerminalReadyPayloadSchema>

export const TerminalOutputPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    data: z.string()
})

export type TerminalOutputPayload = z.infer<typeof TerminalOutputPayloadSchema>

export const TerminalExitPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    code: z.number().int().nullable(),
    signal: z.string().nullable()
})

export type TerminalExitPayload = z.infer<typeof TerminalExitPayloadSchema>

export const TerminalErrorPayloadSchema = z.object({
    sessionId: z.string().min(1),
    terminalId: z.string().min(1),
    message: z.string()
})

export type TerminalErrorPayload = z.infer<typeof TerminalErrorPayloadSchema>

export type BinaryFileReadRequest = {
    type: 'session-file'
    path: string
} | {
    /** Runner-owned workspace file. The hub resolves `cwd` from stored session metadata. */
    type: 'machine-file'
    cwd: string
    path: string
} | {
    type: 'generated-image'
    imageId: string
} | {
    type: 'generated-image-file'
    path: string
    mimeType: string
    size: number
    mtimeMs: number
    fileName?: string | null
} | {
    type: 'uploaded-file'
    sessionId: string
    path: string
} | NativeCodexAttachmentReadRequest

export type BinaryFileReadResponse = {
    success: true
    bytes: Uint8Array | ArrayBuffer
    mimeType?: string | null
    fileName?: string | null
    size?: number
    mtimeMs?: number
} | {
    success: false
    error: string
}

/** Runner-private staging for a feedback file addressed to an original Codex thread. */
export type NativeKanbanFeedbackStageRequest = {
    artifactId: string
    codexSessionId: string
    /** Monitor tasks may target sessions originally created by SHAPI. */
    purpose?: 'feedback' | 'monitor'
    filename: string
    size: number
    sha256: string
    bytes: Uint8Array | ArrayBuffer
}

export type NativeKanbanFeedbackStageResponse =
    | { success: true; path: string }
    | { success: false; error: string }

export type NativeKanbanFeedbackDeleteRequest = {
    artifactId: string
    codexSessionId: string
    sha256: string
}

export type NativeKanbanFeedbackDeleteResponse =
    | { success: true; deleted: boolean }
    | { success: false; error: string }

/** Runner-private staging for a browser attachment sent to an original Codex thread. */
export type NativeCodexAttachmentStageRequest = {
    attachmentId: string
    codexSessionId: string
    filename: string
    mimeType: string
    size: number
    sha256: string
    bytes: Uint8Array | ArrayBuffer
}

export type NativeCodexAttachmentStageResponse =
    | { success: true; attachment: NativeCodexAttachment }
    | { success: false; error: string; code?: 'not_native_session' }

export type NativeCodexAttachmentDeleteRequest = {
    attachmentId: string
    codexSessionId: string
}

export type NativeCodexAttachmentDeleteResponse =
    | { success: true; deleted: boolean }
    | { success: false; error: string; code?: 'not_native_session' }

/** A generated image copied from the CLI to durable hub storage. */
export type GeneratedImageStoreRequest = {
    sid: string
    imageId: string
    fileName: string
    mimeType: string
    bytes: Uint8Array | ArrayBuffer
}

export type GeneratedImageStoreResponse = {
    success: true
} | {
    success: false
    error: string
}

export const UpdateNewMessageBodySchema = z.object({
    t: z.literal('new-message'),
    sid: z.string(),
    message: z.object({
        id: z.string(),
        seq: z.number(),
        createdAt: z.number(),
        localId: z.string().nullable().optional(),
        content: z.unknown()
    })
})

export type UpdateNewMessageBody = z.infer<typeof UpdateNewMessageBodySchema>

export const UpdateSessionBodySchema = z.object({
    t: z.literal('update-session'),
    sid: z.string(),
    metadata: z.object({
        version: z.number(),
        value: z.unknown()
    }).nullable(),
    agentState: z.object({
        version: z.number(),
        value: z.unknown().nullable()
    }).nullable()
})

export type UpdateSessionBody = z.infer<typeof UpdateSessionBodySchema>

export const UpdateMachineBodySchema = z.object({
    t: z.literal('update-machine'),
    machineId: z.string(),
    metadata: z.object({
        version: z.number(),
        value: z.unknown()
    }).nullable(),
    runnerState: z.object({
        version: z.number(),
        value: z.unknown().nullable()
    }).nullable()
})

export type UpdateMachineBody = z.infer<typeof UpdateMachineBodySchema>

export const UpdateCancelQueuedMessageBodySchema = z.object({
    t: z.literal('cancel-queued-message'),
    sid: z.string(),
    messageId: z.string(),
    localId: z.string().optional()
})

export type UpdateCancelQueuedMessageBody = z.infer<typeof UpdateCancelQueuedMessageBodySchema>

export const CancelQueuedMessageAckSchema = z.object({
    removed: z.boolean()
})

export type CancelQueuedMessageAck = z.infer<typeof CancelQueuedMessageAckSchema>

export const UpdateSchema = z.object({
    id: z.string(),
    seq: z.number(),
    body: z.union([UpdateNewMessageBodySchema, UpdateSessionBodySchema, UpdateMachineBodySchema, UpdateCancelQueuedMessageBodySchema]),
    createdAt: z.number()
})

export type Update = z.infer<typeof UpdateSchema>

export type UpdateMetadataAck = {
    result: 'error'
    reason?: SocketErrorReason
} | {
    result: 'version-mismatch'
    version: number
    metadata: unknown | null
} | {
    result: 'success'
    version: number
    metadata: unknown | null
}

export type UpdateStateAck = {
    result: 'error'
    reason?: SocketErrorReason
} | {
    result: 'version-mismatch'
    version: number
    agentState: unknown | null
} | {
    result: 'success'
    version: number
    agentState: unknown | null
}

export type MachineUpdateMetadataAck = {
    result: 'error'
    reason?: SocketErrorReason
} | {
    result: 'version-mismatch'
    version: number
    metadata: unknown | null
} | {
    result: 'success'
    version: number
    metadata: unknown | null
}

export type MachineUpdateStateAck = {
    result: 'error'
    reason?: SocketErrorReason
} | {
    result: 'version-mismatch'
    version: number
    runnerState: unknown | null
} | {
    result: 'success'
    version: number
    runnerState: unknown | null
}

export interface ServerToClientEvents extends LocalServiceTransportEvents {
    update: (data: Update, ack?: (response: CancelQueuedMessageAck) => void) => void
    'rpc-request': (data: { method: string; params: string }, callback: (response: string) => void) => void
    'file:read-bytes': (data: BinaryFileReadRequest, callback: (response: BinaryFileReadResponse) => void) => void
    'native-kanban-feedback:stage': (data: NativeKanbanFeedbackStageRequest, callback: (response: NativeKanbanFeedbackStageResponse) => void) => void
    'native-kanban-feedback:delete': (data: NativeKanbanFeedbackDeleteRequest, callback: (response: NativeKanbanFeedbackDeleteResponse) => void) => void
    'native-codex-attachment:stage': (data: NativeCodexAttachmentStageRequest, callback: (response: NativeCodexAttachmentStageResponse) => void) => void
    'native-codex-attachment:delete': (data: NativeCodexAttachmentDeleteRequest, callback: (response: NativeCodexAttachmentDeleteResponse) => void) => void
    'terminal:open': (data: TerminalOpenPayload) => void
    'terminal:write': (data: TerminalWritePayload) => void
    'terminal:resize': (data: TerminalResizePayload) => void
    'terminal:close': (data: TerminalClosePayload) => void
    error: (data: { message: string; code?: SocketErrorReason; scope?: 'session' | 'machine'; id?: string }) => void
}

export interface ClientToServerEvents extends LocalServiceTransportEvents {
    'text-preview': (data: { requestId: string; preview: string }) => void
    'agent-git-pushed': (data: AgentPipelinePush) => void
    message: (data: { sid: string; message: unknown; localId?: string }) => void
    'data-view:store': (data: { sid: string; input: import('./schemas').DataImport }, callback: (response:
        { success: true; id: string; count: number } | { success: false; error: string }) => void) => void
    'generated-image:store': (data: GeneratedImageStoreRequest, callback: (response: GeneratedImageStoreResponse) => void) => void
    'session-hibernate': (data: { sid: string; threadId: string; launchId: string }) => void
    'session-can-park': (data: { sid: string; threadId: string }, callback: (safe: boolean) => void) => void
    'session-alive': (data: {
        sid: string
        time: number
        thinking: boolean
        mode?: 'local' | 'remote'
        permissionMode?: PermissionMode
        model?: string | null
        modelReasoningEffort?: string | null
        effort?: string | null
        serviceTier?: string | null
        collaborationMode?: CodexCollaborationMode
    }) => void
  /** CLI agent finished session/load (or equivalent) and can accept prompts. */
    'session-ready': (data: { sid: string; time: number }) => void
    'session-end': (data: { sid: string; time: number; reason?: SessionEndReason }) => void
    'messages-consumed': (data: { sid: string; localIds: string[] }) => void
    'update-metadata': (data: { sid: string; expectedVersion: number; metadata: unknown }, cb: (answer: UpdateMetadataAck) => void) => void
    'update-state': (data: { sid: string; expectedVersion: number; agentState: unknown | null }, cb: (answer: UpdateStateAck) => void) => void
    'machine-alive': (data: { machineId: string; time: number; health?: unknown }) => void
    'machine-update-metadata': (data: { machineId: string; expectedVersion: number; metadata: unknown }, cb: (answer: MachineUpdateMetadataAck) => void) => void
    'machine-update-state': (data: { machineId: string; expectedVersion: number; runnerState: unknown | null }, cb: (answer: MachineUpdateStateAck) => void) => void
    'mihomo-status': (data: { machineId: string; status: MihomoStatus | null }) => void
    'external-codex-request': (data: ExternalCodexRequestPayload) => void
    /** Lightweight invalidation from a runner-local native Codex transcript watcher. */
    'codex-session-updated': (data: {
        memoryDelivery?: { id: string; hash: string }
        machineId: string
        codexSessionId: string
        modifiedAt?: number
        /** Sanitized list-row update; never includes the local transcript path. */
        summary?: CodexLocalSessionListUpdate
        snapshot?: NativeCodexRealtimeSocketSnapshot
    }) => void
    'rpc-register': (data: { method: string }) => void
    'rpc-unregister': (data: { method: string }) => void
    'terminal:ready': (data: TerminalReadyPayload) => void
    'terminal:output': (data: TerminalOutputPayload) => void
    'terminal:exit': (data: TerminalExitPayload) => void
    'terminal:error': (data: TerminalErrorPayload) => void
    ping: (callback: () => void) => void
    'usage-report': (data: unknown) => void
}
