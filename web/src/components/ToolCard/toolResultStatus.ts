import { isObject } from '@hapi/protocol'
import type { ToolCallBlock } from '@/chat/types'

const failureStates = new Set(['failed', 'failure', 'error', 'denied', 'canceled', 'cancelled', 'aborted', 'rejected'])

export function hasFailedToolResult(block: ToolCallBlock): boolean {
    const { state, result } = block.tool
    if (state === 'error') return true
    if (state !== 'completed') return false
    if (isObject(result)) {
        const exitCode = result.exit_code ?? result.exitCode
        return result.success === false || Boolean(result.is_error || result.isError || result.error)
            || (typeof result.status === 'string' && failureStates.has(result.status.trim().toLowerCase()))
            || (exitCode != null && Number(exitCode) !== 0)
    }
    return result === false || (typeof result === 'string' && /^(?:error|failed|failure|permission denied|access denied)(?:[:\s]|$)/i.test(result.trim()))
}

export function hasSuccessfulResult(block: ToolCallBlock): boolean {
    const { state, result, permission } = block.tool
    return state === 'completed' && result != null && (!permission || permission.status === 'approved')
        && !hasFailedToolResult(block)
}
