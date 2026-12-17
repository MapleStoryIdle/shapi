import { ApiClient, ApiSessionClient } from '@/lib';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { AgentSessionBase } from '@/agent/sessionBase';
import type { EnhancedMode, PermissionMode } from './loop';
import type { CodexCliOverrides } from './utils/codexCliOverrides';
import type { LocalLaunchExitReason } from '@/agent/localLaunchPolicy';
import type { AgentState, Metadata, SessionModel, SessionModelReasoningEffort } from '@/api/types';
import type { CommandTimeoutPolicy, JevContextFilterSettings, ManagedCodexFollowUpRequest, ManagedCodexFollowUpResult } from '@hapi/protocol/schemas';

type LocalLaunchFailure = {
    message: string;
    exitReason: LocalLaunchExitReason;
};

export class CodexSession extends AgentSessionBase<EnhancedMode> {
    transcriptPath: string | null = null;
    readonly codexArgs?: string[];
    readonly codexCliOverrides?: CodexCliOverrides;
    readonly startedBy: 'runner' | 'terminal';
    readonly startingMode: 'local' | 'remote';
    readonly replayTranscriptHistoryOnStart: boolean;
    /** Source thread used once to create a native Codex history fork. */
    forkSessionId: string | null;
    /** Internal no-message native-control recovery request. */
    readonly recoveryRequestId: string | null;
    readonly reattachManaged: boolean;
    /** Snapshotted on launch; settings changes apply to the next Codex session. */
    readonly jevContextFilterSettings: JevContextFilterSettings | undefined;
    localLaunchFailure: LocalLaunchFailure | null = null;
    commandTimeoutPolicy?: CommandTimeoutPolicy;
    steerFollowUp?: (request: ManagedCodexFollowUpRequest) => Promise<ManagedCodexFollowUpResult>;
    steerQuestionReply?: (callId: string, text: string, localId: string) => Promise<'accepted' | 'queue' | 'unconfirmed'>;

    private transcriptPathCallbacks: Array<(path: string) => void> = [];
    private activeTransportCleanup: (() => Promise<void>) | null = null;

    constructor(opts: {
        api: ApiClient;
        client: ApiSessionClient;
        path: string;
        logPath: string;
        sessionId: string | null;
        messageQueue: MessageQueue2<EnhancedMode>;
        onModeChange: (mode: 'local' | 'remote') => void;
        mode?: 'local' | 'remote';
        startedBy: 'runner' | 'terminal';
        startingMode: 'local' | 'remote';
        codexArgs?: string[];
        codexCliOverrides?: CodexCliOverrides;
        permissionMode?: PermissionMode;
        model?: SessionModel;
        modelReasoningEffort?: SessionModelReasoningEffort;
        collaborationMode?: EnhancedMode['collaborationMode'];
        replayTranscriptHistoryOnStart?: boolean;
        forkSessionId?: string | null;
        recoveryRequestId?: string;
        reattachManaged?: boolean;
        jevContextFilterSettings?: JevContextFilterSettings;
    }) {
        super({
            api: opts.api,
            client: opts.client,
            path: opts.path,
            logPath: opts.logPath,
            sessionId: opts.sessionId,
            messageQueue: opts.messageQueue,
            onModeChange: opts.onModeChange,
            mode: opts.mode,
            sessionLabel: 'CodexSession',
            sessionIdLabel: 'Codex',
            applySessionIdToMetadata: (metadata, sessionId) => ({
                ...metadata,
                codexTokenUsage: metadata.codexSessionId === sessionId ? metadata.codexTokenUsage : null,
                codexSessionId: sessionId
            }),
            permissionMode: opts.permissionMode,
            model: opts.model,
            modelReasoningEffort: opts.modelReasoningEffort,
            collaborationMode: opts.collaborationMode
        });

        this.codexArgs = opts.codexArgs;
        this.codexCliOverrides = opts.codexCliOverrides;
        this.startedBy = opts.startedBy;
        this.startingMode = opts.startingMode;
        this.replayTranscriptHistoryOnStart = opts.replayTranscriptHistoryOnStart ?? false;
        this.forkSessionId = opts.forkSessionId ?? null;
        this.recoveryRequestId = opts.recoveryRequestId ?? null;
        this.reattachManaged = opts.reattachManaged === true;
        this.jevContextFilterSettings = opts.jevContextFilterSettings;
        this.permissionMode = opts.permissionMode;
        this.model = opts.model;
        this.modelReasoningEffort = opts.modelReasoningEffort;
        this.collaborationMode = opts.collaborationMode;
    }

    onTranscriptPathFound(path: string): void {
        if (this.transcriptPath === path) {
            return;
        }
        this.transcriptPath = path;
        for (const callback of this.transcriptPathCallbacks) {
            callback(path);
        }
    }

    addTranscriptPathCallback(cb: (path: string) => void): void {
        this.transcriptPathCallbacks.push(cb);
    }

    removeTranscriptPathCallback(cb: (path: string) => void): void {
        const index = this.transcriptPathCallbacks.indexOf(cb);
        if (index !== -1) {
            this.transcriptPathCallbacks.splice(index, 1);
        }
    }

    setActiveTransportCleanup(cleanup: () => Promise<void>): void {
        this.activeTransportCleanup = cleanup;
    }

    clearActiveTransportCleanup(cleanup: () => Promise<void>): void {
        if (this.activeTransportCleanup === cleanup) {
            this.activeTransportCleanup = null;
        }
    }

    async cleanupActiveTransport(): Promise<void> {
        const cleanup = this.activeTransportCleanup;
        if (!cleanup) return;
        await cleanup();
        if (this.activeTransportCleanup === cleanup) {
            this.activeTransportCleanup = null;
        }
    }

    resetTranscriptPath(): void {
        this.transcriptPath = null;
    }

    resetCodexThread(archivedThreadId: string | null = null): void {
        this.sessionId = null;
        this.forkSessionId = null;
        this.resetTranscriptPath();
        const archived = archivedThreadId ? { id: archivedThreadId, archivedAt: Date.now() } : null;
        this.client.updateMetadata((metadata: Metadata) => {
            // Explicit-clear sentinel: `null` instructs the hub merge to
            // drop `codexSessionId` from the persisted blob. Plain
            // `delete` arrives at the hub as an omitted field, which the
            // carry-forward path then restores from the prior row —
            // defeating the reset. See hub/src/store/sessions.ts
            // mergeSessionMetadata. The value is `null` on the wire only;
            // MetadataSchema parses `string().optional()`, so the
            // post-merge persisted blob carries no key.
            // Pin the currently displayed title as the SHAPI name. Codex
            // may generate a new summary on its next turn, but that must
            // not rename this same conversation.
            const name = metadata.name || metadata.summary?.text
                || (metadata.path ?? this.path).split('/').filter(Boolean).at(-1)
                || this.client.sessionId.slice(0, 8);
            const updated: Record<string, unknown> = {
                ...metadata,
                ...(archived ? { lastArchivedCodexThread: archived } : {}),
                name,
                codexSessionId: null,
                codexTokenUsage: null
            };
            return updated as unknown as Metadata;
        });
    }

    setPermissionMode = (mode: PermissionMode): void => {
        this.permissionMode = mode;
    };

    setModel = (model: SessionModel): void => {
        this.model = model;
    };

    setModelReasoningEffort = (modelReasoningEffort: SessionModelReasoningEffort): void => {
        this.modelReasoningEffort = modelReasoningEffort;
    };

    setCollaborationMode = (mode: EnhancedMode['collaborationMode']): void => {
        this.collaborationMode = mode;
        this.pushKeepAlive();
    };

    recordLocalLaunchFailure = (message: string, exitReason: LocalLaunchExitReason): void => {
        this.localLaunchFailure = { message, exitReason };
    };

    sendAgentMessage = (message: unknown): void => {
        this.client.sendAgentMessage(message);
    };

    updateAgentState = (handler: (state: AgentState) => AgentState): void => {
        this.client.updateAgentState(handler);
    };

    sendUserMessage = (text: string): void => {
        this.client.sendUserMessage(text);
    };

    sendSessionEvent = (event: Parameters<ApiSessionClient['sendSessionEvent']>[0]): void => {
        this.client.sendSessionEvent(event);
    };
}
