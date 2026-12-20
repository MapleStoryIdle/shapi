import { RpcHandlerManager } from "@/api/rpc/RpcHandlerManager";
import { logger } from "@/lib";
import { RPC_METHODS } from '@hapi/protocol/rpcMethods';

interface KillSessionRequest {
    // No parameters needed
}

interface KillSessionResponse {
    success: boolean;
    message: string;
}

/** KillSession is the explicit archive action; process signals only stop it. */
export interface KillSessionLifecycle {
    cleanupAndExit: () => Promise<void>;
    requestArchive: (reason: string) => void;
}

export function registerKillSessionHandler(
    rpcHandlerManager: RpcHandlerManager,
    lifecycleOrCleanup: KillSessionLifecycle | (() => Promise<void>)
) {
    const lifecycle = typeof lifecycleOrCleanup === 'function'
        ? { cleanupAndExit: lifecycleOrCleanup }
        : lifecycleOrCleanup;

    rpcHandlerManager.registerHandler<KillSessionRequest, KillSessionResponse>(RPC_METHODS.KillSession, async () => {
        logger.debug('Kill session request received');

        if ('requestArchive' in lifecycle) lifecycle.requestArchive('User terminated');

        // This will start the cleanup process
        void lifecycle.cleanupAndExit();

        // We should still be able to respond to the client, though they
        // should optimistically assume the session is dead.
        return {
            success: true,
            message: 'Killing SHAPI CLI process'
        };
    });
}
