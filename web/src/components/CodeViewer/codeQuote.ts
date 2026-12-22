import type { LocalServiceSource } from '@hapi/protocol/localServices'

// Only a mounted, writable composer in this tab can receive a selection.
const receivers = new Map<string, (quote: string) => void>()

export function listenForCode(id: string, receive: (quote: string) => void) {
    receivers.set(id, receive)
    return () => {
        if (receivers.get(id) === receive) receivers.delete(id)
    }
}

export function quoteCode(source: LocalServiceSource, path: string, start: number, end: number, text: string, commit?: string) {
    const id = source.type === 'native-codex' ? 'codex-native-' + source.sessionId : source.sessionId
    const receive = receivers.get(id)
    if (!receive || !text.trim() || text.length > 12000) return false
    const location = path + ':' + start + (end > start ? '-' + end : '') + (commit ? ' @ ' + commit.slice(0, 10) : '')
    const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(run => run.length + 1)))
    receive([location, fence, text.trimEnd(), fence, ''].join('\n'))
    return true
}
