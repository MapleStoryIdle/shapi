const sessionImageLoadTails = new Map<string, Promise<void>>()

export function queueSessionImageLoad<T>(sessionKey: string, load: () => Promise<T>): Promise<T> {
    const previous = sessionImageLoadTails.get(sessionKey) ?? Promise.resolve()
    const result = previous.then(load)
    const settled = result.then(() => undefined, () => undefined)
    sessionImageLoadTails.set(sessionKey, settled)
    void settled.then(() => {
        if (sessionImageLoadTails.get(sessionKey) === settled) sessionImageLoadTails.delete(sessionKey)
    })
    return result
}
