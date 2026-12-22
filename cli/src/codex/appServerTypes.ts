export type ApprovalPolicy = 'untrusted' | 'on-request' | 'never';
export type ApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent';
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export interface InitializeCapabilities {
    experimentalApi: boolean;
}

export interface InitializeParams {
    clientInfo: {
        name: string;
        title?: string;
        version: string;
    };
    capabilities: InitializeCapabilities | null;
}

export interface InitializeResponse {
    userAgent?: string;
    [key: string]: unknown;
}

export interface ModelListParams {
    includeHidden?: boolean;
}

export interface ModelListItem {
    id: string;
    model?: string;
    displayName?: string;
    description?: string;
    hidden?: boolean;
    supportedReasoningEfforts?: Array<{
        reasoningEffort?: string;
        description?: string;
    }>;
    defaultReasoningEffort?: string | null;
    serviceTiers?: Array<{
        id?: string;
        name?: string;
        description?: string;
    }>;
    defaultServiceTier?: string | null;
    isDefault?: boolean;
    [key: string]: unknown;
}

export interface ModelListResponse {
    data?: ModelListItem[];
    nextCursor?: string | null;
    [key: string]: unknown;
}

export interface CollaborationModeListItem {
    name?: string;
    mode?: 'plan' | 'default' | string | null;
    model?: string | null;
    reasoning_effort?: ReasoningEffort | null;
    [key: string]: unknown;
}

export interface CollaborationModeListResponse {
    data?: Array<CollaborationModeListItem | string>;
    modes?: Array<CollaborationModeListItem | string>;
    collaborationModes?: Array<CollaborationModeListItem | string>;
    items?: Array<CollaborationModeListItem | string>;
    [key: string]: unknown;
}

export interface RateLimitWindow {
    usedPercent?: number;
    windowDurationMins?: number | null;
    resetsAt?: number | null;
    [key: string]: unknown;
}

export interface RateLimitSnapshot {
    limitId?: string | null;
    limitName?: string | null;
    primary?: RateLimitWindow | null;
    secondary?: RateLimitWindow | null;
    planType?: string | null;
    [key: string]: unknown;
}

export interface GetAccountRateLimitsResponse {
    accountId?: string | null;
    rateLimitResetCredits?: unknown;
    rateLimits?: RateLimitSnapshot;
    rateLimitsByLimitId?: Record<string, RateLimitSnapshot | undefined> | null;
    [key: string]: unknown;
}

export interface ThreadStartParams {
    model?: string;
    modelProvider?: string;
    /**
     * Service tier override (e.g. 'fast'). `null` selects the standard tier
     * explicitly; omit to inherit the account/thread default.
     */
    serviceTier?: string | null;
    cwd?: string;
    approvalPolicy?: ApprovalPolicy;
    approvalsReviewer?: ApprovalsReviewer;
    sandbox?: SandboxMode;
    config?: Record<string, unknown>;
    baseInstructions?: string;
    developerInstructions?: string;
    personality?: string;
    ephemeral?: boolean;
    experimentalRawEvents?: boolean;
}

export interface ThreadStartResponse {
    thread: {
        id: string;
    };
    model: string;
    [key: string]: unknown;
}

export type ResponseItem = Record<string, unknown>;

export interface ThreadResumeParams {
    excludeTurns?: boolean;
    threadId: string;
    history?: ResponseItem[];
    path?: string;
    model?: string;
    modelProvider?: string;
    cwd?: string;
    approvalPolicy?: ApprovalPolicy;
    approvalsReviewer?: ApprovalsReviewer;
    sandbox?: SandboxMode;
    config?: Record<string, unknown>;
    baseInstructions?: string;
    developerInstructions?: string;
    personality?: string;
}

export interface ThreadResumeResponse {
    thread: {
        id: string;
    };
    model: string;
    [key: string]: unknown;
}

/** Native Codex branch operation. Omitting all overrides keeps the source thread configuration. */
export interface ThreadForkParams {
    threadId: string;
    lastTurnId?: string;
    cwd?: string;
    model?: string;
    modelProvider?: string;
    serviceTier?: string | null;
    approvalPolicy?: ApprovalPolicy;
    approvalsReviewer?: ApprovalsReviewer;
    sandbox?: SandboxMode;
    config?: Record<string, unknown>;
    baseInstructions?: string;
    developerInstructions?: string;
    ephemeral?: boolean;
}

export interface ThreadForkResponse {
    thread: {
        id: string;
    };
    model: string;
    reasoningEffort?: ReasoningEffort | string | null;
    serviceTier?: string | null;
    [key: string]: unknown;
}

/** Native Codex archive operation. This moves thread state through Codex; it
 * must never be emulated by moving or deleting rollout JSONL files. */
export interface ThreadArchiveParams {
    threadId: string;
}

export interface ThreadArchiveResponse {
    [key: string]: unknown;
}

export type UserInput =
    | {
        type: 'text';
        text: string;
        textElements?: Array<{
            byteRange: { start: number; end: number };
            placeholder?: string;
        }>;
    }
    | {
        type: 'image';
        url: string;
    }
    | {
        type: 'localImage';
        path: string;
    }
    | {
        type: 'skill';
        name: string;
        path: string;
    };

export type SandboxPolicy =
    | { type: 'dangerFullAccess' }
    | { type: 'readOnly' }
    | { type: 'externalSandbox'; networkAccess?: 'restricted' | 'enabled' }
    | {
        type: 'workspaceWrite';
        writableRoots?: string[];
        networkAccess?: boolean;
        excludeTmpdirEnvVar?: boolean;
        excludeSlashTmp?: boolean;
    };

// Keep this aligned with Codex's currently advertised app-server efforts.
// GPT-5.6 adds `max` and `ultra`; older models simply omit unsupported values
// from `model/list`.
export const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const;
export type ReasoningEffort = typeof CODEX_EFFORTS[number];
export type ReasoningSummary = 'auto' | 'none' | 'brief' | 'detailed';

export type CollaborationMode = {
    mode: 'plan' | 'default';
    settings: {
        model: string;
        reasoning_effort?: ReasoningEffort | null;
        developer_instructions?: string | null;
    };
};

export interface TurnStartParams {
    threadId: string;
    input: UserInput[];
    cwd?: string;
    approvalPolicy?: ApprovalPolicy;
    approvalsReviewer?: ApprovalsReviewer;
    sandboxPolicy?: SandboxPolicy;
    model?: string;
    /**
     * Service tier override for this turn and subsequent turns (e.g. 'fast').
     * `null` selects the standard tier explicitly; omit to leave it unchanged.
     */
    serviceTier?: string | null;
    /** Codex 0.153+ turn-scoped tier override: `priority` (Fast) or `default`. */
    serviceTierForTurn?: 'priority' | 'default';
    effort?: ReasoningEffort;
    summary?: ReasoningSummary;
    personality?: string;
    outputSchema?: unknown;
    collaborationMode?: CollaborationMode;
}

export interface TurnStartResponse {
    turn: {
        id: string;
        status?: string;
    };
    [key: string]: unknown;
}

export interface TurnInterruptParams {
    threadId: string;
    turnId: string;
}

export interface TurnInterruptResponse {
    [key: string]: unknown;
}

export interface ThreadCompactStartParams {
    threadId: string;
}

export interface ThreadCompactStartResponse {
    [key: string]: unknown;
}

export type ReviewTarget =
    | { type: 'uncommittedChanges' }
    | { type: 'baseBranch'; branch: string }
    | { type: 'commit'; sha: string; title: string | null }
    | { type: 'custom'; instructions: string };

export type ReviewDelivery = 'inline' | 'detached';

export interface ReviewStartParams {
    threadId: string;
    target: ReviewTarget;
    delivery?: ReviewDelivery | null;
}

export interface ReviewStartResponse {
    turn: {
        id?: string;
        status?: string;
    };
    reviewThreadId: string;
    [key: string]: unknown;
}

export type ThreadGoalStatus = 'active' | 'paused' | 'budgetLimited' | 'complete';

export interface ThreadGoal {
    threadId: string;
    objective: string;
    status: ThreadGoalStatus;
    tokenBudget: number | null;
    tokensUsed: number;
    timeUsedSeconds: number;
    createdAt: number;
    updatedAt: number;
}

export interface ThreadGoalSetParams {
    threadId: string;
    objective?: string | null;
    status?: ThreadGoalStatus | null;
    tokenBudget?: number | null;
}

export interface ThreadGoalSetResponse {
    goal: ThreadGoal;
    [key: string]: unknown;
}

export interface ThreadGoalGetParams {
    threadId: string;
}

export interface ThreadGoalGetResponse {
    goal: ThreadGoal | null;
    [key: string]: unknown;
}

export interface ThreadGoalClearParams {
    threadId: string;
}

export interface ThreadGoalClearResponse {
    cleared: boolean;
    [key: string]: unknown;
}

export interface ExperimentalFeatureEnablementSetParams {
    enablement: Record<string, boolean>;
}

export interface ExperimentalFeatureEnablementSetResponse {
    enablement: Record<string, boolean>;
    [key: string]: unknown;
}
