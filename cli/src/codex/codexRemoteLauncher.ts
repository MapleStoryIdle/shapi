import { formatTokenCount } from '@hapi/protocol/formatTokenCount';
import React from 'react';
import { connectedInventory } from '../modules/cliPlugins/clientTools'
import {
    aggregateCodexTokenUsage,
    readCodexTokenUsage,
    selectCodexTokenUsage,
    type CodexTokenUsage,
    type CodexUsageBreakdown
} from '@hapi/protocol/codexUsage';
import {
    extractCodexFailureMessage,
    isCodexAuthenticationError,
    isHttpForbiddenError,
    selectPreferredCodexFailureMessage
} from '@hapi/protocol';
import { randomUUID } from 'node:crypto';
import { lstat, rm, writeFile } from 'node:fs/promises';
import { deepSleepDue, readResourcePolicy, sleepDue, sleepMarker } from './resourcePolicy';
import { parkIdleCodex } from './codexRuntimeSwitch';

import { RPC_METHODS } from '@hapi/protocol/rpcMethods';
import { CommandWatchRequestSchema, type CommandWatchResponse, type ManagedCodexFollowUpRequest, type ManagedCodexFollowUpResult } from '@hapi/protocol/schemas';

import { CodexAppServerClient } from './codexAppServerClient';
import { configuration } from '@/configuration';
import { parseRunningCodexVersion, readCodexPolicy } from './codexRuntimePolicy';
import { managedClientInfo, switchIdleCodex, switchTarget } from './codexRuntimeSwitch';
import { replacementBrowserRoute, validBrowserRoute } from './desktopBrowser';
import { isKnownSteerRejection } from './utils/asyncQuestionSteer';
import { CodexPermissionHandler } from './utils/permissionHandler';
import { ReasoningProcessor } from './utils/reasoningProcessor';
import { DiffProcessor } from './utils/diffProcessor';
import { logger } from '@/ui/logger';
import { CodexDisplay } from '@/ui/ink/CodexDisplay';
import { buildHapiMcpBridge } from './utils/buildHapiMcpBridge';
import { emitReadyIfIdle } from './utils/emitReadyIfIdle';
import type { CodexSession } from './session';
import type { EnhancedMode } from './loop';
import { hasCodexCliOverrides } from './utils/codexCliOverrides';
import { AppServerEventConverter } from './utils/appServerEventConverter';
import { CodexGithubDispatch } from './utils/githubDispatch';
import { CodexCommandWatch } from './utils/commandWatch';
import { detectImageMimeType, readImageHeader, registerGeneratedImage } from '@/modules/common/generatedImages';
import { registerAppServerPermissionHandlers } from './utils/appServerPermissionAdapter';
import { buildThreadStartParams, buildTurnStartParams } from './utils/appServerConfig';
import type { ReviewTarget, ThreadGoal, ThreadGoalStatus } from './appServerTypes';
import { shouldIgnoreTerminalEvent } from './utils/terminalEventGuard';
import { notifyRunnerCodexRecoveryReady, notifyRunnerCodexRecoveryUnconfirmed } from '@/runner/controlClient';
import { parseCodexSpecialCommand } from './codexSpecialCommands';
import {
    RemoteLauncherBase,
    type RemoteLauncherDisplayContext,
    type RemoteLauncherExitReason
} from '@/modules/common/remote/RemoteLauncherBase';


async function registerGeneratedImageFromPath(args: { id: string; path: string; fileName?: string | null }): Promise<ReturnType<typeof registerGeneratedImage> | null> {
    try {
        const info = await lstat(args.path);
        if (!info.isFile()) {
            throw new Error('Path is not a regular file');
        }
        const maxImageBytes = 25 * 1024 * 1024;
        if (info.size > maxImageBytes) {
            throw new Error('Image is too large to display inline');
        }
        const header = await readImageHeader(args.path);
        const mimeType = detectImageMimeType(header);
        if (!mimeType) {
            throw new Error('Unsupported image content');
        }
        return registerGeneratedImage({
            id: args.id,
            path: args.path,
            fileName: args.fileName,
            mimeType,
            size: info.size,
            mtimeMs: info.mtimeMs
        });
    } catch (error) {
        logger.debug('[CodexRemoteLauncher] Failed to register generated image:', error instanceof Error ? error.message : String(error));
        return null;
    }
}

type HappyServer = Awaited<ReturnType<typeof buildHapiMcpBridge>>['server'];
type QueuedMessage = { message: string; mode: EnhancedMode; isolate: boolean; hash: string };
type CodexTaskStatusCode = 'system_error' | 'authentication' | 'http_forbidden' | 'network_error' | 'usage_limit' | 'model_capacity' | 'context_window' | 'unknown';
type CodexTaskStatusEvent = {
    type: 'task-status';
    status: 'retrying' | 'compacting' | 'compacted' | 'failed';
    source: 'codex';
    code: CodexTaskStatusCode;
    message: string;
    retryAttempt?: number;
    maxRetries?: number;
    recoverable: boolean;
    actionUrl?: string;
    resetAtText?: string;
};
type ChildAgentRuntime = {
    reasoningProcessor: ReasoningProcessor;
    diffProcessor: DiffProcessor;
    toolStartedAtByCallId: Map<string, number>;
    activeToolsByCallId: Map<string, {
        name: string;
        label: string;
        activity: string;
        activityKind: string;
    }>;
    pendingTitleByCallId: Map<string, string>;
    reasoningPreview: string;
    finalMessage: string | null;
    terminal: boolean;
    blockedNestedAgent: boolean;
};

type CodexSubagentSnapshot = {
    id: string;
    cardId?: string;
    threadId?: string;
    turnId?: string;
    type?: string;
    title?: string;
    summary?: string;
    status: string;
    statusText?: string;
    activity?: string;
    activityKind?: string;
    model?: string;
    modelReasoningEffort?: string;
    startedAt: number;
    updatedAt: number;
    completedAt?: number;
};

type CodexSubagentConfiguration = {
    childModel?: string;
    childReasoningEffort?: string;
};

type CodexSubagentCardConfiguration = {
    requestedModel?: string;
    requestedReasoningEffort?: string;
    parentModel?: string;
    parentReasoningEffort?: string;
};

const AGENT_RUN_UPDATE_THROTTLE_MS = 300;
const AGENT_RUN_START_TIMEOUT_MS = 30 * 1000;
const SUBAGENT_STATE_FLUSH_DEBOUNCE_MS = 250;
const THROTTLED_AGENT_RUN_ACTIVITY_KINDS = new Set(['thinking']);
const CODEX_SPAWN_AGENT_FULL_HISTORY_ARGUMENT_ERROR =
    'Full-history forked agents inherit the parent agent type, model, and reasoning effort; ' +
    'omit agent_type, model, and reasoning_effort, or spawn without a full-history fork.';

const SAME_THREAD_RETRYABLE_ERROR_PATTERNS = [
    'selected model is at capacity',
    'codex thread entered systemerror'
];
const CONTEXT_COMPACT_RETRYABLE_ERROR_PATTERNS = [
    'ran out of room in the model',
    'context window',
    'clear earlier history'
];
const NETWORK_ERROR_PATTERNS = [
    'network error',
    'network request failed',
    'failed to fetch',
    'fetch failed',
    'error sending request',
    'stream disconnected before completion',
    'connection reset',
    'connection refused',
    'connection timed out',
    'connection timeout',
    'network is unreachable',
    'network unreachable',
    'socket hang up',
    'could not resolve host',
    'dns error',
    'econnreset',
    'econnrefused',
    'etimedout',
    'enotfound',
    'eai_again'
];
const APP_SERVER_TRANSPORT_ERROR_PATTERNS = [
    'codex app-server exited',
    'codex app-server disconnected',
    'failed to spawn codex app-server',
    'write epipe',
    'broken pipe'
];
const SAME_THREAD_MAX_RETRIES = 3;
const SAME_THREAD_MAX_COMPACT_RETRIES = 1;
const SAME_THREAD_COMPACT_TIMEOUT_MS = 10 * 60 * 1000;
const CODEX_USAGE_SETTINGS_URL = 'https://chatgpt.com/codex/settings/usage';
const CODEX_GOALS_UNSUPPORTED_MESSAGE = 'Codex goals are not supported by this Codex runtime. Upgrade Codex or enable features.goals.';
const MAX_CODEX_GOAL_OBJECTIVE_CHARS = 4_000;

function recoveryRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function recoveryString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

type RecoveredCodexThreadState = 'active' | 'idle' | 'unknown'

export function readRecoveredCodexThreadState(value: unknown, expectedThreadId: string): RecoveredCodexThreadState {
    const root = recoveryRecord(value)
    const data = recoveryRecord(root?.data) ?? root
    const thread = recoveryRecord(data?.thread) ?? data
    if (recoveryString(thread?.id ?? thread?.threadId) !== expectedThreadId) return 'unknown'
    const turns = Array.isArray(thread?.turns)
        ? thread?.turns
        : Array.isArray(data?.turns)
            ? data?.turns
            : null
    if (!turns) return 'unknown'
    const active = new Set(['inprogress', 'processing', 'active', 'running'])
    const terminal = new Set(['idle', 'completed', 'complete', 'failed', 'aborted', 'interrupted', 'cancelled', 'canceled'])
    for (const turn of turns) {
        const record = recoveryRecord(turn)
        const nested = recoveryRecord(record?.turn)
        const rawStatus = recoveryString(record?.status ?? record?.state ?? nested?.status ?? nested?.state)
        if (!rawStatus) return 'unknown'
        const status = rawStatus.toLowerCase().replace(/[-_\s]/g, '')
        if (active.has(status)) return 'active'
        if (!terminal.has(status)) return 'unknown'
    }
    return 'idle'
}

/** Strict recovery-only parser: ambiguous/malformed state is never idle. */
export function isExactIdleRecoveryThreadRead(value: unknown, expectedThreadId: string, allowNotLoaded = false): boolean {
    if (readRecoveredCodexThreadState(value, expectedThreadId) !== 'idle') return false
    const root = recoveryRecord(value)
    const data = recoveryRecord(root?.data) ?? root
    const thread = recoveryRecord(data?.thread) ?? data
    // A task can have started before its turn appears in the transcript.
    // Only a read-only preflight may inspect a thread not loaded by this process.
    if (thread?.status === undefined) return true
    const status = recoveryString(recoveryRecord(thread.status)?.type ?? thread.status)
    return status === 'idle' || (allowNotLoaded && status === 'notLoaded')
}

type SideSessionForkBoundary = {
    lastTurnId: string | null;
    hasInProgressTurn: boolean;
}

/** Selects the latest terminal turn before any in-progress turn. */
export function readSideSessionForkBoundary(value: unknown, expectedThreadId: string): SideSessionForkBoundary | null {
    const root = recoveryRecord(value)
    const data = recoveryRecord(root?.data) ?? root
    const thread = recoveryRecord(data?.thread) ?? data
    if (recoveryString(thread?.id ?? thread?.threadId) !== expectedThreadId) return null
    const turns = Array.isArray(thread?.turns)
        ? thread.turns
        : Array.isArray(data?.turns)
            ? data.turns
            : null
    if (!turns) return null

    const terminal = new Set(['completed', 'failed', 'interrupted'])
    let lastTurnId: string | null = null
    let hasInProgressTurn = false
    for (const turn of turns) {
        const record = recoveryRecord(turn)
        const nested = recoveryRecord(record?.turn)
        const turnId = recoveryString(record?.id ?? record?.turnId ?? nested?.id ?? nested?.turnId)
        const rawStatus = recoveryString(record?.status ?? record?.state ?? nested?.status ?? nested?.state)
        if (!rawStatus) return null
        const status = rawStatus.toLowerCase().replace(/[-_\s]/g, '')
        if (status === 'inprogress') {
            hasInProgressTurn = true
            continue
        }
        if (!terminal.has(status) || !turnId) return null
        if (!hasInProgressTurn) {
            lastTurnId = turnId
        }
    }
    return { lastTurnId, hasInProgressTurn }
}

type GoalForwardSignature = {
    objective: string | null;
    status: string | null;
    tokenBudget: number | null;
    tokenBucket: number | null;
};

type CompletedToolTiming = {
    completedAt: number;
    durationMs?: number;
};

function beginToolTiming(toolStartedAtByCallId: Map<string, number>, callId: string): number {
    const existingStartedAt = toolStartedAtByCallId.get(callId);
    if (existingStartedAt !== undefined) {
        return existingStartedAt;
    }

    const startedAt = Date.now();
    toolStartedAtByCallId.set(callId, startedAt);
    return startedAt;
}

function completeToolTiming(toolStartedAtByCallId: Map<string, number>, callId: string): CompletedToolTiming {
    const completedAt = Date.now();
    const startedAt = toolStartedAtByCallId.get(callId);
    toolStartedAtByCallId.delete(callId);

    return {
        completedAt,
        ...(startedAt === undefined ? {} : { durationMs: Math.max(0, completedAt - startedAt) })
    };
}

function goalNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function goalString(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function buildGoalForwardSignature(goal: Record<string, unknown>): GoalForwardSignature {
    const tokenBudget = goalNumber(goal.tokenBudget ?? goal.token_budget);
    const tokensUsed = goalNumber(goal.tokensUsed ?? goal.tokens_used) ?? 0;
    const tokenBucket = tokenBudget !== null && tokenBudget > 0
        ? Math.floor(Math.min(tokensUsed, tokenBudget) / Math.max(1, tokenBudget * 0.05))
        : null;

    return {
        objective: goalString(goal.objective),
        status: goalString(goal.status),
        tokenBudget,
        tokenBucket
    };
}

function goalForwardSignatureKey(signature: GoalForwardSignature): string {
    return JSON.stringify(signature);
}

function isSameThreadRetryableCodexError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    const normalized = error.toLowerCase();
    return SAME_THREAD_RETRYABLE_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function isContextCompactRetryableCodexError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    const normalized = error.toLowerCase();
    return CONTEXT_COMPACT_RETRYABLE_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function isNetworkCodexError(error: string | null): boolean {
    if (!error) {
        return false;
    }
    const normalized = error.toLowerCase();
    return NETWORK_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
}

export function isCodexAppServerTransportError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    const normalized = message.toLowerCase();
    return APP_SERVER_TRANSPORT_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function extractCodexUsageActionUrl(error: string): string | null {
    const match = error.match(/https:\/\/chatgpt\.com\/codex\/settings\/usage[^\s)]*/i);
    return match?.[0] ?? null;
}

function extractCodexUsageResetAtText(error: string): string | null {
    const match = error.match(/\btry again at\s+([^.\n]+)/i);
    return match?.[1]?.trim() ?? null;
}

function classifyCodexTaskFailure(error: string | null): {
    code: CodexTaskStatusCode;
    actionUrl?: string;
    resetAtText?: string;
} {
    if (!error) {
        return { code: 'unknown' };
    }
    if (isHttpForbiddenError(error)) {
        return { code: 'http_forbidden' };
    }
    if (isCodexAuthenticationError(error)) {
        return { code: 'authentication' };
    }

    const normalized = error.toLowerCase();
    if (
        normalized.includes('usage limit')
        || normalized.includes('purchase more credits')
        || normalized.includes('codex/settings/usage')
    ) {
        return {
            code: 'usage_limit',
            actionUrl: extractCodexUsageActionUrl(error) ?? CODEX_USAGE_SETTINGS_URL,
            resetAtText: extractCodexUsageResetAtText(error) ?? undefined
        };
    }
    if (normalized.includes('selected model is at capacity')) {
        return { code: 'model_capacity' };
    }
    if (normalized.includes('codex thread entered systemerror')) {
        return { code: 'system_error' };
    }
    if (isContextCompactRetryableCodexError(error) || normalized.includes('same-conversation compact')) {
        return { code: 'context_window' };
    }
    if (isNetworkCodexError(error)) {
        return { code: 'network_error' };
    }
    return { code: 'unknown' };
}

function buildCodexTaskStatusEvent(args: {
    status: CodexTaskStatusEvent['status'];
    message: string;
    retryAttempt?: number;
    maxRetries?: number;
    recoverable: boolean;
    code?: CodexTaskStatusCode;
}): CodexTaskStatusEvent {
    const classified = classifyCodexTaskFailure(args.message);
    return {
        type: 'task-status',
        status: args.status,
        source: 'codex',
        code: args.code ?? classified.code,
        message: args.message,
        ...(args.retryAttempt !== undefined ? { retryAttempt: args.retryAttempt } : {}),
        ...(args.maxRetries !== undefined ? { maxRetries: args.maxRetries } : {}),
        recoverable: args.recoverable,
        ...(classified.actionUrl ? { actionUrl: classified.actionUrl } : {}),
        ...(classified.resetAtText ? { resetAtText: classified.resetAtText } : {})
    };
}

function formatGoalStatus(status: unknown): string {
    switch (status) {
        case 'active':
            return 'active';
        case 'paused':
            return 'paused';
        case 'budgetLimited':
            return 'limited by budget';
        case 'complete':
            return 'complete';
        default:
            return typeof status === 'string' ? status : 'updated';
    }
}

function formatGoalUsage(goal: ThreadGoal): string {
    const parts: string[] = [`Goal ${formatGoalStatus(goal.status)}`];
    if (goal.tokenBudget !== null && goal.tokenBudget !== undefined) {
        parts.push(`${formatTokenCount(goal.tokensUsed)}/${formatTokenCount(goal.tokenBudget)} tokens`);
    } else if (goal.tokensUsed > 0) {
        parts.push(`${formatTokenCount(goal.tokensUsed)} tokens`);
    }
    return parts.join(' · ');
}

function stripAnsi(value: string): string {
    return value.replace(/\u001b\[[0-9;]*m/g, '');
}

class CodexRemoteLauncher extends RemoteLauncherBase {
    private readonly session: CodexSession;
    private appServerClient: CodexAppServerClient;
    private stagedClient: CodexAppServerClient | null = null;
    private permissionHandler: CodexPermissionHandler | null = null;
    private reasoningProcessor: ReasoningProcessor | null = null;
    private diffProcessor: DiffProcessor | null = null;
    private happyServer: HappyServer | null = null;
    private abortController: AbortController = new AbortController();
    private currentThreadId: string | null = null;
    private currentTurnId: string | null = null;
    private steerableTurnId: string | null = null;
    private readonly activeChildTurns = new Map<string, string>();
    private readonly asyncQuestions = new Map<string, { threadId: string; turnId: string }>();
    private cleanupPromise: Promise<void> | null = null;
    private commandWatch: CodexCommandWatch | null = null;
    private githubDispatch?: CodexGithubDispatch;

    constructor(session: CodexSession) {
        super(process.env.DEBUG ? session.logPath : undefined);
        this.session = session;
        const machineId = session.startedBy === 'runner' ? session.client.getMachineId() : null;
        const browser = machineId ? replacementBrowserRoute({ home: configuration.happyHomeDir, machineId }) : undefined;
        this.appServerClient = new CodexAppServerClient(session.sessionId ?? session.forkSessionId, browser);
    }

    protected createDisplay(context: RemoteLauncherDisplayContext): React.ReactElement {
        return React.createElement(CodexDisplay, context);
    }

    private setCurrentTurnId(turnId: string | null, regularTurn = false): void {
        this.currentTurnId = turnId;
        const steerable = regularTurn || turnId === this.steerableTurnId ? turnId : null;
        if (steerable === this.steerableTurnId) return;
        this.steerableTurnId = steerable;
        this.githubDispatch?.close();
        this.githubDispatch = undefined;
        if (steerable && this.currentThreadId && this.session.startedBy === 'runner') {
            this.githubDispatch = new CodexGithubDispatch(this.currentThreadId, steerable,
                (link, at) => this.session.client.observeGithubDispatch(link, at),
                this.appServerClient.rolloutForThread?.(this.currentThreadId));
        }
        this.session.updateAgentState?.((state) => ({
            ...state,
            codex: { ...state.codex, steerableTurnId: steerable ?? undefined }
        }));
    }

    async steerFollowUp(request: ManagedCodexFollowUpRequest): Promise<ManagedCodexFollowUpResult> {
        const threadId = this.currentThreadId;
        if (!threadId || this.shouldExit || this.cleanupPromise || this.abortController.signal.aborted
            || this.currentTurnId !== request.expectedTurnId || this.steerableTurnId !== request.expectedTurnId) {
            return 'queued';
        }
        try {
            await this.appServerClient.steerTurn({
                threadId, expectedTurnId: request.expectedTurnId, clientUserMessageId: request.clientMessageId,
                input: [{ type: 'text', text: request.text, text_elements: [] }]
            }, { signal: this.abortController.signal });
            return 'accepted';
        } catch (error) {
            return isKnownSteerRejection(error) ? 'queued' : 'unconfirmed';
        }
    }

    private trackAsyncQuestion(callId: string, threadId?: string | null, turnId?: string | null): void {
        const source = threadId ?? this.currentThreadId;
        if (!source) return;
        const turn = turnId ?? (source === this.currentThreadId ? this.currentTurnId : this.activeChildTurns.get(source));
        if (turn) this.asyncQuestions.set(callId, { threadId: source, turnId: turn });
    }

    async steerQuestionReply(callId: string, text: string, localId: string): Promise<'accepted' | 'queue' | 'unconfirmed'> {
        const target = this.asyncQuestions.get(callId);
        if (!target || this.shouldExit || this.cleanupPromise) return 'queue';
        const { threadId, turnId } = target;
        const active = threadId === this.currentThreadId ? this.currentTurnId : this.activeChildTurns.get(threadId);
        if (turnId !== active) return 'queue';
        this.asyncQuestions.delete(callId);
        try {
            await this.appServerClient.steerTurn({
                threadId, expectedTurnId: turnId, clientUserMessageId: localId,
                input: [{ type: 'text', text, text_elements: [] }]
            });
            return 'accepted';
        } catch (error) {
            // An explicit JSON-RPC rejection didn't deliver the input. A lost
            // response might have; never submit a second copy in that case.
            return isKnownSteerRejection(error) ? 'queue' : 'unconfirmed';
        }
    }

    private async interruptActiveTurns(reason: string): Promise<void> {
        const turnsToInterrupt = [
            ...(this.currentThreadId && this.currentTurnId
                ? [{ threadId: this.currentThreadId, turnId: this.currentTurnId, role: 'parent' as const }]
                : []),
            ...Array.from(this.activeChildTurns, ([threadId, turnId]) => ({
                threadId,
                turnId,
                role: 'child' as const
            }))
        ];

        if (turnsToInterrupt.length === 0) {
            return;
        }

        const results = await Promise.allSettled(
            turnsToInterrupt.map((target) => this.appServerClient.interruptTurn({
                threadId: target.threadId,
                turnId: target.turnId
            }))
        );

        results.forEach((result, index) => {
            const target = turnsToInterrupt[index];
            if (result.status === 'fulfilled') {
                if (target.role === 'child') {
                    this.activeChildTurns.delete(target.threadId);
                }
                return;
            }

            logger.debug(
                `[Codex] Error interrupting ${target.role} app-server turn ` +
                `for ${reason}; threadId=${target.threadId} turnId=${target.turnId}:`,
                result.reason
            );
        });
    }

    private async handleAbort(): Promise<void> {
        logger.debug('[Codex] Abort requested - stopping current task');
        this.commandWatch?.clear();
        try {
            await this.interruptActiveTurns('abort');
            this.setCurrentTurnId(null);

            this.abortController.abort();
            this.session.queue.reset();
            this.permissionHandler?.reset();
            this.reasoningProcessor?.abort();
            this.diffProcessor?.reset();
            logger.debug('[Codex] Abort completed - session remains active');
        } catch (error) {
            logger.debug('[Codex] Error during abort:', error);
        } finally {
            this.abortController = new AbortController();
        }
    }

    private async handleExitFromUi(): Promise<void> {
        logger.debug('[codex-remote]: Exiting agent via Ctrl-C');
        this.exitReason = 'exit';
        this.shouldExit = true;
        await this.handleAbort();
    }

    private async handleSwitchFromUi(): Promise<void> {
        logger.debug('[codex-remote]: Switching to local mode via double space');
        this.exitReason = 'switch';
        this.shouldExit = true;
        await this.handleAbort();
    }

    private async handleSwitchRequest(): Promise<void> {
        this.exitReason = 'switch';
        this.shouldExit = true;
        await this.handleAbort();
    }

    public async launch(): Promise<RemoteLauncherExitReason> {
        if (this.session.codexArgs && this.session.codexArgs.length > 0) {
            if (hasCodexCliOverrides(this.session.codexCliOverrides)) {
                logger.debug(`[codex-remote] CLI args include sandbox/approval overrides; other args ` +
                    `are ignored in remote mode.`);
            } else {
                logger.debug(`[codex-remote] Warning: CLI args [${this.session.codexArgs.join(', ')}] are ignored in remote mode. ` +
                    `Remote mode uses message-based configuration (model/sandbox set via web interface).`);
            }
        }

        return this.start({
            onExit: () => this.handleExitFromUi(),
            onSwitchToLocal: () => this.handleSwitchFromUi()
        });
    }

    protected async runMainLoop(): Promise<void> {
        const session = this.session;
        const messageBuffer = this.messageBuffer;
        let appServerClient = this.appServerClient;
        const appServerEventConverter = new AppServerEventConverter();

        const normalizeCommand = (value: unknown): string | undefined => {
            if (typeof value === 'string') {
                const trimmed = value.trim();
                return trimmed.length > 0 ? trimmed : undefined;
            }
            if (Array.isArray(value)) {
                const joined = value.filter((part): part is string => typeof part === 'string').join(' ');
                return joined.length > 0 ? joined : undefined;
            }
            return undefined;
        };

        const asRecord = (value: unknown): Record<string, unknown> | null => {
            if (!value || typeof value !== 'object') {
                return null;
            }
            return value as Record<string, unknown>;
        };

        const asString = (value: unknown): string | null => {
            return typeof value === 'string' && value.length > 0 ? value : null;
        };

        const errorMessage = (error: unknown): string => {
            return error instanceof Error ? error.message : String(error);
        };

        const extractSpawnAgentStartErrorFromStderr = (text: string): string | null => {
            const cleanText = stripAnsi(text);
            return cleanText.includes(CODEX_SPAWN_AGENT_FULL_HISTORY_ARGUMENT_ERROR)
                ? CODEX_SPAWN_AGENT_FULL_HISTORY_ARGUMENT_ERROR
                : null;
        };

        const isExitPlanModeTool = (toolName: string): boolean => {
            return toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode';
        };

        const shouldRetryWithoutCollaborationMode = (error: unknown): boolean => {
            const message = errorMessage(error).toLowerCase();
            const mentionsCollaborationMode = message.includes('collaborationmode')
                || message.includes('collaboration_mode')
                || message.includes('collaboration mode');
            if (!mentionsCollaborationMode) {
                return false;
            }

            return message.includes('experimentalapi')
                || message.includes('unsupported')
                || message.includes('unknown')
                || message.includes('unrecognized')
                || message.includes('unexpected')
                || message.includes('invalid field');
        };

        const responseContainsPlanCollaborationMode = (response: unknown): boolean => {
            const record = asRecord(response);
            const candidates = [
                Array.isArray(response) ? response : undefined,
                Array.isArray(record?.data) ? record.data : undefined,
                Array.isArray(record?.modes) ? record.modes : undefined,
                Array.isArray(record?.collaborationModes) ? record.collaborationModes : undefined,
                Array.isArray(record?.items) ? record.items : undefined
            ];

            for (const candidate of candidates) {
                if (!candidate) continue;
                for (const entry of candidate) {
                    if (entry === 'plan') {
                        return true;
                    }
                    const entryRecord = asRecord(entry);
                    const mode = asString(entryRecord?.mode)
                        ?? asString(entryRecord?.name)
                        ?? asString(entryRecord?.id);
                    if (mode === 'plan') {
                        return true;
                    }
                }
            }

            return false;
        };

        const applyResolvedModel = (value: unknown, provider?: unknown): string | undefined => {
            const providerId = asString(provider);
            if (providerId) session.client.updateMetadata(metadata => ({ ...metadata, codexModelProvider: providerId }));
            const resolvedModel = asString(value) ?? undefined;
            if (!resolvedModel) {
                return undefined;
            }
            session.setModel(resolvedModel);
            logger.debug(`[Codex] Resolved app-server model: ${resolvedModel}`);
            return resolvedModel;
        };

        const applyForkedThreadConfiguration = (response: unknown): void => {
            const record = asRecord(response);
            applyResolvedModel(record?.model, record?.modelProvider ?? record?.model_provider);

            const reasoningEffort = asString(record?.reasoningEffort ?? record?.reasoning_effort);
            if (reasoningEffort) {
                session.setModelReasoningEffort(reasoningEffort);
            }

            const serviceTier = record?.serviceTier ?? record?.service_tier;
            if (serviceTier === 'priority' || serviceTier === 'fast') {
                session.setServiceTier('fast');
            } else if (serviceTier === null || serviceTier === 'standard') {
                session.setServiceTier('standard');
            }
        };

        const buildMcpToolName = (server: unknown, tool: unknown): string | null => {
            const serverName = asString(server);
            const toolName = asString(tool);
            if (!serverName || !toolName) {
                return null;
            }
            return `mcp__${serverName}__${toolName}`;
        };

        const isHapiChangeTitleToolName = (toolName: string | null): boolean => {
            return toolName === 'mcp__hapi__change_title';
        };

        const sendTitleSummary = (title: string): void => {
            session.client.sendClaudeSessionMessage({
                type: 'summary',
                summary: title,
                leafUuid: randomUUID()
            });
        };

        const formatOutputPreview = (value: unknown): string => {
            if (typeof value === 'string') return value;
            if (typeof value === 'number' || typeof value === 'boolean') return String(value);
            if (value === null || value === undefined) return '';
            try {
                return JSON.stringify(value);
            } catch {
                return String(value);
            }
        };

        const compactText = (text: string): string => {
            return text.replace(/\s+/g, ' ').trim();
        };

        const truncateText = (text: string, maxLength: number): string => {
            const compacted = compactText(text);
            if (compacted.length <= maxLength) return compacted;
            return `${compacted.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
        };

        const previewText = (value: unknown, maxLength = 120): string | null => {
            const text = formatOutputPreview(value);
            const preview = truncateText(text, maxLength);
            return preview.length > 0 ? preview : null;
        };

        const formatActivity = (verb: string, detail?: string | null, maxLength = 120): string => {
            const normalizedDetail = detail ? truncateText(detail, maxLength) : '';
            return normalizedDetail ? `${verb}: ${normalizedDetail}` : verb;
        };

        const extractTextItems = (input: unknown): string[] => {
            const record = asRecord(input);
            if (!record || !Array.isArray(record.items)) return [];
            return record.items
                .map((item) => {
                    const itemRecord = asRecord(item);
                    return asString(itemRecord?.text);
                })
                .filter((text): text is string => Boolean(text));
        };

        const extractAgentPrompt = (input: unknown): string | null => {
            const record = asRecord(input);
            if (!record) return null;

            const direct = asString(record.message ?? record.prompt);
            if (direct) return direct;

            const textItems = extractTextItems(input);
            return textItems.length > 0 ? textItems.join('\n\n') : null;
        };

        const cleanAgentPromptForSummary = (prompt: string): string => {
            const withoutTags = prompt
                .replace(/<[^>\n]+>/g, ' ')
                .replace(/\r/g, '\n');
            const noisePatterns = [
                /not alone in the codebase/i,
                /do not revert/i,
                /don't revert/i,
                /list the file paths/i,
                /changed files/i,
                /final answer/i,
                /avoid merge conflicts/i,
                /accommodate the changes/i
            ];
            const lines = withoutTags
                .split('\n')
                .map((line) => line.trim().replace(/^[-*]\s+/, '').replace(/^#{1,6}\s+/, ''))
                .filter((line) => line.length > 0)
                .filter((line) => !noisePatterns.some((pattern) => pattern.test(line)));
            const candidate = lines.length > 0 ? lines.join(' ') : withoutTags;
            return compactText(candidate)
                .replace(/^(task|your task|request|prompt)\s*[:：]\s*/i, '')
                .trim();
        };

        const summarizeAgentInput = (input: unknown): string | null => {
            const prompt = extractAgentPrompt(input);
            if (prompt) {
                const cleaned = cleanAgentPromptForSummary(prompt);
                if (cleaned.length > 0) {
                    return truncateText(cleaned, 80);
                }
            }

            const record = asRecord(input);
            const agentType = asString(record?.agent_type ?? record?.subagent_type ?? record?.type);
            return agentType ? `${agentType} agent` : null;
        };

        const extractAgentType = (input: unknown): string | null => {
            const record = asRecord(input);
            if (!record) return null;
            return asString(record.agent_type ?? record.agentType ?? record.subagent_type ?? record.subagentType ?? record.type);
        };

        const getPatchFiles = (changes: unknown): string[] => {
            if (Array.isArray(changes)) {
                return changes.flatMap((change) => {
                    const record = asRecord(change);
                    const path = asString(record?.path ?? record?.file ?? record?.filePath ?? record?.file_path);
                    return path ? [path] : [];
                });
            }
            const record = asRecord(changes);
            if (!record) return [];
            const directPath = asString(record.path ?? record.file ?? record.filePath ?? record.file_path);
            if (directPath) return [directPath];
            return Object.keys(record).filter((file) => file.length > 0);
        };

        const summarizeFiles = (files: string[]): string | null => {
            if (files.length === 0) return null;
            const first = files[0] ?? '';
            const basename = first.split('/').filter(Boolean).pop() ?? first;
            return files.length > 1 ? `${basename} (+${files.length - 1})` : basename;
        };

        const summarizeDiffFiles = (diff: string): string | null => {
            const files: string[] = [];
            for (const line of diff.split('\n')) {
                if (!line.startsWith('+++ ')) continue;
                const file = line.replace(/^\+\+\+ (b\/)?/, '').trim();
                if (file && file !== '/dev/null') files.push(file);
            }
            return summarizeFiles([...new Set(files)]);
        };

        const displayMcpToolName = (toolName: string): string => {
            const match = toolName.match(/^mcp__(.+?)__(.+)$/);
            if (!match) return toolName;
            return `${match[1]}.${match[2]}`;
        };

        const getCurrentCodexPermissionMode = () => {
            const mode = session.getPermissionMode();
            return mode === 'default' || mode === 'read-only' || mode === 'safe-yolo' || mode === 'yolo'
                ? mode
                : undefined;
        };

        const permissionHandler = new CodexPermissionHandler(session.client, getCurrentCodexPermissionMode, {
            onRequest: ({ id, toolName, input }) => {
                if (toolName === 'request_user_input') {
                    session.sendAgentMessage({
                        type: 'tool-call',
                        name: 'request_user_input',
                        callId: id,
                        input,
                        id: randomUUID()
                    });
                    return;
                }

                const inputRecord = input && typeof input === 'object' ? input as Record<string, unknown> : {};
                const message = typeof inputRecord.message === 'string' ? inputRecord.message : undefined;
                const rawCommand = inputRecord.command;
                const command = Array.isArray(rawCommand)
                    ? rawCommand.filter((part): part is string => typeof part === 'string').join(' ')
                    : typeof rawCommand === 'string'
                        ? rawCommand
                        : undefined;
                const cwdValue = inputRecord.cwd;
                const cwd = typeof cwdValue === 'string' && cwdValue.trim().length > 0 ? cwdValue : undefined;

                session.sendAgentMessage({
                    type: 'tool-call',
                    name: 'CodexPermission',
                    callId: id,
                    input: {
                        tool: toolName,
                        message,
                        command,
                        cwd
                    },
                    id: randomUUID()
                });
            },
            onComplete: ({ id, toolName, decision, reason, approved, answers }) => {
                session.sendAgentMessage({
                    type: 'tool-call-result',
                    callId: id,
                    output: toolName === 'request_user_input'
                        ? approved ? { answers } : { reason }
                        : {
                            decision,
                            reason
                        },
                    is_error: !approved,
                    id: randomUUID()
                });
                if (approved && isExitPlanModeTool(toolName)) {
                    session.setCollaborationMode('default');
                    logger.debug('[Codex] exit_plan_mode approved; collaborationMode reset to default');
                }
            }
        });
        const reasoningProcessor = new ReasoningProcessor((message) => {
            session.sendAgentMessage(message);
        });
        const diffProcessor = new DiffProcessor((message) => {
            session.sendAgentMessage(message);
        });
        const mcpTitleByCallId = new Map<string, string>();
        const toolStartedAtByCallId = new Map<string, number>();
        const agentCardByAgentId = new Map<string, string>();
        const agentSummaryByCardId = new Map<string, string>();
        const agentSummaryByAgentId = new Map<string, string>();
        const agentStatusByAgentId = new Map<string, string>();
        const agentFailureByAgentId = new Map<string, string>();
        const agentStartedAtByCardId = new Map<string, number>();
        const agentStartedAtByAgentId = new Map<string, number>();
        const agentTypeByCardId = new Map<string, string>();
        const agentTypeByAgentId = new Map<string, string>();
        const pendingAgentStartCardIds = new Set<string>();
        const pendingAgentUpdatesByAgentId = new Map<string, Record<string, unknown>[]>();
        const pendingAgentTracesByAgentId = new Map<string, unknown[]>();
        const pendingAgentToolInputByCallId = new Map<string, { name: string; input: unknown }>();
        const childAgentRuntimeById = new Map<string, ChildAgentRuntime>();
        const openChildToolCallsByAgentId = new Map<string, Map<string, number | undefined>>();
        const childAgentConfigurationById = new Map<string, CodexSubagentConfiguration>();
        const usageByThreadId = new Map<string, CodexTokenUsage>();
        const usageByModelAndEffort = new Map<string, CodexUsageBreakdown>();
        const subagentCardConfigurationById = new Map<string, CodexSubagentCardConfiguration>();
        const subagentSnapshotById = new Map<string, CodexSubagentSnapshot>();
        const lastAgentRunUpdateAtByAgentId = new Map<string, number>();
        const lastAgentRunUpdateSignatureByAgentId = new Map<string, string>();
        const pendingThrottledAgentUpdateByAgentId = new Map<string, {
            update: Record<string, unknown>;
            cardIdOverride?: string | null;
        }>();
        const pendingThrottledAgentUpdateTimerByAgentId = new Map<string, ReturnType<typeof setTimeout>>();
        const pendingAgentStartTimersByCardId = new Map<string, ReturnType<typeof setTimeout>>();
        let subagentStateFlushTimer: ReturnType<typeof setTimeout> | null = null;
        let sideSessionForkInFlight = false;
        this.permissionHandler = permissionHandler;
        this.reasoningProcessor = reasoningProcessor;
        this.diffProcessor = diffProcessor;
        let readyAfterTurnTimer: ReturnType<typeof setTimeout> | null = null;
        let scheduleReadyAfterTurn: (() => void) | null = null;
        let clearReadyAfterTurnTimer: (() => void) | null = null;
        let turnInFlight = false;
        let allowAnonymousTerminalEvent = false;
        let invalidThreadId: string | null = null;
        let childAgentActivityInCurrentTurn = false;

        const isCodexAgentToolName = (toolName: string | null): boolean => {
            return toolName === 'spawn_agent'
                || toolName === 'send_input'
                || toolName === 'resume_agent'
                || toolName === 'wait_agent'
                || toolName === 'close_agent';
        };

        const isTerminalAgentRunStatus = (status: string | null | undefined): boolean => {
            return status === 'completed'
                || status === 'failed'
                || status === 'error'
                || status === 'canceled'
                || status === 'cancelled'
                || status === 'notFound'
                || status === 'not_found';
        };

        const flushSubagentState = (): void => {
            if (subagentStateFlushTimer) {
                clearTimeout(subagentStateFlushTimer);
                subagentStateFlushTimer = null;
            }
            if (subagentSnapshotById.size === 0) {
                return;
            }

            const subagents = Object.fromEntries(
                Array.from(subagentSnapshotById.entries()).map(([agentId, snapshot]) => [agentId, { ...snapshot }])
            );
            const activeSubagentId = Array.from(subagentSnapshotById.values())
                .filter((snapshot) => !isTerminalAgentRunStatus(snapshot.status))
                .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null;
            const updatedAt = Date.now();
            const updateAgentState = (session as unknown as {
                updateAgentState?: CodexSession['updateAgentState'];
            }).updateAgentState;
            if (!updateAgentState) {
                return;
            }

            updateAgentState.call(session, (state) => ({
                ...state,
                codex: {
                    ...(state.codex ?? {}),
                    activeSubagentId,
                    subagents,
                    updatedAt
                }
            }));
        };

        const scheduleSubagentStateFlush = (immediate = false): void => {
            if (immediate) {
                flushSubagentState();
                return;
            }
            if (subagentStateFlushTimer) return;
            subagentStateFlushTimer = setTimeout(flushSubagentState, SUBAGENT_STATE_FLUSH_DEBOUNCE_MS);
            subagentStateFlushTimer.unref?.();
        };

        const upsertSubagentSnapshot = (
            agentId: string,
            event: Record<string, unknown>,
            flushImmediately: boolean
        ): void => {
            const now = Date.now();
            const existing = subagentSnapshotById.get(agentId);
            const status = asString(event.status) ?? existing?.status ?? 'running';
            const cardId = asString(event.cardId ?? event.card_id) ?? existing?.cardId ?? agentCardByAgentId.get(agentId);
            const startedAt = typeof event.startedAt === 'number'
                ? event.startedAt
                : existing?.startedAt ?? agentStartedAtByAgentId.get(agentId) ?? now;
            const completedAt = typeof event.completedAt === 'number'
                ? event.completedAt
                : existing?.completedAt;
            const summary = asString(event.summary) ?? existing?.summary ?? agentSummaryByAgentId.get(agentId);
            const type = existing?.type ?? agentTypeByAgentId.get(agentId);
            const statusText = asString(event.statusText ?? event.status_text) ?? existing?.statusText;
            const activity = asString(event.activity) ?? existing?.activity;
            const activityKind = asString(event.activityKind ?? event.activity_kind) ?? existing?.activityKind;
            const threadId = asString(event.threadId ?? event.thread_id) ?? existing?.threadId ?? agentId;
            const turnId = asString(event.turnId ?? event.turn_id) ?? existing?.turnId ?? this.activeChildTurns.get(threadId);
            const eventConfiguration = asRecord(event.hapiSubagentConfig);
            const childConfiguration = childAgentConfigurationById.get(agentId);
            const cardConfiguration = cardId ? subagentCardConfigurationById.get(cardId) : undefined;
            const model = cardConfiguration?.requestedModel
                ?? asString(eventConfiguration?.childModel ?? eventConfiguration?.child_model)
                ?? childConfiguration?.childModel
                ?? existing?.model
                ?? asString(eventConfiguration?.parentModel ?? eventConfiguration?.parent_model)
                ?? cardConfiguration?.parentModel
                ?? asString(session.getModel());
            const modelReasoningEffort = cardConfiguration?.requestedReasoningEffort
                ?? asString(eventConfiguration?.childReasoningEffort ?? eventConfiguration?.child_reasoning_effort)
                ?? childConfiguration?.childReasoningEffort
                ?? existing?.modelReasoningEffort
                ?? asString(eventConfiguration?.parentReasoningEffort ?? eventConfiguration?.parent_reasoning_effort)
                ?? cardConfiguration?.parentReasoningEffort
                ?? asString(session.getModelReasoningEffort());

            subagentSnapshotById.set(agentId, {
                id: agentId,
                ...(cardId ? { cardId } : {}),
                ...(threadId ? { threadId } : {}),
                ...(turnId ? { turnId } : {}),
                ...(type ? { type } : {}),
                ...(summary ? { title: summary, summary } : {}),
                status,
                ...(statusText ? { statusText } : {}),
                ...(activity ? { activity } : {}),
                ...(activityKind ? { activityKind } : {}),
                ...(model ? { model } : {}),
                ...(modelReasoningEffort ? { modelReasoningEffort } : {}),
                startedAt,
                updatedAt: now,
                ...(completedAt ? { completedAt } : {})
            });

            scheduleSubagentStateFlush(flushImmediately);
        };

        const closeActiveChildTools = (
            agentId: string,
            runtime: ChildAgentRuntime,
            reason: string
        ): void => {
            const activeCallIds = new Set([
                ...runtime.activeToolsByCallId.keys(),
                ...runtime.toolStartedAtByCallId.keys(),
                ...(openChildToolCallsByAgentId.get(agentId)?.keys() ?? [])
            ]);
            for (const callId of activeCallIds) {
                const completedAt = Date.now();
                const startedAt = runtime.toolStartedAtByCallId.get(callId)
                    ?? openChildToolCallsByAgentId.get(agentId)?.get(callId);
                emitAgentRunEvent({
                    type: 'agent-run-trace',
                    agentId,
                    ...(agentCardByAgentId.get(agentId) ? { cardId: agentCardByAgentId.get(agentId) } : {}),
                    message: {
                        type: 'tool-call-result',
                        callId,
                        output: reason,
                        is_error: true,
                        completedAt,
                        ...(startedAt !== undefined ? { durationMs: Math.max(0, completedAt - startedAt) } : {}),
                        id: randomUUID()
                    }
                });
            }
            openChildToolCallsByAgentId.delete(agentId);
        };

        const markAllActiveSubagents = (status: string, statusText: string): void => {
            for (const snapshot of subagentSnapshotById.values()) {
                if (isTerminalAgentRunStatus(snapshot.status)) continue;
                const completedAt = Date.now();
                cancelPendingThrottledAgentRunUpdate(snapshot.id);
                pendingAgentUpdatesByAgentId.delete(snapshot.id);
                pendingAgentTracesByAgentId.delete(snapshot.id);
                const runtime = childAgentRuntimeById.get(snapshot.id);
                if (runtime) {
                    closeActiveChildTools(snapshot.id, runtime, statusText);
                    runtime.terminal = true;
                    runtime.reasoningProcessor.reset();
                    runtime.diffProcessor.reset();
                    runtime.toolStartedAtByCallId.clear();
                    runtime.activeToolsByCallId.clear();
                    runtime.pendingTitleByCallId.clear();
                    runtime.reasoningPreview = '';
                }
                agentStatusByAgentId.set(snapshot.id, status);
                const terminalSnapshot = {
                    ...snapshot,
                    status,
                    statusText,
                    activity: statusText,
                    activityKind: status,
                    updatedAt: completedAt,
                    completedAt
                };
                subagentSnapshotById.set(snapshot.id, terminalSnapshot);
                emitAgentRunEvent({
                    type: 'agent-run-update',
                    agentId: snapshot.id,
                    ...(snapshot.cardId ? { cardId: snapshot.cardId } : {}),
                    ...(snapshot.summary ? { summary: snapshot.summary } : {}),
                    status,
                    statusText,
                    activity: statusText,
                    activityKind: status,
                    startedAt: snapshot.startedAt,
                    completedAt
                });
            }
            flushSubagentState();
        };

        const isCloseAgentCleanupUpdate = (update: Record<string, unknown>): boolean => {
            const activityKind = asString(update.activityKind ?? update.activity_kind);
            if (activityKind === 'close_agent' || activityKind === 'closed') return true;
            return activityKind === 'canceled'
                && (asString(update.activity) === 'Closed' || asString(update.statusText ?? update.status_text) === 'Closed');
        };

        const isScopeSensitiveCodexEvent = (type: string): boolean => {
            return type === 'token_count'
                || type === 'context_compacted'
                || type === 'thread_goal_updated'
                || type === 'thread_goal_cleared';
        };

        const hasRunningChildAgents = (): boolean => {
            if (pendingAgentStartCardIds.size > 0) return true;
            for (const agentId of new Set([...agentCardByAgentId.keys(), ...childAgentRuntimeById.keys()])) {
                const status = agentStatusByAgentId.get(agentId);
                if (!isTerminalAgentRunStatus(status)) {
                    return true;
                }
            }
            return false;
        };
        const hasKnownChildAgents = (): boolean => childAgentActivityInCurrentTurn || hasRunningChildAgents();

        const buildCodexEventScope = (
            threadId: string | null,
            role: 'parent' | 'child',
            agentId?: string | null
        ): Record<string, unknown> => ({
            role,
            ...(threadId ? { threadId, thread_id: threadId } : {}),
            ...(this.currentThreadId ? { parentThreadId: this.currentThreadId, parent_thread_id: this.currentThreadId } : {}),
            ...(agentId ? { agentId, agent_id: agentId } : {})
        });

        const addCodexEventScope = (
            event: Record<string, unknown>,
            role: 'parent' | 'child',
            threadId: string | null,
            agentId?: string | null
        ): Record<string, unknown> => ({
            ...event,
            ...(threadId ? { threadId, thread_id: threadId } : {}),
            scopeRole: role,
            scope_role: role,
            scope: buildCodexEventScope(threadId, role, agentId)
        });

        const extractAgentTargets = (input: unknown): string[] => {
            const record = asRecord(input);
            if (!record) return [];
            const targets = Array.isArray(record.targets)
                ? record.targets.filter((target): target is string => typeof target === 'string' && target.length > 0)
                : [];
            if (targets.length > 0) return targets;
            return [record.target, record.agent_id, record.agentId, record.id]
                .filter((target): target is string => typeof target === 'string' && target.length > 0);
        };

        const emitAgentRunEvent = (event: Record<string, unknown>): void => {
            const agentId = asString(event.agentId ?? event.agent_id);
            session.sendAgentMessage({
                ...(agentId ? addCodexEventScope(event, 'child', agentId, agentId) : event),
                id: randomUUID()
            });
        };

        const clearPendingAgentStart = (cardId: string): void => {
            const timer = pendingAgentStartTimersByCardId.get(cardId);
            if (timer) {
                clearTimeout(timer);
            }
            pendingAgentStartTimersByCardId.delete(cardId);
            pendingAgentStartCardIds.delete(cardId);
        };

        let failAgentStartCard = (_cardId: string, _error: unknown): void => {};

        const getParentSubagentConfiguration = (): Record<string, string> => {
            const parentModel = asString(session.getModel());
            const parentReasoningEffort = asString(session.getModelReasoningEffort());
            return {
                ...(parentModel ? { parentModel } : {}),
                ...(parentReasoningEffort ? { parentReasoningEffort } : {})
            };
        };

        const addParentSubagentConfiguration = (input: unknown): unknown => {
            const record = asRecord(input);
            const parentConfiguration = getParentSubagentConfiguration();
            if (!record || Object.keys(parentConfiguration).length === 0) {
                return input;
            }

            const existingConfiguration = asRecord(record.hapiSubagentConfig) ?? {};
            return {
                ...record,
                hapiSubagentConfig: {
                    ...existingConfiguration,
                    ...parentConfiguration
                }
            };
        };

        const emitAgentRunStart = (cardId: string, input: unknown): void => {
            childAgentActivityInCurrentTurn = true;
            const startedAt = Date.now();
            const cardInput = addParentSubagentConfiguration(input);
            const cardInputRecord = asRecord(cardInput);
            const cardInputConfiguration = asRecord(cardInputRecord?.hapiSubagentConfig);
            const requestedModel = asString(cardInputRecord?.model);
            const requestedReasoningEffort = asString(cardInputRecord?.reasoning_effort ?? cardInputRecord?.reasoningEffort);
            const parentModel = asString(cardInputConfiguration?.parentModel ?? cardInputConfiguration?.parent_model);
            const parentReasoningEffort = asString(
                cardInputConfiguration?.parentReasoningEffort ?? cardInputConfiguration?.parent_reasoning_effort
            );
            subagentCardConfigurationById.set(cardId, {
                ...(requestedModel ? { requestedModel } : {}),
                ...(requestedReasoningEffort ? { requestedReasoningEffort } : {}),
                ...(parentModel ? { parentModel } : {}),
                ...(parentReasoningEffort ? { parentReasoningEffort } : {})
            });
            agentStartedAtByCardId.set(cardId, startedAt);
            const agentType = extractAgentType(cardInput);
            if (agentType) {
                agentTypeByCardId.set(cardId, agentType);
            }
            const summary = summarizeAgentInput(cardInput);
            if (summary) {
                agentSummaryByCardId.set(cardId, summary);
            }
            clearPendingAgentStart(cardId);
            pendingAgentStartCardIds.add(cardId);
            const timer = setTimeout(() => {
                failAgentStartCard(
                    cardId,
                    `spawn_agent did not return an agent id within ${AGENT_RUN_START_TIMEOUT_MS / 1000}s`
                );
            }, AGENT_RUN_START_TIMEOUT_MS);
            timer.unref?.();
            pendingAgentStartTimersByCardId.set(cardId, timer);
            emitAgentRunEvent({
                type: 'agent-run-start',
                cardId,
                input: cardInput,
                startedAt,
                status: 'starting',
                statusText: 'Starting',
                activity: 'Starting',
                activityKind: 'starting',
                ...(summary ? { summary } : {})
            });
        };

        const flushPendingAgentTraces = (agentId: string): void => {
            const traces = pendingAgentTracesByAgentId.get(agentId);
            if (!traces || traces.length === 0) return;
            pendingAgentTracesByAgentId.delete(agentId);
            for (const message of traces) {
                emitAgentRunEvent({
                    type: 'agent-run-trace',
                    agentId,
                    cardId: agentCardByAgentId.get(agentId),
                    ...(agentStartedAtByAgentId.has(agentId) ? { startedAt: agentStartedAtByAgentId.get(agentId) } : {}),
                    message
                });
            }
        };

        const linkAgentToCard = (agentId: string, cardId: string): void => {
            agentCardByAgentId.set(agentId, cardId);
            clearPendingAgentStart(cardId);
            const startedAt = agentStartedAtByCardId.get(cardId) ?? agentStartedAtByAgentId.get(agentId);
            if (startedAt) {
                agentStartedAtByCardId.set(cardId, startedAt);
                agentStartedAtByAgentId.set(agentId, startedAt);
            }
            const summary = agentSummaryByCardId.get(cardId);
            if (summary) {
                agentSummaryByAgentId.set(agentId, summary);
            }
            const agentType = agentTypeByCardId.get(cardId);
            if (agentType) {
                agentTypeByAgentId.set(agentId, agentType);
            }
            upsertSubagentSnapshot(agentId, {
                status: agentStatusByAgentId.get(agentId) ?? 'starting',
                statusText: 'Starting',
                activity: 'Starting',
                activityKind: 'starting',
                cardId,
                startedAt,
                ...(summary ? { summary } : {})
            }, false);
            flushPendingAgentTraces(agentId);
        };

        const getOnlyPendingAgentStartCardId = (): string | null => {
            if (pendingAgentStartCardIds.size !== 1) return null;
            return pendingAgentStartCardIds.values().next().value ?? null;
        };

        const linkPendingAgentStartFromChildTask = (agentId: string): void => {
            if (agentCardByAgentId.has(agentId)) {
                return;
            }

            const cardId = getOnlyPendingAgentStartCardId();
            if (!cardId) {
                if (pendingAgentStartCardIds.size > 1) {
                    logger.debug(
                        `[Codex] Child task_started while ${pendingAgentStartCardIds.size} spawn_agent cards are pending; ` +
                        `not linking automatically; agentId=${agentId}`
                    );
                }
                return;
            }

            logger.debug(`[Codex] Linking pending spawn_agent card from child task_started; cardId=${cardId}, agentId=${agentId}`);
            linkAgentToCard(agentId, cardId);
            emitAgentRunUpdate(agentId, {
                status: 'running',
                statusText: 'Running',
                activity: 'Started',
                activityKind: 'running'
            }, cardId);
            flushPendingAgentUpdates(agentId);
        };

        const flushPendingAgentUpdates = (agentId: string): void => {
            const updates = pendingAgentUpdatesByAgentId.get(agentId);
            if (!updates || updates.length === 0) return;
            pendingAgentUpdatesByAgentId.delete(agentId);
            for (const update of updates) {
                emitAgentRunUpdate(agentId, update);
            }
        };

        const stableStringify = (value: unknown): string => {
            if (value === null || typeof value !== 'object') {
                return JSON.stringify(value);
            }
            if (Array.isArray(value)) {
                return `[${value.map(stableStringify).join(',')}]`;
            }
            const record = value as Record<string, unknown>;
            return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
        };

        const getAgentRunUpdateSignature = (
            agentId: string,
            update: Record<string, unknown>,
            cardIdOverride?: string | null
        ): string => stableStringify({
            agentId,
            cardIdOverride: cardIdOverride ?? null,
            update
        });

        const cancelPendingThrottledAgentRunUpdate = (agentId: string): void => {
            const timer = pendingThrottledAgentUpdateTimerByAgentId.get(agentId);
            if (timer) {
                clearTimeout(timer);
            }
            pendingThrottledAgentUpdateTimerByAgentId.delete(agentId);
            pendingThrottledAgentUpdateByAgentId.delete(agentId);
        };

        const cancelAllPendingThrottledAgentRunUpdates = (): void => {
            for (const agentId of Array.from(pendingThrottledAgentUpdateTimerByAgentId.keys())) {
                cancelPendingThrottledAgentRunUpdate(agentId);
            }
            pendingThrottledAgentUpdateByAgentId.clear();
        };

        const flushPendingThrottledAgentRunUpdate = (agentId: string): void => {
            const pendingUpdate = pendingThrottledAgentUpdateByAgentId.get(agentId);
            pendingThrottledAgentUpdateTimerByAgentId.delete(agentId);
            pendingThrottledAgentUpdateByAgentId.delete(agentId);
            if (!pendingUpdate) return;
            emitAgentRunUpdateNow(agentId, pendingUpdate.update, pendingUpdate.cardIdOverride);
        };

        const scheduleThrottledAgentRunUpdate = (
            agentId: string,
            update: Record<string, unknown>,
            cardIdOverride?: string | null
        ): void => {
            pendingThrottledAgentUpdateByAgentId.set(agentId, { update, cardIdOverride });
            if (pendingThrottledAgentUpdateTimerByAgentId.has(agentId)) {
                return;
            }

            const lastAt = lastAgentRunUpdateAtByAgentId.get(agentId) ?? 0;
            const delay = Math.max(AGENT_RUN_UPDATE_THROTTLE_MS - (Date.now() - lastAt), 0);
            const timer = setTimeout(() => {
                flushPendingThrottledAgentRunUpdate(agentId);
            }, delay);
            timer.unref?.();
            pendingThrottledAgentUpdateTimerByAgentId.set(agentId, timer);
        };

        const emitAgentRunUpdateNow = (
            agentId: string,
            update: Record<string, unknown>,
            cardIdOverride?: string | null
        ): void => {
            const knownCardId = agentCardByAgentId.get(agentId);
            if (
                !cardIdOverride
                && !knownCardId
                && pendingAgentStartCardIds.size > 0
                && childAgentRuntimeById.has(agentId)
            ) {
                const updates = pendingAgentUpdatesByAgentId.get(agentId) ?? [];
                updates.push(update);
                pendingAgentUpdatesByAgentId.set(agentId, updates);
                return;
            }

            const cardId = cardIdOverride ?? knownCardId ?? `codex-agent:${agentId}`;
            if (!knownCardId) {
                agentCardByAgentId.set(agentId, cardId);
            }
            const startedAt = agentStartedAtByAgentId.get(agentId)
                ?? agentStartedAtByCardId.get(cardId)
                ?? Date.now();
            agentStartedAtByAgentId.set(agentId, startedAt);
            agentStartedAtByCardId.set(cardId, startedAt);
            const nextStatus = asString(update.status);
            const currentStatus = agentStatusByAgentId.get(agentId);
            const activityKind = asString(update.activityKind ?? update.activity_kind);
            if (isTerminalAgentRunStatus(nextStatus)) {
                const runtime = childAgentRuntimeById.get(agentId);
                if (runtime) {
                    closeActiveChildTools(agentId, runtime, 'Subagent ended before the tool completed');
                    runtime.terminal = true;
                    runtime.reasoningProcessor.reset();
                    runtime.diffProcessor.reset();
                    runtime.toolStartedAtByCallId.clear();
                    runtime.activeToolsByCallId.clear();
                    runtime.pendingTitleByCallId.clear();
                    runtime.reasoningPreview = '';
                }
            }
            if (
                isTerminalAgentRunStatus(currentStatus)
                && !isTerminalAgentRunStatus(nextStatus)
                && activityKind !== 'send_input'
                && activityKind !== 'resume_agent'
            ) {
                return;
            }
            if (
                childAgentRuntimeById.get(agentId)?.blockedNestedAgent
                && nextStatus !== 'failed'
                && nextStatus !== 'error'
            ) {
                return;
            }
            if (
                isTerminalAgentRunStatus(currentStatus)
                && nextStatus !== 'failed'
                && nextStatus !== 'error'
                && isCloseAgentCleanupUpdate(update)
            ) {
                return;
            }
            const nextSummary = asString(update.summary);
            if (nextSummary) {
                agentSummaryByAgentId.set(agentId, nextSummary);
                agentSummaryByCardId.set(cardId, nextSummary);
            }
            if (nextStatus) {
                agentStatusByAgentId.set(agentId, nextStatus);
            }
            const hapiSubagentConfig = {
                ...(asRecord(update.hapiSubagentConfig) ?? {}),
                ...(childAgentConfigurationById.get(agentId) ?? {})
            };
            const event = {
                type: 'agent-run-update',
                agentId,
                cardId,
                startedAt,
                ...(isTerminalAgentRunStatus(nextStatus) ? { completedAt: Date.now() } : {}),
                ...(agentSummaryByAgentId.has(agentId) ? { summary: agentSummaryByAgentId.get(agentId) } : {}),
                ...update,
                ...(Object.keys(hapiSubagentConfig).length > 0 ? { hapiSubagentConfig } : {})
            };
            const signature = getAgentRunUpdateSignature(agentId, event, cardIdOverride);
            if (lastAgentRunUpdateSignatureByAgentId.get(agentId) === signature) {
                return;
            }
            lastAgentRunUpdateSignatureByAgentId.set(agentId, signature);
            lastAgentRunUpdateAtByAgentId.set(agentId, Date.now());
            upsertSubagentSnapshot(agentId, event, isTerminalAgentRunStatus(nextStatus));
            emitAgentRunEvent(event);
            flushPendingAgentTraces(agentId);
        };

        const emitAgentRunUpdate = (
            agentId: string,
            update: Record<string, unknown>,
            cardIdOverride?: string | null
        ): void => {
            const nextStatus = asString(update.status);
            let effectiveUpdate = update;
            if (nextStatus === 'failed' || nextStatus === 'error') {
                const previousFailure = agentFailureByAgentId.get(agentId);
                const incomingFailure = extractCodexFailureMessage([
                    update.error,
                    update.message,
                    update.result,
                ]);
                const preferredFailure = selectPreferredCodexFailureMessage(
                    previousFailure,
                    incomingFailure
                );
                if (preferredFailure) {
                    agentFailureByAgentId.set(agentId, preferredFailure);
                    if (previousFailure && preferredFailure !== incomingFailure) {
                        effectiveUpdate = {
                            ...update,
                            error: preferredFailure,
                            activity: formatActivity('Failed', preferredFailure)
                        };
                    }
                }
            }
            const terminal = isTerminalAgentRunStatus(nextStatus);
            if (terminal) {
                cancelPendingThrottledAgentRunUpdate(agentId);
                emitAgentRunUpdateNow(agentId, effectiveUpdate, cardIdOverride);
                return;
            }

            const activityKind = asString(effectiveUpdate.activityKind ?? effectiveUpdate.activity_kind);
            if (!activityKind || !THROTTLED_AGENT_RUN_ACTIVITY_KINDS.has(activityKind)) {
                emitAgentRunUpdateNow(agentId, effectiveUpdate, cardIdOverride);
                return;
            }

            const lastAt = lastAgentRunUpdateAtByAgentId.get(agentId);
            if (lastAt === undefined || Date.now() - lastAt >= AGENT_RUN_UPDATE_THROTTLE_MS) {
                emitAgentRunUpdateNow(agentId, effectiveUpdate, cardIdOverride);
                return;
            }

            scheduleThrottledAgentRunUpdate(agentId, effectiveUpdate, cardIdOverride);
        };

        const getFirstChildConfigurationValue = (
            records: Array<Record<string, unknown> | null>,
            keys: string[]
        ): string | null => {
            for (const record of records) {
                if (!record) continue;
                for (const key of keys) {
                    const value = asString(record[key]);
                    if (value) return value;
                }
            }
            return null;
        };

        const extractChildAgentConfiguration = (event: Record<string, unknown>): CodexSubagentConfiguration => {
            const turn = asRecord(event.turn);
            const thread = asRecord(event.thread);
            const records = [
                event,
                turn,
                thread,
                asRecord(event.info),
                asRecord(event.config),
                asRecord(event.configuration),
                asRecord(event.turnContext),
                asRecord(event.turn_context),
                asRecord(turn?.config),
                asRecord(turn?.configuration),
                asRecord(thread?.config),
                asRecord(thread?.configuration)
            ];
            const childModel = getFirstChildConfigurationValue(records, ['model', 'modelId', 'model_id']);
            const childReasoningEffort = getFirstChildConfigurationValue(records, [
                'reasoningEffort',
                'reasoning_effort',
                'modelReasoningEffort',
                'model_reasoning_effort'
            ]);
            return {
                ...(childModel ? { childModel } : {}),
                ...(childReasoningEffort ? { childReasoningEffort } : {})
            };
        };

        const captureChildAgentConfiguration = (agentId: string, event: Record<string, unknown>): void => {
            const nextValues = extractChildAgentConfiguration(event);
            if (Object.keys(nextValues).length === 0) return;

            const previous = childAgentConfigurationById.get(agentId) ?? {};
            const next = { ...previous, ...nextValues };
            if (
                next.childModel === previous.childModel
                && next.childReasoningEffort === previous.childReasoningEffort
            ) {
                return;
            }
            childAgentConfigurationById.set(agentId, next);

            const cardId = agentCardByAgentId.get(agentId);
            if (!cardId) return;

            const snapshot = subagentSnapshotById.get(agentId);
            const status = snapshot?.status ?? agentStatusByAgentId.get(agentId) ?? 'running';
            emitAgentRunUpdate(agentId, {
                status,
                statusText: snapshot?.statusText ?? status
            }, cardId);
        };

        const recordCodexThreadUsage = (
            threadId: string,
            role: 'parent' | 'child',
            event: Record<string, unknown>
        ): void => {
            const next = readCodexTokenUsage(event.info, Date.now());
            if (!next) return;

            const previous = usageByThreadId.get(threadId) ?? null;
            const usage = selectCodexTokenUsage(previous, next);
            if (!usage) return;

            const childConfiguration = role === 'child' ? childAgentConfigurationById.get(threadId) : undefined;
            const eventConfiguration = extractChildAgentConfiguration(event);
            const childSnapshot = role === 'child' ? subagentSnapshotById.get(threadId) : undefined;
            const childCardConfiguration = role === 'child'
                ? subagentCardConfigurationById.get(childSnapshot?.cardId ?? agentCardByAgentId.get(threadId) ?? '')
                : undefined;
            const model = eventConfiguration.childModel
                ?? childConfiguration?.childModel
                ?? childSnapshot?.model
                ?? childCardConfiguration?.requestedModel
                ?? asString(session.getModel())
                ?? null;
            const reasoningEffort = eventConfiguration.childReasoningEffort
                ?? childConfiguration?.childReasoningEffort
                ?? childSnapshot?.modelReasoningEffort
                ?? childCardConfiguration?.requestedReasoningEffort
                ?? asString(session.getModelReasoningEffort())
                ?? null;

            const key = JSON.stringify([model, reasoningEffort]);
            const existing = usageByModelAndEffort.get(key) ?? {
                input: 0,
                output: 0,
                cachedInput: 0,
                reasoningOutput: 0,
                total: 0,
                model,
                reasoningEffort
            };
            const increment = <K extends keyof Pick<CodexTokenUsage, 'input' | 'output' | 'cachedInput' | 'reasoningOutput' | 'total'>>(counter: K): number | null => {
                const current = usage[counter];
                if (current === null) return null;
                return Math.max(0, current - (previous?.[counter] ?? 0));
            };
            const add = (counter: keyof Pick<CodexUsageBreakdown, 'input' | 'output' | 'cachedInput' | 'reasoningOutput' | 'total'>): number | null => {
                const delta = increment(counter);
                return existing[counter] === null || delta === null ? null : existing[counter] + delta;
            };
            usageByModelAndEffort.set(key, {
                ...existing,
                input: add('input'),
                output: add('output'),
                cachedInput: add('cachedInput'),
                reasoningOutput: add('reasoningOutput'),
                total: add('total')
            });
            usageByThreadId.set(threadId, usage);

            session.client.updateMetadata((metadata) => ({
                ...metadata,
                codexTokenUsage: (() => {
                    const aggregate = aggregateCodexTokenUsage(
                        Array.from(usageByThreadId.values(), (threadUsage) => ({ usage: threadUsage })),
                        Date.now()
                    );
                    return aggregate ? {
                        ...aggregate,
                        breakdown: Array.from(usageByModelAndEffort.values()).sort((left, right) => {
                            const totalDifference = (right.total ?? -1) - (left.total ?? -1);
                            if (totalDifference !== 0) return totalDifference;
                            return `${left.model ?? ''}\u0000${left.reasoningEffort ?? ''}`.localeCompare(`${right.model ?? ''}\u0000${right.reasoningEffort ?? ''}`);
                        })
                    } : null;
                })()
            }));
        };

        failAgentStartCard = (cardId: string, error: unknown): void => {
            if (!pendingAgentStartCardIds.has(cardId) && !pendingAgentStartTimersByCardId.has(cardId)) {
                return;
            }

            const agentId = `spawn-error:${cardId}`;
            linkAgentToCard(agentId, cardId);
            emitAgentRunUpdate(agentId, {
                status: 'failed',
                statusText: 'Failed to start',
                activity: formatActivity('Failed to start', previewText(error)),
                activityKind: 'failed',
                error
            }, cardId);
        };

        const failPendingAgentStarts = (error: unknown): void => {
            for (const cardId of Array.from(pendingAgentStartCardIds)) {
                failAgentStartCard(cardId, error);
            }
        };

        const isPresentSpawnOption = (value: unknown): boolean => {
            if (value === undefined || value === null) return false;
            return typeof value !== 'string' || value.trim().length > 0;
        };

        const isFullHistorySpawnWithInheritedOverrides = (input: unknown): boolean => {
            const record = asRecord(input);
            if (!record) return false;

            const forkContext = record.fork_context ?? record.forkContext;
            if (forkContext === false) {
                return false;
            }

            return [
                record.agent_type,
                record.agentType,
                record.subagent_type,
                record.subagentType,
                record.model,
                record.reasoning_effort,
                record.reasoningEffort
            ].some(isPresentSpawnOption);
        };

        const failPendingAgentStartsForSpawnArgumentError = (error: unknown): void => {
            const matchingCardIds = Array.from(pendingAgentStartCardIds).filter((cardId) => {
                return isFullHistorySpawnWithInheritedOverrides(
                    pendingAgentToolInputByCallId.get(cardId)?.input
                );
            });

            if (matchingCardIds.length > 0) {
                for (const cardId of matchingCardIds) {
                    failAgentStartCard(cardId, error);
                }
                return;
            }

            if (pendingAgentStartCardIds.size === 1) {
                failPendingAgentStarts(error);
                return;
            }

            logger.debug(
                `[Codex] Ignoring spawn_agent argument stderr error for ${pendingAgentStartCardIds.size} ` +
                'pending starts because none have detectable inherited-override args'
            );
        };

        const emitAgentRunTraceMessage = (agentId: string, message: unknown): void => {
            const trace = asRecord(message);
            const traceType = asString(trace?.type);
            const callId = asString(trace?.callId ?? trace?.call_id);
            if (callId && traceType === 'tool-call') {
                const openCalls = openChildToolCallsByAgentId.get(agentId) ?? new Map<string, number | undefined>();
                openCalls.set(callId, typeof trace?.startedAt === 'number' ? trace.startedAt : undefined);
                openChildToolCallsByAgentId.set(agentId, openCalls);
            } else if (callId && traceType === 'tool-call-result') {
                const openCalls = openChildToolCallsByAgentId.get(agentId);
                openCalls?.delete(callId);
                if (openCalls?.size === 0) openChildToolCallsByAgentId.delete(agentId);
            }
            const cardId = agentCardByAgentId.get(agentId);
            if (!cardId) {
                const traces = pendingAgentTracesByAgentId.get(agentId) ?? [];
                traces.push(message);
                pendingAgentTracesByAgentId.set(agentId, traces);
                return;
            }
            emitAgentRunEvent({
                type: 'agent-run-trace',
                agentId,
                cardId,
                ...(agentStartedAtByAgentId.has(agentId) ? { startedAt: agentStartedAtByAgentId.get(agentId) } : {}),
                message
            });
        };

        const getChildRuntime = (agentId: string) => {
            const existing = childAgentRuntimeById.get(agentId);
            if (existing) return existing;
            const runtime = {
                reasoningProcessor: new ReasoningProcessor((message) => {
                    emitAgentRunTraceMessage(agentId, message);
                }),
                diffProcessor: new DiffProcessor((message) => {
                    emitAgentRunTraceMessage(agentId, message);
                }),
                toolStartedAtByCallId: new Map(),
                activeToolsByCallId: new Map(),
                pendingTitleByCallId: new Map(),
                reasoningPreview: '',
                finalMessage: null,
                terminal: false,
                blockedNestedAgent: false
            };
            childAgentRuntimeById.set(agentId, runtime);
            return runtime;
        };

        const extractAgentStatusMessage = (record: Record<string, unknown>): unknown => {
            const message = asString(record.message);
            if (message) return message;

            for (const key of ['output', 'result', 'finalMessage', 'final_message'] as const) {
                const value = record[key];
                if (value !== undefined && value !== null) {
                    return asString(value) ?? value;
                }
            }

            return undefined;
        };

        const normalizeAgentStateValue = (value: unknown): string | null => {
            return asString(value)?.trim().toLowerCase().replace(/[\s_-]/g, '') ?? null;
        };

        const hasOwn = (record: Record<string, unknown>, key: string): boolean => {
            return Object.prototype.hasOwnProperty.call(record, key);
        };

        const fillCompletedAgentUpdateFromRuntime = (
            agentId: string,
            update: Record<string, unknown>
        ): Record<string, unknown> => {
            if (asString(update.status) !== 'completed') return update;
            if (hasOwn(update, 'result') || hasOwn(update, 'error')) return update;

            const result = childAgentRuntimeById.get(agentId)?.finalMessage;
            if (!result) return update;

            return {
                ...update,
                activity: formatActivity('Completed', result),
                result
            };
        };

        const normalizeAgentStatusUpdate = (value: unknown): Record<string, unknown> => {
            if (typeof value === 'string') {
                const normalized = normalizeAgentStateValue(value);
                if (normalized === 'completed' || normalized === 'complete' || normalized === 'done') {
                    return {
                        status: 'completed',
                        statusText: 'Completed',
                        activity: 'Completed',
                        activityKind: 'completed'
                    };
                }
                const activity = formatActivity('Completed', previewText(value));
                return {
                    status: 'completed',
                    statusText: 'Completed',
                    activity,
                    activityKind: 'completed',
                    result: value
                };
            }

            const record = asRecord(value);
            if (!record) {
                const activity = formatActivity('Completed', previewText(value));
                return {
                    status: 'completed',
                    statusText: 'Completed',
                    activity,
                    activityKind: 'completed',
                    result: value
                };
            }

            const completed = asString(record.completed);
            if (completed) {
                return {
                    status: 'completed',
                    statusText: 'Completed',
                    activity: formatActivity('Completed', completed),
                    activityKind: 'completed',
                    result: completed
                };
            }
            const done = asString(record.done);
            if (done) {
                return {
                    status: 'completed',
                    statusText: 'Completed',
                    activity: formatActivity('Completed', done),
                    activityKind: 'completed',
                    result: done
                };
            }
            const failed = asString(record.failed ?? record.error);
            if (failed) {
                return {
                    status: 'failed',
                    statusText: 'Failed',
                    activity: formatActivity('Failed', failed),
                    activityKind: 'failed',
                    error: failed
                };
            }
            const canceled = asString(record.canceled ?? record.cancelled);
            if (canceled) {
                return {
                    status: 'canceled',
                    statusText: 'Canceled',
                    activity: formatActivity('Canceled', canceled),
                    activityKind: 'canceled',
                    error: canceled
                };
            }

            const rawStatus = asString(record.status ?? record.state);
            const normalizedStatus = normalizeAgentStateValue(record.status ?? record.state);
            if (normalizedStatus === 'notfound') {
                const error = record.message ?? record.error ?? value;
                return {
                    status: 'failed',
                    statusText: 'Not found',
                    activity: formatActivity('Agent not found', previewText(error)),
                    activityKind: 'not_found',
                    error
                };
            }
            if (
                normalizedStatus === 'completed'
                || normalizedStatus === 'complete'
                || normalizedStatus === 'done'
                || record.completed === true
                || record.done === true
            ) {
                const result = extractAgentStatusMessage(record);
                return {
                    status: 'completed',
                    statusText: 'Completed',
                    activity: formatActivity('Completed', previewText(result)),
                    activityKind: 'completed',
                    ...(result !== undefined && result !== null ? { result } : {})
                };
            }
            if (normalizedStatus === 'failed' || normalizedStatus === 'error') {
                const error = extractAgentStatusMessage(record) ?? record.error ?? value;
                return {
                    status: 'failed',
                    statusText: 'Failed',
                    activity: formatActivity('Failed', previewText(error)),
                    activityKind: 'failed',
                    error
                };
            }
            if (normalizedStatus === 'canceled' || normalizedStatus === 'cancelled') {
                const error = extractAgentStatusMessage(record) ?? record.error ?? value;
                return {
                    status: 'canceled',
                    statusText: 'Canceled',
                    activity: formatActivity('Canceled', previewText(error)),
                    activityKind: 'canceled',
                    error
                };
            }

            return {
                status: rawStatus ?? 'running',
                statusText: rawStatus ?? 'Running',
                activity: formatActivity(rawStatus ?? 'Running', previewText(extractAgentStatusMessage(record) ?? value)),
                activityKind: rawStatus ?? 'running',
                result: value
            };
        };

        const isAgentNotFoundStatusUpdate = (update: Record<string, unknown>): boolean => {
            const status = asString(update.status);
            const activityKind = asString(update.activityKind ?? update.activity_kind);
            return status === 'notFound'
                || status === 'not_found'
                || activityKind === 'not_found';
        };

        const handleAgentToolEnd = (callId: string, name: string, output: unknown, isError: boolean): void => {
            const pending = pendingAgentToolInputByCallId.get(callId);
            pendingAgentToolInputByCallId.delete(callId);

            if (name === 'spawn_agent') {
                childAgentActivityInCurrentTurn = true;
                const outputRecord = asRecord(output);
                const agentsStates = asRecord(outputRecord?.agentsStates ?? outputRecord?.agents_states);
                const agentIdsFromState = agentsStates ? Object.keys(agentsStates) : [];
                const agentId = asString(outputRecord?.agent_id ?? outputRecord?.agentId ?? outputRecord?.id)
                    ?? (agentIdsFromState.length === 1 ? agentIdsFromState[0] : null)
                    ?? extractAgentTargets(pending?.input).at(0);
                if (!agentId) {
                    const detail = isError
                        ? output
                        : {
                            message: 'spawn_agent completed without returning an agent id',
                            output
                        };
                    failAgentStartCard(callId, detail);
                    return;
                }
                linkAgentToCard(agentId, callId);
                emitAgentRunUpdate(agentId, {
                    status: isError ? 'failed' : 'running',
                    statusText: isError ? 'Failed to start' : 'Running',
                    activity: isError ? formatActivity('Failed to start', previewText(output)) : 'Started',
                    activityKind: isError ? 'failed' : 'running',
                    ...(isError ? { error: output } : { spawnResult: output })
                }, callId);
                flushPendingAgentUpdates(agentId);
                return;
            }

            if (name === 'wait_agent') {
                childAgentActivityInCurrentTurn = true;
                const outputRecord = asRecord(output);
                const statusMap = asRecord(outputRecord?.status) ?? {};
                for (const [agentId, statusValue] of Object.entries(statusMap)) {
                    const update = fillCompletedAgentUpdateFromRuntime(
                        agentId,
                        normalizeAgentStatusUpdate(statusValue)
                    );
                    if (!agentCardByAgentId.has(agentId) && isAgentNotFoundStatusUpdate(update)) {
                        continue;
                    }
                    if (asString(update.status) === 'completed') {
                        const runtime = childAgentRuntimeById.get(agentId);
                        if (runtime) {
                            runtime.terminal = true;
                        }
                    }
                    emitAgentRunUpdate(agentId, update);
                }
                return;
            }

            if (name === 'send_input' || name === 'resume_agent') {
                childAgentActivityInCurrentTurn = true;
                const outputRecord = asRecord(output);
                const targets = Array.from(new Set([
                    ...extractAgentTargets(pending?.input),
                    ...extractAgentTargets(outputRecord)
                ]));
                const label = name === 'send_input' ? 'Send input' : 'Resume';
                const successActivity = name === 'send_input' ? 'Input sent' : 'Resumed';
                const errorDetail = asString(outputRecord?.error ?? outputRecord?.message) ?? output;

                for (const agentId of targets) {
                    if (!agentCardByAgentId.has(agentId)) continue;
                    emitAgentRunUpdate(agentId, {
                        status: isError ? 'failed' : 'running',
                        statusText: isError ? `${label} failed` : successActivity,
                        activity: isError ? formatActivity(`${label} failed`, previewText(errorDetail)) : successActivity,
                        activityKind: isError ? 'failed' : name,
                        ...(isError ? { error: output } : { result: output })
                    });
                }
                return;
            }

            if (name === 'close_agent') {
                const outputRecord = asRecord(output);
                const agentId = asString(outputRecord?.agent_id ?? outputRecord?.agentId)
                    ?? extractAgentTargets(pending?.input).at(0);
                if (!agentId) return;
                emitAgentRunUpdate(agentId, {
                    status: isError ? 'failed' : 'completed',
                    statusText: isError ? 'Close failed' : 'Closed',
                    activity: isError ? formatActivity('Close failed', previewText(output)) : 'Closed',
                    activityKind: isError ? 'failed' : 'closed',
                    ...(isError ? { error: output } : { result: output })
                });
                return;
            }
        };

        const handleChildCodexEvent = (agentId: string, msg: Record<string, unknown>): void => {
            const msgType = asString(msg.type);
            if (!msgType) return;
            childAgentActivityInCurrentTurn = true;
            const runtime = getChildRuntime(agentId);
            const isChildTerminalEvent = msgType === 'task_complete' || msgType === 'turn_aborted' || msgType === 'task_failed';
            if (
                runtime.terminal
                && msgType !== 'task_started'
                && msgType !== 'agent_message'
                && !isChildTerminalEvent
            ) {
                return;
            }
            if (runtime.blockedNestedAgent && !isChildTerminalEvent) {
                return;
            }
            const updateActivity = (
                activity: string,
                activityKind: string,
                extra?: Record<string, unknown>
            ): void => {
                if (runtime.terminal) {
                    return;
                }
                emitAgentRunUpdate(agentId, {
                    status: 'running',
                    statusText: activity,
                    activity,
                    activityKind,
                    ...extra
                });
            };

            if (msgType === 'token_count') {
                recordCodexThreadUsage(agentId, 'child', msg);
                return;
            }

            if (msgType === 'context_compacted') {
                emitAgentRunTraceMessage(agentId, {
                    type: 'context_compacted',
                    id: randomUUID()
                });
                updateActivity('Context compacted', 'compact');
                return;
            }

            if (msgType === 'task_started') {
                runtime.reasoningPreview = '';
                runtime.finalMessage = null;
                runtime.terminal = false;
                agentStatusByAgentId.delete(agentId);
                agentFailureByAgentId.delete(agentId);
                updateActivity('Starting task', 'starting');
                return;
            }
            if (msgType === 'agent_reasoning_section_break') {
                runtime.reasoningProcessor.handleSectionBreak();
                runtime.reasoningPreview = '';
                updateActivity('Thinking', 'thinking');
                return;
            }
            if (msgType === 'agent_reasoning_delta') {
                const delta = asString(msg.delta);
                if (delta) {
                    runtime.reasoningProcessor.processDelta(delta);
                    runtime.reasoningPreview = truncateText(`${runtime.reasoningPreview}${delta}`, 160);
                }
                updateActivity(formatActivity('Thinking', runtime.reasoningPreview || null), 'thinking');
                return;
            }
            if (msgType === 'agent_reasoning') {
                const text = asString(msg.text);
                if (text) {
                    runtime.reasoningProcessor.complete(text);
                    runtime.reasoningPreview = truncateText(text, 160);
                }
                updateActivity(formatActivity('Thinking', runtime.reasoningPreview || null), 'thinking');
                return;
            }
            if (msgType === 'agent_message') {
                const message = asString(msg.message);
                if (message) {
                    runtime.finalMessage = message;
                    emitAgentRunTraceMessage(agentId, {
                        type: 'message',
                        message,
                        id: randomUUID()
                    });
                }
                if (runtime.terminal) {
                    if (message) {
                        emitAgentRunUpdate(agentId, {
                            status: 'completed',
                            statusText: 'Completed',
                            activity: formatActivity('Completed', message),
                            activityKind: 'completed',
                            result: message
                        });
                    }
                    return;
                }
                updateActivity(formatActivity('Writing', message), 'writing');
                return;
            }
            if (msgType === 'codex_session_event') {
                return;
            }
            if (msgType === 'agent_message_snapshot') {
                const message = asString(msg.message);
                if (message) {
                    updateActivity(formatActivity('Writing', message), 'writing');
                }
                return;
            }
            if (msgType === 'exec_command_begin' || msgType === 'exec_approval_request') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const startedAt = beginToolTiming(runtime.toolStartedAtByCallId, callId);
                    const inputs: Record<string, unknown> = { ...msg };
                    delete inputs.type;
                    delete inputs.call_id;
                    delete inputs.callId;
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call',
                        name: 'CodexBash',
                        callId,
                        input: inputs,
                        startedAt,
                        id: randomUUID()
                    });
                    const command = normalizeCommand(inputs.command) ?? 'command';
                    if (!runtime.terminal) {
                        runtime.activeToolsByCallId.set(callId, {
                            name: 'CodexBash',
                            label: command,
                            activity: formatActivity('Running command', command),
                            activityKind: 'running-command'
                        });
                        emitAgentRunUpdate(agentId, {
                            status: 'running',
                            statusText: formatActivity('Running command', command),
                            activity: formatActivity('Running command', command),
                            activityKind: 'running-command'
                        });
                    }
                }
                return;
            }
            if (msgType === 'exec_command_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const timing = completeToolTiming(runtime.toolStartedAtByCallId, callId);
                    const activeTool = runtime.activeToolsByCallId.get(callId);
                    runtime.activeToolsByCallId.delete(callId);
                    const output: Record<string, unknown> = { ...msg };
                    delete output.type;
                    delete output.call_id;
                    delete output.callId;
                    output.stdout = output.output;
                    delete output.output;
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call-result',
                        callId,
                        output,
                        is_error: Boolean(output.error),
                        ...timing,
                        id: randomUUID()
                    });
                    const label = activeTool?.label ?? normalizeCommand(output.command) ?? 'command';
                    const isError = Boolean(output.error);
                    updateActivity(
                        formatActivity(isError ? 'Command failed' : 'Command finished', label),
                        isError ? 'command-failed' : 'command-completed'
                    );
                }
                return;
            }
            if (msgType === 'patch_apply_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const startedAt = beginToolTiming(runtime.toolStartedAtByCallId, callId);
                    const changes = msg.changes ?? {};
                    const files = getPatchFiles(changes);
                    const fileSummary = summarizeFiles(files);
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call',
                        name: 'CodexPatch',
                        callId,
                        input: {
                            auto_approved: msg.auto_approved ?? msg.autoApproved,
                            changes
                        },
                        startedAt,
                        id: randomUUID()
                    });
                    runtime.activeToolsByCallId.set(callId, {
                        name: 'CodexPatch',
                        label: fileSummary ?? 'files',
                        activity: formatActivity('Editing files', fileSummary),
                        activityKind: 'editing'
                    });
                    updateActivity(formatActivity('Editing files', fileSummary), 'editing');
                }
                return;
            }
            if (msgType === 'patch_apply_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const timing = completeToolTiming(runtime.toolStartedAtByCallId, callId);
                    const activeTool = runtime.activeToolsByCallId.get(callId);
                    runtime.activeToolsByCallId.delete(callId);
                    const stdout = asString(msg.stdout);
                    const stderr = asString(msg.stderr);
                    const success = Boolean(msg.success);
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call-result',
                        callId,
                        output: { stdout, stderr, success },
                        is_error: !success,
                        ...timing,
                        id: randomUUID()
                    });
                    updateActivity(
                        formatActivity(success ? 'Files edited' : 'Edit failed', activeTool?.label ?? previewText(stderr ?? stdout)),
                        success ? 'edited' : 'edit-failed'
                    );
                }
                return;
            }
            if (msgType === 'mcp_tool_call_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                const invocation = asRecord(msg.invocation) ?? {};
                const name = buildMcpToolName(
                    invocation.server ?? invocation.server_name ?? msg.server,
                    invocation.tool ?? invocation.tool_name ?? msg.tool
                );
                if (callId && name) {
                    const startedAt = beginToolTiming(runtime.toolStartedAtByCallId, callId);
                    const input = invocation.arguments ?? invocation.input ?? msg.arguments ?? msg.input ?? {};
                    const inputRecord = asRecord(input);
                    const requestedTitle = inputRecord ? asString(inputRecord.title) : null;
                    if (isHapiChangeTitleToolName(name) && requestedTitle) {
                        runtime.pendingTitleByCallId.set(callId, requestedTitle);
                    }
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call',
                        name,
                        callId,
                        input,
                        startedAt,
                        id: randomUUID()
                    });
                    const label = displayMcpToolName(name);
                    runtime.activeToolsByCallId.set(callId, {
                        name,
                        label,
                        activity: formatActivity('Calling tool', label),
                        activityKind: 'tool'
                    });
                    updateActivity(formatActivity('Calling tool', label), 'tool');
                }
                return;
            }
            if (msgType === 'mcp_tool_call_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const timing = completeToolTiming(runtime.toolStartedAtByCallId, callId);
                    const activeTool = runtime.activeToolsByCallId.get(callId);
                    runtime.activeToolsByCallId.delete(callId);
                    const rawResult = msg.result;
                    let output = rawResult;
                    let isError = false;
                    const resultRecord = asRecord(rawResult);
                    if (resultRecord) {
                        if (Object.prototype.hasOwnProperty.call(resultRecord, 'Ok')) {
                            output = resultRecord.Ok;
                        } else if (Object.prototype.hasOwnProperty.call(resultRecord, 'Err')) {
                            output = resultRecord.Err;
                            isError = true;
                        }
                    }
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call-result',
                        callId,
                        output,
                        is_error: isError,
                        ...timing,
                        id: randomUUID()
                    });
                    const title = runtime.pendingTitleByCallId.get(callId);
                    runtime.pendingTitleByCallId.delete(callId);
                    updateActivity(
                        formatActivity(isError ? 'Tool failed' : 'Tool finished', activeTool?.label ?? displayMcpToolName(asString(msg.tool) ?? 'tool')),
                        isError ? 'tool-failed' : 'tool-completed',
                        !isError && title ? { summary: title } : undefined
                    );
                }
                return;
            }
            if (msgType === 'codex_tool_call_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                const name = asString(msg.name);
                if (callId && name) {
                    if (isCodexAgentToolName(name)) {
                        const error = 'Nested agent calls are disabled for child agents.';
                        runtime.blockedNestedAgent = true;
                        emitAgentRunTraceMessage(agentId, {
                            type: 'tool-call',
                            name,
                            callId,
                            input: msg.input ?? {},
                            id: randomUUID()
                        });
                        emitAgentRunTraceMessage(agentId, {
                            type: 'tool-call-result',
                            callId,
                            output: error,
                            is_error: true,
                            id: randomUUID()
                        });
                        emitAgentRunUpdate(agentId, {
                            status: 'failed',
                            statusText: 'Failed',
                            activity: formatActivity('Failed', error),
                            activityKind: 'failed',
                            error
                        });
                        return;
                    }
                    const startedAt = beginToolTiming(runtime.toolStartedAtByCallId, callId);
                    const activity = formatActivity('Running tool', name);
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call',
                        name,
                        callId,
                        input: msg.input ?? {},
                        startedAt,
                        id: randomUUID()
                    });
                    runtime.activeToolsByCallId.set(callId, {
                        name,
                        label: name,
                        activity,
                        activityKind: 'tool'
                    });
                    updateActivity(activity, 'tool');
                }
                return;
            }
            if (msgType === 'codex_tool_call_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const timing = completeToolTiming(runtime.toolStartedAtByCallId, callId);
                    const activeTool = runtime.activeToolsByCallId.get(callId);
                    runtime.activeToolsByCallId.delete(callId);
                    const isError = Boolean(msg.is_error ?? msg.isError);
                    emitAgentRunTraceMessage(agentId, {
                        type: 'tool-call-result',
                        callId,
                        output: msg.output,
                        is_error: isError,
                        ...timing,
                        id: randomUUID()
                    });
                    updateActivity(
                        formatActivity(isError ? 'Tool failed' : 'Tool finished', activeTool?.label ?? 'tool'),
                        isError ? 'tool-failed' : 'tool-completed'
                    );
                }
                return;
            }
            if (msgType === 'turn_diff') {
                const diff = asString(msg.unified_diff);
                if (diff) {
                    runtime.diffProcessor.processDiff(diff);
                    updateActivity(formatActivity('Editing files', summarizeDiffFiles(diff)), 'editing');
                }
                return;
            }
            if (isChildTerminalEvent) {
                closeActiveChildTools(agentId, runtime, 'Subagent ended before the tool completed');
                runtime.terminal = true;
                runtime.reasoningProcessor.reset();
                runtime.diffProcessor.reset();
                runtime.toolStartedAtByCallId.clear();
                runtime.activeToolsByCallId.clear();
                runtime.pendingTitleByCallId.clear();
                runtime.reasoningPreview = '';
                if (msgType === 'task_failed') {
                    const error = asString(msg.error) ?? 'Task failed';
                    emitAgentRunUpdate(agentId, {
                        status: 'failed',
                        statusText: 'Failed',
                        activity: formatActivity('Failed', error),
                        activityKind: 'failed',
                        error
                    });
                } else if (msgType === 'turn_aborted') {
                    emitAgentRunUpdate(agentId, {
                        status: 'canceled',
                        statusText: 'Canceled',
                        activity: 'Canceled',
                        activityKind: 'canceled'
                    });
                } else {
                    const result = runtime.finalMessage;
                    emitAgentRunUpdate(agentId, {
                        status: 'completed',
                        statusText: 'Completed',
                        activity: formatActivity('Completed', result),
                        activityKind: 'completed',
                        ...(result ? { result } : {})
                    });
                }
            }
        };

        let activeMessage: QueuedMessage | null = null;
        let sameThreadRetryAttempt = 0;
        let sameThreadCompactAttempt = 0;
        let recoveryInFlight = false;
        let compactRecovery: {
            threadId: string;
            message: QueuedMessage;
            timeout: ReturnType<typeof setTimeout> | null;
        } | null = null;
        let loopWakeWaiter: (() => void) | null = null;

        const wakeLoop = () => {
            const waiter = loopWakeWaiter;
            if (!waiter) {
                return;
            }
            loopWakeWaiter = null;
            waiter();
        };

        const waitForTurnOrRecovery = (signal: AbortSignal): Promise<void> => new Promise((resolve) => {
            if (!turnInFlight && !recoveryInFlight) {
                resolve();
                return;
            }

            const finish = () => {
                if (loopWakeWaiter === finish) {
                    loopWakeWaiter = null;
                }
                signal.removeEventListener('abort', finish);
                resolve();
            };

            loopWakeWaiter = finish;
            signal.addEventListener('abort', finish, { once: true });
        });

        const clearCompactRecovery = (recovery: typeof compactRecovery) => {
            if (!recovery) {
                return;
            }
            if (recovery.timeout) {
                clearTimeout(recovery.timeout);
            }
            if (compactRecovery === recovery) {
                compactRecovery = null;
            }
            recoveryInFlight = false;
            wakeLoop();
        };

        const sendTaskStatus = (
            terminalMessage: string,
            args: Omit<Parameters<typeof buildCodexTaskStatusEvent>[0], 'message'> & { eventMessage?: string }
        ) => {
            const { eventMessage, ...eventArgs } = args;
            messageBuffer.addMessage(terminalMessage, 'status');
            session.sendSessionEvent(buildCodexTaskStatusEvent({
                ...eventArgs,
                message: eventMessage ?? terminalMessage.replace(/^Task failed:\s*/i, '')
            }));
        };

        const failCompactRecovery = (recovery: typeof compactRecovery, message: string) => {
            if (!recovery || compactRecovery !== recovery) {
                return;
            }
            logger.warn(`[Codex] ${message}`);
            sendTaskStatus(message, {
                status: 'failed',
                code: 'context_window',
                recoverable: false
            });
            activeMessage = null;
            clearCompactRecovery(recovery);
        };

        const completeCompactRecovery = (threadId: string | null) => {
            const recovery = compactRecovery;
            if (!recovery) {
                return false;
            }
            if (!threadId || threadId !== recovery.threadId) {
                return false;
            }
            if (!this.shouldExit && this.currentThreadId === recovery.threadId) {
                pending = recovery.message;
                const message = 'Context compacted; retrying same conversation';
                sendTaskStatus(message, {
                    status: 'compacted',
                    code: 'context_window',
                    recoverable: true
                });
            }
            clearCompactRecovery(recovery);
            return true;
        };

        const beginCompactRecovery = (threadId: string, messageToRetry: QueuedMessage, error: string | null) => {
            sameThreadCompactAttempt += 1;
            recoveryInFlight = true;
            const recovery = {
                threadId,
                message: messageToRetry,
                timeout: null as ReturnType<typeof setTimeout> | null
            };
            compactRecovery = recovery;
            recovery.timeout = setTimeout(() => {
                failCompactRecovery(
                    recovery,
                    'Task failed: context window overflow and same-conversation compact timed out'
                );
            }, SAME_THREAD_COMPACT_TIMEOUT_MS);
            recovery.timeout.unref?.();

            logger.debug(
                `[Codex] Compacting retryable context failure on same thread ` +
                `(attempt ${sameThreadCompactAttempt}/${SAME_THREAD_MAX_COMPACT_RETRIES}): ${error ?? 'unknown error'}`
            );
            void appServerClient.compactThread({ threadId }, { signal: this.abortController.signal })
                .catch((compactError) => {
                    logger.warn('[Codex] Failed to start app-server thread compact before retry:', compactError);
                    failCompactRecovery(
                        recovery,
                        'Task failed: context window overflow and same-conversation compact failed'
                    );
                });
        };

        const forwardedGoalSignaturesByThreadId = new Map<string, string>();
        const forwardedGoalClearsByThreadId = new Set<string>();
        const adminInterruptedTurnIds = new Set<string>();
        const adminInterruptedTurnTimers = new Map<string, ReturnType<typeof setTimeout>>();

        const suppressReadyForInterruptedTurn = (turnId: string | null) => {
            if (!turnId) {
                return;
            }
            adminInterruptedTurnIds.add(turnId);
            const previousTimer = adminInterruptedTurnTimers.get(turnId);
            if (previousTimer) {
                clearTimeout(previousTimer);
            }
            const timer = setTimeout(() => {
                adminInterruptedTurnIds.delete(turnId);
                adminInterruptedTurnTimers.delete(turnId);
            }, 30_000);
            timer.unref?.();
            adminInterruptedTurnTimers.set(turnId, timer);
        };

        const consumeInterruptedTurnReadySuppression = (turnId: string | null): boolean => {
            if (!turnId || !adminInterruptedTurnIds.has(turnId)) {
                return false;
            }
            adminInterruptedTurnIds.delete(turnId);
            const timer = adminInterruptedTurnTimers.get(turnId);
            if (timer) {
                clearTimeout(timer);
                adminInterruptedTurnTimers.delete(turnId);
            }
            return true;
        };

        const shouldForwardGoalUpdate = (msg: Record<string, unknown>, threadId: string | null): boolean => {
            const goal = asRecord(msg.goal);
            const scopedThreadId = threadId
                ?? asString(goal?.threadId ?? goal?.thread_id)
                ?? this.currentThreadId;
            if (!goal || !scopedThreadId) {
                return true;
            }

            const signature = goalForwardSignatureKey(buildGoalForwardSignature(goal));
            if (forwardedGoalSignaturesByThreadId.get(scopedThreadId) === signature) {
                logger.debug(`[Codex] Suppressing duplicate thread goal update; threadId=${scopedThreadId}`);
                return false;
            }

            forwardedGoalClearsByThreadId.delete(scopedThreadId);
            forwardedGoalSignaturesByThreadId.set(scopedThreadId, signature);
            return true;
        };

        const shouldForwardGoalClear = (threadId: string | null): boolean => {
            if (!threadId) {
                return true;
            }
            if (forwardedGoalClearsByThreadId.has(threadId)) {
                logger.debug(`[Codex] Suppressing duplicate thread goal clear; threadId=${threadId}`);
                return false;
            }
            forwardedGoalClearsByThreadId.add(threadId);
            forwardedGoalSignaturesByThreadId.delete(threadId);
            return true;
        };

        let codexEventQueue: Promise<void> | null = null;
        let managedTurnStarting = false;
        let unconfirmedWatchTurnId: string | null = null;

        const handleCodexEvent = async (msg: Record<string, unknown>): Promise<void> => {
            const msgType = asString(msg.type);
            if (!msgType) return;
            const eventTurnId = asString(msg.turn_id ?? msg.turnId);
            const eventThreadId = asString(msg.thread_id ?? msg.threadId);
            const isTerminalEvent = msgType === 'task_complete' || msgType === 'turn_aborted' || msgType === 'task_failed';
            if (isTerminalEvent) {
                for (const [callId, target] of this.asyncQuestions) {
                    if (target.threadId === (eventThreadId ?? this.currentThreadId)
                        && target.turnId === (eventTurnId ?? this.currentTurnId)) this.asyncQuestions.delete(callId);
                }
            }
            const suppressReadyForThisTerminalEvent = isTerminalEvent
                ? consumeInterruptedTurnReadySuppression(eventTurnId)
                : false;

            if (msgType === 'thread_started') {
                const threadId = asString(msg.thread_id ?? msg.threadId);
                if (threadId) {
                    if (!this.currentThreadId || this.currentThreadId === threadId) {
                        this.currentThreadId = threadId;
                        session.onSessionFound(threadId);
                    } else {
                        captureChildAgentConfiguration(threadId, msg);
                    }
                }
                return;
            }

            if (msgType === 'thread_compacted') {
                completeCompactRecovery(eventThreadId);
                return;
            }

            if (msgType === 'request_user_input_async') {
                const callId = asString(msg.call_id);
                if (!callId) return;
                this.trackAsyncQuestion(callId, eventThreadId, eventTurnId);
                const threadId = eventThreadId ?? this.currentThreadId;
                const role = eventThreadId && this.currentThreadId && eventThreadId !== this.currentThreadId ? 'child' : 'parent';
                session.sendAgentMessage(addCodexEventScope({
                    type: 'tool-call',
                    name: 'request_user_input_async',
                    callId,
                    input: { questions: msg.questions },
                    id: randomUUID()
                }, role, threadId));
                session.sendAgentMessage(addCodexEventScope({
                    type: 'tool-call-result',
                    callId,
                    output: { accepted: true },
                    id: randomUUID()
                }, role, threadId));
                return;
            }

            if (eventThreadId && this.currentThreadId && eventThreadId !== this.currentThreadId) {
                logger.debug(
                    `[Codex] Routing event from non-active thread into agent trace; ` +
                    `type=${msgType}, eventThreadId=${eventThreadId}, activeThread=${this.currentThreadId}`
                );
                captureChildAgentConfiguration(eventThreadId, msg);
                if (msgType === 'task_started') {
                    if (eventTurnId) {
                        this.activeChildTurns.set(eventThreadId, eventTurnId);
                    } else {
                        logger.debug(`[Codex] Child task_started missing turn id; threadId=${eventThreadId}`);
                    }
                    linkPendingAgentStartFromChildTask(eventThreadId);
                } else if (isTerminalEvent) {
                    this.activeChildTurns.delete(eventThreadId);
                }
                handleChildCodexEvent(eventThreadId, msg);
                this.commandWatch?.activityChanged();
                return;
            }

            if (!eventThreadId && this.currentThreadId && isScopeSensitiveCodexEvent(msgType) && hasKnownChildAgents()) {
                logger.debug(
                    `[Codex] Dropping unscoped scope-sensitive event while child agents are active; ` +
                    `type=${msgType}, activeThread=${this.currentThreadId}`
                );
                return;
            }

            if (msgType === 'thread_goal_updated') {
                if (shouldForwardGoalUpdate(msg, eventThreadId)) {
                    session.sendAgentMessage({
                        ...addCodexEventScope(msg, 'parent', eventThreadId ?? this.currentThreadId),
                        id: randomUUID()
                    });
                }
                return;
            }

            if (msgType === 'thread_goal_cleared') {
                if (!shouldForwardGoalClear(eventThreadId ?? this.currentThreadId)) {
                    return;
                }
                session.sendAgentMessage({
                    ...addCodexEventScope(msg, 'parent', eventThreadId ?? this.currentThreadId),
                    id: randomUUID()
                });
                return;
            }

            if (msgType === 'task_started') {
                const turnId = eventTurnId;
                if (turnId) {
                    const managedParent = turnInFlight && managedTurnStarting && eventThreadId === this.currentThreadId && Boolean(eventThreadId);
                    this.setCurrentTurnId(turnId, managedParent);
                    allowAnonymousTerminalEvent = false;
                    if (managedParent && eventThreadId) {
                        this.commandWatch?.beginTurn({ threadId: eventThreadId, turnId });
                    }
                } else if (!this.currentTurnId) {
                    allowAnonymousTerminalEvent = true;
                }
            }

            const isThreadStatusFailure = msgType === 'task_failed' && msg.terminal_source === 'thread_status';
            const error = msgType === 'task_failed' ? asString(msg.error) : null;
            const shouldCompactAndRetrySameThread = msgType === 'task_failed'
                && isContextCompactRetryableCodexError(error)
                && Boolean(activeMessage)
                && Boolean(this.currentThreadId)
                && sameThreadCompactAttempt < SAME_THREAD_MAX_COMPACT_RETRIES;
            const shouldRetrySameThread = msgType === 'task_failed'
                && !shouldCompactAndRetrySameThread
                && isSameThreadRetryableCodexError(error)
                && Boolean(activeMessage)
                && Boolean(this.currentThreadId)
                && sameThreadRetryAttempt < SAME_THREAD_MAX_RETRIES;

            if (isTerminalEvent) {
                if (shouldIgnoreTerminalEvent({
                    eventTurnId,
                    currentTurnId: this.currentTurnId,
                    turnInFlight,
                    allowAnonymousTerminalEvent,
                    eventThreadId,
                    currentThreadId: this.currentThreadId,
                    allowMatchingThreadIdTerminalEvent: msg.terminal_source === 'thread_status'
                })) {
                    logger.debug(
                        `[Codex] Ignoring terminal event ${msgType} without matching turn context; ` +
                        `eventTurnId=${eventTurnId ?? 'none'}, activeTurn=${this.currentTurnId ?? 'none'}, ` +
                        `eventThreadId=${eventThreadId ?? 'none'}, activeThread=${this.currentThreadId ?? 'none'}, ` +
                        `turnInFlight=${turnInFlight}, allowAnonymous=${allowAnonymousTerminalEvent}`
                    );
                    return;
                }
                this.commandWatch?.finishTurn(msgType === 'turn_aborted');
                unconfirmedWatchTurnId = null;
                if (shouldCompactAndRetrySameThread) {
                    const threadId = this.currentThreadId;
                    const messageToRetry = activeMessage;
                    if (threadId && messageToRetry) {
                        beginCompactRecovery(threadId, messageToRetry, error);
                    }
                } else if (shouldRetrySameThread) {
                    sameThreadRetryAttempt += 1;
                    pending = activeMessage;
                    logger.debug(
                        `[Codex] Retrying retryable failure on same thread ` +
                        `(attempt ${sameThreadRetryAttempt}/${SAME_THREAD_MAX_RETRIES}): ${error ?? 'unknown error'}`
                    );
                }
                markAllActiveSubagents(
                    msgType === 'task_failed' ? 'failed' : 'canceled',
                    msgType === 'task_complete'
                        ? 'Parent turn completed'
                        : msgType === 'turn_aborted'
                            ? 'Parent turn canceled'
                            : 'Parent turn failed'
                );
                this.setCurrentTurnId(null);
                allowAnonymousTerminalEvent = false;
                if (isThreadStatusFailure && !shouldRetrySameThread && !shouldCompactAndRetrySameThread) {
                    logger.warn(`[Codex] Thread-level failure on ${eventThreadId ?? this.currentThreadId ?? 'unknown thread'}; preserving same conversation`);
                }
            }

            if (msgType === 'agent_message') {
                const message = asString(msg.message);
                if (message) {
                    messageBuffer.addMessage(message, 'assistant');
                }
            } else if (msgType === 'agent_reasoning') {
                const text = asString(msg.text);
                if (text) {
                    messageBuffer.addMessage(`[Thinking] ${text.substring(0, 100)}...`, 'system');
                }
            } else if (msgType === 'exec_command_begin') {
                const command = normalizeCommand(msg.command) ?? 'command';
                messageBuffer.addMessage(`Executing: ${command}`, 'tool');
            } else if (msgType === 'exec_command_end') {
                const output = msg.output ?? msg.error ?? 'Command completed';
                const outputText = formatOutputPreview(output);
                const truncatedOutput = outputText.substring(0, 200);
                messageBuffer.addMessage(
                    `Result: ${truncatedOutput}${outputText.length > 200 ? '...' : ''}`,
                    'result'
                );
            } else if (msgType === 'task_started') {
                messageBuffer.addMessage('Starting task...', 'status');
            } else if (msgType === 'task_complete') {
                messageBuffer.addMessage('Task completed', 'status');
            } else if (msgType === 'turn_aborted') {
                messageBuffer.addMessage('Turn aborted', 'status');
            } else if (msgType === 'task_failed') {
                if (shouldCompactAndRetrySameThread) {
                    const retryMessage = error
                        ? `Task failed: ${error}; compacting same conversation before retry (${sameThreadCompactAttempt}/${SAME_THREAD_MAX_COMPACT_RETRIES})`
                        : `Task failed; compacting same conversation before retry (${sameThreadCompactAttempt}/${SAME_THREAD_MAX_COMPACT_RETRIES})`;
                    sendTaskStatus(retryMessage, {
                        status: 'compacting',
                        eventMessage: error ?? 'Task failed',
                        retryAttempt: sameThreadCompactAttempt,
                        maxRetries: SAME_THREAD_MAX_COMPACT_RETRIES,
                        recoverable: true
                    });
                } else if (shouldRetrySameThread) {
                    const retryMessage = error
                        ? `Task failed: ${error}; retrying same conversation (${sameThreadRetryAttempt}/${SAME_THREAD_MAX_RETRIES})`
                        : `Task failed; retrying same conversation (${sameThreadRetryAttempt}/${SAME_THREAD_MAX_RETRIES})`;
                    sendTaskStatus(retryMessage, {
                        status: 'retrying',
                        eventMessage: error ?? 'Task failed',
                        retryAttempt: sameThreadRetryAttempt,
                        maxRetries: SAME_THREAD_MAX_RETRIES,
                        recoverable: true
                    });
                } else {
                    const message = error ? `Task failed: ${error}` : 'Task failed';
                    sendTaskStatus(message, {
                        status: 'failed',
                        eventMessage: error ?? 'Task failed',
                        recoverable: false
                    });
                }
            }

            if (msgType === 'task_started') {
                clearReadyAfterTurnTimer?.();
                turnInFlight = true;
                if (!eventTurnId && !this.currentTurnId) {
                    allowAnonymousTerminalEvent = true;
                }
                if (!session.thinking) {
                    logger.debug('thinking started');
                    session.onThinkingChange(true);
                }
            }
            if (isTerminalEvent) {
                turnInFlight = false;
                allowAnonymousTerminalEvent = false;
                if (session.thinking) {
                    logger.debug('thinking completed');
                    session.onThinkingChange(false);
                }
                diffProcessor.reset();
                appServerEventConverter.reset();
                mcpTitleByCallId.clear();
                toolStartedAtByCallId.clear();
                pendingAgentToolInputByCallId.clear();
                childAgentActivityInCurrentTurn = false;
                wakeLoop();
            }

            if (isTerminalEvent && !shouldRetrySameThread && !shouldCompactAndRetrySameThread) {
                // Persist an explicit outcome for monitoring workflows. A ready
                // notification alone cannot distinguish completion from abort.
                session.sendAgentMessage({
                    type: 'turn-outcome',
                    turnId: eventTurnId ?? undefined,
                    outcome: msgType === 'task_complete' ? 'completed' : msgType === 'turn_aborted' ? 'aborted' : 'failed',
                    ...(msg.completed_confirmed === true && { confirmedCompletion: true })
                });
            }
            if (isTerminalEvent && !turnInFlight && !suppressReadyForThisTerminalEvent) {
                scheduleReadyAfterTurn?.();
            } else if (readyAfterTurnTimer && msgType !== 'task_started' && !suppressReadyForThisTerminalEvent) {
                scheduleReadyAfterTurn?.();
            }

            if (msgType === 'task_complete') {
                sameThreadRetryAttempt = 0;
                sameThreadCompactAttempt = 0;
                recoveryInFlight = false;
                clearCompactRecovery(compactRecovery);
                activeMessage = null;
            }

            if (msgType === 'agent_reasoning_section_break') {
                reasoningProcessor.handleSectionBreak();
            }
            if (msgType === 'agent_reasoning_delta') {
                const delta = asString(msg.delta);
                if (delta) {
                    reasoningProcessor.processDelta(delta);
                }
            }
            if (msgType === 'agent_reasoning') {
                const text = asString(msg.text);
                if (text) {
                    reasoningProcessor.complete(text);
                }
            }
            if (msgType === 'agent_message') {
                const message = asString(msg.message);
                if (message) {
                    const itemId = asString(msg.item_id ?? msg.itemId);
                    const streamId = asString(msg.stream_id ?? msg.streamId) ?? itemId;
                    session.sendAgentMessage({
                        type: 'message',
                        message,
                        streamId: streamId ?? undefined,
                        itemId: itemId ?? undefined,
                        final: Boolean(msg.final),
                        ...(eventTurnId && { turnId: eventTurnId }),
                        ...(msg.complete === true && eventTurnId && eventThreadId === this.currentThreadId && { complete: true }),
                        ...(msg.delivery === 'async' && { delivery: 'async' }),
                        ...(msg.runnerNotice === 'rate-limit' && { runnerNotice: 'rate-limit' }),
                        ...(typeof msg.phase === 'string' && { nativePhase: msg.phase }),
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'codex_session_event') {
                const eventType = asString(msg.event_type ?? msg.eventType);
                if (eventType) {
                    session.sendAgentMessage({
                        type: 'codex-session-event',
                        eventType,
                        current: msg.current,
                        total: msg.total,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'agent_message_snapshot') {
                const message = asString(msg.message);
                const itemId = asString(msg.item_id ?? msg.itemId);
                const streamId = asString(msg.stream_id ?? msg.streamId) ?? itemId;
                if (message && streamId) {
                    session.sendAgentMessage({
                        type: 'message-snapshot',
                        message,
                        streamId,
                        itemId: itemId ?? undefined,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'generated_image') {
                const sourceImageId = asString(msg.image_id ?? msg.imageId ?? msg.id);
                const imageId = randomUUID();
                const savedPath = asString(msg.saved_path ?? msg.savedPath);
                if (savedPath) {
                    const image = await registerGeneratedImageFromPath({
                        id: imageId,
                        path: savedPath,
                        fileName: asString(msg.file_name ?? msg.fileName)
                    });
                    if (!image) return;

                    await session.client.persistGeneratedImage(image);

                    messageBuffer.addMessage(`Generated image: ${image.fileName}`, 'assistant');
                    session.sendAgentMessage({
                        type: 'generated-image',
                        imageId: image.id,
                        sourceImageId,
                        fileName: image.fileName,
                        mimeType: image.mimeType,
                        sourcePath: image.path,
                        sourceMachineId: session.client.getMachineId() ?? undefined,
                        size: image.size,
                        mtimeMs: image.mtimeMs,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'exec_command_begin' || msgType === 'exec_approval_request') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const command = asString(msg.command);
                    if (msgType === 'exec_command_begin' && command) {
                        session.client.observeGitPushStart?.(callId, command, asString(msg.cwd) ?? undefined);
                    }
                    const startedAt = beginToolTiming(toolStartedAtByCallId, callId);
                    const inputs: Record<string, unknown> = { ...msg };
                    delete inputs.type;
                    delete inputs.call_id;
                    delete inputs.callId;

                    session.sendAgentMessage({
                        type: 'tool-call',
                        name: 'CodexBash',
                        callId: callId,
                        input: inputs,
                        startedAt,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'exec_command_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const exit = msg.exit_code ?? msg.exitCode;
                    session.client.observeGitPushEnd?.(callId, [asString(msg.output), asString(msg.stderr)].filter(Boolean).join('\n'),
                        exit === 0 || (exit == null && msg.status === 'completed'));
                    const timing = completeToolTiming(toolStartedAtByCallId, callId);
                    const output: Record<string, unknown> = { ...msg };
                    delete output.type;
                    delete output.call_id;
                    delete output.callId;
                    output.stdout = output.output;
                    delete output.output;

                    session.sendAgentMessage({
                        type: 'tool-call-result',
                        callId: callId,
                        output,
                        ...timing,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'token_count') {
                const threadId = eventThreadId ?? this.currentThreadId;
                if (threadId) {
                    recordCodexThreadUsage(threadId, 'parent', msg);
                }
                session.sendAgentMessage({
                    ...addCodexEventScope(msg, 'parent', threadId),
                    id: randomUUID()
                });
            }
            if (msgType === 'context_compacted') {
                const threadId = eventThreadId ?? this.currentThreadId;
                session.sendAgentMessage({
                    ...addCodexEventScope({
                        type: 'context_compacted',
                        ...(eventTurnId ? { turn_id: eventTurnId } : {})
                    }, 'parent', threadId),
                    id: randomUUID()
                });
            }
            if (msgType === 'plan_update') {
                session.sendAgentMessage({
                    type: 'tool-call',
                    name: 'update_plan',
                    callId: 'codex-plan-state',
                    input: {
                        plan: Array.isArray(msg.plan) ? msg.plan : [],
                        source: 'codex'
                    },
                    id: randomUUID()
                });
                session.sendAgentMessage({
                    type: 'tool-call-result',
                    callId: 'codex-plan-state',
                    output: {
                        plan: Array.isArray(msg.plan) ? msg.plan : [],
                        source: 'codex',
                        status: 'updated'
                    },
                    id: randomUUID()
                });
            }
            if (msgType === 'patch_apply_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const startedAt = beginToolTiming(toolStartedAtByCallId, callId);
                    const changes = msg.changes ?? {};
                    const changeCount = Object.keys(changes).length;
                    const filesMsg = changeCount === 1 ? '1 file' : `${changeCount} files`;
                    messageBuffer.addMessage(`Modifying ${filesMsg}...`, 'tool');

                    session.sendAgentMessage({
                        type: 'tool-call',
                        name: 'CodexPatch',
                        callId: callId,
                        input: {
                            auto_approved: msg.auto_approved ?? msg.autoApproved,
                            changes
                        },
                        startedAt,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'patch_apply_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                if (callId) {
                    const timing = completeToolTiming(toolStartedAtByCallId, callId);
                    const stdout = asString(msg.stdout);
                    const stderr = asString(msg.stderr);
                    const success = Boolean(msg.success);

                    if (success) {
                        const message = stdout || 'Files modified successfully';
                        messageBuffer.addMessage(message.substring(0, 200), 'result');
                    } else {
                        const errorMsg = stderr || 'Failed to modify files';
                        messageBuffer.addMessage(`Error: ${errorMsg.substring(0, 200)}`, 'result');
                    }

                    session.sendAgentMessage({
                        type: 'tool-call-result',
                        callId: callId,
                        output: {
                            stdout,
                            stderr,
                            success
                        },
                        ...timing,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'mcp_tool_call_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                const invocation = asRecord(msg.invocation) ?? {};
                const name = buildMcpToolName(
                    invocation.server ?? invocation.server_name ?? msg.server,
                    invocation.tool ?? invocation.tool_name ?? msg.tool
                );
                if (callId && name) {
                    const startedAt = beginToolTiming(toolStartedAtByCallId, callId);
                    const input = invocation.arguments ?? invocation.input ?? msg.arguments ?? msg.input ?? {};
                    const inputRecord = asRecord(input);
                    const requestedTitle = inputRecord ? asString(inputRecord.title) : null;
                    if (isHapiChangeTitleToolName(name) && requestedTitle) {
                        mcpTitleByCallId.set(callId, requestedTitle);
                    }
                    session.sendAgentMessage({
                        type: 'tool-call',
                        name,
                        callId,
                        input,
                        startedAt,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'mcp_tool_call_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                const rawResult = msg.result;
                let output = rawResult;
                let isError = false;
                const resultRecord = asRecord(rawResult);
                if (resultRecord) {
                    if (Object.prototype.hasOwnProperty.call(resultRecord, 'Ok')) {
                        output = resultRecord.Ok;
                    } else if (Object.prototype.hasOwnProperty.call(resultRecord, 'Err')) {
                        output = resultRecord.Err;
                        isError = true;
                    }
                }

                if (callId) {
                    const timing = completeToolTiming(toolStartedAtByCallId, callId);
                    const title = mcpTitleByCallId.get(callId);
                    mcpTitleByCallId.delete(callId);
                    if (!isError && title) {
                        sendTitleSummary(title);
                    }

                    session.sendAgentMessage({
                        type: 'tool-call-result',
                        callId,
                        output,
                        is_error: isError,
                        ...timing,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'codex_tool_call_begin') {
                const callId = asString(msg.call_id ?? msg.callId);
                const name = asString(msg.name);
                if (callId && name) {
                    if (isCodexAgentToolName(name)) {
                            const input = msg.input ?? {};
                            pendingAgentToolInputByCallId.set(callId, { name, input });
                            if (name === 'spawn_agent') {
                                emitAgentRunStart(callId, input);
                            } else {
                                for (const agentId of extractAgentTargets(input)) {
                                    if (!agentCardByAgentId.has(agentId)) {
                                        continue;
                                    }
                                    const activity = name === 'wait_agent'
                                        ? 'Waiting for agent'
                                        : name === 'send_input'
                                            ? 'Sending input'
                                        : name === 'resume_agent'
                                            ? 'Resuming agent'
                                            : name === 'close_agent'
                                                ? 'Closing agent'
                                                : 'Running agent tool';
                                emitAgentRunUpdate(agentId, {
                                    status: 'running',
                                    statusText: activity,
                                    activity,
                                    activityKind: name
                                });
                            }
                        }
                        return;
                    }
                    const startedAt = beginToolTiming(toolStartedAtByCallId, callId);
                    session.sendAgentMessage({
                        type: 'tool-call',
                        name,
                        callId,
                        input: msg.input ?? {},
                        startedAt,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'codex_tool_call_end') {
                const callId = asString(msg.call_id ?? msg.callId);
                const name = asString(msg.name) ?? pendingAgentToolInputByCallId.get(callId ?? '')?.name ?? null;
                if (callId) {
                    if (name && isCodexAgentToolName(name)) {
                        handleAgentToolEnd(callId, name, msg.output, Boolean(msg.is_error ?? msg.isError));
                        return;
                    }
                    const timing = completeToolTiming(toolStartedAtByCallId, callId);
                    session.sendAgentMessage({
                        type: 'tool-call-result',
                        callId,
                        output: msg.output,
                        is_error: Boolean(msg.is_error ?? msg.isError),
                        ...timing,
                        id: randomUUID()
                    });
                }
            }
            if (msgType === 'turn_diff') {
                const diff = asString(msg.unified_diff);
                if (diff) {
                    diffProcessor.processDiff(diff);
                }
            }
        };

        registerAppServerPermissionHandlers({
            client: appServerClient,
            permissionHandler,
            getPermissionMode: getCurrentCodexPermissionMode
        });

        const inventory = connectedInventory((thread, name) => appServerClient.connectedMcpTools(thread, name))
        appServerClient.setNotificationHandler((method, params) => {
            const data = asRecord(params);
            if (method === 'mcpServer/startupStatus/updated' && process.env.HAPI_CLI_PLUGIN_HANDLE
                && (!this.currentThreadId || data?.threadId === this.currentThreadId)) {
                void inventory(params)
            }
            if (method === 'turn/started' && process.env.HAPI_CLI_PLUGIN_HANDLE) void inventory(data?.threadId, true)
            if (method === 'turn/started' && managedTurnStarting && turnInFlight && this.currentThreadId && data?.threadId === this.currentThreadId) {
                const turnId = asString(asRecord(data.turn)?.id);
                if (turnId) this.commandWatch?.beginTurn({ threadId: this.currentThreadId, turnId });
            }
            this.commandWatch?.observe(method, params);
            this.githubDispatch?.notification(method, params);
            const events = appServerEventConverter.handleNotification(method, params);
            for (const event of events) {
                const eventRecord = asRecord(event) ?? { type: undefined };
                const msgType = asString(eventRecord.type);
                const hasGeneratedImagePath = msgType === 'generated_image' && Boolean(asString(eventRecord.saved_path ?? eventRecord.savedPath));

                if (codexEventQueue || hasGeneratedImagePath) {
                    const previousQueue = codexEventQueue ?? Promise.resolve();
                    const nextQueue = previousQueue
                        .then(() => handleCodexEvent(eventRecord))
                        .catch((error) => logger.debug('[Codex] Failed to handle app-server event:', error instanceof Error ? error.message : String(error)));
                    const queued = nextQueue.finally(() => {
                        if (codexEventQueue === queued) {
                            codexEventQueue = null;
                        }
                    });
                    codexEventQueue = queued;
                } else {
                    void handleCodexEvent(eventRecord).catch((error) => {
                        logger.debug('[Codex] Failed to handle app-server event:', error instanceof Error ? error.message : String(error));
                    });
                }
            }
            if (method === 'item/started' || method === 'item/completed') this.commandWatch?.activityChanged();
        });

        appServerClient.setStderrHandler((text) => {
            const spawnAgentError = extractSpawnAgentStartErrorFromStderr(text);
            if (!spawnAgentError || pendingAgentStartCardIds.size === 0) {
                return;
            }
            logger.debug(
                `[Codex] Failing ${pendingAgentStartCardIds.size} pending spawn_agent start(s) ` +
                `from app-server stderr: ${spawnAgentError}`
            );
            failPendingAgentStartsForSpawnArgumentError(spawnAgentError);
        });

        const { server: happyServer, mcpServers } = await buildHapiMcpBridge(session.client, {
            projectDirectory: session.path,
            // In app-server/collab mode, child agents share this MCP bridge.
            // If the MCP handler writes the title directly, child title calls
            // leak into the parent SHAPI session. Defer the side effect until
            // parent-thread mcp_tool_call_end reaches this launcher; child
            // events are filtered above by thread id.
            emitTitleSummary: false
        });
        this.happyServer = happyServer;

        this.setupAbortHandlers(session.client.rpcHandlerManager, {
            onAbort: () => this.handleAbort(),
            onSwitch: () => this.handleSwitchRequest()
        });
        session.client.rpcHandlerManager.registerHandler<unknown, CommandWatchResponse>(RPC_METHODS.CommandWatch, async payload => {
            const parsed = CommandWatchRequestSchema.safeParse(payload);
            if (!parsed.success || !this.commandWatch) return { ok: false, reason: 'unavailable' };
            return await this.commandWatch.request(parsed.data);
        });
        this.commandWatch = new CodexCommandWatch({
            publish: value => {
                session.updateAgentState?.(state => {
                    const { commandWatch: _, ...codex } = state.codex ?? {};
                    return { ...state, codex: value ? { ...codex, commandWatch: value } : codex };
                });
                if (value) session.commandTimeoutPolicy = value.policy;
            },
            activity: ({ threadId, turnId }) => ({
                ...appServerClient.getTurnActivity(threadId, turnId),
                otherWork: this.shouldExit || sideSessionForkInFlight || hasRunningChildAgents()
                    || this.activeChildTurns.size > 0 || codexEventQueue !== null
                    || this.currentThreadId !== threadId || this.currentTurnId !== turnId || !turnInFlight
            }),
            read: ({ threadId }, signal) => appServerClient.readThread(
                { threadId, includeTurns: true }, { signal, requireConnected: true }
            ),
            interrupt: (scope, signal) => appServerClient.interruptTurn(scope, { signal, requireConnected: true }),
            missingResult: item => {
                if (!toolStartedAtByCallId.has(item.callId)) return;
                const timing = completeToolTiming(toolStartedAtByCallId, item.callId);
                session.sendAgentMessage({
                    type: 'tool-call-result',
                    callId: item.callId,
                    output: {
                        status: item.phase === 'stopped' ? 'interrupted' : 'unconfirmed',
                        error: item.phase === 'stopped'
                            ? 'Codex stopped this turn; the command result was not received.'
                            : 'The command ended without a result from Codex.'
                    },
                    ...timing,
                    id: randomUUID()
                });
            },
            turnEnded: ({ threadId, turnId }, outcome) => {
                if (!turnInFlight || this.currentThreadId !== threadId || this.currentTurnId !== turnId) return;
                void handleCodexEvent({
                    type: outcome === 'interrupted' ? 'turn_aborted' : 'task_failed',
                    thread_id: threadId,
                    turn_id: turnId,
                    error: 'Codex ended this turn, but its result was not received.'
                });
            },
            stopUnconfirmed: ({ threadId, turnId }, disconnected) => {
                if (!turnInFlight || this.currentThreadId !== threadId || this.currentTurnId !== turnId) return;
                unconfirmedWatchTurnId = turnId;
                session.sendSessionEvent({
                    type: 'message',
                    message: disconnected
                        ? 'Codex disconnected. The current turn result could not be confirmed.'
                        : 'Could not confirm that Codex stopped this turn.'
                });
            }
        }, session.commandTimeoutPolicy);
        appServerClient.setActivityHandler(() => this.commandWatch?.activityChanged());

        function logActiveHandles(tag: string) {
            if (!process.env.DEBUG) return;
            const anyProc: any = process as any;
            const handles = typeof anyProc._getActiveHandles === 'function' ? anyProc._getActiveHandles() : [];
            const requests = typeof anyProc._getActiveRequests === 'function' ? anyProc._getActiveRequests() : [];
            logger.debug(`[codex][handles] ${tag}: handles=${handles.length} requests=${requests.length}`);
            try {
                const kinds = handles.map((h: any) => (h && h.constructor ? h.constructor.name : typeof h));
                logger.debug(`[codex][handles] kinds=${JSON.stringify(kinds)}`);
            } catch {}
        }

        const sendReady = () => {
            session.sendSessionEvent({ type: 'ready' });
        };

        let runningVersion: string | null = null;
        let switchState: 'waiting' | 'switching' | 'failed' | null = null;
        const reportRuntime = (state: typeof switchState, version = runningVersion) => {
            if (version === runningVersion && state === switchState) return;
            runningVersion = version;
            switchState = state;
            session.client.updateMetadata(metadata => ({ ...metadata, codexCliVersion: version, codexSwitchState: state }));
        };
        const runtimeMode = (): EnhancedMode => ({
            permissionMode: getCurrentCodexPermissionMode() ?? 'default',
            model: session.getModel() ?? undefined,
            collaborationMode: session.getCollaborationMode() ?? 'default',
            modelReasoningEffort: (session.getModelReasoningEffort() ?? undefined) as EnhancedMode['modelReasoningEffort'],
            serviceTier: session.getServiceTier()
        });
        const initializeAppServer = async () => {
            const hello = await appServerClient.initialize(managedClientInfo);
            return parseRunningCodexVersion(hello?.userAgent);
        };
        await appServerClient.connect();
        const initialVersion = await initializeAppServer();
        if (session.recoveryRequestId || session.reattachManaged) {
            try {
                const requestedThreadId = session.sessionId;
                if (!requestedThreadId) {
                    throw new Error('Native control recovery is missing its requested Codex thread id');
                }
                // This path deliberately runs before the normal queue loop. It
                // attaches the managed client but never starts a turn or sends a
                // prompt; an explicit exact response is the only readiness proof.
                const threadParams = buildThreadStartParams({
                    cwd: session.path,
                    mode: session.reattachManaged ? runtimeMode() : {
                        permissionMode: 'default',
                        collaborationMode: 'default'
                    },
                    mcpServers,
                    cliOverrides: session.codexCliOverrides
                });
                const signal = session.reattachManaged
                    ? AbortSignal.any([this.abortController.signal, AbortSignal.timeout(25_000)])
                    : this.abortController.signal;
                const resumed = await appServerClient.resumeThread({
                    threadId: requestedThreadId, ...threadParams, ...(session.reattachManaged ? { excludeTurns: true } : {})
                }, { signal });
                const resumedRecord = asRecord(resumed);
                const resumedThreadId = asString(asRecord(resumedRecord?.thread)?.id);
                if (resumedThreadId !== requestedThreadId) {
                    throw new Error('Native control recovery did not receive an exact thread.id response');
                }
                // A managed resume already has its history in the Hub. Prefer a
                // live idle proof; never infer idle just from an omitted transcript.
                let read = await appServerClient.readThread({
                    threadId: requestedThreadId, includeTurns: !session.reattachManaged
                }, { signal });
                if (session.reattachManaged && asRecord(asRecord(read)?.thread)?.status === undefined) {
                    read = await appServerClient.readThread({ threadId: requestedThreadId, includeTurns: true }, { signal });
                }
                if (!isExactIdleRecoveryThreadRead(read, requestedThreadId)) {
                    throw new Error('Native control recovery could not confirm the exact thread is idle');
                }
                this.currentThreadId = requestedThreadId;
                session.onSessionFound(requestedThreadId);
                if (session.recoveryRequestId) {
                    const ready = await notifyRunnerCodexRecoveryReady({
                        recoveryRequestId: session.recoveryRequestId,
                        sessionId: session.client.sessionId,
                        threadId: requestedThreadId
                    });
                    if (ready?.error) {
                        throw new Error(`Native control recovery readiness acknowledgement failed: ${ready.error}`);
                    }
                }
                logger.debug(`[Codex] Exact thread ready for ${requestedThreadId}`);
            } catch (error) {
                if (session.recoveryRequestId) await notifyRunnerCodexRecoveryUnconfirmed({
                    recoveryRequestId: session.recoveryRequestId,
                    sessionId: session.client.sessionId,
                    threadId: session.sessionId ?? 'unknown',
                    error: errorMessage(error).slice(0, 2_000)
                }).catch(() => {});
                throw error;
            }
        }
        reportRuntime(null, initialVersion);
        if (session.reattachManaged) session.client.emitSessionReady();
        let supportsTurnCollaborationMode = true;
        let supportsGoals = true;
        try {
            await appServerClient.setExperimentalFeatureEnablement({ enablement: { goals: true } });
            logger.debug('[Codex] goals feature enabled');
        } catch (error) {
            logger.debug(`[Codex] failed to enable goals feature: ${errorMessage(error)}; will rely on configured feature state`);
        }
        try {
            const response = await appServerClient.listCollaborationModes();
            const hasPlanMode = responseContainsPlanCollaborationMode(response);
            logger.debug(`[Codex] collaborationMode/list plan=${hasPlanMode}`);
            if (!hasPlanMode) {
                logger.debug('[Codex] collaborationMode/list did not report plan; will still attempt collaborationMode until rejected');
            }
        } catch (error) {
            logger.debug(`[Codex] collaborationMode/list failed: ${errorMessage(error)}`);
        }

        // Recovery already attached and validated the exact thread above; do
        // not issue a second resume before the first managed turn.
        let hasThread = this.currentThreadId !== null;
        let pending: QueuedMessage | null = null;
        let suppressReadyForAdminCommand = false;

        clearReadyAfterTurnTimer = () => {
            if (!readyAfterTurnTimer) {
                return;
            }
            clearTimeout(readyAfterTurnTimer);
            readyAfterTurnTimer = null;
        };

        scheduleReadyAfterTurn = () => {
            clearReadyAfterTurnTimer?.();
            if (suppressReadyForAdminCommand) {
                return;
            }
            readyAfterTurnTimer = setTimeout(() => {
                readyAfterTurnTimer = null;
                if (suppressReadyForAdminCommand) {
                    return;
                }
                emitReadyIfIdle({
                    pending: pending ?? (recoveryInFlight ? activeMessage : null),
                    queueSize: () => session.queue.size(),
                    shouldExit: this.shouldExit,
                    sendReady
                });
            }, 120);
            readyAfterTurnTimer.unref?.();
        };

        const sendVisibleStatus = (message: string) => {
            messageBuffer.addMessage(message, 'status');
            session.sendSessionEvent({ type: 'message', message });
        };

        const sendGoalEvent = (event: Record<string, unknown>) => {
            const threadId = asString(event.thread_id ?? event.threadId) ?? this.currentThreadId;
            if (event.type === 'thread_goal_cleared') {
                if (!shouldForwardGoalClear(threadId)) {
                    return;
                }
            } else if (event.type === 'thread_goal_updated' && !shouldForwardGoalUpdate(event, threadId)) {
                return;
            }
            session.sendAgentMessage({
                ...addCodexEventScope(event, 'parent', this.currentThreadId),
                id: randomUUID()
            });
        };

        const resetCurrentTurnState = () => {
            this.commandWatch?.clear();
            unconfirmedWatchTurnId = null;
            turnInFlight = false;
            allowAnonymousTerminalEvent = false;
            this.setCurrentTurnId(null);
            permissionHandler.reset();
            reasoningProcessor.abort();
            diffProcessor.reset();
            appServerEventConverter.reset();
            session.onThinkingChange(false);
        };

        const interruptActiveTurn = async () => {
            suppressReadyForInterruptedTurn(this.currentTurnId);
            await this.interruptActiveTurns('slash command');
        };

        const resumeExistingThreadForCompact = async (mode: EnhancedMode): Promise<string | null> => {
            if (this.currentThreadId && this.currentThreadId !== invalidThreadId) {
                hasThread = true;
                return this.currentThreadId;
            }

            const resumeCandidate = session.sessionId && session.sessionId !== invalidThreadId
                ? session.sessionId
                : null;
            if (!resumeCandidate) {
                return null;
            }

            const threadParams = buildThreadStartParams({
                cwd: session.path,
                mode,
                mcpServers,
                cliOverrides: session.codexCliOverrides
            });

            try {
                const resumeResponse = await appServerClient.resumeThread({
                    threadId: resumeCandidate,
                    ...threadParams
                }, {
                    signal: this.abortController.signal
                });
                const resumeRecord = asRecord(resumeResponse);
                const resumeThread = resumeRecord ? asRecord(resumeRecord.thread) : null;
                const threadId = asString(resumeThread?.id) ?? resumeCandidate;
                applyResolvedModel(resumeRecord?.model, resumeRecord?.modelProvider ?? resumeRecord?.model_provider);
                this.currentThreadId = threadId;
                session.onSessionFound(threadId);
                hasThread = true;
                logger.debug(`[Codex] Resumed app-server thread ${threadId} for /compact`);
                return threadId;
            } catch (error) {
                logger.warn(`[Codex] Failed to resume app-server thread ${resumeCandidate} for /compact`, error);
                return null;
            }
        };

        const parseGoalCommand = (text: string): {
            action: 'show' | 'set' | 'pause' | 'resume' | 'clear';
            objective?: string;
            error?: string;
        } | null => {
            const match = /^\s*\/goal(?:\s+([\s\S]*))?$/i.exec(text);
            if (!match) return null;
            const rest = match[1]?.trim() ?? '';
            if (!rest) return { action: 'show' };
            switch (rest.toLowerCase()) {
                case 'clear':
                    return { action: 'clear' };
                case 'pause':
                    return { action: 'pause' };
                case 'resume':
                    return { action: 'resume' };
                default:
                    if ([...rest].length > MAX_CODEX_GOAL_OBJECTIVE_CHARS) {
                        return { action: 'set', error: `Goal objective must be at most ${MAX_CODEX_GOAL_OBJECTIVE_CHARS} characters.` };
                    }
                    return { action: 'set', objective: rest };
            }
        };

        const ensureThreadForGoal = async (mode: EnhancedMode): Promise<string | null> => {
            if (this.currentThreadId && this.currentThreadId !== invalidThreadId) {
                hasThread = true;
                return this.currentThreadId;
            }

            const resumeCandidate = session.sessionId && session.sessionId !== invalidThreadId
                ? session.sessionId
                : null;
            if (resumeCandidate) {
                const threadParams = buildThreadStartParams({
                    cwd: session.path,
                    mode,
                    mcpServers,
                    cliOverrides: session.codexCliOverrides
                });
                try {
                    const resumeResponse = await appServerClient.resumeThread({
                        threadId: resumeCandidate,
                        ...threadParams
                    }, {
                        signal: this.abortController.signal
                    });
                    const resumeRecord = asRecord(resumeResponse);
                    const resumeThread = resumeRecord ? asRecord(resumeRecord.thread) : null;
                    const threadId = asString(resumeThread?.id) ?? resumeCandidate;
                    applyResolvedModel(resumeRecord?.model, resumeRecord?.modelProvider ?? resumeRecord?.model_provider);
                    this.currentThreadId = threadId;
                    session.onSessionFound(threadId);
                    hasThread = true;
                    return threadId;
                } catch (error) {
                    logger.warn(`[Codex] Failed to resume app-server thread ${resumeCandidate} for /goal`, error);
                    sendVisibleStatus(`Goal failed: Codex conversation ${resumeCandidate} could not be resumed`);
                    return null;
                }
            }

            if (!hasThread) {
                const threadParams = buildThreadStartParams({
                    cwd: session.path,
                    mode,
                    mcpServers,
                    cliOverrides: session.codexCliOverrides
                });
                const threadResponse = await appServerClient.startThread(threadParams, {
                    signal: this.abortController.signal
                });
                const threadRecord = asRecord(threadResponse);
                const thread = threadRecord ? asRecord(threadRecord.thread) : null;
                const threadId = asString(thread?.id);
                applyResolvedModel(threadRecord?.model, threadRecord?.modelProvider ?? threadRecord?.model_provider);
                if (!threadId) {
                    throw new Error('app-server thread/start did not return thread.id');
                }
                this.currentThreadId = threadId;
                session.onSessionFound(threadId);
                hasThread = true;
                return threadId;
            }

            return null;
        };

        const ensureThreadForReview = async (mode: EnhancedMode): Promise<string | null> => {
            if (this.currentThreadId && this.currentThreadId !== invalidThreadId) {
                hasThread = true;
                return this.currentThreadId;
            }

            const resumeCandidate = session.sessionId && session.sessionId !== invalidThreadId
                ? session.sessionId
                : null;
            if (resumeCandidate) {
                const threadParams = buildThreadStartParams({
                    cwd: session.path,
                    mode,
                    mcpServers,
                    cliOverrides: session.codexCliOverrides
                });
                try {
                    const resumeResponse = await appServerClient.resumeThread({
                        threadId: resumeCandidate,
                        ...threadParams
                    }, {
                        signal: this.abortController.signal
                    });
                    const resumeRecord = asRecord(resumeResponse);
                    const resumeThread = resumeRecord ? asRecord(resumeRecord.thread) : null;
                    const threadId = asString(resumeThread?.id) ?? resumeCandidate;
                    applyResolvedModel(resumeRecord?.model, resumeRecord?.modelProvider ?? resumeRecord?.model_provider);
                    this.currentThreadId = threadId;
                    session.onSessionFound(threadId);
                    hasThread = true;
                    return threadId;
                } catch (error) {
                    logger.warn(`[Codex] Failed to resume app-server thread ${resumeCandidate} for /review`, error);
                    sendVisibleStatus(`Code review failed: Codex conversation ${resumeCandidate} could not be resumed`);
                    return null;
                }
            }

            const threadParams = buildThreadStartParams({
                cwd: session.path,
                mode,
                mcpServers,
                cliOverrides: session.codexCliOverrides
            });
            const threadResponse = await appServerClient.startThread(threadParams, {
                signal: this.abortController.signal
            });
            const threadRecord = asRecord(threadResponse);
            const thread = threadRecord ? asRecord(threadRecord.thread) : null;
            const threadId = asString(thread?.id);
            applyResolvedModel(threadRecord?.model, threadRecord?.modelProvider ?? threadRecord?.model_provider);
            if (!threadId) {
                throw new Error('app-server thread/start did not return thread.id');
            }
            this.currentThreadId = threadId;
            session.onSessionFound(threadId);
            hasThread = true;
            return threadId;
        };

        const formatReviewTarget = (target: ReviewTarget): string => {
            switch (target.type) {
                case 'uncommittedChanges':
                    return 'uncommitted changes';
                case 'baseBranch':
                    return `base branch ${target.branch}`;
                case 'commit':
                    return target.title ? `commit ${target.sha} (${target.title})` : `commit ${target.sha}`;
                case 'custom':
                    return 'custom instructions';
            }
        };

        const normalizeGoal = (goal: ThreadGoal): ThreadGoal => ({
            ...goal,
            threadId: asString((goal as unknown as Record<string, unknown>).threadId ?? (goal as unknown as Record<string, unknown>).thread_id) ?? goal.threadId,
            tokenBudget: (goal as unknown as Record<string, unknown>).tokenBudget as number | null | undefined
                ?? (goal as unknown as Record<string, unknown>).token_budget as number | null | undefined
                ?? null,
            tokensUsed: (goal as unknown as Record<string, unknown>).tokensUsed as number | undefined
                ?? (goal as unknown as Record<string, unknown>).tokens_used as number | undefined
                ?? 0,
            timeUsedSeconds: (goal as unknown as Record<string, unknown>).timeUsedSeconds as number | undefined
                ?? (goal as unknown as Record<string, unknown>).time_used_seconds as number | undefined
                ?? 0,
            createdAt: (goal as unknown as Record<string, unknown>).createdAt as number | undefined
                ?? (goal as unknown as Record<string, unknown>).created_at as number | undefined
                ?? 0,
            updatedAt: (goal as unknown as Record<string, unknown>).updatedAt as number | undefined
                ?? (goal as unknown as Record<string, unknown>).updated_at as number | undefined
                ?? 0
        });

        const handleGoalCommand = async (message: QueuedMessage): Promise<boolean> => {
            const command = parseGoalCommand(message.message);
            if (!command) {
                return false;
            }

            await interruptActiveTurn();
            resetCurrentTurnState();

            if (command.error) {
                sendVisibleStatus(command.error);
                return true;
            }

            if (!supportsGoals) {
                sendVisibleStatus(CODEX_GOALS_UNSUPPORTED_MESSAGE);
                return true;
            }

            const threadId = await ensureThreadForGoal(message.mode);
            if (!threadId) {
                return true;
            }

            try {
                if (command.action === 'show') {
                    const response = await appServerClient.getThreadGoal({ threadId }, {
                        signal: this.abortController.signal
                    });
                    const goal = response.goal ? normalizeGoal(response.goal) : null;
                    if (!goal) {
                        sendVisibleStatus('Usage: /goal <objective>');
                        sendGoalEvent({ type: 'thread_goal_cleared', thread_id: threadId });
                        return true;
                    }
                    sendVisibleStatus(formatGoalUsage(goal));
                    sendGoalEvent({ type: 'thread_goal_updated', thread_id: threadId, goal });
                    return true;
                }

                if (command.action === 'clear') {
                    const response = await appServerClient.clearThreadGoal({ threadId }, {
                        signal: this.abortController.signal
                    });
                    if (response.cleared) {
                        sendVisibleStatus('Goal cleared');
                    } else {
                        sendVisibleStatus('No goal to clear');
                    }
                    sendGoalEvent({ type: 'thread_goal_cleared', thread_id: threadId });
                    return true;
                }

                const status: ThreadGoalStatus = command.action === 'pause' ? 'paused' : 'active';
                const response = await appServerClient.setThreadGoal({
                    threadId,
                    ...(command.action === 'set' ? { objective: command.objective } : {}),
                    status
                }, {
                    signal: this.abortController.signal
                });
                const goal = normalizeGoal(response.goal);
                sendVisibleStatus(formatGoalUsage(goal));
                sendGoalEvent({ type: 'thread_goal_updated', thread_id: threadId, goal });
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                if (/goals feature is disabled|unsupported remote app-server request|method not found/i.test(detail)) {
                    supportsGoals = false;
                    sendVisibleStatus(CODEX_GOALS_UNSUPPORTED_MESSAGE);
                } else {
                    sendVisibleStatus(`Goal failed: ${detail}`);
                }
            }
            return true;
        };

        const handleSpecialCommand = async (message: QueuedMessage): Promise<boolean> => {
            const specialCommand = parseCodexSpecialCommand(message.message);
            if (!specialCommand.type) {
                return false;
            }

            if (specialCommand.type === 'invalid') {
                await interruptActiveTurn();
                resetCurrentTurnState();
                sendVisibleStatus(specialCommand.message);
                return true;
            }

            if (specialCommand.type === 'clear') {
                await interruptActiveTurn();
                resetCurrentTurnState();
                const previousThreadId = this.currentThreadId ?? session.sessionId;
                if (previousThreadId) {
                    try {
                        // Codex moves the transcript to its archive. Do this
                        // before unlinking it from SHAPI so it is not shown
                        // as an unrelated native session in the recent list.
                        await appServerClient.archiveThread({ threadId: previousThreadId });
                    } catch (error) {
                        sendVisibleStatus(`Context was not reset: failed to archive the previous Codex thread (${errorMessage(error)})`);
                        return true;
                    }
                }
                this.currentThreadId = null;
                invalidThreadId = null;
                hasThread = false;
                session.resetCodexThread(previousThreadId);
                sendVisibleStatus('Context was reset');
                return true;
            }

            if (specialCommand.type === 'review') {
                await interruptActiveTurn();
                resetCurrentTurnState();
                let threadId: string | null = null;
                try {
                    threadId = await ensureThreadForReview(message.mode);
                } catch (error) {
                    sendVisibleStatus(`Code review failed: ${errorMessage(error)}`);
                    return true;
                }
                if (!threadId) {
                    return true;
                }

                sendVisibleStatus(`Code review started: ${formatReviewTarget(specialCommand.target)}`);
                try {
                    turnInFlight = true;
                    allowAnonymousTerminalEvent = false;
                    session.onThinkingChange(true);
                    const reviewResponse = await appServerClient.startReview({
                        threadId,
                        target: specialCommand.target,
                        delivery: 'inline'
                    }, {
                        signal: this.abortController.signal
                    });
                    const reviewRecord = asRecord(reviewResponse);
                    const turn = reviewRecord ? asRecord(reviewRecord.turn) : null;
                    const turnId = asString(turn?.id);
                    if (turnInFlight) {
                        if (turnId) {
                            this.setCurrentTurnId(turnId);
                        } else if (!this.currentTurnId) {
                            allowAnonymousTerminalEvent = true;
                        }
                    }
                } catch (error) {
                    resetCurrentTurnState();
                    const detail = errorMessage(error);
                    if (/unsupported remote app-server request|method not found/i.test(detail)) {
                        sendVisibleStatus('Code review is not supported by this Codex runtime.');
                    } else {
                        sendVisibleStatus(`Code review failed: ${detail}`);
                    }
                }
                return true;
            }

            await interruptActiveTurn();
            resetCurrentTurnState();
            const threadId = await resumeExistingThreadForCompact(message.mode);
            if (!threadId) {
                sendVisibleStatus('Nothing to compact');
                return true;
            }

            sendVisibleStatus('Compaction started');
            try {
                await appServerClient.compactThread({ threadId }, {
                    signal: this.abortController.signal
                });
                sendVisibleStatus('Compaction completed');
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                sendVisibleStatus(`Compaction failed: ${detail}`);
            }
            return true;
        };

        const buildSideSessionForkMode = (): EnhancedMode | null => {
            const model = session.getModel();
            if (!model) {
                return null;
            }
            const modelReasoningEffort = session.getModelReasoningEffort() as EnhancedMode['modelReasoningEffort'] | null | undefined;
            return {
                permissionMode: getCurrentCodexPermissionMode() ?? 'default',
                model,
                collaborationMode: 'default',
                ...(modelReasoningEffort ? { modelReasoningEffort } : {}),
                serviceTier: session.getServiceTier()
            };
        };

        const ensureThreadForSideSessionFork = async (mode: EnhancedMode): Promise<string> => {
            if (this.currentThreadId && this.currentThreadId !== invalidThreadId) {
                hasThread = true;
                return this.currentThreadId;
            }

            const resumeCandidate = session.sessionId && session.sessionId !== invalidThreadId
                ? session.sessionId
                : null;
            const threadParams = buildThreadStartParams({
                cwd: session.path,
                mode,
                mcpServers,
                cliOverrides: session.codexCliOverrides
            });

            if (resumeCandidate) {
                const resumeResponse = await appServerClient.resumeThread({
                    threadId: resumeCandidate,
                    ...threadParams
                }, {
                    signal: this.abortController.signal
                });
                const resumeRecord = asRecord(resumeResponse);
                const resumeThread = resumeRecord ? asRecord(resumeRecord.thread) : null;
                const threadId = asString(resumeThread?.id) ?? resumeCandidate;
                applyResolvedModel(resumeRecord?.model, resumeRecord?.modelProvider ?? resumeRecord?.model_provider);
                this.currentThreadId = threadId;
                session.onSessionFound(threadId);
                hasThread = true;
                return threadId;
            }

            const threadResponse = await appServerClient.startThread(threadParams, {
                signal: this.abortController.signal
            });
            const threadRecord = asRecord(threadResponse);
            const thread = threadRecord ? asRecord(threadRecord.thread) : null;
            const threadId = asString(thread?.id);
            applyResolvedModel(threadRecord?.model, threadRecord?.modelProvider ?? threadRecord?.model_provider);
            if (!threadId) {
                throw new Error('app-server thread/start did not return thread.id');
            }
            this.currentThreadId = threadId;
            session.onSessionFound(threadId);
            hasThread = true;
            return threadId;
        };

        let detachedForSwitch = false;
        let parkedThread: string | null = null;
        let idleSince = 0;
        let retryParkAfter = 0;
        session.client.rpcHandlerManager.registerHandler(RPC_METHODS.ForkCodexSideSession, async () => {
            if (sideSessionForkInFlight || this.stagedClient || detachedForSwitch) {
                return {
                    type: 'error',
                    code: 'busy',
                    message: 'A side session fork is already in progress'
                };
            }

            const mode = buildSideSessionForkMode();
            if (!mode) {
                return {
                    type: 'error',
                    code: 'missing_model',
                    message: 'Codex model is not resolved yet; send one normal message first, then create a side session'
                };
            }

            sideSessionForkInFlight = true;
            try {
                const parentThreadId = await ensureThreadForSideSessionFork(mode);
                const read = await appServerClient.readThread({
                    threadId: parentThreadId,
                    includeTurns: true
                }, {
                    signal: this.abortController.signal
                });
                const boundary = readSideSessionForkBoundary(read, parentThreadId);
                if (!boundary) {
                    return {
                        type: 'error',
                        code: 'fork_boundary_unavailable',
                        message: 'Codex conversation history could not be read safely'
                    };
                }

                let childCodexThreadId: string | null = null;
                if (boundary.lastTurnId) {
                    const forkResponse = await appServerClient.forkThread({
                        threadId: parentThreadId,
                        lastTurnId: boundary.lastTurnId
                    }, {
                        signal: this.abortController.signal
                    });
                    childCodexThreadId = asString(asRecord(asRecord(forkResponse)?.thread)?.id);
                } else if (boundary.hasInProgressTurn) {
                    const threadResponse = await appServerClient.startThread(buildThreadStartParams({
                        cwd: session.path,
                        mode,
                        mcpServers,
                        cliOverrides: session.codexCliOverrides
                    }), {
                        signal: this.abortController.signal
                    });
                    childCodexThreadId = asString(asRecord(asRecord(threadResponse)?.thread)?.id);
                } else {
                    const forkResponse = await appServerClient.forkThread({
                        threadId: parentThreadId
                    }, {
                        signal: this.abortController.signal
                    });
                    childCodexThreadId = asString(asRecord(asRecord(forkResponse)?.thread)?.id);
                }
                if (!childCodexThreadId) {
                    throw new Error('app-server did not return the side session thread.id');
                }
                return {
                    type: 'success',
                    childCodexThreadId,
                    parentCodexThreadId: parentThreadId
                };
            } catch (error) {
                return {
                    type: 'error',
                    code: 'fork_failed',
                    message: errorMessage(error)
                };
            } finally {
                sideSessionForkInFlight = false;
            }
        });

        const recoverAppServerThread = async (
            threadId: string,
            mode: EnhancedMode
        ): Promise<{ state: Exclude<RecoveredCodexThreadState, 'unknown'> } | { error: string }> => {
            try {
                // A transport failure leaves all pending RPCs rejected. Start a
                // fresh app-server, repeat its handshake, then attach only to
                // the exact existing conversation. Never resend the user turn:
                // its delivery may already have reached Codex before the pipe
                // disappeared.
                await appServerClient.disconnect();
                await appServerClient.connect();
                reportRuntime(null, await initializeAppServer());
                const threadParams = buildThreadStartParams({
                    cwd: session.path,
                    mode,
                    mcpServers,
                    cliOverrides: session.codexCliOverrides
                });
                const resumed = await appServerClient.resumeThread({
                    threadId,
                    ...threadParams
                }, { signal: this.abortController.signal });
                const resumedThreadId = asString(asRecord(asRecord(resumed)?.thread)?.id);
                if (resumedThreadId !== threadId) {
                    throw new Error(`Recovery returned a different Codex thread: ${resumedThreadId ?? 'missing'}`);
                }
                const read = await appServerClient.readThread({
                    threadId,
                    includeTurns: true
                }, { signal: this.abortController.signal });
                const state = readRecoveredCodexThreadState(read, threadId);
                if (state === 'unknown') {
                    throw new Error('Recovered Codex thread state could not be confirmed');
                }
                this.currentThreadId = threadId;
                this.setCurrentTurnId(null);
                session.onSessionFound(threadId);
                hasThread = true;
                turnInFlight = state === 'active';
                allowAnonymousTerminalEvent = state === 'active';
                session.onThinkingChange(state === 'active');
                if (state === 'idle') {
                    activeMessage = null;
                }
                logger.debug(`[Codex] Recovered app-server thread ${threadId}; state=${state}`);
                return { state };
            } catch (recoveryError) {
                logger.warn(`[Codex] App-server recovery failed for thread ${threadId}:`, recoveryError);
                await appServerClient.disconnect().catch(() => {});
                return { error: errorMessage(recoveryError) };
            }
        };

        const startedAt = Date.now();
        const machineId = session.startedBy === 'runner' ? session.client.getMachineId() : null;
        let failedAttempt: string | null = null;
        let reconnectAttempts = 0;
        const home = configuration.happyHomeDir;
        const marker = machineId ? sleepMarker(home, machineId, process.pid) : null;
        const runtimeIdle = (threadId: string | null) => !this.shouldExit && !this.abortController.signal.aborted
            && session.mode === 'remote' && !session.thinking && !session.queue.isClosed()
            && (detachedForSwitch || session.queue.size() === 0)
            && !turnInFlight && !recoveryInFlight && !managedTurnStarting && !sideSessionForkInFlight
            && !pending && !unconfirmedWatchTurnId && !this.currentTurnId && !readyAfterTurnTimer
            && !codexEventQueue && !compactRecovery && !hasRunningChildAgents() && !this.activeChildTurns.size
            && !this.asyncQuestions.size && this.currentThreadId === threadId && session.sessionId === threadId
            && (!threadId || threadId !== invalidThreadId);
        const parkIfDue = async () => {
            const threadId = this.currentThreadId;
            if (!machineId || !marker || !threadId || !hasThread || !runningVersion || detachedForSwitch) return;
            const idle = () => runtimeIdle(threadId) && !this.stagedClient && session.client.canParkCodex();
            if (!idle()) {
                idleSince = 0;
                return;
            }
            const now = Date.now();
            idleSince ||= now;
            if (retryParkAfter > now) return;
            const due = async () => sleepDue(await readResourcePolicy(home, machineId), session.client.sessionId, idleSince, Date.now());
            if (!await due()) return;
            retryParkAfter = now + 60_000;
            const parked = await parkIdleCodex({
                current: appServerClient, threadId, idle, signal: this.abortController.signal,
                exactIdle: (response, id) => {
                    const thread = recoveryRecord(recoveryRecord(response)?.thread);
                    return recoveryRecord(thread?.status)?.type === 'idle' && isExactIdleRecoveryThreadRead(response, id);
                },
                confirm: async () => await session.client.confirmParkCodex(threadId) && await due()
            });
            if (!parked) return;
            parkedThread = threadId;
            detachedForSwitch = true;
            failedAttempt = null;
            reconnectAttempts = 0;
            await writeFile(marker, session.client.sessionId, { mode: 0o600 }).catch(() => {});
        };
        const switchIfIdle = async () => {
            if (!machineId || (!runningVersion && !detachedForSwitch)) return;
            const policy = await readCodexPolicy(configuration.happyHomeDir, machineId);
            const browser = replacementBrowserRoute({ home: configuration.happyHomeDir, machineId }, appServerClient.browserRoute);
            const now = Date.now();
            // Reconnecting is an explicit local request, not permission to
            // change versions when automatic upgrades are disabled.
            const reconnect = browser && policy?.installed === runningVersion
                && policy.checkedAt <= now && now - policy.checkedAt <= 180_000;
            if (parkedThread && parkedThread !== this.currentThreadId) return;
            const target = parkedThread ? policy?.installed ?? runningVersion : detachedForSwitch ? policy?.installed
                : runningVersion && (reconnect ? runningVersion : switchTarget(policy, runningVersion, startedAt, now));
            if (!target || (!policy && !parkedThread)) {
                if (switchState === 'waiting') reportRuntime(null);
                return;
            }
            const attempt = target + ':' + (policy?.requestedAt ?? 0) + ':' + (browser?.request ?? '');
            if (failedAttempt === attempt) return;
            const threadId = this.currentThreadId;
            const idle = () => runtimeIdle(threadId) && session.client.isManagedCodexIdle()
                && (!browser || validBrowserRoute(browser));
            if (!idle()) {
                reportRuntime('waiting');
                return;
            }
            const mode = runtimeMode();
            const resume = threadId ? { ...buildThreadStartParams({ cwd: session.path, mode, mcpServers,
                cliOverrides: session.codexCliOverrides }), threadId, ...(parkedThread ? { excludeTurns: true } : {}) } : null;
            reportRuntime('switching');
            const result = await switchIdleCodex({
                current: appServerClient, detached: detachedForSwitch,
                create: () => {
                    this.stagedClient = new CodexAppServerClient(threadId ?? session.sessionId ?? session.forkSessionId,
                        browser ?? appServerClient.browserRoute);
                    return this.stagedClient;
                },
                target, resume, signal: this.abortController.signal, idle,
                exactIdle: isExactIdleRecoveryThreadRead,
                commit: next => {
                    next.takeHandlersFrom(appServerClient);
                    this.appServerClient = appServerClient = next;
                    this.stagedClient = null;
                    supportsTurnCollaborationMode = true;
                    supportsGoals = true;
                }
            });
            this.stagedClient = null;
            if (result === 'detached') {
                detachedForSwitch = true;
                if (++reconnectAttempts >= 3) {
                    failedAttempt = attempt;
                    if (parkedThread) sendVisibleStatus('未能唤醒原 Codex 会话，消息仍在队列中。请在 Runner 详情中重试切换。');
                }
                reportRuntime('failed', parkedThread ? runningVersion : null);
            } else if (result === 'switched') {
                detachedForSwitch = false;
                if (parkedThread && marker) {
                    parkedThread = null;
                    idleSince = 0;
                    await rm(marker, { force: true }).catch(() => {});
                }
                failedAttempt = null;
                reconnectAttempts = 0;
                reportRuntime(null, target);
            } else {
                if (result === 'failed') failedAttempt = attempt;
                reportRuntime(result);
            }
        };

        while (!this.shouldExit) {
            logActiveHandles('loop-top');
            if (!pending && (turnInFlight || recoveryInFlight)
                && (session.queue.size() === 0 || (unconfirmedWatchTurnId && this.currentTurnId === unconfirmedWatchTurnId))) {
                await waitForTurnOrRecovery(this.abortController.signal);
                if (this.abortController.signal.aborted && !this.shouldExit) {
                    logger.debug('[codex]: Internal wait aborted while turn/recovery was active; continuing');
                    continue;
                }
                continue;
            }

            let message: QueuedMessage | null = pending;
            const isRetryMessage = Boolean(message);
            pending = null;
            if (!message) {
                sameThreadRetryAttempt = 0;
                sameThreadCompactAttempt = 0;
                activeMessage = null;
                const waitSignal = this.abortController.signal;
                // This is the sole consumer: messages from the Hub (including bots)
                // stay queued during handoff. Never race two queue readers.
                const monitor = machineId && (runningVersion || detachedForSwitch) && !turnInFlight && !recoveryInFlight;
                if (monitor && !detachedForSwitch && !session.queue.size()) {
                    await parkIfDue().catch(error => logger.debug('[Codex] Sleep skipped', error));
                }
                if (parkedThread && !session.queue.size()) {
                    // One interruptible wait: never race a second queue consumer. The
                    // daemon verifies the transcript and claim before cooperative exit.
                    const next = Math.max(60_000, idleSince + 60 * 60_000 - Date.now());
                    const timer = AbortSignal.timeout(next);
                    if (!await session.queue.waitForMessages(AbortSignal.any([waitSignal, timer]))) {
                        if (session.queue.isClosed() || this.shouldExit) break;
                        if (machineId && timer.aborted) {
                            const policy = await readResourcePolicy(home, machineId).catch(() => null);
                            if (policy && deepSleepDue(policy, session.client.sessionId, idleSince, Date.now())
                                && runtimeIdle(parkedThread) && !session.queue.size() && !this.stagedClient) {
                                session.client.requestHibernation(parkedThread);
                            }
                        }
                        continue;
                    }
                }
                if (monitor && (detachedForSwitch || session.queue.size() === 0) && !session.queue.isClosed()) {
                    await switchIfIdle().catch(error => logger.debug('[Codex] Runtime check skipped', error));
                    if (this.shouldExit) break;
                }
                if (detachedForSwitch) {
                    if (session.queue.isClosed()) break;
                    // Never consume or acknowledge a queued message until the
                    // original thread has been restored. A manual retry re-arms.
                    await new Promise(resolve => setTimeout(resolve, failedAttempt ? 15_000 : 3_000));
                    continue;
                }
                const quiet = idleSince > 0 && Date.now() - idleSince > 120_000;
                const check = monitor ? AbortSignal.timeout((quiet ? 40_000 : 12_000) + Math.floor(Math.random() * 18_000)) : null;
                const batch = await session.queue.waitForMessagesAndGetAsString(check ? AbortSignal.any([waitSignal, check]) : waitSignal);
                if (!batch) {
                    if (check?.aborted && !session.queue.isClosed()) continue;
                    if (waitSignal.aborted && !this.shouldExit) {
                        logger.debug('[codex]: Wait aborted while idle; ignoring and continuing');
                        continue;
                    }
                    logger.debug(`[codex]: batch=${!!batch}, shouldExit=${this.shouldExit}`);
                    break;
                }
                idleSince = 0;
                message = batch;
            }

            if (!message) {
                break;
            }

            if (!isRetryMessage) {
                messageBuffer.addMessage(message.message, 'user');
            }
            activeMessage = message;
            const isGoalCommand = parseGoalCommand(message.message) !== null;
            let suppressReadyAfterMessage = isGoalCommand;
            if (isGoalCommand) {
                suppressReadyForAdminCommand = true;
                clearReadyAfterTurnTimer?.();
            }

            try {
                if (await handleGoalCommand(message)) {
                    continue;
                }

                if (await handleSpecialCommand(message)) {
                    continue;
                }

                if (!hasThread) {
                    const threadParams = buildThreadStartParams({
                        cwd: session.path,
                        mode: message.mode,
                        mcpServers,
                        cliOverrides: session.codexCliOverrides
                    });

                    const resumeCandidate = session.sessionId ?? null;
                    const forkCandidate = !resumeCandidate ? session.forkSessionId : null;
                    let threadId: string | null = null;

                    if (forkCandidate) {
                        try {
                            // Do not pass start-time overrides: native fork must inherit the source
                            // model, reasoning effort, permission policy, and conversation history.
                            const forkResponse = await appServerClient.forkThread({
                                threadId: forkCandidate
                            }, {
                                signal: this.abortController.signal
                            });
                            const forkRecord = asRecord(forkResponse);
                            const forkThread = forkRecord ? asRecord(forkRecord.thread) : null;
                            threadId = asString(forkThread?.id);
                            applyForkedThreadConfiguration(forkResponse);
                            if (!threadId) {
                                throw new Error('app-server thread/fork did not return thread.id');
                            }
                            logger.debug(`[Codex] Forked app-server thread ${forkCandidate} into ${threadId}`);
                        } catch (error) {
                            logger.warn(`[Codex] Failed to fork app-server thread ${forkCandidate}`, error);
                            const failureMessage = `Task failed: Codex conversation ${forkCandidate} could not be forked; no new conversation was created`;
                            sendTaskStatus(failureMessage, {
                                status: 'failed',
                                eventMessage: `Codex conversation ${forkCandidate} could not be forked; no new conversation was created`,
                                recoverable: false
                            });
                            pending = null;
                            continue;
                        }
                    } else if (resumeCandidate) {
                        try {
                            const resumeResponse = await appServerClient.resumeThread({
                                threadId: resumeCandidate,
                                ...threadParams
                            }, {
                                signal: this.abortController.signal
                            });
                            const resumeRecord = asRecord(resumeResponse);
                            const resumeThread = resumeRecord ? asRecord(resumeRecord.thread) : null;
                            threadId = asString(resumeThread?.id) ?? resumeCandidate;
                            applyResolvedModel(resumeRecord?.model, resumeRecord?.modelProvider ?? resumeRecord?.model_provider);
                            logger.debug(`[Codex] Resumed app-server thread ${threadId}`);
                        } catch (error) {
                            logger.warn(`[Codex] Failed to resume app-server thread ${resumeCandidate}; preserving old conversation boundary`, error);
                            const failureMessage = `Task failed: Codex conversation ${resumeCandidate} could not be resumed; no new conversation was created`;
                            sendTaskStatus(failureMessage, {
                                status: 'failed',
                                eventMessage: `Codex conversation ${resumeCandidate} could not be resumed; no new conversation was created`,
                                recoverable: false
                            });
                            pending = null;
                            continue;
                        }
                    }

                    if (!threadId) {
                        const threadResponse = await appServerClient.startThread(threadParams, {
                            signal: this.abortController.signal
                        });
                        const threadRecord = asRecord(threadResponse);
                        const thread = threadRecord ? asRecord(threadRecord.thread) : null;
                        threadId = asString(thread?.id);
                        applyResolvedModel(threadRecord?.model, threadRecord?.modelProvider ?? threadRecord?.model_provider);
                        if (!threadId) {
                            throw new Error('app-server thread/start did not return thread.id');
                        }
                    }

                    if (!threadId) {
                        throw new Error('app-server resume did not return thread.id');
                    }

                    this.currentThreadId = threadId;
                    session.onSessionFound(threadId);
                    hasThread = true;
                } else {
                    if (!this.currentThreadId) {
                        logger.debug('[Codex] Missing thread id; restarting app-server thread');
                        hasThread = false;
                        pending = message;
                        continue;
                    }
                }

                turnInFlight = true;
                allowAnonymousTerminalEvent = false;
                managedTurnStarting = true;
                const mode = {
                    ...message.mode,
                    model: session.getModel() ?? message.mode.model
                };
                const shouldSendCollaborationMode = supportsTurnCollaborationMode
                    && Boolean(mode.collaborationMode);
                const buildParams = (suppressCollaborationMode: boolean) => buildTurnStartParams({
                    mcpServers,
                    threadId: this.currentThreadId!,
                    message: message.message,
                    cwd: session.path,
                    mode,
                    cliOverrides: session.codexCliOverrides,
                    overrides: suppressCollaborationMode
                        ? { suppressCollaborationMode: true }
                        : undefined
                });
                if (
                    mode.collaborationMode === 'plan'
                    && !supportsTurnCollaborationMode
                ) {
                    session.sendSessionEvent({
                        type: 'message',
                        message: 'Plan mode is not supported by this Codex runtime. Sent as a normal turn instead.'
                    });
                }
                let turnResponse: unknown;
                try {
                    turnResponse = await appServerClient.startTurn(buildParams(!shouldSendCollaborationMode), {
                        signal: this.abortController.signal
                    });
                } catch (error) {
                    if (shouldSendCollaborationMode && shouldRetryWithoutCollaborationMode(error)) {
                        supportsTurnCollaborationMode = false;
                        if (mode.collaborationMode === 'plan') {
                            session.sendSessionEvent({
                                type: 'message',
                                message: 'Plan mode is not supported by this Codex runtime. Sent as a normal turn instead.'
                            });
                        }
                        turnResponse = await appServerClient.startTurn(buildParams(true), {
                            signal: this.abortController.signal
                        });
                    } else {
                        throw error;
                    }
                }
                const turnRecord = asRecord(turnResponse);
                const turn = turnRecord ? asRecord(turnRecord.turn) : null;
                const turnId = asString(turn?.id);
                if (turnInFlight) {
                    if (turnId) {
                        this.setCurrentTurnId(turnId, true);
                        if (this.currentThreadId) this.commandWatch?.beginTurn({ threadId: this.currentThreadId, turnId });
                    } else if (!this.currentTurnId) {
                        allowAnonymousTerminalEvent = true;
                    }
                }
            } catch (error) {
                this.commandWatch?.clear();
                const detail = errorMessage(error);
                logger.warn(`[Codex] Session operation failed: ${detail}`, error);
                const isAbortError = error instanceof Error && error.name === 'AbortError';
                const failedThreadId = this.currentThreadId;
                turnInFlight = false;
                allowAnonymousTerminalEvent = false;
                this.setCurrentTurnId(null);

                if (this.shouldExit) {
                    logger.debug('[Codex] Ignoring turn failure during shutdown');
                } else if (isAbortError) {
                    messageBuffer.addMessage('Aborted by user', 'status');
                    session.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                } else if (failedThreadId && isCodexAppServerTransportError(error)) {
                    const recovery = await recoverAppServerThread(failedThreadId, {
                        ...message.mode,
                        model: session.getModel() ?? message.mode.model
                    });
                    if ('error' in recovery) {
                        const terminalDetail = `${detail}; recovery failed: ${recovery.error}`;
                        const terminalMessage = `Process exited unexpectedly: ${terminalDetail}`;
                        messageBuffer.addMessage(terminalMessage, 'status');
                        session.sendSessionEvent({ type: 'message', message: terminalMessage });
                        this.currentThreadId = null;
                        hasThread = false;
                    }
                } else {
                    const failureMessage = `Task failed: ${detail}`;
                    sendTaskStatus(failureMessage, {
                        status: 'failed',
                        eventMessage: detail,
                        recoverable: false
                    });
                    this.setCurrentTurnId(null);
                }
            } finally {
                managedTurnStarting = false;
                if (!turnInFlight) {
                    permissionHandler.reset();
                    reasoningProcessor.abort();
                    diffProcessor.reset();
                    appServerEventConverter.reset();
                    mcpTitleByCallId.clear();
                    toolStartedAtByCallId.clear();
                    pendingAgentToolInputByCallId.clear();
                    pendingAgentTracesByAgentId.clear();
                    cancelAllPendingThrottledAgentRunUpdates();
                    childAgentRuntimeById.clear();
                    session.onThinkingChange(false);
                    clearReadyAfterTurnTimer?.();
                    if (!suppressReadyAfterMessage) {
                        emitReadyIfIdle({
                            pending: pending ?? (recoveryInFlight ? activeMessage : null),
                            queueSize: () => session.queue.size(),
                            shouldExit: this.shouldExit,
                            sendReady
                        });
                    }
                }
                if (suppressReadyAfterMessage) {
                    suppressReadyForAdminCommand = false;
                }
                logActiveHandles('after-turn');
            }
        }

        failPendingAgentStarts('spawn_agent did not return an agent id before the Codex session ended');
        cancelAllPendingThrottledAgentRunUpdates();
        markAllActiveSubagents('canceled', 'Session ended');
    }

    protected cleanup(): Promise<void> {
        if (this.cleanupPromise) return this.cleanupPromise;
        this.cleanupPromise = this.performCleanup();
        return this.cleanupPromise;
    }

    public shutdown(): Promise<void> {
        this.shouldExit = true;
        this.exitReason ??= 'exit';
        this.abortController.abort();
        return this.cleanup();
    }

    private async performCleanup(): Promise<void> {
        logger.debug('[codex-remote]: cleanup start');
        const machineId = this.session.startedBy === 'runner' ? this.session.client.getMachineId() : null;
        if (machineId) await rm(sleepMarker(configuration.happyHomeDir, machineId, process.pid), { force: true }).catch(() => {});
        this.setCurrentTurnId(null);
        this.commandWatch?.dispose();
        this.commandWatch = null;
        await this.stagedClient?.disconnect().catch(() => {});
        this.appServerClient.setActivityHandler(null);
        this.appServerClient.setStderrHandler(null);
        try {
            await this.appServerClient.disconnect();
        } catch (error) {
            logger.debug('[codex-remote]: Error disconnecting client', error);
        }

        this.clearAbortHandlers(this.session.client.rpcHandlerManager);

        if (this.happyServer) {
            this.happyServer.stop();
            this.happyServer = null;
        }

        this.permissionHandler?.reset();
        this.reasoningProcessor?.abort();
        this.diffProcessor?.reset();
        this.permissionHandler = null;
        this.reasoningProcessor = null;
        this.diffProcessor = null;
        this.activeChildTurns.clear();

        logger.debug('[codex-remote]: cleanup done');
    }
}

export async function codexRemoteLauncher(session: CodexSession): Promise<'switch' | 'exit'> {
    const launcher = new CodexRemoteLauncher(session);
    // A crashed launcher may have left a published turn in Hub state. No
    // turn in this replacement process is eligible until it actually starts.
    session.updateAgentState?.((state) => state.codex?.steerableTurnId
        ? { ...state, codex: { ...state.codex, steerableTurnId: undefined } }
        : state);
    const cleanup = () => launcher.shutdown();
    session.setActiveTransportCleanup(cleanup);
    session.steerFollowUp = launcher.steerFollowUp.bind(launcher);
    session.steerQuestionReply = launcher.steerQuestionReply.bind(launcher);
    try {
        return await launcher.launch();
    } finally {
        delete session.steerFollowUp;
        delete session.steerQuestionReply;
        session.clearActiveTransportCleanup(cleanup);
    }
}
