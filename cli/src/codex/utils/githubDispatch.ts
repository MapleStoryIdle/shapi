import { constants, closeSync, fstatSync, openSync, readSync, realpathSync, watch, type FSWatcher } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import { isObject } from '@hapi/protocol'
import { getCodexSessionIdFromTranscriptFilePath } from '@hapi/protocol/codexTranscript'
import { parseGithubRunLink, type GithubRunLink } from '@hapi/protocol/schemas'
import { getCodexHomePath } from '../codexHome'

const MAX_BYTES = 64 * 1024
const MAX_AGE = 15 * 60_000
type Pending = { startedAt: number; project?: string; stdoutOnly: boolean }
type Report = (link: GithubRunLink, startedAt: number) => void

// Only a single literal invocation returning that command's result. Never execute
// JavaScript, or accept links printed by a second command or a branch of a script.
function dispatch(input: unknown, startedAt: number): Pending | null {
    if (typeof input !== 'string' || input.length > 8192) return null
    const source = input.trim().replace(/^\/\/ @exec: [^\n]*\n/, '').trim()
    const match = /^text\(\s*(\(?)await\s+tools\.exec_command\(\s*\{\s*(?:cmd|"cmd"|'cmd')\s*:\s*(["'`])([\w./:=@+ -]+)\2\s*(?:,\s*(?:yield_time_ms|max_output_tokens)\s*:\s*\d+\s*){0,2},?\s*\}\s*\)\s*(\)\.output)?\s*\);?$/.exec(source)
    if (!match || Boolean(match[1]) !== Boolean(match[4])) return null
    const cmd = match[3].trim()
    if (!/^gh +(?:(?:-R|--repo) +[\w.-]+\/[\w.-]+ +)?workflow +run +\S/.test(cmd)) return null
    const projects = [...cmd.matchAll(/ +(?:-R|--repo)(?: +|=)(\S+)/g)]
    if (projects.length > 1) return null
    return { startedAt, project: projects[0]?.[1], stdoutOnly: Boolean(match[1]) }
}

function result(output: unknown, pending: Pending): GithubRunLink | undefined {
    if (Array.isArray(output)) {
        if (output.length > 8 || !output.every(p => isObject(p) && ['input_text', 'output_text', 'text'].includes(String(p.type))
            && typeof p.text === 'string' && p.text.length <= 8192)) return
        output = output.map(p => p.text).join('\n')
    }
    if (typeof output !== 'string' || output.length > 16_384) return
    const text = output.trim().replace(/^Script completed\r?\nWall time [\d.]+ seconds\r?\nOutput:\s*/, '')
    let url = text
    if (!pending.stdoutOnly) {
        let parsed: unknown
        try { parsed = JSON.parse(text) } catch { return }
        if (!isObject(parsed) || parsed.exit_code !== 0 || parsed.session_id != null || typeof parsed.output !== 'string') return
        url = parsed.output.trim()
    }
    if (!url.startsWith('https://github.com/')) return
    return parseGithubRunLink(url, pending.project)
}

/** One managed parent turn only. Retain neither shell arguments nor tool output. */
export class CodexGithubDispatch {
    private readonly pending = new Map<string, Pending>()
    private stop?: () => void
    private closed = false
    private sameTurn = true

    constructor(readonly threadId: string, readonly turnId: string, private readonly report: Report, file?: string) {
        if (file) this.stop = follow(file, threadId, line => this.line(line))
    }

    notification(method: string, data: unknown): void {
        if (this.closed || !isObject(data) || data.threadId !== this.threadId || data.turnId !== this.turnId) return
        if (method === 'rawResponseItem/completed' || method === 'item/completed') this.item(data.item, Date.now())
    }

    private line(line: string): void {
        if (!line.includes('"custom_tool_call') && !line.includes('"task_started"') && !line.includes('"turn_context"')) return
        let row: unknown
        try { row = JSON.parse(line) } catch { return }
        if (!isObject(row) || !isObject(row.payload)) return
        if (row.type === 'turn_context' || (row.type === 'event_msg' && row.payload.type === 'task_started')) {
            this.sameTurn = row.payload.turn_id === this.turnId
            if (!this.sameTurn) this.pending.clear()
        } else if (this.sameTurn && row.type === 'response_item' && typeof row.timestamp === 'string') {
            this.item(row.payload, Date.parse(row.timestamp))
        }
    }

    private item(item: unknown, at: number): void {
        if (!isObject(item) || !Number.isFinite(at) || at < Date.now() - MAX_AGE || at > Date.now() + 5000) return
        const id = item.call_id
        if (typeof id !== 'string' || !id || id.length > 256) return
        if (item.type === 'custom_tool_call') {
            if (item.name !== 'exec' || (item.namespace != null && item.namespace !== 'functions')
                || (item.status != null && item.status !== 'completed')) return
            const pending = dispatch(item.input, at)
            if (!pending || this.pending.size >= 32 || this.pending.has(id)) return
            this.pending.set(id, pending)
        } else if (item.type === 'custom_tool_call_output') {
            const pending = this.pending.get(id)
            this.pending.delete(id)
            if (!pending || at < pending.startedAt || at - pending.startedAt > MAX_AGE || item.is_error === true
                || (item.status != null && item.status !== 'completed')) return
            const link = result(item.output, pending)
            if (link) this.report(link, pending.startedAt)
        }
    }

    close(): void {
        this.closed = true
        this.stop?.()
        this.stop = undefined
        this.pending.clear()
    }
}

// Codex does not expose experimentalRawEvents on thread/resume. Follow only
// newly appended bytes of the app-server's own rollout; never scan history.
function follow(file: string, threadId: string, line: (value: string) => void, retry = true): (() => void) | undefined {
    const root = join(getCodexHomePath(), 'sessions')
    const path = relative(root, file)
    if (!isAbsolute(file) || isAbsolute(path) || path.startsWith('..') || getCodexSessionIdFromTranscriptFilePath(file) !== threadId) return
    let fd: number | undefined
    let watcher: FSWatcher | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const close = () => {
        if (timer) clearTimeout(timer)
        watcher?.close()
        if (fd !== undefined) closeSync(fd)
        fd = undefined
    }
    try {
        const canonical = relative(realpathSync(root), realpathSync(file))
        if (canonical.startsWith('..') || isAbsolute(canonical)) return
        fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        const stat = fstatSync(fd)
        if (!stat.isFile()) { close(); return }
        let offset = stat.size
        let partial = ''
        let skipping = false
        const drain = () => {
            timer = undefined
            if (fd === undefined) return
            try {
                const size = fstatSync(fd).size
                if (size < offset) return close()
                if (size === offset) return
                if (size - offset > MAX_BYTES) {
                    offset = size - MAX_BYTES
                    partial = ''
                    skipping = true
                }
                const buf = Buffer.allocUnsafe(size - offset)
                const n = readSync(fd, buf, 0, buf.length, offset)
                offset += n
                const lines = (partial + buf.toString('utf8', 0, n)).split('\n')
                partial = lines.pop() ?? ''
                if (skipping && lines.length) { lines.shift(); skipping = false }
                if (partial.length > MAX_BYTES) { partial = ''; skipping = true }
                for (const value of lines) line(value)
            } catch { close() }
        }
        watcher = watch(file, { persistent: false }, event => {
            if (event === 'rename') return close()
            if (!timer && fd !== undefined) timer = setTimeout(drain, 100)
        })
        watcher.on('error', close)
        return () => { if (timer) clearTimeout(timer); drain(); close() }
    } catch (error) {
        close()
        // A fresh thread may create its rollout just after turn/started.
        if (!retry || !isObject(error) || error.code !== 'ENOENT') return
        let stop: (() => void) | undefined
        const once = setTimeout(() => { stop = follow(file, threadId, line, false) }, 250)
        return () => { clearTimeout(once); stop?.() }
    }
}
