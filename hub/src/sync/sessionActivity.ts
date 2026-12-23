import { AGENT_MESSAGE_PAYLOAD_TYPE, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol'

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function hasHumanTextContent(content: unknown): boolean {
    if (typeof content === 'string') {
        return content.trim().length > 0
    }

    if (Array.isArray(content)) {
        return content.some((block) => {
            const record = asRecord(block)
            return record?.type === 'text'
                && typeof record.text === 'string'
                && record.text.trim().length > 0
        })
    }

    const record = asRecord(content)
    return record?.type === 'text'
        && typeof record.text === 'string'
        && record.text.trim().length > 0
}

function isReadyEventContent(content: unknown): boolean {
    const record = asRecord(content)
    if (record?.type !== 'event') {
        return false
    }

    const data = asRecord(record.data)
    return data?.type === 'ready'
}

function isGeneratedImageContent(content: unknown): boolean {
    const record = asRecord(content)
    if (record?.type !== AGENT_MESSAGE_PAYLOAD_TYPE) {
        return false
    }

    const data = asRecord(record.data)
    return data?.type === 'generated-image'
}

export function shouldRecordSessionActivity(content: unknown): boolean {
    const message = unwrapRoleWrappedRecordEnvelope(content)
    if (!message) {
        return false
    }

    if (message.role === 'user') {
        return hasHumanTextContent(message.content)
    }

    if (message.role !== 'agent') {
        return false
    }

    return isReadyEventContent(message.content) || isGeneratedImageContent(message.content)
}

// Imported transcripts can end with a final reply and no CLI ready event.
// Do not count reconnect, mode switch, tool or streaming events as a new turn.
export function isConversationMessage(content: unknown): boolean {
    if (shouldRecordSessionActivity(content)) return true
    const message = unwrapRoleWrappedRecordEnvelope(content)
    if (message?.role !== 'agent') return false
    const payload = asRecord(message.content)
    if (payload?.type === AGENT_MESSAGE_PAYLOAD_TYPE) return asRecord(payload.data)?.type === 'message'
    return hasHumanTextContent(message.content)
}
