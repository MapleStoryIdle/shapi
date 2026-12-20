import { createHash } from 'node:crypto';
import { isObject } from '@hapi/protocol';
import type { CodexUsageAccount } from '@hapi/protocol/codexUsage';
import {
    CodexResetCreditsSchema, CodexResetOutcomeSchema, CodexResetRpcSchema,
    type CodexResetBank, type CodexResetResult
} from '@hapi/protocol/schemas';
import type { GetAccountRateLimitsResponse } from '@/codex/appServerTypes';
import type { CodexAppServerClient } from '@/codex/codexAppServerClient';
import { normalizeCodexUsageAccount } from './codexUsageAccount';

type ResetClient = Pick<CodexAppServerClient,
    'readAccountRateLimits' | 'readUsageAccount' | 'readUsageConfig' | 'consumeRateLimitReset'>;

function readBank(response: GetAccountRateLimitsResponse, account: CodexUsageAccount, now: number) {
    if (account.mode !== 'oauth') return;
    const parsed = CodexResetCreditsSchema.safeParse(response.rateLimitResetCredits);
    if (!parsed.success) return;
    const { availableCount, credits } = parsed.data;
    // The opaque backend IDs stay local. Bind the selected credit to the
    // identity, balance and expiry shown on the confirmation page.
    const available = (credits ?? []).filter(row => availableCount > 0
        && row.status === 'available' && row.resetType === 'codexRateLimits'
        && (row.expiresAt === null || row.expiresAt * 1000 > now))
        .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.id.localeCompare(b.id))
        .map(({ id, expiresAt }) => ({
            id, expiresAt,
            ref: createHash('sha256').update(JSON.stringify([response.accountId, account.label, availableCount, id, expiresAt])).digest('hex')
        }));
    return { availableCount, available };
}

export function getResetBank(response: GetAccountRateLimitsResponse, account: CodexUsageAccount, now = Date.now()): CodexResetBank | undefined {
    const bank = readBank(response, account, now);
    if (!bank) return;
    return {
        availableCount: bank.availableCount,
        credits: bank.available.map(({ ref, expiresAt }) => ({ ref, expiresAt }))
    };
}

let resetting = false;

export async function redeemCodexReset(
    input: unknown,
    withClient: (action: (client: ResetClient) => Promise<CodexResetResult>) => Promise<CodexResetResult>
): Promise<CodexResetResult> {
    const request = CodexResetRpcSchema.safeParse(input);
    if (!request.success) return { outcome: 'unavailable' };
    if (resetting) return { outcome: 'busy' };
    const { cwd, provider, creditRef, idempotencyKey } = request.data;
    resetting = true;
    let submitted = false;
    try {
        return await withClient(async client => {
            // Never use the five-minute cache to authorize a redemption.
            const [identity, config] = await Promise.all([client.readUsageAccount(), client.readUsageConfig(cwd)]);
            const account = normalizeCodexUsageAccount(identity, config, provider);
            if (account.mode !== 'oauth') return { outcome: 'unavailable' };
            const latest = await client.readAccountRateLimits();
            const bank = readBank(latest, account, Date.now());
            if (!bank) return { outcome: 'unavailable' };
            if (!bank.availableCount) return { outcome: 'noCredit' };
            const next = bank.available[0];
            if (!next || next.ref !== creditRef) return { outcome: 'changed' };
            // Do not let the backend select a replacement if this one expired
            // or was used in another client in the meantime.
            submitted = true;
            const result = await client.consumeRateLimitReset(next.id, idempotencyKey);
            const outcome = CodexResetOutcomeSchema.safeParse(isObject(result) ? result.outcome : null);
            return { outcome: outcome.success ? outcome.data : 'unknown' };
        });
    } catch {
        return { outcome: submitted ? 'unknown' : 'unavailable' };
    } finally {
        resetting = false;
    }
}
