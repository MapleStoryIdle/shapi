import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
    DwsBriefRequestSchema,
    DwsBriefResultSchema,
    DwsDocumentReadRequestSchema,
    DwsDocumentReadResultSchema,
    type DwsBriefResult,
    type DwsDocumentReadResult
} from '@hapi/protocol/schemas'

type Row = Record<string, unknown>
type Item = DwsBriefResult['items'][number]
type Query = [Item['kind'], string[]]
type Execute = (args: string[]) => Promise<unknown>
const run = promisify(execFile)
const dayMs = 86400000

async function query(args: string[]): Promise<unknown> {
    const local = join(homedir(), '.local/bin/dws')
    const { stdout } = await run(existsSync(local) ? local : 'dws', [...args, '--timeout', '10', '-f', 'json'],
        { timeout: 17000, maxBuffer: args[0] === 'doc' && args[1] === 'read' ? 8_000_000 : 2_000_000, windowsHide: true })
    return JSON.parse(stdout)
}

function obj(value: unknown): Row {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function documentText(value: unknown, depth = 0): string | undefined {
    if (depth > 8) return undefined
    if (typeof value === 'string') return value
    if (Array.isArray(value)) {
        const parts = value.map(item => documentText(item, depth + 1)).filter((item): item is string => item !== undefined)
        return parts.length ? parts.join('\n') : undefined
    }
    const row = obj(value)
    for (const key of ['markdown', 'content', 'text', 'body', 'documentContent', 'contentText', 'plainText', 'value']) {
        if (!(key in row)) continue
        const text = documentText(row[key], depth + 1)
        if (text !== undefined) return text
    }
    return undefined
}

function documentField(value: unknown, keys: string[], depth = 0): string | undefined {
    if (depth > 8) return undefined
    if (typeof value === 'string') return keys.includes('content') ? value.trim() || undefined : undefined
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = documentField(item, keys, depth + 1)
            if (found !== undefined) return found
        }
        return undefined
    }
    const row = obj(value)
    for (const key of keys) {
        const found = row[key]
        if (typeof found === 'string' && found.trim()) return found.trim()
        if (found && typeof found === 'object') {
            const nested = documentText(found)
            if (nested !== undefined && nested.trim()) return nested.trim()
        }
    }
    for (const key of ['result', 'data', 'document', 'doc', 'node', 'file']) {
        if (key in row) {
            const found = documentField(row[key], keys, depth + 1)
            if (found !== undefined) return found
        }
    }
    return undefined
}

function documentError(value: unknown): boolean {
    const row = obj(value)
    if (row.error !== undefined || row.ok === false || row.success === false) return true
    return ['result', 'data', 'document', 'doc', 'node'].some(key => key in row && documentError(row[key]))
}

function readDocumentFields(value: unknown) {
    if (typeof value === 'string') return { content: value }
    const content = documentField(value, ['markdown', 'content', 'text', 'body', 'documentContent', 'contentText', 'plainText'])
    const title = documentField(value, ['title', 'name', 'docName', 'nodeName', 'fileName'])
    return { content, title }
}

function first(row: Row, ...keys: string[]) {
    for (const key of keys) {
        const v = row[key]
        if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v).trim()
    }
    return ''
}

function time(row: Row, ...fields: string[]) {
    const text = first(row, ...fields)
    // DWS IM prints a wall clock without an offset. The brief uses Beijing days.
    const stamp = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text)
        ? text.replace(' ', 'T') + '+08:00' : text
    const n = Number(text) || Date.parse(stamp)
    return Number.isFinite(n) && n > 0 ? Math.trunc(n < 1e11 ? n * 1000 : n) : undefined
}

function validId(id: string) {
    return /^[\w.@+=/-]{1,200}$/.test(id) && !id.startsWith('-')
}

async function currentIdentity(execute: typeof query) {
    const self = obj(await execute(['contact', 'user', 'get-self']))
    if (self.success === false || self.ok === false || self.error) return
    const root = self.result ?? self.data ?? self
    const identities = (Array.isArray(root) ? root : [root]).map(value => {
        const row = obj(value)
        const user = obj(row.orgEmployeeModel ?? row.user ?? row.profile ?? row)
        const corp = first(user, 'corpId')
        const uid = first(user, 'userId')
        const id = first(user, 'openDingTalkId') || uid
        if (!validId(id) || (corp && (!validId(corp) || !validId(uid)))) return
        return { id, profile: corp ? corp + ':' + uid : '' }
    })
    if (identities.length <= 1) return identities[0]
    // Never combine memberships or assume the first organization is active.
    const profiles = obj(await execute(['profile', 'list']))
    if (profiles.success === false || profiles.error || profiles.ok === false) return
    const current = first(profiles, 'currentProfile')
    const matches = identities.filter(identity => identity?.profile && identity.profile === current)
    return matches.length === 1 ? matches[0] : undefined
}

function policyDenied(error: unknown) {
    const row = obj(error)
    return [row.stdout, row.stderr, row.code, row.message].some(value =>
        typeof value === 'string' && value.includes('PAT_ORG_POLICY_DENIED'))
}

function unpack(value: unknown) {
    let partial = false
    function rows(input: unknown, depth = 0): Row[] {
        if (depth > 6) throw Error()
        if (Array.isArray(input)) return input.map(obj)
        const r = obj(input)
        if (r.error || r.ok === false || r.success === false) throw Error()
        if (r.complete === false || r.partial || r.hasMore || r.truncated || (Array.isArray(r.failures) && r.failures.length)) partial = true
        if (Array.isArray(r.conversationMessagesList)) {
            return r.conversationMessagesList.flatMap(c => rows(obj(c).messages, depth + 1))
        }
        for (const k of ['messages', 'documents', 'todos', 'tasks', 'todoCards', 'taskList', 'todoList', 'files', 'nodes',
            'recentList', 'items', 'list', 'records', 'result', 'data']) {
            if (r[k] && typeof r[k] === 'object') return rows(r[k], depth + 1)
        }
        throw Error()
    }
    return { rows: rows(value), partial }
}

function excerpt(r: Row) {
    const data = { ...obj(r.node), ...obj(r.file), ...obj(r.task), ...r }
    let text = first(data, 'subject', 'title', 'name', 'docName', 'fileName', 'nodeName', 'text', 'msgText', 'displayText', 'summary', 'preview', 'messageText')
        || first(obj(data.content), 'text', 'content', 'title') || first(obj(data.messageContent), 'text', 'content')
        || first(data, 'content', 'messageContent')
    if (/^\{/.test(text)) {
        try {
            const body = obj(JSON.parse(text))
            text = first(body, 'text', 'content', 'title') || first(obj(body.text), 'content')
        } catch { return '' }
    }
    if (/^[{[]/.test(text)) return ''
    return text.replace(/<[^>]*>|https?:\/\/\S+|\b(?:sk-|dingtalk:|Bearer\s+)\S+|(?:密钥|密码|验证码|token|secret|password)\s*[:=：]?\s*\S+/gi, '…')
        .replace(/[\w-]{28,}|\d{6,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 180)
}

// The RPC never accepts a command, path, account id or free-form search expression.
export async function readDwsBrief(raw: unknown, execute: Execute = query, now = Date.now()): Promise<DwsBriefResult> {
    const failed: DwsBriefResult = { state: 'unavailable', items: [] }
    const input = DwsBriefRequestSchema.safeParse(raw)
    if (!input.success) return failed
    const from = Date.parse(input.data.day + 'T00:00:00+08:00')
    const to = from + dayMs
    if (to > now || now - to > dayMs * 2) return failed
    try {
        const identity = await currentIdentity(execute)
        if (!identity) return failed
        if (input.data.probe) return { state: 'ok', items: [] }
        const { id, profile } = identity

        const msg = ['chat', '+search-msg', '--start', new Date(from).toISOString(), '--end', new Date(to).toISOString(),
            '--page-all', '--page-limit', '3', '--limit', '50', '--no-enrich']
        const doc = ['doc', '+search', '--with-metadata', '--page-all', '--max-pages', '3', '--limit', '30']
        const todo = ['todo', '+get-my-tasks', '--all', '--max-pages', '4', '--status']
        const queries: Query[] = [
            ['todo', [...todo, 'false']], ['done', [...todo, 'true']],
            ['sent', [...msg, '--senders', id]], ['at', [...msg, '--at-me']],
            ['direct', [...msg, '--conversation-type', 'p2p']],
            ['doc', [...doc, '--creator-uids', id, '--created-from', String(from), '--created-to', String(to - 1)]],
            ['doc', ['drive', '+recent', '--operate-type', '1', '--page-all', '--max-pages', '3']],
            ['doc', [...doc, '--mentioned-uids', id]]
        ]
        const items: Item[] = []
        const seen = new Set<string>()
        let successes = 0
        let partial = false
        let todoRestricted = false
        for (let i = 0; i < queries.length; i += 3) {
            const pages = await Promise.all(queries.slice(i, i + 3).map(async ([kind, args]) => {
                try {
                    const data = await execute(profile ? [...args, '--profile', profile] : args)
                    return { ...unpack(data), kind, args }
                } catch (error) {
                    if (args[0] === 'todo' && policyDenied(error)) todoRestricted = true
                    return null
                }
            }))
            for (const page of pages) {
                if (!page) continue
                successes++
                partial ||= page.partial
                const { kind, args } = page
                // Keep room for every source without dropping messages 41–50 of the first IM page.
                const limit = args[0] === 'chat' ? 60 : 40
                let count = 0
                for (const raw of page.rows) {
                    const r = { ...obj(raw.metadata), ...obj(raw.task), ...obj(raw.node), ...obj(raw.todo), ...raw }
                    const at = kind === 'done'
                        ? time(r, 'finishTime', 'finishedTime', 'actualFinishTime', 'completedTime', 'completeTime', 'finishDate', 'finishedAt', 'completedDate', 'gmtFinished', 'completedAt', 'doneTime')
                        : kind === 'doc' && args.includes('--creator-uids')
                            ? time(r, 'createTime', 'createdTime', 'createdAt', 'gmtCreate')
                            : time(r, 'operateTime', 'accessTime', 'sendTime', 'sendTimeMillis', 'sentAt', 'timestamp', 'msgTime', 'messageTime', 'sendTimeStamp', 'createdTime', 'modifiedTime', 'lastEditTime',
                                'modifiedAt', 'lastModifiedTime', 'updatedAt', 'updateTime', 'gmtModified', 'createTime', 'createdAt', 'gmtCreate', 'time')
                    if (kind !== 'todo' && !at) { partial = true; continue }
                    if (kind !== 'todo' && at && (at < from || at >= to)) continue
                    if (kind === 'todo' && (r.done === true || r.status === true)) continue
                    const text = excerpt(r)
                    if (!text) { partial = true; continue }
                    const key = (kind === 'doc' || kind === 'todo' || kind === 'done' ? kind : 'msg')
                        + ':' + (first(r, 'messageId', 'msgId', 'nodeId', 'taskId', 'id') || text)
                    if (seen.has(key)) continue
                    if (count >= limit || items.length >= 240) { partial = true; break }
                    seen.add(key)
                    count++
                    items.push({ kind, text, at, due: kind === 'todo' ? time(r, 'dueTime', 'dueDate', 'planFinishTime', 'dueAt') : undefined })
                }
            }
        }
        if (!successes) return failed
        return DwsBriefResultSchema.parse({
            state: partial || successes !== queries.length ? 'partial' : 'ok',
            items, todoRestricted: todoRestricted || undefined
        })
    } catch { return failed }
}

// Read one DingTalk document through the already logged-in local DWS CLI.
// Passwords are passed only to the child process and never included in results.
export async function readDwsDocument(raw: unknown, execute: Execute = query): Promise<DwsDocumentReadResult> {
    const input = DwsDocumentReadRequestSchema.safeParse(raw)
    const url = input.success ? input.data.url : undefined
    const failed = (): DwsDocumentReadResult => DwsDocumentReadResultSchema.parse({ state: 'unavailable', url })
    if (!input.success) return failed()
    try {
        const identity = await currentIdentity(execute)
        if (!identity) return failed()
        const args = ['doc', 'read', '--node', input.data.url, '--content-format', 'markdown']
        if (input.data.password) args.push('--password', input.data.password)
        const data = await execute(identity.profile ? [...args, '--profile', identity.profile] : args)
        if (documentError(data)) return failed()
        const fields = readDocumentFields(data)
        const content = fields.content
        if (content === undefined && fields.title === undefined) return DwsDocumentReadResultSchema.parse({ state: 'ok', url: input.data.url })
        const clipped = content !== undefined && content.length > 1_900_000
        return DwsDocumentReadResultSchema.parse({
            state: clipped ? 'partial' : 'ok',
            url: input.data.url,
            title: fields.title?.slice(0, 512),
            content: content === undefined ? undefined : content.slice(0, 1_900_000)
        })
    } catch {
        return failed()
    }
}
