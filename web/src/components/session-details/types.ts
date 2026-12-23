import type { ApiClient } from '@/api/client'
import type { DecryptedMessage } from '@/types/api'
import type { SessionHeaderDetail } from '../SessionHeader'

export type SessionIdentity = {
    title: string
    details: readonly SessionHeaderDetail[]
    onRename?: () => void
}

export type SessionDetailSource = {
    api: ApiClient
    sessionId: string
    machineId?: string
    kind: 'managed' | 'native'
    messages: readonly DecryptedMessage[]
    scope: string
    path?: string
}

export type { SessionMessageJumpTarget as JumpTarget } from '@hapi/protocol/schemas'
