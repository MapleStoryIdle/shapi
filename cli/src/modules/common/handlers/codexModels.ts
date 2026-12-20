import { logger } from '@/ui/logger';
import { getCodexUsageAccount } from '../codexUsageAccount';
import { redeemCodexReset } from '../codexResetBank';
import type { CodexResetResult, CodexResetRpc } from '@hapi/protocol/schemas';
import { RPC_METHODS } from '@hapi/protocol/rpcMethods';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import {
    listCodexModels,
    type ListCodexModelsRequest,
    type ListCodexModelsResponse
} from '../codexModels';
import {
    getCodexSubscriptionLimits, invalidateCodexSubscriptionLimits, withLimitsClient,
    type GetCodexSubscriptionLimitsRequest,
    type GetCodexSubscriptionLimitsResponse
} from '../codexSubscriptionLimits';
import { getErrorMessage, rpcError } from '../rpcResponses';

export function registerCodexModelHandlers(rpcHandlerManager: RpcHandlerManager): void {
    rpcHandlerManager.registerHandler<ListCodexModelsRequest, ListCodexModelsResponse>(RPC_METHODS.ListCodexModels, async (data) => {
        logger.debug('List Codex models request');

        try {
            const models = await listCodexModels(data?.includeHidden === true);
            return { success: true, models };
        } catch (error) {
            logger.debug('Failed to list Codex models:', error);
            return rpcError(getErrorMessage(error, 'Failed to list Codex models'));
        }
    });

    rpcHandlerManager.registerHandler<CodexResetRpc, CodexResetResult>(RPC_METHODS.ConsumeCodexReset, async data => {
        const result = await redeemCodexReset(data, withLimitsClient);
        invalidateCodexSubscriptionLimits();
        return result;
    });

    rpcHandlerManager.registerHandler<GetCodexSubscriptionLimitsRequest, GetCodexSubscriptionLimitsResponse>(
        RPC_METHODS.GetCodexSubscriptionLimits,
        async (data) => {
            logger.debug('Get Codex subscription limits request');

            const account = await getCodexUsageAccount(data?.cwd, data?.provider, data?.refresh === true);
            if (account.mode === 'api') return { success: true, account };
            try {
                const limits = await getCodexSubscriptionLimits(data?.model, account, data?.refresh === true);
                return { success: true, account, limits };
            } catch (error) {
                logger.debug('Failed to read Codex subscription limits:', error);
                return rpcError('Failed to read Codex subscription limits', { account });
            }
        }
    );
}
