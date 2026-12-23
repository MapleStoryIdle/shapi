import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isObject } from '@hapi/protocol';
import { logger } from '@/ui/logger';
import { clearForcedColors } from '@/agent/terminalColorEnv';
import { JsonLineParser } from '@/utils/jsonLineParser';
import { killProcessByChildProcess } from '@/utils/process';
import { buildDefaultModeRequestUserInputConfigArgs } from './utils/codexFeatureFlags';
import { prepareCodexManagedSkills } from './utils/managedSkillInput';
import type { AsyncQuestionSteer } from './utils/asyncQuestionSteer';
import { readCodexSessionModelProvider } from './utils/readCodexSessionModelProvider';
import { type DesktopBrowserRoute, validBrowserRoute } from './desktopBrowser';
import type {
    CollaborationModeListResponse,
    GetAccountRateLimitsResponse,
    InitializeParams,
    InitializeResponse,
    ModelListParams,
    ModelListResponse,
    ThreadStartParams,
    ThreadStartResponse,
    ThreadResumeParams,
    ThreadResumeResponse,
    ThreadForkParams,
    ThreadForkResponse,
    ThreadArchiveParams,
    ThreadArchiveResponse,
    TurnStartParams,
    TurnStartResponse,
    TurnInterruptParams,
    TurnInterruptResponse,
    ThreadCompactStartParams,
    ThreadCompactStartResponse,
    ReviewStartParams,
    ReviewStartResponse,
    ThreadGoalSetParams,
    ThreadGoalSetResponse,
    ThreadGoalGetParams,
    ThreadGoalGetResponse,
    ThreadGoalClearParams,
    ThreadGoalClearResponse,
    ExperimentalFeatureEnablementSetParams,
    ExperimentalFeatureEnablementSetResponse
} from './appServerTypes';

type JsonRpcLiteRequest = {
    id: number;
    method: string;
    params?: unknown;
};

type JsonRpcLiteNotification = {
    method: string;
    params?: unknown;
};

type JsonRpcLiteResponse = {
    id: number | string | null;
    result?: unknown;
    error?: {
        code?: number;
        message: string;
        data?: unknown;
    };
};

type RequestHandler = (
    params: unknown,
    context?: { requestId: string | number | null; signal?: AbortSignal }
) => Promise<unknown> | unknown;

type PendingRequest = {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
};

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    return value as Record<string, unknown>;
}

function createAbortError(): Error {
    const error = new Error('Request aborted');
    error.name = 'AbortError';
    return error;
}

export function buildCodexAppServerArgs(modelProvider?: string): string[] {
    return [
        'app-server',
        ...buildDefaultModeRequestUserInputConfigArgs(),
        ...(modelProvider ? ['-c', `model_provider=${JSON.stringify(modelProvider)}`] : [])
    ];
}

export class CodexAppServerClient extends JsonLineParser {
    private process: ChildProcessWithoutNullStreams | null = null;
    private connected = false;
    private nextId = 1;
    private readonly pending = new Map<number, PendingRequest>();
    private readonly requestHandlers = new Map<string, RequestHandler>();
    private readonly incomingRequests = new Map<string | number, {
        threadId: unknown;
        turnId: unknown;
        blocking: boolean;
        controller: AbortController;
    }>();
    private activityHandler: (() => void) | null = null;
    private notificationHandler: ((method: string, params: unknown) => void) | null = null;
    private stderrHandler: ((text: string) => void) | null = null;
    private protocolError: Error | null = null;
    private disconnectPromise: Promise<void> | null = null;

    static readonly DEFAULT_TIMEOUT_MS = 14 * 24 * 60 * 60 * 1000;

    private parked = false;

    constructor(private readonly resumeThreadId?: string | null, readonly browserRoute?: DesktopBrowserRoute) {
        super();
    }

    isQuiescent(): boolean {
        return this.connected && !this.disconnectPromise && !this.protocolError
            && this.pending.size === 0 && this.incomingRequests.size === 0;
    }

    /** Move callbacks only after the replacement has proved its identity and idle state. */
    takeHandlersFrom(previous: CodexAppServerClient): void {
        for (const [method, handler] of previous.requestHandlers) this.requestHandlers.set(method, handler);
        this.notificationHandler = previous.notificationHandler;
        this.activityHandler = previous.activityHandler;
        this.stderrHandler = previous.stderrHandler;
        previous.requestHandlers.clear();
        previous.notificationHandler = previous.activityHandler = previous.stderrHandler = null;
    }

    setStderrHandler(handler: ((text: string) => void) | null): void {
        this.stderrHandler = handler;
    }

    setActivityHandler(handler: (() => void) | null): void {
        this.activityHandler = handler;
    }

    getTurnActivity(threadId: string, turnId: string): { connected: boolean; waiting: boolean } {
        return {
            connected: this.connected && !this.disconnectPromise,
            waiting: Array.from(this.incomingRequests.values()).some(request =>
                request.blocking
                && (request.threadId == null || request.threadId === threadId)
                && (request.turnId == null || request.turnId === turnId)
            )
        };
    }

    async park(): Promise<void> {
        // Only an exact, staged resume may replace this client. Incidental
        // reads from tools must not silently start a second writer.
        this.parked = true;
        await this.disconnect();
    }

    async connect(): Promise<void> {
        if (this.parked) throw new Error('Codex runtime is sleeping');
        if (this.connected) {
            return;
        }

        // Codex checks its process-level provider before applying thread/resume
        // overrides. Select the saved provider before starting the app-server.
        const modelProvider = this.resumeThreadId
            ? readCodexSessionModelProvider(this.resumeThreadId)
            : undefined;
        const env = { ...process.env };
        clearForcedColors(env);
        delete env.SHAPI_MIHOMO_SECRET;
        if (this.browserRoute && validBrowserRoute(this.browserRoute)) {
            // Keep the original executor and verification identity. The desktop
            // decides whether that existing grant is still valid.
            env.BROWSER_USE_ACCESS_PIPE_PATH = this.browserRoute.socket;
        }
        const args = buildCodexAppServerArgs(modelProvider);
        this.process = spawn('codex', args, {
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            shell: process.platform === 'win32',
            windowsHide: process.platform === 'win32'
        });

        this.process.stdout.setEncoding('utf8');
        this.process.stdout.on('data', (chunk) => this.feed(chunk));

        this.process.stderr.setEncoding('utf8');
        this.process.stderr.on('data', (chunk) => {
            const text = chunk.toString().trim();
            if (text.length > 0) {
                logger.debug(`[CodexAppServer][stderr] ${text}`);
                this.stderrHandler?.(text);
            }
        });

        this.process.on('exit', (code, signal) => {
            const message = `Codex app-server exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
            logger.debug(message);
            this.rejectAllPending(new Error(message));
            this.connected = false;
            this.resetParserState();
            this.process = null;
            this.activityHandler?.();
        });

        this.process.on('error', (error) => {
            logger.debug('[CodexAppServer] Process error', error);
            const message = error instanceof Error ? error.message : String(error);
            this.rejectAllPending(new Error(
                `Failed to spawn codex app-server: ${message}. Is it installed and on PATH?`,
                { cause: error }
            ));
            this.connected = false;
            this.resetParserState();
            this.process = null;
            this.activityHandler?.();
        });

        this.connected = true;
        logger.debug('[CodexAppServer] Connected');
    }

    setNotificationHandler(handler: ((method: string, params: unknown) => void) | null): void {
        this.notificationHandler = handler;
    }

    registerRequestHandler(method: string, handler: RequestHandler): void {
        this.requestHandlers.set(method, handler);
    }

    async initialize(params: InitializeParams, signal?: AbortSignal): Promise<InitializeResponse> {
        const response = await this.sendRequest('initialize', params, { timeoutMs: 30_000, signal });
        this.sendNotification('initialized');
        return response as InitializeResponse;
    }

    async connectedMcpTools(threadId: string, serverName: string): Promise<unknown> {
        return this.sendRequest('mcpServerStatus/list', {
            threadId, serverName, limit: 1, detail: 'toolsAndAuthOnly'
        }, { timeoutMs: 2500 })
    }

    async listModels(params?: ModelListParams): Promise<ModelListResponse> {
        const response = await this.sendRequest('model/list', params ?? {}, {
            timeoutMs: 30_000
        });
        return response as ModelListResponse;
    }

    async listCollaborationModes(): Promise<CollaborationModeListResponse> {
        const response = await this.sendRequest('collaborationMode/list', {}, {
            timeoutMs: 30_000
        });
        return response as CollaborationModeListResponse;
    }

    async readAccountRateLimits(): Promise<GetAccountRateLimitsResponse> {
        const response = await this.sendRequest('account/rateLimits/read', undefined, {
            timeoutMs: 30_000
        });
        return response as GetAccountRateLimitsResponse;
    }

    async consumeRateLimitReset(creditId: string, idempotencyKey: string): Promise<unknown> {
        return await this.sendRequest('account/rateLimitResetCredit/consume', { creditId, idempotencyKey }, {
            timeoutMs: 30_000
        });
    }

    async readUsageAccount(): Promise<unknown> {
        return await this.sendRequest('account/read', { refreshToken: false }, { timeoutMs: 10_000 });
    }

    async readUsageConfig(cwd?: string | null): Promise<unknown> {
        return await this.sendRequest('config/read', { includeLayers: false, ...(cwd ? { cwd } : {}) }, { timeoutMs: 10_000 });
    }

    async setExperimentalFeatureEnablement(
        params: ExperimentalFeatureEnablementSetParams,
        signal?: AbortSignal
    ): Promise<ExperimentalFeatureEnablementSetResponse> {
        const response = await this.sendRequest('experimentalFeature/enablement/set', params, {
            signal, timeoutMs: 30_000
        });
        return response as ExperimentalFeatureEnablementSetResponse;
    }

    private rollout?: { threadId: string; file: string };

    private rememberRollout(response: unknown): void {
        const thread = isObject(response) ? response.thread : undefined;
        this.rollout = isObject(thread) && typeof thread.id === 'string' && typeof thread.path === 'string'
            ? { threadId: thread.id, file: thread.path } : undefined;
    }

    rolloutForThread(threadId: string): string | undefined {
        return this.rollout?.threadId === threadId ? this.rollout.file : undefined;
    }

    async startThread(params: ThreadStartParams, options?: { signal?: AbortSignal }): Promise<ThreadStartResponse> {
        const response = await this.sendRequest('thread/start', params, {
            signal: options?.signal,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        this.rememberRollout(response);
        return response as ThreadStartResponse;
    }

    async resumeThread(params: ThreadResumeParams, options?: { signal?: AbortSignal; requireConnected?: boolean }): Promise<ThreadResumeResponse> {
        const response = await this.sendRequest('thread/resume', params, {
            ...options,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        this.rememberRollout(response);
        return response as ThreadResumeResponse;
    }

    async readThread(params: { threadId: string; includeTurns?: boolean }, options?: { signal?: AbortSignal; requireConnected?: boolean }): Promise<unknown> {
        return await this.sendRequest('thread/read', params, { ...options, timeoutMs: 30_000 });
    }

    async forkThread(params: ThreadForkParams, options?: { signal?: AbortSignal }): Promise<ThreadForkResponse> {
        const response = await this.sendRequest('thread/fork', params, {
            signal: options?.signal,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        this.rememberRollout(response);
        return response as ThreadForkResponse;
    }

    async archiveThread(params: ThreadArchiveParams): Promise<ThreadArchiveResponse> {
        const response = await this.sendRequest('thread/archive', params, {
            timeoutMs: 30_000
        });
        return response as ThreadArchiveResponse;
    }

    async setThreadName(params: { threadId: string; name: string }): Promise<void> {
        await this.sendRequest('thread/name/set', params, { timeoutMs: 15_000 });
    }

    async startTurn(params: TurnStartParams, options?: { signal?: AbortSignal }): Promise<TurnStartResponse> {
        await prepareCodexManagedSkills(params.input, params.cwd ?? process.cwd(), (input) =>
            this.sendRequest('skills/list', input, { signal: options?.signal, timeoutMs: 30_000 }));
        const response = await this.sendRequest('turn/start', params, {
            signal: options?.signal,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        return response as TurnStartResponse;
    }

    async steerTurn(params: AsyncQuestionSteer, options?: { signal?: AbortSignal }): Promise<{ turnId: string }> {
        const result = await this.sendRequest('turn/steer', params, {
            ...options, requireConnected: true, timeoutMs: 15_000
        });
        if (!isObject(result) || result.turnId !== params.expectedTurnId) {
            throw new Error('Codex did not confirm the expected turn');
        }
        return { turnId: params.expectedTurnId };
    }

    async interruptTurn(params: TurnInterruptParams, options?: { signal?: AbortSignal; requireConnected?: boolean }): Promise<TurnInterruptResponse> {
        const response = await this.sendRequest('turn/interrupt', params, {
            ...options,
            timeoutMs: 30_000
        });
        return response as TurnInterruptResponse;
    }

    async compactThread(
        params: ThreadCompactStartParams,
        options?: { signal?: AbortSignal }
    ): Promise<ThreadCompactStartResponse> {
        const response = await this.sendRequest('thread/compact/start', params, {
            signal: options?.signal,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        return response as ThreadCompactStartResponse;
    }

    async startReview(
        params: ReviewStartParams,
        options?: { signal?: AbortSignal }
    ): Promise<ReviewStartResponse> {
        const response = await this.sendRequest('review/start', params, {
            signal: options?.signal,
            timeoutMs: CodexAppServerClient.DEFAULT_TIMEOUT_MS
        });
        return response as ReviewStartResponse;
    }

    async setThreadGoal(
        params: ThreadGoalSetParams,
        options?: { signal?: AbortSignal }
    ): Promise<ThreadGoalSetResponse> {
        const response = await this.sendRequest('thread/goal/set', params, {
            signal: options?.signal,
            timeoutMs: 30_000
        });
        return response as ThreadGoalSetResponse;
    }

    async getThreadGoal(
        params: ThreadGoalGetParams,
        options?: { signal?: AbortSignal }
    ): Promise<ThreadGoalGetResponse> {
        const response = await this.sendRequest('thread/goal/get', params, {
            signal: options?.signal,
            timeoutMs: 30_000
        });
        return response as ThreadGoalGetResponse;
    }

    async clearThreadGoal(
        params: ThreadGoalClearParams,
        options?: { signal?: AbortSignal }
    ): Promise<ThreadGoalClearResponse> {
        const response = await this.sendRequest('thread/goal/clear', params, {
            signal: options?.signal,
            timeoutMs: 30_000
        });
        return response as ThreadGoalClearResponse;
    }

    async disconnect(): Promise<void> {
        if (this.disconnectPromise) return this.disconnectPromise;
        if (!this.connected && !this.process) return;

        const disconnectPromise = this.performDisconnect();
        this.disconnectPromise = disconnectPromise;
        try {
            await disconnectPromise;
        } finally {
            if (this.disconnectPromise === disconnectPromise) {
                this.disconnectPromise = null;
            }
        }
    }

    private async performDisconnect(): Promise<void> {
        const child = this.process;
        this.process = null;

        try {
            child?.stdin.end();
            if (child) {
                await killProcessByChildProcess(child);
            }
        } catch (error) {
            logger.debug('[CodexAppServer] Error while stopping process', error);
        } finally {
            this.rejectAllPending(new Error('Codex app-server disconnected'));
            this.connected = false;
            this.resetParserState();
        }

        logger.debug('[CodexAppServer] Disconnected');
    }

    private async sendRequest(
        method: string,
        params?: unknown,
        options?: { signal?: AbortSignal; timeoutMs?: number; requireConnected?: boolean }
    ): Promise<unknown> {
        if (options?.requireConnected && (!this.connected || this.disconnectPromise)) {
            throw new Error('Codex app-server disconnected');
        }
        if (!this.connected) {
            await this.connect();
        }

        const id = this.nextId++;
        const payload: JsonRpcLiteRequest = {
            id,
            method,
            params
        };

        const timeoutMs = options?.timeoutMs ?? CodexAppServerClient.DEFAULT_TIMEOUT_MS;

        return new Promise((resolve, reject) => {
            let timeout: ReturnType<typeof setTimeout> | null = null;
            let aborted = false;

            const cleanup = () => {
                if (timeout) {
                    clearTimeout(timeout);
                }
                if (options?.signal) {
                    options.signal.removeEventListener('abort', onAbort);
                }
            };

            const onAbort = () => {
                if (aborted) return;
                aborted = true;
                this.pending.delete(id);
                cleanup();
                reject(createAbortError());
            };

            if (options?.signal) {
                if (options.signal.aborted) {
                    onAbort();
                    return;
                }
                options.signal.addEventListener('abort', onAbort, { once: true });
            }

            if (Number.isFinite(timeoutMs)) {
                timeout = setTimeout(() => {
                    if (this.pending.has(id)) {
                        this.pending.delete(id);
                        cleanup();
                        reject(new Error(`Codex app-server request '${method}' timed out after ${timeoutMs}ms`));
                    }
                }, timeoutMs);
                timeout.unref();
            }

            this.pending.set(id, {
                resolve: (value) => {
                    cleanup();
                    resolve(value);
                },
                reject: (error) => {
                    cleanup();
                    reject(error);
                },
                cleanup
            });

            this.writePayload(payload);
        });
    }

    private sendNotification(method: string, params?: unknown): void {
        const payload: JsonRpcLiteNotification = { method, params };
        this.writePayload(payload);
    }

    protected handleLine(line: string): void {
        if (this.protocolError) {
            return;
        }

        let message: Record<string, unknown> | null = null;
        try {
            const parsed = JSON.parse(line);
            message = asRecord(parsed);
            if (!message) {
                logger.debug('[CodexAppServer] Ignoring non-object JSON from stdout', { line });
                return;
            }
        } catch (error) {
            const protocolError = new Error('Failed to parse JSON from codex app-server');
            this.protocolError = protocolError;
            logger.debug('[CodexAppServer] Failed to parse JSON line', { line, error });
            this.rejectAllPending(protocolError);
            this.process?.stdin.end();
            return;
        }

        if (typeof message.method === 'string') {
            const method = message.method;
            const params = 'params' in message ? message.params : null;

            if ('id' in message && message.id !== undefined) {
                const requestId = message.id;
                void this.handleIncomingRequest({
                    id: requestId,
                    method,
                    params
                });
                return;
            }

            if (method === 'serverRequest/resolved' && isObject(params)) {
                const id = params.requestId;
                if (typeof id === 'string' || typeof id === 'number') {
                    const pending = this.incomingRequests.get(id);
                    if (pending && typeof params.threadId === 'string' && pending.threadId === params.threadId) {
                        this.incomingRequests.delete(id);
                        pending.controller.abort();
                        this.activityHandler?.();
                    }
                }
            }
            this.notificationHandler?.(method, params ?? null);
            return;
        }

        if ('id' in message) {
            this.handleResponse(message as JsonRpcLiteResponse);
        }
    }

    private async handleIncomingRequest(request: { id: unknown; method: string; params?: unknown }): Promise<void> {
        const responseId = typeof request.id === 'number' || typeof request.id === 'string'
            ? request.id
            : null;
        const handler = this.requestHandlers.get(request.method);

        if (!handler) {
            this.writePayload({
                id: responseId,
                error: {
                    code: -32601,
                    message: `Method not found: ${request.method}`
                }
            } satisfies JsonRpcLiteResponse);
            return;
        }

        if (responseId === null || this.incomingRequests.has(responseId)) return;
        const params = isObject(request.params) ? request.params : null;
        const pending = {
            threadId: params?.threadId,
            turnId: params?.turnId,
            blocking: request.method !== 'item/tool/requestUserInput' || params?.isBlocking !== false,
            controller: new AbortController()
        };
        this.incomingRequests.set(responseId, pending);
        this.activityHandler?.();
        try {
            const result = await handler(request.params ?? null, { requestId: responseId, signal: pending.controller.signal });
            if (this.incomingRequests.get(responseId) === pending) this.writePayload({
                id: responseId,
                result
            } satisfies JsonRpcLiteResponse);
        } catch (error) {
            if (this.incomingRequests.get(responseId) === pending) this.writePayload({
                id: responseId,
                error: {
                    code: -32603,
                    message: error instanceof Error ? error.message : 'Internal error'
                }
            } satisfies JsonRpcLiteResponse);
        } finally {
            if (this.incomingRequests.get(responseId) === pending) {
                this.incomingRequests.delete(responseId);
                this.activityHandler?.();
            }
        }
    }

    private handleResponse(response: JsonRpcLiteResponse): void {
        if (response.id === null || response.id === undefined) {
            logger.debug('[CodexAppServer] Received response without id');
            return;
        }

        if (typeof response.id !== 'number') {
            logger.debug('[CodexAppServer] Received response with non-numeric id', response.id);
            return;
        }

        const pending = this.pending.get(response.id);
        if (!pending) {
            logger.debug('[CodexAppServer] Received response with no pending request', response.id);
            return;
        }

        this.pending.delete(response.id);

        if (response.error) {
            pending.reject(Object.assign(new Error(response.error.message), { code: response.error.code }));
            return;
        }

        pending.resolve(response.result);
    }

    private writePayload(payload: JsonRpcLiteRequest | JsonRpcLiteNotification | JsonRpcLiteResponse): void {
        const serialized = JSON.stringify(payload);
        this.process?.stdin.write(`${serialized}\n`);
    }

    private resetParserState(): void {
        this.reset();
        this.protocolError = null;
    }

    private rejectAllPending(error: Error): void {
        const incomingRequests = [...this.incomingRequests.values()];
        this.incomingRequests.clear();
        for (const { controller } of incomingRequests) controller.abort();
        for (const { reject, cleanup } of this.pending.values()) {
            cleanup();
            reject(error);
        }
        this.pending.clear();
    }
}
