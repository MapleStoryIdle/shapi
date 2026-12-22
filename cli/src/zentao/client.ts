import { ZenBrowser } from './browse'
import { inspectZenGit } from './git'
import { readZenDay } from './daily'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { basename, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { ZenBugSchema, ZenProfileSchema, ZenReplySchema, ZenRpcSchema, type ZenBug, type ZenReply, type ZenRpc } from '@hapi/protocol/schemas'

const localConfig = z.object({
    machineId: z.string().min(1), baseUrl: z.string().url().max(500),
    host: z.string().regex(/^[a-zA-Z0-9.-]+(:\d{1,5})?$/).optional(),
    username: ZenProfileSchema.shape.account, password: z.string().min(1),
    writes: ZenProfileSchema.shape.writes.default(['assign', 'resolve', 'comment'])
}).strict()
const configWithAuthFile = localConfig.omit({ username: true, password: true }).extend({
    authFile: z.string().refine(path => isAbsolute(path) && basename(path) === '.zendao-auth')
})
const authFile = localConfig.pick({ username: true, password: true })
type Config = z.infer<typeof localConfig>
type Code = Extract<ZenReply, { kind: 'error' }>['code']
type RecordData = Record<string, unknown>
const record = z.record(z.string(), z.unknown())
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex')
class Failure extends Error {
    constructor(readonly code: Code) { super(code) }
}
function rows(value: unknown): RecordData[] {
    return z.array(record).parse(Array.isArray(value) ? value : Object.values(record.parse(value)))
}
function field(value: unknown, key = 'account'): string {
    if (typeof value === 'string' || typeof value === 'number') return String(value)
    const nested = record.safeParse(value)
    return nested.success && typeof nested.data[key] !== 'object' ? String(nested.data[key] ?? '') : ''
}
function text(value: unknown) {
    return field(value).replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '')
        .replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim()
}
function summary(row: RecordData) {
    return { id: Number(row.id), title: field(row.title), status: field(row.status), assignedTo: field(row.assignedTo) }
}
function actions(row: RecordData) {
    return row.actions ? rows(row.actions) : []
}
function normalize(row: RecordData, id: number): ZenBug {
    const bug = summary(row)
    if (bug.id !== id || !bug.title || !bug.status || !('assignedTo' in row)) throw new Failure('invalid')
    const history = actions(row).sort((a, b) => Number(a.id) - Number(b.id)).slice(-10)
        .map(a => [field(a.date), field(a.actor), field(a.action), text(a.comment)].join(' ').trim().slice(0, 2000))
    const data = { ...bug, product: Number(field(row.product, 'id')), story: Number(field(row.story, 'id') || 0),
        openedBy: field(row.openedBy), edited: field(row.lastEditedDate), resolution: field(row.resolution),
        priority: Number(row.pri || 0), severity: Number(row.severity || 0), steps: text(row.steps).slice(0, 16000), history }
    const version = hash([data, row.steps, row.files, row.activatedCount, row.activatedDate, row.lastEditedBy, row.actions])
    return ZenBugSchema.parse({ ...data, version })
}

// Fixed origin; no redirect following, proxy inheritance, or response bodies in errors.
async function json(config: Config, path: string, token?: string, body?: RecordData, method = body ? 'POST' : 'GET') {
    const url = new URL(config.baseUrl + '/api.php/v1/' + path)
    const transport = url.protocol === 'https:' ? https : http
    return new Promise<RecordData>((resolve, reject) => {
        const req = transport.request(url, {
            method, signal: AbortSignal.timeout(7000),
            headers: { Accept: 'application/json', 'Content-Type': 'application/json',
                ...(config.host ? { Host: config.host } : {}), ...(token ? { Token: token } : {}) }
        }, res => {
            const chunks: Buffer[] = []
            let size = 0
            res.on('error', reject)
            res.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > 5 * 1024 * 1024) res.destroy(new Failure('invalid'))
                else chunks.push(chunk)
            })
            res.on('end', () => {
                try {
                    const status = res.statusCode ?? 0
                    if (status === 401 || status === 403) throw new Failure('auth')
                    if (status === 404 || status === 405) throw new Failure('unsupported')
                    if (status < 200 || status >= 300) throw new Failure('unavailable')
                    const data = record.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
                    if (data.status === 'fail' || data.error) throw new Failure('invalid')
                    resolve(data)
                } catch (error) { reject(error) }
            })
        })
        req.on('error', reject)
        req.end(body ? JSON.stringify(body) : undefined)
    })
}

export function createZenTao(home: string, machineId: string) {
    let cache: { key: string, token: string, expires: number, browser: ZenBrowser } | undefined
    return async (input: unknown): Promise<ZenReply> => {
        const parsed = ZenRpcSchema.safeParse(input)
        if (!parsed.success) return { kind: 'error', code: 'invalid' }
        const { request, profile } = parsed.data
        let config: Config
        try {
            const value = z.union([localConfig, configWithAuthFile]).parse(JSON.parse(await readFile(join(home, 'zentao.json'), 'utf8')))
            if ('authFile' in value) {
                const { authFile: path, ...connection } = value
                config = { ...connection, ...authFile.parse(JSON.parse(await readFile(path, 'utf8'))) }
            } else config = value
            const url = new URL(config.baseUrl)
            if (config.machineId !== machineId || !['http:', 'https:'].includes(url.protocol)
                || url.username || url.password || url.search || url.hash) throw new Failure('config')
            config.baseUrl = url.href.replace(/\/+$/, '')
        } catch { return { kind: 'error', code: 'config' } }
        const { username: account, password, baseUrl, host, writes } = config
        const id = hash([baseUrl, host, account])
        if (request.op !== 'probe' && profile !== id) return { kind: 'error', code: 'config' }
        const key = hash(config)
        try {
            if (!cache || cache.key !== key || cache.expires < Date.now() || request.op === 'probe') {
                const auth = await json(config, 'tokens', undefined, { account, password })
                if (typeof auth.token !== 'string' || !auth.token) throw new Failure('auth')
                cache = { key, token: auth.token, expires: Date.now() + 300_000, browser: new ZenBrowser() }
            }
            const token = cache.token
            if (request.op === 'probe') {
                rows((await json(config, 'products?limit=1', token)).products)
                return { kind: 'profile', profile: { id, account, baseUrl, writes } }
            }
            if (request.op === 'browse') {
                return ZenReplySchema.parse(await cache.browser.browse(request, account, path => json(config, path, token)))
            }
            if (request.op === 'write') cache.browser = new ZenBrowser()
            return ZenReplySchema.parse(await run(config, token, request))
        } catch (err) {
            if (err instanceof Failure && err.code === 'auth') cache = undefined
            return { kind: 'error', code: err instanceof Failure ? err.code : 'unavailable' }
        }
    }
}

async function run(config: Config, token: string, request: Exclude<ZenRpc['request'], { op: 'probe' | 'browse' }>): Promise<ZenReply> {
    if (request.op === 'git') return inspectZenGit(request)
    if (request.op === 'daily') {
        return { kind: 'daily', daily: await readZenDay(request, path => json(config, path, token)) }
    }
    if (request.op === 'catalog') {
        // v1 stories does not accept status=all on older ZenTao servers.
        const key = request.product ? 'stories' : 'products'
        const path = request.product ? 'products/' + request.product + '/stories' : 'products'
        const items = new Map<number, { id: number, name: string, created: number }>()
        let partial = true
        const deadline = Date.now() + 15_000
        for (let page = 1; page <= 20 && Date.now() < deadline; page++) {
            const data = await json(config, path + '?limit=100&page=' + page, token)
            const total = z.coerce.number().int().nonnegative().parse(data.total)
            const prior = items.size
            for (const entry of rows(data[key])) {
                if (request.product && Number(field(entry.product, 'id')) !== request.product) throw new Failure('invalid')
                const id = Number(entry.id)
                const name = field(request.product ? entry.title : entry.name).slice(0, 500)
                const time = !request.product && typeof entry.createdDate === 'string' ? Date.parse(entry.createdDate) : NaN
                items.set(id, { id, name, created: Number.isFinite(time) ? time : -Infinity })
            }
            if (items.size >= total) { partial = false; break }
            if (items.size === prior) break
        }
        const catalog = [...items.values()]
        if (!request.product) catalog.sort((a, b) => b.created - a.created || b.id - a.id)
        return { kind: 'catalog', items: catalog.map(({ id, name }) => ({ id, name })), partial }
    }
    if (request.op === 'products') {
        const data = await json(config, 'products?limit=50&page=' + request.page, token)
        return { kind: 'products', items: rows(data.products).map(p => ({ id: Number(p.id), name: field(p.name) })) }
    }
    const path = 'bugs/' + request.id
    const before = await json(config, path, token)
    const bug = normalize(before, request.id)
    if (request.op === 'bug') return { kind: 'bug', bug }
    const { change } = request
    if (!config.writes.includes(change.op)) throw new Failure('unsupported')
    if (bug.version !== request.version || bug.status !== 'active') throw new Failure('conflict')
    if (change.op === 'assign' && bug.assignedTo === change.account) throw new Failure('conflict')
    if (change.op === 'comment' && !before.actions) throw new Failure('unsupported')
    // Never replay a mutation, even when a timeout or token failure obscures its result.
    try {
        if (change.op === 'resolve') {
            await json(config, path + '/resolve', token, { resolution: change.resolution,
                resolvedBuild: change.build, assignedTo: change.account, comment: change.comment })
        } else {
            await json(config, path, token, change.op === 'assign' ? { assignedTo: change.account } : { comment: change.comment }, 'PUT')
        }
        const after = await json(config, path, token)
        const saved = normalize(after, request.id)
        const verified = change.op === 'resolve'
            ? saved.status === 'resolved' && saved.resolution === change.resolution && saved.assignedTo === change.account
            : change.op === 'assign' ? saved.assignedTo === change.account
            : actions(after).some(a => a.id && !actions(before).some(b => b.id === a.id)
                && field(a.actor) === config.username && text(a.comment) === change.comment)
        if (verified) return { kind: 'bug', bug: saved }
    } catch { /* The server may have committed the change. */ }
    throw new Failure('uncertain')
}
