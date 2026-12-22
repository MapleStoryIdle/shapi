import type { SessionEndReason } from '@hapi/protocol'
import { RPC_METHODS } from '@hapi/protocol/rpcMethods'

type RpcHandlerManagerLike = {
    registerHandler<TRequest = unknown, TResponse = unknown>(
        method: string,
        handler: (params: TRequest) => Promise<TResponse> | TResponse
    ): void
}

type LocalHandoffLifecycle = {
    setSessionEndReason: (reason: SessionEndReason) => void
    cleanupAndExit: (codeOverride?: number) => Promise<void>
}

type HandoffRequest = {
    /**
     * `local-terminal` is the historical `shapi resume` path.  `external`
     * intentionally only releases the runner process; it never attempts to
     * launch or drive another program.
     */
    destination?: 'local-terminal' | 'external' | 'hibernate'
}

type LocalHandoffOptions = {
    /** A string is a definite local refusal. */
    canHibernate?: () => boolean
    canReleaseControl?: () => string | null
}

export function registerLocalHandoffHandler(
    rpcHandlerManager: RpcHandlerManagerLike,
    lifecycle: LocalHandoffLifecycle,
    options?: LocalHandoffOptions
): void {
    rpcHandlerManager.registerHandler<HandoffRequest>(RPC_METHODS.HandoffLocal, (request) => {
        if (request?.destination === 'hibernate' && !options?.canHibernate?.()) {
            return { ok: false, error: 'Session is no longer parked' }
        }
        if (request?.destination === 'external' || request?.destination === 'hibernate') {
            const refusal = options?.canReleaseControl?.()
            if (refusal) return { ok: false, error: refusal }
        }
        lifecycle.setSessionEndReason('handoff')
        setImmediate(() => {
            void lifecycle.cleanupAndExit(0)
        })
        return { ok: true }
    })
}
