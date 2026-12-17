import { MessageQueue2 } from '@/utils/MessageQueue2';
import { logger } from '@/ui/logger';
import { runLocalRemoteSession } from '@/agent/loopBase';
import { CodexSession } from './session';
import { codexLocalLauncher } from './codexLocalLauncher';
import { codexRemoteLauncher } from './codexRemoteLauncher';
import { ApiClient, ApiSessionClient } from '@/lib';
import type { CodexCliOverrides } from './utils/codexCliOverrides';
import type { ReasoningEffort } from './appServerTypes';
import type { CodexCollaborationMode, CodexPermissionMode } from '@hapi/protocol/types';
import type { JevContextFilterSettings } from '@hapi/protocol/schemas';

export type PermissionMode = CodexPermissionMode;

export interface EnhancedMode {
    permissionMode: PermissionMode;
    model?: string;
    collaborationMode: CodexCollaborationMode;
    modelReasoningEffort?: ReasoningEffort;
    /**
     * Service tier override. `undefined` leaves it untouched (account default),
     * `'fast'` enables Fast mode, `null` selects the standard tier explicitly.
     */
    serviceTier?: string | null;
}

interface LoopOptions {
    path: string;
    startingMode?: 'local' | 'remote';
    startedBy?: 'runner' | 'terminal';
    onModeChange: (mode: 'local' | 'remote') => void;
    messageQueue: MessageQueue2<EnhancedMode>;
    session: ApiSessionClient;
    api: ApiClient;
    codexArgs?: string[];
    codexCliOverrides?: CodexCliOverrides;
    permissionMode?: PermissionMode;
    model?: string;
    modelReasoningEffort?: ReasoningEffort;
    collaborationMode?: CodexCollaborationMode;
    resumeSessionId?: string;
    forkSessionId?: string;
    replayTranscriptHistoryOnStart?: boolean;
    onSessionReady?: (session: CodexSession) => void;
    recoveryRequestId?: string;
    reattachManaged?: boolean;
    jevContextFilterSettings?: JevContextFilterSettings;
}

export async function loop(opts: LoopOptions): Promise<void> {
    const logPath = logger.getLogPath();
    const startedBy = opts.startedBy ?? 'terminal';
    const startingMode = opts.startingMode ?? 'local';
    const session = new CodexSession({
        api: opts.api,
        client: opts.session,
        path: opts.path,
        sessionId: opts.resumeSessionId ?? null,
        forkSessionId: opts.forkSessionId,
        logPath,
        messageQueue: opts.messageQueue,
        onModeChange: opts.onModeChange,
        mode: startingMode,
        startedBy,
        startingMode,
        codexArgs: opts.codexArgs,
        codexCliOverrides: opts.codexCliOverrides,
        permissionMode: opts.permissionMode ?? 'default',
        model: opts.model,
        modelReasoningEffort: opts.modelReasoningEffort,
        collaborationMode: opts.collaborationMode ?? 'default',
        replayTranscriptHistoryOnStart: opts.replayTranscriptHistoryOnStart ?? false,
        recoveryRequestId: opts.recoveryRequestId,
        reattachManaged: opts.reattachManaged,
        jevContextFilterSettings: opts.jevContextFilterSettings
    });

    await runLocalRemoteSession({
        session,
        startingMode: opts.startingMode,
        logTag: 'codex-loop',
        runLocal: codexLocalLauncher,
        runRemote: codexRemoteLauncher,
        onSessionReady: opts.onSessionReady
    });
}
