import type { ApiClient } from '@/api/client'
import { isWorkbenchSource } from '@/lib/workbench'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { reduceChatBlocks } from '@/chat/reducer'
import type { ChatBlock, NormalizedMessage } from '@/chat/types'
import type { CodexLocalSessionSummary, SessionSummary } from '@/types/api'
import { isAgentTool, readChanges, resolveSessionFilePath } from './sessionFileEvents'

export type FilePeer = { id: string; title: string; native: boolean; since?: number }
export type Scope = { root: string; machineId: string; managedId?: string; nativeId?: string; workbenchSource?: boolean }

// A git diff belongs to the checkout, not to the agent that inspected it.
export function turnWrites(blocks: readonly ChatBlock[], root: string, since = 0) {
    const paths = new Map<string, string>()
    const overlaps = new Set<string>()
    const seen = new Set<string>()
    const visit = (block: ChatBlock, owner: string) => {
        if (block.kind !== 'tool-call' || seen.has(block.id)) return
        seen.add(block.id)
        if (block.createdAt >= since && ['CodexPatch', 'apply_patch', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(block.tool.name)) {
            for (const change of readChanges(block, root)) {
                for (const path of [change.path, change.from]) {
                    if (!path || /^(?:\.\.(?:\/|$)|\/|[a-z]:\/)/i.test(path)) continue
                    if (paths.has(path) && paths.get(path) !== owner) overlaps.add(path)
                    paths.set(path, owner)
                }
            }
        }
        const childOwner = isAgentTool(block) ? block.id : owner
        for (const child of block.children) visit(child, childOwner)
    }
    const start = blocks.findLastIndex(block => block.kind === 'user-text')
    for (let i = Math.max(0, start + 1); i < blocks.length; i++) visit(blocks[i], 'main')
    return { files: [...paths.keys()], overlaps: [...overlaps], turn: blocks[start]?.id }
}

export function activePeers(scope: Scope, managed: SessionSummary[], native: CodexLocalSessionSummary[]): FilePeer[] {
    const root = resolveSessionFilePath(scope.root)
    const owned = new Set<string>()
    const managedIds = new Set<string>()
    const peers: FilePeer[] = []
    for (const session of managed) {
        const meta = session.metadata
        if (meta?.machineId !== scope.machineId || !meta.path || resolveSessionFilePath(meta.path) !== root) continue
        if (session.id === scope.managedId || meta.agentSessionId && meta.agentSessionId === scope.nativeId) continue
        if (!session.active || !(session.thinking || session.backgroundTaskCount) || meta.controlOwner === 'external') continue
        if (meta.agentSessionId) owned.add(meta.agentSessionId)
        managedIds.add(session.id)
        // WorkChat already watches managed Codex pairs via Hub, including
        // coordination actions. Don't fetch their transcripts or warn twice.
        if (scope.workbenchSource && isWorkbenchSource(session)) continue
        peers.push({ id: session.id, title: meta.name || session.id.slice(0, 8), native: false, since: session.thinkingStartedAt })
    }
    for (const session of native) {
        if (session.runState !== 'processing' || !session.cwd || resolveSessionFilePath(session.cwd) !== root) continue
        if (session.id === scope.nativeId || owned.has(session.id)
            || session.managedSessionId && (session.managedSessionId === scope.managedId || managedIds.has(session.managedSessionId))) continue
        peers.push({ id: session.id, title: session.title, native: true, since: session.runStartedAt })
    }
    return peers.sort((a, b) => (b.since ?? 0) - (a.since ?? 0)).slice(0, 6)
}

export type Overlap = { peer: string; path: string }
export async function checkPeers(api: ApiClient, scope: Scope, signal: AbortSignal, cachedSessions?: SessionSummary[]): Promise<Overlap[]> {
    const [managed, native] = await Promise.all([
        cachedSessions ?? api.getSessions().then(res => res.sessions).catch(() => []),
        api.getCodexSessions({ machineId: scope.machineId, limit: 50 }).then(res => res.sessions).catch(() => [])
    ])
    const peers = activePeers(scope, managed, native)
    const hits: Overlap[] = []
    // Read only bounded tails from active peers, two at a time. Never retain
    // transcript text, or send one session's data to another agent.
    for (let i = 0; i < peers.length && !signal.aborted; i += 2) {
        await Promise.allSettled(peers.slice(i, i + 2).map(async peer => {
            const options = { limit: 60, signal }
            const messages = peer.native
                ? (await api.getCodexSessionContext(peer.id, scope.machineId, options)).messages.map(m => ({
                    id: m.id, localId: null, seq: (m.position ?? m.createdAt) + 1, createdAt: m.createdAt, content: m.content
                }))
                : (await api.getMessages(peer.id, options)).messages
            if (signal.aborted) return
            const normalized = messages.map(normalizeDecryptedMessage).filter((m): m is NormalizedMessage => m !== null)
            const { blocks } = reduceChatBlocks(normalized, null)
            const recent = blocks.some(b => b.kind === 'user-text') ? 0 : peer.since ?? Date.now() - 120_000
            for (const path of turnWrites(blocks, scope.root, recent).files) {
                hits.push({ path, peer: peer.title })
            }
        }))
    }
    return hits.sort((a, b) => a.path.localeCompare(b.path) || a.peer.localeCompare(b.peer))
}
