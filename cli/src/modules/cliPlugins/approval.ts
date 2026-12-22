import type { CliApprovalFailure } from '@hapi/protocol/schemas'
import { CliExecutionError } from './process'

export class ApprovalError extends Error {
    constructor(readonly code: CliApprovalFailure['code'], message: string = code,
        readonly phase?: CliApprovalFailure['phase'], readonly exitCode?: number) {
        super(message)
    }
}

// Only explicitly classified failures cross the settings RPC. Never forward stderr or Error.message.
export function approvalFailure(error: unknown): CliApprovalFailure {
    if (error instanceof ApprovalError) {
        return { code: error.code, phase: error.phase, exitCode: error.exitCode }
    }
    if (error instanceof CliExecutionError) {
        return { code: error.code, phase: 'version', exitCode: error.exitCode }
    }
    return { code: 'UNAVAILABLE' }
}
