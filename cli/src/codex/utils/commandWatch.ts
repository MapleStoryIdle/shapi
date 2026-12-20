import {
    DEFAULT_COMMAND_TIMEOUT_POLICY,
    type CommandTimeoutPolicy,
    type CommandWatch,
    type CommandWatchRequest,
    type CommandWatchResponse
} from '@hapi/protocol/schemas';
import { classifyCommandTimeout } from './commandTimeoutKind';

const MINUTE = 60_000;
const QUIET_MS = 2 * MINUTE;
const RPC_MS = 5_000;
const STOP_CONFIRM_MS = 10_000;
const MAX_WATCHED = 24;
const TERMINAL_ITEM_STATUS = ['completed', 'failed', 'declined', 'interrupted', 'cancelled', 'canceled'];

type TurnScope = { threadId: string; turnId: string };
type Turn = TurnScope & {
    lifetime: AbortController;
    seen: Set<string>;
    active: Set<string>;
    items: Map<string, Watched>;
    stop: Watched | null;
    waitingSince: number | null;
    lostConnection: boolean;
    finished: boolean;
};
type Watched = {
    view: CommandWatch;
    autoEligible: boolean;
    checkAt: number;
    quietSince: number;
    checking: boolean;
    noAutoRetry: boolean;
    hasResult: boolean;
    missingReported: boolean;
    unknownReads: number;
    stoppingUntil?: number;
};

type TurnCheck =
    | { state: 'unknown' }
    | { state: 'terminal'; interrupted: boolean }
    | { state: 'active'; item: 'active' | 'terminal' | 'unknown'; safe: boolean };

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function status(value: unknown): string {
    return typeof value === 'string' ? value.toLowerCase().replace(/[-_\s]/g, '') : '';
}

export function confirmCommandTurn(response: unknown, scope: TurnScope, callId: string): TurnCheck {
    const thread = record(record(response)?.thread);
    if (thread?.id !== scope.threadId || !Array.isArray(thread.turns)) return { state: 'unknown' };
    const exact = thread.turns.map(record).filter(turn => turn?.id === scope.turnId);
    if (exact.length !== 1) return { state: 'unknown' };
    const turn = exact[0];
    const turnStatus = status(turn?.status);
    if (['completed', 'failed', 'interrupted', 'cancelled', 'canceled'].includes(turnStatus)) {
        return { state: 'terminal', interrupted: ['interrupted', 'cancelled', 'canceled'].includes(turnStatus) };
    }
    if (turnStatus !== 'inprogress' || !Array.isArray(turn?.items)) return { state: 'unknown' };
    const items = turn.items.map(record);
    const matches = items.filter(item => item?.id === callId && status(item.type) === 'commandexecution');
    const itemStatus = matches.length === 1 ? status(matches[0]?.status) : '';
    const item = itemStatus === 'inprogress' ? 'active'
        : TERMINAL_ITEM_STATUS.includes(itemStatus) ? 'terminal'
            : 'unknown';
    const threadStatus = record(thread.status);
    const agents = new Map<string, boolean>();
    for (const entry of items) {
        if (entry?.type === 'subAgentActivity' && typeof entry.agentThreadId === 'string') {
            agents.set(entry.agentThreadId, !['completed', 'interrupted'].includes(String(entry.kind)));
        }
        if (entry?.type === 'collabAgentToolCall') {
            for (const [id, state] of Object.entries(record(entry.agentsStates) ?? {})) {
                agents.set(id, !['interrupted', 'completed', 'errored', 'shutdown', 'notfound'].includes(status(record(state)?.status)));
            }
        }
    }
    const safe = item === 'active'
        && threadStatus?.type === 'active'
        && Array.isArray(threadStatus.activeFlags)
        && threadStatus.activeFlags.length === 0
        && ![...agents.values()].some(Boolean)
        && !thread.turns.map(record).some(other => other?.id !== scope.turnId && status(other?.status) === 'inprogress')
        && !items.some(other => {
            if (other?.id === callId) return false;
            const type = status(other?.type);
            return ['commandexecution', 'collabagenttoolcall', 'mcptoolcall', 'dynamictoolcall'].includes(type)
                && !TERMINAL_ITEM_STATUS.includes(status(other?.status));
        });
    return { state: 'active', item, safe };
}

type Options = {
    publish: (value: { policy: CommandTimeoutPolicy; items: CommandWatch[] } | undefined) => void;
    activity: (scope: TurnScope) => { connected: boolean; waiting: boolean; otherWork: boolean };
    read: (scope: TurnScope, signal: AbortSignal) => Promise<unknown>;
    interrupt: (scope: TurnScope, signal: AbortSignal) => Promise<unknown>;
    missingResult: (item: CommandWatch) => void;
    turnEnded: (scope: TurnScope, outcome: 'interrupted' | 'unconfirmed') => void;
    stopUnconfirmed: (scope: TurnScope, disconnected?: boolean) => void;
};

const stale: CommandWatchResponse = { ok: false, reason: 'stale' };
const unavailable: CommandWatchResponse = { ok: false, reason: 'unavailable' };

export class CodexCommandWatch {
    private turn: Turn | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private timerAt = Infinity;
    private publishTimer: ReturnType<typeof setTimeout> | undefined;
    private lastPublished = '';
    private disposed = false;

    constructor(private readonly options: Options, private policy = DEFAULT_COMMAND_TIMEOUT_POLICY) {
        this.flush();
    }

    beginTurn(scope: TurnScope): void {
        if (this.disposed || (this.turn?.turnId === scope.turnId && this.turn.threadId === scope.threadId)) return;
        this.turn?.lifetime.abort();
        this.clearTimer();
        this.turn = {
            ...scope, lifetime: new AbortController(), active: new Set(), seen: new Set(),
            items: new Map(), stop: null, waitingSince: null, lostConnection: false, finished: false
        };
        this.activityChanged();
        this.flush();
    }

    finishTurn(interrupted: boolean): void {
        const turn = this.turn;
        if (!turn || turn.lifetime.signal.aborted) return;
        turn.finished = true;
        turn.lifetime.abort();
        this.clearTimer();
        for (const item of turn.items.values()) {
            if (turn.active.has(item.view.callId) || turn.stop === item) {
                if (item.hasResult && !interrupted) turn.items.delete(item.view.callId);
                else this.missing(item, interrupted ? 'stopped' : 'ended');
            }
        }
        turn.active.clear();
        this.flush();
    }

    clear(): void {
        this.turn?.lifetime.abort();
        this.turn = null;
        this.clearTimer();
        this.flush();
    }

    dispose(): void {
        this.disposed = true;
        this.turn?.lifetime.abort();
        this.clearTimer();
        clearTimeout(this.publishTimer);
        this.options.publish(undefined);
    }

    observe(method: string, params: unknown): void {
        const data = record(params);
        const turn = this.turn;
        if (!turn || turn.lifetime.signal.aborted || data?.threadId !== turn.threadId || data?.turnId !== turn.turnId) return;
        const item = record(data.item);
        if (method === 'item/commandExecution/outputDelta') {
            const watched = typeof data.itemId === 'string' ? turn.items.get(data.itemId) : undefined;
            if (!watched || !turn.active.has(watched.view.callId)
                || typeof data.delta !== 'string' || data.delta.length === 0) return;
            const now = Date.now();
            watched.view.lastOutputAt = now;
            watched.quietSince = now;
            watched.unknownReads = 0;
            if (!watched.stoppingUntil) watched.checkAt = now + QUIET_MS;
            this.refresh();
            return;
        }
        if (item?.type !== 'commandExecution' || typeof item.id !== 'string') return;
        if (method === 'item/started' && status(item.status) === 'inprogress' && !turn.seen.has(item.id)) {
            turn.seen.add(item.id);
            turn.active.add(item.id);
            const classification = typeof item.command === 'string'
                && (item.source == null || item.source === 'agent' || item.source === 'unifiedExecStartup')
                && item.background !== true && item.isBackground !== true && item.interactive !== true
                ? classifyCommandTimeout(item.command)
                : null;
            if (classification && turn.items.size >= MAX_WATCHED) {
                const ended = Array.from(turn.items.values()).find(watched => watched.view.phase === 'ended' && watched !== turn.stop);
                if (ended) turn.items.delete(ended.view.callId);
            }
            if (classification && turn.items.size < MAX_WATCHED) {
                const { kind, autoEligible } = classification;
                const now = Date.now();
                turn.items.set(item.id, {
                    view: {
                        callId: item.id, turnId: turn.turnId, kind,
                        startedAt: now, lastOutputAt: now, deadlineAt: now + this.policy[kind] * MINUTE,
                        phase: 'running', autoStop: false
                    },
                    autoEligible, checkAt: now + QUIET_MS, quietSince: now, checking: false, noAutoRetry: false,
                    hasResult: false, missingReported: false, unknownReads: 0
                });
            }
            this.refresh();
        } else if (method === 'item/completed') {
            turn.seen.add(item.id);
            turn.active.delete(item.id);
            // Once an interrupt has been sent, keep confirming the turn even if
            // its command completes first.
            if (turn.stop?.view.callId === item.id) turn.stop.hasResult = true;
            else turn.items.delete(item.id);
            this.refresh();
        }
    }

    activityChanged(): void {
        const turn = this.turn;
        if (!turn || turn.lifetime.signal.aborted) return;
        const activity = this.options.activity(turn);
        if (!activity.connected) {
            if (!turn.lostConnection && turn.items.size > 0) {
                turn.lostConnection = true;
                for (const watched of turn.items.values()) {
                    if (!turn.active.has(watched.view.callId) && turn.stop !== watched) continue;
                    watched.view.phase = 'unconfirmed';
                    watched.view.autoStop = false;
                    watched.noAutoRetry = true;
                    watched.stoppingUntil = undefined;
                }
                turn.stop = null;
                this.options.stopUnconfirmed(turn, true);
                this.refresh();
                this.flush();
            }
            return;
        }
        const now = Date.now();
        if (activity.waiting && turn.waitingSince === null) turn.waitingSince = now;
        if (!activity.waiting && turn.waitingSince !== null) {
            for (const watched of turn.items.values()) {
                const pause = Math.max(0, now - Math.max(turn.waitingSince, watched.view.startedAt));
                watched.view.deadlineAt += pause;
                watched.checkAt += pause;
                watched.quietSince += pause;
                if (watched.view.lastOutputAt === watched.view.startedAt && turn.waitingSince <= watched.view.startedAt + 1_000) {
                    watched.view.startedAt += pause;
                    watched.view.lastOutputAt = watched.view.startedAt;
                }
            }
            turn.waitingSince = null;
        }
        this.refresh();
    }

    async request(request: CommandWatchRequest): Promise<CommandWatchResponse> {
        if (this.disposed) return unavailable;
        if (request.action === 'configure') {
            if (JSON.stringify(this.policy) === JSON.stringify(request.policy)) return { ok: true };
            const previous = this.policy;
            this.policy = request.policy;
            for (const watched of this.turn?.items.values() ?? []) {
                watched.view.deadlineAt += (this.policy[watched.view.kind] - previous[watched.view.kind]) * MINUTE;
                // Never perform an immediate retroactive stop because an
                // existing deadline moved into the past or auto-stop was enabled.
                if (Date.now() >= watched.view.deadlineAt && !watched.stoppingUntil) {
                    watched.noAutoRetry = true;
                }
            }
            this.refresh();
            this.flush();
            return { ok: true };
        }
        const turn = this.turn;
        const watched = turn?.items.get(request.callId);
        if (!turn || turn.lifetime.signal.aborted || turn.lostConnection || turn.turnId !== request.turnId || !watched
            || !turn.active.has(request.callId) || watched.view.deadlineAt !== request.deadlineAt) return stale;
        if (turn.stop || watched.view.phase === 'ended' || watched.view.phase === 'stopped') return unavailable;
        const activity = this.options.activity(turn);
        if (!activity.connected || activity.waiting) return unavailable;
        if (request.action === 'extend') {
            if (watched.view.phase === 'unconfirmed') return unavailable;
            if (Date.now() < request.deadlineAt - MINUTE) return stale;
            watched.view.deadlineAt = Math.max(Date.now(), watched.view.deadlineAt) + 5 * MINUTE;
            watched.noAutoRetry = false;
            this.refresh();
            this.flush();
            return { ok: true };
        }
        return await this.check(turn, watched, 'manual', request.deadlineAt);
    }

    private safe(turn: Turn, watched: Watched): boolean {
        const activity = this.options.activity(turn);
        return this.policy.autoStop && watched.autoEligible && !watched.noAutoRetry && !turn.lostConnection
            && !activity.waiting && !activity.otherWork && activity.connected
            && turn.active.size === 1 && turn.active.has(watched.view.callId);
    }

    private clearTimer(): void {
        clearTimeout(this.timer);
        this.timerAt = Infinity;
    }

    private refresh(): void {
        const turn = this.turn;
        const now = Date.now();
        let next = Infinity;
        if (turn && !turn.lifetime.signal.aborted && !turn.lostConnection) {
            for (const watched of turn.items.values()) {
                const view = watched.view;
                if (turn.stop === watched && watched.stoppingUntil !== undefined) {
                    view.phase = 'stopping';
                    view.autoStop = false;
                    if (!watched.checking) next = Math.min(next, watched.checkAt);
                    continue;
                }
                if ((view.phase === 'ended' && !turn.active.has(view.callId)) || view.phase === 'stopped') {
                    if (view.phase === 'ended' && !watched.checking && turn.waitingSince === null && watched.unknownReads < 2) {
                        next = Math.min(next, watched.checkAt);
                    }
                    continue;
                }
                view.autoStop = this.safe(turn, watched);
                const time = turn.waitingSince ?? now;
                view.phase = view.phase === 'unconfirmed' ? 'unconfirmed'
                    : time >= view.deadlineAt ? 'overdue'
                        : time >= view.deadlineAt - MINUTE ? 'warning'
                            : time >= watched.quietSince + QUIET_MS ? 'quiet' : 'running';
                if (!watched.checking && turn.waitingSince === null) {
                    if (watched.unknownReads < 2) next = Math.min(next, watched.checkAt);
                    if (view.deadlineAt - MINUTE > now) next = Math.min(next, view.deadlineAt - MINUTE);
                    if (view.deadlineAt > now) next = Math.min(next, view.deadlineAt);
                    else if (!watched.noAutoRetry) next = Math.min(next, now);
                }
            }
        }
        if (!Number.isFinite(next)) {
            this.clearTimer();
        } else if (turn && next < this.timerAt) {
            this.clearTimer();
            this.timerAt = next;
            this.timer = setTimeout(() => {
                this.timerAt = Infinity;
                this.tick(turn);
            }, Math.max(1, next - now));
            this.timer.unref?.();
        }
        this.publishTimer ??= setTimeout(() => this.flush(), 500);
        this.publishTimer.unref?.();
    }

    private flush(): void {
        clearTimeout(this.publishTimer);
        this.publishTimer = undefined;
        if (this.disposed) return;
        const items = [...(this.turn?.items.values() ?? [])].map(item => ({ ...item.view }));
        const value = { policy: this.policy, items };
        const signature = JSON.stringify(value);
        if (signature === this.lastPublished) return;
        this.lastPublished = signature;
        this.options.publish(value);
    }

    private tick(turn: Turn): void {
        if (this.turn !== turn || turn.lifetime.signal.aborted) return;
        const now = Date.now();
        for (const watched of turn.items.values()) {
            if (watched.checking) continue;
            if (turn.stop === watched && watched.checkAt <= now) {
                void this.check(turn, watched, 'confirm');
            } else if (turn.waitingSince === null && turn.active.has(watched.view.callId)
                && !watched.noAutoRetry && watched.view.deadlineAt <= now) {
                if (!this.safe(turn, watched) || turn.stop) {
                    // A blocker at the deadline is not permission to interrupt
                    // later after unrelated work or approval finishes.
                    watched.noAutoRetry = true;
                }
                void this.check(turn, watched, 'deadline', watched.view.deadlineAt);
            } else if (turn.waitingSince === null && watched.view.phase !== 'stopped' && watched.unknownReads < 2 && watched.checkAt <= now) {
                void this.check(turn, watched, 'quiet');
            }
        }
        this.refresh();
    }

    private missing(watched: Watched, phase: 'stopped' | 'ended'): void {
        watched.view.phase = phase;
        watched.view.autoStop = false;
        if (!watched.hasResult && !watched.missingReported) {
            watched.missingReported = true;
            this.options.missingResult(watched.view);
        }
    }

    private async check(turn: Turn, watched: Watched, reason: 'quiet' | 'deadline' | 'manual' | 'confirm', deadline?: number): Promise<CommandWatchResponse> {
        if (watched.checking) return unavailable;
        const current = () => this.turn === turn && !turn.lifetime.signal.aborted && !turn.lostConnection
            && turn.items.get(watched.view.callId) === watched;
        const failStop = (): CommandWatchResponse => {
            turn.stop = null;
            watched.stoppingUntil = undefined;
            watched.noAutoRetry = true;
            watched.view.phase = 'unconfirmed';
            this.options.stopUnconfirmed(turn);
            return { ok: false, reason: 'failed' };
        };
        watched.checking = true;
        const scope: TurnScope = { threadId: turn.threadId, turnId: turn.turnId };
        const timeoutSignal = () => AbortSignal.any([turn.lifetime.signal, AbortSignal.timeout(RPC_MS)]);
        const read = async (): Promise<TurnCheck> => {
            try {
                return confirmCommandTurn(await this.options.read(scope, timeoutSignal()), scope, watched.view.callId);
            } catch {
                return { state: 'unknown' };
            }
        };
        try {
            const result = await read();
            if (!current()) return stale;
            watched.unknownReads = result.state === 'unknown' ? watched.unknownReads + 1 : 0;
            if (result.state === 'terminal') {
                this.finishTurn(result.interrupted);
                this.options.turnEnded(scope, result.interrupted ? 'interrupted' : 'unconfirmed');
                return reason === 'confirm' ? { ok: true } : stale;
            }
            if (result.state === 'active' && result.item === 'terminal' && turn.active.delete(watched.view.callId)) {
                this.missing(watched, 'ended');
            }
            if (reason === 'confirm') {
                if (Date.now() >= (watched.stoppingUntil ?? 0)) return failStop();
                return unavailable;
            }
            if (reason !== 'manual' && reason !== 'deadline') return unavailable;
            const canAutoStop = reason === 'deadline' && result.state === 'active' && result.safe && this.safe(turn, watched);
            const canManuallyStop = reason === 'manual' && result.state === 'active' && result.item === 'active'
                && !this.options.activity(turn).waiting && this.options.activity(turn).connected;
            if (watched.view.deadlineAt !== deadline || turn.stop || !turn.active.has(watched.view.callId)) return stale;
            if (Date.now() >= watched.view.deadlineAt) watched.noAutoRetry = true;
            if (!canAutoStop && !canManuallyStop) return unavailable;
            turn.stop = watched;
            watched.stoppingUntil = Date.now() + STOP_CONFIRM_MS;
            this.refresh();
            this.flush();
            try {
                await this.options.interrupt(scope, timeoutSignal());
            } catch {
                if (turn.finished) return { ok: true };
                if (!current()) return stale;
                return failStop();
            }
            return { ok: true };
        } finally {
            watched.checking = false;
            if (current()) {
                watched.checkAt = turn.stop === watched ? Date.now() : Date.now() + QUIET_MS;
                if (reason === 'confirm' && turn.stop === watched) watched.checkAt += 1_000;
                this.refresh();
            }
        }
    }
}
