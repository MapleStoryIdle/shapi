import type { ApiSessionClient } from '@/api/apiSession'
import type { SessionEndReason } from '@hapi/protocol'
import { logger } from '@/ui/logger'
import { restoreTerminalState } from '@/ui/terminalState'

type RunnerLifecycleOptions = {
    session: ApiSessionClient
    logTag: string
    stopKeepAlive?: () => void
    onBeforeClose?: () => Promise<void> | void
    onAfterClose?: () => Promise<void> | void
}

export type RunnerLifecycle = {
    setExitCode: (code: number) => void
    requestArchive: (reason: string) => void
    setSessionEndReason: (reason: SessionEndReason) => void
    hasExplicitSessionEndReason: () => boolean
    markCrash: (error: unknown) => void
    cleanup: () => Promise<void>
    cleanupAndExit: (codeOverride?: number) => Promise<void>
    registerProcessHandlers: () => void
}

export function createRunnerLifecycle(options: RunnerLifecycleOptions): RunnerLifecycle {
    let exitCode = 0
    // Process shutdown does not express archive intent. Only an explicit
    // archive request may hide the session from the list.
    let archiveReason: string | null = null
    let sessionEndReason: SessionEndReason = 'terminated'
    let sessionEndReasonExplicit = false
    let cleanupStarted = false
    let cleanupPromise: Promise<void> | null = null

    const logPrefix = `[${options.logTag}]`

    const endAndClose = async () => {
        options.session.updateMetadata((currentMetadata) => {
            const archiveRequested = archiveReason !== null
            // The Hub may have already persisted an explicit archive while
            // the process was stopping. A late shutdown must not undo it.
            if (!archiveRequested && currentMetadata.lifecycleState === 'archived') {
                return currentMetadata
            }
            const next = {
                ...currentMetadata,
                lifecycleState: archiveRequested ? 'archived' : 'stopped',
                lifecycleStateSince: Date.now()
            }
            if (archiveReason !== null) {
                next.archivedBy = 'cli'
                next.archiveReason = archiveReason
            } else {
                delete next.archivedBy
                delete next.archiveReason
            }
            return next
        })

        options.session.sendSessionDeath(sessionEndReason)
        await options.session.flush()
        await options.session.close()
    }

    const cleanup = async () => {
        if (cleanupPromise) {
            return cleanupPromise
        }

        cleanupStarted = true
        cleanupPromise = (async () => {
            logger.debug(`${logPrefix} Cleanup start`)
            restoreTerminalState()

            try {
                options.stopKeepAlive?.()
                await options.onBeforeClose?.()
                await endAndClose()
                logger.debug(`${logPrefix} Cleanup complete`)
            } finally {
                try {
                    await options.onAfterClose?.()
                } catch (error) {
                    logger.debug(`${logPrefix} Error during post-cleanup:`, error)
                }
            }
        })()

        return cleanupPromise
    }

    const cleanupAndExit = async (codeOverride?: number) => {
        if (codeOverride !== undefined) {
            exitCode = codeOverride
        }

        try {
            await cleanup()
            process.exit(exitCode)
        } catch (error) {
            logger.debug(`${logPrefix} Error during cleanup:`, error)
            process.exit(1)
        }
    }

    const setExitCode = (code: number) => {
        exitCode = code
    }

    const requestArchive = (reason: string) => {
        archiveReason = reason
    }

    const setSessionEndReason = (reason: SessionEndReason) => {
        sessionEndReason = reason
        sessionEndReasonExplicit = true
    }

    const hasExplicitSessionEndReason = () => sessionEndReasonExplicit

    const markCrash = (error: unknown) => {
        logger.debug(`${logPrefix} Unhandled error:`, error)
        exitCode = 1
        sessionEndReason = 'error'
    }

    const registerProcessHandlers = () => {
        // Restarts, account switches and terminal exits stop the process;
        // they must leave the conversation available for resumption.
        process.on('SIGTERM', () => {
            void cleanupAndExit()
        })

        process.on('SIGINT', () => {
            void cleanupAndExit()
        })

        process.on('uncaughtException', (error) => {
            markCrash(error)
            void cleanupAndExit(1)
        })

        process.on('unhandledRejection', (reason) => {
            markCrash(reason)
            void cleanupAndExit(1)
        })
    }

    return {
        setExitCode,
        requestArchive,
        setSessionEndReason,
        hasExplicitSessionEndReason,
        markCrash,
        cleanup,
        cleanupAndExit,
        registerProcessHandlers
    }
}

export function setControlledByUser(session: ApiSessionClient, mode: 'local' | 'remote'): void {
    session.updateAgentState((currentState) => ({
        ...currentState,
        controlledByUser: mode === 'local'
    }))
}

export function createModeChangeHandler(session: ApiSessionClient): (mode: 'local' | 'remote') => void {
    return (mode) => {
        session.sendSessionEvent({ type: 'switch', mode })
        setControlledByUser(session, mode)
    }
}
