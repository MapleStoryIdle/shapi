import type {
    CodexSubscriptionLimits,
    CodexSubscriptionLimitWindow,
    CodexSubscriptionLimitsResponse,
    GetCodexSubscriptionLimitsRequest as ProtocolGetCodexSubscriptionLimitsRequest
} from '@hapi/protocol/apiTypes';
import type { CodexUsageAccount } from '@hapi/protocol/codexUsage';
import { getResetBank } from './codexResetBank';
import { CodexAppServerClient } from '@/codex/codexAppServerClient';
import type { GetAccountRateLimitsResponse, RateLimitSnapshot, RateLimitWindow } from '@/codex/appServerTypes';
import { getErrorMessage } from './rpcResponses';

export type GetCodexSubscriptionLimitsResponse = CodexSubscriptionLimitsResponse;
export type GetCodexSubscriptionLimitsRequest = ProtocolGetCodexSubscriptionLimitsRequest;

export const CODEX_SUBSCRIPTION_LIMITS_MIN_QUERY_INTERVAL_MS = 5 * 60 * 1000;

type CodexRateLimitsCacheEntry = {
    response: GetAccountRateLimitsResponse;
    fetchedAt: number;
};

type CodexRateLimitsAttempt = {
    attemptedAt: number;
    error?: Error;
};

type CodexRateLimitsReaderOptions = {
    refresh?: boolean;
    fetcher?: () => Promise<GetAccountRateLimitsResponse>;
    now?: () => number;
};

let codexRateLimitsCache: CodexRateLimitsCacheEntry | null = null;
let codexRateLimitsInFlight: Promise<CodexRateLimitsCacheEntry> | null = null;
let codexRateLimitsLastAttempt: CodexRateLimitsAttempt | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function asFiniteNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asStringOrNull(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function normalizeLookup(value: string | null | undefined): string {
    return (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeWindow(value: RateLimitWindow | null | undefined): CodexSubscriptionLimitWindow | null {
    const record = asRecord(value);
    if (!record) {
        return null;
    }

    const usedPercent = asFiniteNumber(record.usedPercent);
    if (usedPercent === null) {
        return null;
    }

    return {
        usedPercent,
        windowDurationMins: asFiniteNumber(record.windowDurationMins),
        resetsAt: asFiniteNumber(record.resetsAt)
    };
}

function isCacheFresh(fetchedAt: number, now: number): boolean {
    return now - fetchedAt < CODEX_SUBSCRIPTION_LIMITS_MIN_QUERY_INTERVAL_MS;
}

function normalizeError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

function normalizeSnapshot(value: RateLimitSnapshot | null | undefined, updatedAt: number): CodexSubscriptionLimits | null {
    const record = asRecord(value);
    if (!record) {
        return null;
    }

    const primary = normalizeWindow(record.primary as RateLimitWindow | null | undefined);
    const secondary = normalizeWindow(record.secondary as RateLimitWindow | null | undefined);
    if (!primary && !secondary) {
        return null;
    }

    return {
        limitId: asStringOrNull(record.limitId),
        limitName: asStringOrNull(record.limitName),
        planType: asStringOrNull(record.planType),
        primary,
        secondary,
        updatedAt
    };
}

function pickCodexSnapshot(
    rateLimits: RateLimitSnapshot | undefined,
    rateLimitsByLimitId: Record<string, RateLimitSnapshot | undefined> | null | undefined,
    model?: string | null
): RateLimitSnapshot | null {
    if (rateLimitsByLimitId) {
        const modelKey = normalizeLookup(model);
        if (modelKey) {
            const modelEntry = Object.entries(rateLimitsByLimitId).find(([key, entry]) => {
                const record = asRecord(entry);
                if (!record) {
                    return false;
                }

                return normalizeLookup(key) === modelKey
                    || normalizeLookup(asStringOrNull(record.limitId)) === modelKey
                    || normalizeLookup(asStringOrNull(record.limitName)) === modelKey;
            })?.[1];
            if (modelEntry) {
                return modelEntry;
            }
        }

        const direct = rateLimitsByLimitId.codex;
        if (direct) {
            return direct;
        }

        const codexEntry = Object.values(rateLimitsByLimitId).find((entry) => {
            const record = asRecord(entry);
            if (!record) {
                return false;
            }
            const limitId = asStringOrNull(record.limitId)?.toLowerCase();
            const limitName = asStringOrNull(record.limitName)?.toLowerCase();
            return limitId === 'codex' || limitName?.includes('codex') === true;
        });
        if (codexEntry) {
            return codexEntry;
        }
    }

    return rateLimits ?? null;
}

export const selectCodexRateLimitSnapshotForTests = pickCodexSnapshot;

export async function withLimitsClient<T>(action: (client: CodexAppServerClient) => Promise<T>): Promise<T> {
    const client = new CodexAppServerClient();

    try {
        await client.connect();
        await client.initialize({
            clientInfo: {
                name: 'hapi-codex-limits',
                version: '1.0.0'
            },
            capabilities: {
                experimentalApi: true
            }
        });

        return await action(client);
    } finally {
        await client.disconnect().catch(() => undefined);
    }
}

async function readCodexRateLimitsWithMinimumInterval(
    options: CodexRateLimitsReaderOptions = {}
): Promise<CodexRateLimitsCacheEntry> {
    const fetcher = options.fetcher ?? (() => withLimitsClient(client => client.readAccountRateLimits()));
    const now = options.now ?? Date.now;
    const currentTime = now();

    if (!options.refresh && codexRateLimitsCache && isCacheFresh(codexRateLimitsCache.fetchedAt, currentTime)) {
        return codexRateLimitsCache;
    }

    if (codexRateLimitsInFlight) {
        return await codexRateLimitsInFlight;
    }

    if (!options.refresh && codexRateLimitsLastAttempt && isCacheFresh(codexRateLimitsLastAttempt.attemptedAt, currentTime)) {
        if (codexRateLimitsCache) {
            return codexRateLimitsCache;
        }
        if (codexRateLimitsLastAttempt.error) {
            throw codexRateLimitsLastAttempt.error;
        }
    }

    codexRateLimitsLastAttempt = { attemptedAt: currentTime };
    const pending = fetcher()
        .then((response) => {
            const entry = {
                response,
                fetchedAt: now()
            };
            if (pending !== codexRateLimitsInFlight) return entry;
            codexRateLimitsCache = entry;
            codexRateLimitsLastAttempt = { attemptedAt: entry.fetchedAt };
            return entry;
        })
        .catch((error) => {
            const normalizedError = normalizeError(error);
            if (pending !== codexRateLimitsInFlight) throw normalizedError;
            codexRateLimitsLastAttempt = {
                attemptedAt: now(),
                error: normalizedError
            };
            throw normalizedError;
        })
        .finally(() => {
            if (pending === codexRateLimitsInFlight) codexRateLimitsInFlight = null;
        });

    codexRateLimitsInFlight = pending;
    return await pending;
}

export function invalidateCodexSubscriptionLimits(): void {
    codexRateLimitsCache = null;
    codexRateLimitsInFlight = null;
    codexRateLimitsLastAttempt = null;
}

export async function readCodexRateLimitsWithMinimumIntervalForTests(
    options: CodexRateLimitsReaderOptions
): Promise<CodexRateLimitsCacheEntry> {
    return await readCodexRateLimitsWithMinimumInterval(options);
}

export async function getCodexSubscriptionLimits(model?: string | null, account?: CodexUsageAccount, refresh = false): Promise<CodexSubscriptionLimits> {
    try {
        const { response, fetchedAt } = await readCodexRateLimitsWithMinimumInterval({ refresh });
        const snapshot = pickCodexSnapshot(response.rateLimits, response.rateLimitsByLimitId, model);
        const resetBank = account && getResetBank(response, account);
        const limits = normalizeSnapshot(snapshot, fetchedAt) ?? (resetBank ? {
            limitId: null, limitName: null, planType: account?.plan ?? null,
            primary: null, secondary: null, updatedAt: fetchedAt
        } : null);
        if (!limits) {
            throw new Error('Codex subscription limits unavailable');
        }
        return resetBank ? { ...limits, resetBank } : limits;
    } catch (error) {
        throw new Error(getErrorMessage(error, 'Failed to read Codex subscription limits'));
    }
}
