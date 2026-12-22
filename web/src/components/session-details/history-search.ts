import { isObject } from '@hapi/protocol'
import { unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol/messages'
import { parseNativeCodexAttachmentPrompt } from '@hapi/protocol/nativeCodexAttachments'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { isCliOutputText } from '@/chat/reducerCliOutput'
import { classifyMarkdownFileLink } from '@/lib/remark-file-path-links'
import type { CodexLocalSessionContextMessage, DecryptedMessage } from '@/types/api'
import type { JumpTarget, SessionDetailSource } from './types'

export type HistorySource = Omit<SessionDetailSource, 'messages' | 'scope'>
export type HistoryFilter = 'all' | 'user' | 'assistant' | 'code' | 'files'
type Position = NonNullable<JumpTarget['historyPosition']>
type Cursor = { kind: 'managed'; position: Position } | { kind: 'native'; before: number }

export type HistoryEntry = JumpTarget & {
    role: 'user' | 'assistant'
    text: string
    files: string[]
}

function recordFiles(content: unknown): string[] {
    if (!isObject(content) || !Array.isArray(content.attachments)) return []
    return content.attachments.flatMap((attachment: unknown) => (
        isObject(attachment) && typeof attachment.filename === 'string' ? [attachment.filename] : []
    ))
}

export function historyEntry(message: DecryptedMessage, kind: HistorySource['kind']): HistoryEntry | null {
    const record = unwrapRoleWrappedRecordEnvelope(message.content)
    if (!record || (record.role !== 'user' && record.role !== 'agent')) return null

    const normalized = normalizeDecryptedMessage(message)
    if (!normalized || normalized.role === 'event' || normalized.isSidechain) return null
    const position = message.seq === null ? undefined : { seq: message.seq, at: message.invokedAt ?? message.createdAt }
    const base = { id: message.id, createdAt: message.createdAt, historyPosition: position }

    if (normalized.role === 'user') {
        const raw = record.content
        if (typeof raw !== 'string' && (!isObject(raw) || raw.type !== 'text' || typeof raw.text !== 'string')) return null
        const parsed = kind === 'native' ? parseNativeCodexAttachmentPrompt(normalized.content.text) : null
        const text = (parsed?.text ?? normalized.content.text).trim()
        if (isCliOutputText(text, normalized.meta)) return null
        const files = [...new Set([
            ...recordFiles(record.content),
            ...(parsed?.attachments.map((attachment) => attachment.filename) ?? [])
        ])]
        return text || files.length > 0 ? { ...base, role: 'user', text, files } : null
    }

    // Do not index generic JSON fallback, internal output, tool calls, reasoning or stderr.
    const raw = record.content
    if (!isObject(raw) || (raw.type !== 'codex' && raw.type !== 'output' && raw.type !== 'text')) return null
    if (raw.type === 'output' && (!isObject(raw.data) || raw.data.type !== 'assistant')) return null
    // Plain assistant text envelopes use the renderer's generic fallback.
    if (raw.type === 'text' && typeof raw.text === 'string') {
        const text = raw.text.trim()
        return text && !isCliOutputText(text, normalized.meta) ? { ...base, role: 'assistant', text, files: [] } : null
    }
    const texts: string[] = []
    const files: string[] = []
    let streamId: string | undefined
    for (const part of normalized.content) {
        if (part.type === 'text' && !isCliOutputText(part.text, normalized.meta)) {
            texts.push(part.text)
            streamId ??= part.streamId
        } else if (part.type === 'generated-image') {
            files.push(part.fileName)
        } else if (part.type === 'codex-review') {
            if (part.review.overallExplanation) texts.push(part.review.overallExplanation)
            for (const finding of part.review.findings) {
                texts.push(finding.title, finding.body)
                if (finding.filePath) files.push(finding.filePath)
            }
        }
    }
    const text = texts.join('\n\n').trim()
    return text || files.length > 0 ? { ...base, role: 'assistant', text, files, streamId } : null
}

function compact(value: string): string {
    return value.replace(/\s+/g, ' ').trim()
}

export function historyPattern(query: string): RegExp {
    return new RegExp(compact(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
}

function codeFragments(text: string): string[] {
    // Collect fenced blocks and inline code, without indexing delimiters/language tags.
    const parts: string[] = []
    const pattern = /^( {0,3})(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:^ {0,3}\2[`~]*[ \t]*$|(?![\s\S]))|(`+)([^`]+?)\4/gm
    for (const found of text.matchAll(pattern)) {
        parts.push(found[3] ?? found[5] ?? '')
    }
    return parts
}

function fileFragments(text: string, workspacePath?: string): string[] {
    const matches = text.match(/(?<=\]\(<)[^>\n]+(?=>\))|[^\s`"'<>()[\]{},;!?]+/gu) ?? []
    return matches.flatMap((candidate) => {
        const path = candidate.replace(/^[：，。；！？、]+|[.：，。；！？、]+$/gu, '')
        if (/^(?:(?:[\w.-]+[\\/])*|\.\/)(?:Makefile|Dockerfile|Gemfile|Jenkinsfile|Procfile|\.env|\.gitignore)$/.test(path)) return [path]
        if (!/[./\\]/.test(path) && !path.startsWith('hapi-file:')) return []
        const file = classifyMarkdownFileLink(path, { workspacePath })
        if (!file) return []
        return file.target.path === path ? [path] : [path, file.target.path]
    })
}

export function matchHistoryEntry(entry: HistoryEntry, pattern: RegExp, filter: HistoryFilter, workspacePath?: string): string | null {
    if ((filter === 'user' || filter === 'assistant') && entry.role !== filter) return null
    const fields = filter === 'code' ? codeFragments(entry.text)
        : filter === 'files' ? [...entry.files, ...fileFragments(entry.text, workspacePath)]
        : [entry.text, ...entry.files]
    for (const field of fields) {
        const text = compact(field)
        const match = pattern.exec(text)
        if (!match) continue
        const start = Math.max(0, match.index - 48)
        const end = Math.min(text.length, Math.max(start + 152, match.index + match[0].length + 24))
        return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
    }
    return null
}

function asDecrypted(message: CodexLocalSessionContextMessage): DecryptedMessage {
    return {
        id: message.id,
        seq: message.position === undefined ? null : message.position + 1,
        localId: null,
        content: message.content,
        createdAt: message.createdAt
    }
}

export type HistoryPage = { messages: DecryptedMessage[]; before: Cursor | null }

function managedBefore(page: { hasMore: boolean; nextBeforeAt: number | null; nextBeforeSeq: number | null }): Cursor | null {
    return page.hasMore && page.nextBeforeAt !== null && page.nextBeforeSeq !== null
        ? { kind: 'managed', position: { at: page.nextBeforeAt, seq: page.nextBeforeSeq } }
        : null
}

function nativeBefore(page: { hasMore: boolean; nextBefore: number | null }): Cursor | null {
    return page.hasMore && page.nextBefore !== null ? { kind: 'native', before: page.nextBefore } : null
}

function nativeMachine(source: HistorySource): string {
    if (!source.machineId) throw new Error('Native history requires a machine')
    return source.machineId
}

export async function readHistoryPage(
    source: HistorySource,
    cursor: Cursor | undefined,
    signal: AbortSignal,
    limit = 100
): Promise<HistoryPage> {
    if (source.kind === 'managed') {
        const position = cursor?.kind === 'managed' ? cursor.position : undefined
        const response = await source.api.getMessages(source.sessionId, { beforeAt: position?.at, beforeSeq: position?.seq, limit, signal })
        const before = managedBefore(response.page)
        if (position && before?.kind === 'managed'
            && (before.position.at > position.at || (before.position.at === position.at && before.position.seq >= position.seq))) {
            throw new Error('Managed history cursor did not advance')
        }
        return { messages: response.messages, before }
    }
    const before = cursor?.kind === 'native' ? cursor.before : undefined
    const response = await source.api.getCodexSessionContext(source.sessionId, nativeMachine(source), { before, limit, signal })
    const next = nativeBefore(response.page)
    if (before !== undefined && next?.kind === 'native' && next.before >= before) {
        throw new Error('Native history cursor did not advance')
    }
    return { messages: response.messages.map(asDecrypted), before: next }
}

const CONTEXT_RADIUS = 20
type Newer = { kind: 'managed'; position: Position } | { kind: 'native'; after: number }

export type HistoryContextWindow = HistoryPage & { after: Newer | null }

export async function readNewerContext(source: HistorySource, cursor: Newer, signal: AbortSignal): Promise<HistoryContextWindow> {
    if (cursor.kind === 'managed') {
        const { at, seq } = cursor.position
        const response = await source.api.getMessages(source.sessionId, {
            afterAt: at, afterSeq: seq, limit: CONTEXT_RADIUS, signal
        })
        const { hasMoreAfter, nextAfterAt, nextAfterSeq } = response.page
        const after = hasMoreAfter && nextAfterAt != null && nextAfterSeq != null
            && (nextAfterAt > at || (nextAfterAt === at && nextAfterSeq > seq))
            ? { kind: 'managed' as const, position: { at: nextAfterAt, seq: nextAfterSeq } }
            : null
        return { messages: response.messages, before: null, after }
    }

    const before = cursor.after + CONTEXT_RADIUS
    const response = await source.api.getCodexSessionContext(source.sessionId, nativeMachine(source), {
        before, limit: CONTEXT_RADIUS, signal
    })
    const messages = response.messages.map(asDecrypted).filter((message) => (message.seq ?? 0) > cursor.after)
    return { messages, before: null, after: nativeAfter(messages, before) }
}

function nativeAfter(messages: readonly DecryptedMessage[], before: number): Newer | null {
    return messages.at(-1)?.seq === before ? { kind: 'native', after: before } : null
}

export async function readHistoryContext(
    source: HistorySource,
    target: JumpTarget,
    signal: AbortSignal
): Promise<HistoryContextWindow> {
    const position = target.historyPosition
    if (source.kind === 'managed' && position) {
        const [older, newer] = await Promise.all([
            readHistoryPage(source, { kind: 'managed', position: { ...position, seq: position.seq + 1 } }, signal, CONTEXT_RADIUS + 1),
            readNewerContext(source, { kind: 'managed', position }, signal)
        ])
        return { messages: [...older.messages, ...newer.messages], before: older.before, after: newer.after }
    }
    if (source.kind === 'native') {
        const prefix = `codex-local:${source.sessionId}:`
        const suffix = target.id.startsWith(prefix) ? target.id.slice(prefix.length) : ''
        const seq = position?.seq ?? (/^\d+$/.test(suffix) ? Number(suffix) + 1 : null)
        if (seq !== null) {
            const end = seq + CONTEXT_RADIUS
            const window = await readHistoryPage(source, { kind: 'native', before: end }, signal, CONTEXT_RADIUS * 2 + 1)
            return { ...window, after: nativeAfter(window.messages, end) }
        }
    }
    return { messages: [], before: null, after: null }
}

export function readOlderContext(source: HistorySource, cursor: Cursor, signal: AbortSignal): Promise<HistoryPage> {
    return readHistoryPage(source, cursor, signal, CONTEXT_RADIUS)
}
