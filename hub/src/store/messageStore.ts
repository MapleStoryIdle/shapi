import type { Database } from 'bun:sqlite'
import type { CodexTurnConfig, ManagedCodexFollowUpRequest, ManagedCodexFollowUpResult } from '@hapi/protocol/schemas'

import type { StoredMessage } from './types'
import {
    addMessage,
    reserveManagedCodexFollowUp,
    settleManagedCodexFollowUp,
    cancelQueuedMessage,
    deleteQueuedMessageById,
    lookupQueuedMessage,
    getLatestMessageCursor,
    getMessages,
    getFirstMessages,
    getDeliverableMessagesAfter,
    getMessagesAfterPosition,
    getMessagesByPosition,
    getUninvokedLocalMessages,
    getMatureScheduledMessages,
    getFutureScheduledStats,
    type FutureScheduledStats,
    countMessages,
    markMessagesInvoked,
    mergeSessionMessages,
    copyMessageToSession as copyStoredMessageToSession,
    getAllMessages,
    iterateSessionMessages,
    findLatestMessage,
    type CancelQueuedMessageResult,
    type LookupQueuedMessageResult,
} from './messages'

export class MessageStore {
    private readonly db: Database

    constructor(db: Database) {
        this.db = db
    }

    addMessage(sessionId: string, content: unknown, localId?: string, scheduledAt?: number | null): StoredMessage {
        return addMessage(this.db, sessionId, content, localId, scheduledAt)
    }

    reserveManagedCodexFollowUp(sessionId: string, request: ManagedCodexFollowUpRequest) {
        return reserveManagedCodexFollowUp(this.db, sessionId, request)
    }

    settleManagedCodexFollowUp(sessionId: string, id: string, status: ManagedCodexFollowUpResult): StoredMessage {
        return settleManagedCodexFollowUp(this.db, sessionId, id, status)
    }

    copyMessageToSession(
        sessionId: string,
        message: Pick<StoredMessage, 'content' | 'createdAt' | 'localId' | 'invokedAt' | 'scheduledAt'>
    ): StoredMessage {
        // 中文注释：重复会话合并时需要保留源消息的时间戳和排队信息，因此走专门的复制入口而不是普通 addMessage。
        return copyStoredMessageToSession(this.db, sessionId, message)
    }

    getAllMessages(sessionId: string): StoredMessage[] {
        return getAllMessages(this.db, sessionId)
    }

    iterateSessionMessages(sessionId: string): Generator<StoredMessage> {
        return iterateSessionMessages(this.db, sessionId)
    }

    findLatestMessage(
        sessionId: string,
        matches: (message: StoredMessage) => boolean,
        order?: 'sequence' | 'position'
    ): StoredMessage | null {
        return findLatestMessage(this.db, sessionId, matches, order)
    }

    getLatestMessageCursor(sessionId: string): Pick<StoredMessage, 'id' | 'seq'> | null {
        return getLatestMessageCursor(this.db, sessionId)
    }

    getMessages(sessionId: string, limit: number = 200): StoredMessage[] {
        return getMessages(this.db, sessionId, limit)
    }

    getFirstMessages(sessionId: string, limit: number = 50): StoredMessage[] {
        return getFirstMessages(this.db, sessionId, limit)
    }

    getDeliverableMessagesAfter(sessionId: string, afterSeq: number, now: number, limit: number = 200): StoredMessage[] {
        return getDeliverableMessagesAfter(this.db, sessionId, afterSeq, now, limit)
    }

    getMessagesByPosition(sessionId: string, limit: number, before?: { at: number; seq: number }): StoredMessage[] {
        return getMessagesByPosition(this.db, sessionId, limit, before)
    }

    getMessagesAfterPosition(sessionId: string, limit: number, after: { at: number; seq: number }): StoredMessage[] {
        return getMessagesAfterPosition(this.db, sessionId, limit, after)
    }

    getUninvokedLocalMessages(sessionId: string): StoredMessage[] {
        return getUninvokedLocalMessages(this.db, sessionId)
    }

    getMatureScheduledMessages(beforeTime: number): StoredMessage[] {
        return getMatureScheduledMessages(this.db, beforeTime)
    }

    getFutureScheduledStats(sessionIds: string[], now: number = Date.now()): Map<string, FutureScheduledStats> {
        return getFutureScheduledStats(this.db, sessionIds, now)
    }

    countMessages(sessionId: string): number {
        return countMessages(this.db, sessionId)
    }

    cancelQueuedMessage(sessionId: string, messageId: string): CancelQueuedMessageResult {
        return cancelQueuedMessage(this.db, sessionId, messageId)
    }

    lookupQueuedMessage(sessionId: string, messageId: string): LookupQueuedMessageResult {
        return lookupQueuedMessage(this.db, sessionId, messageId)
    }

    deleteQueuedMessageById(sessionId: string, messageId: string): void {
        deleteQueuedMessageById(this.db, sessionId, messageId)
    }

    markMessagesInvoked(sessionId: string, localIds: string[], invokedAt: number, codexTurnConfig?: CodexTurnConfig): CodexTurnConfig | null {
        return markMessagesInvoked(this.db, sessionId, localIds, invokedAt, codexTurnConfig)
    }

    mergeSessionMessages(fromSessionId: string, toSessionId: string): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
        return mergeSessionMessages(this.db, fromSessionId, toSessionId)
    }
}
