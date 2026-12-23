export type AsyncQuestionSteer = {
    threadId: string
    expectedTurnId: string
    clientUserMessageId: string
    input: [{ type: 'text'; text: string; text_elements: [] }]
}

/** Only known pre-delivery rejections permit fallback to a new queued message.
 * An internal server error, broken connection or timeout is not a negative ACK. */
export function isKnownSteerRejection(error: unknown): boolean {
    if (!(error instanceof Error)) return false
    const code = 'code' in error ? error.code : undefined
    return code === -32601 || code === -32602
        || (code === -32600 && /^(?:no active turn to steer|expected active turn id |cannot steer a (?:review|compact) turn)/i.test(error.message))
}
